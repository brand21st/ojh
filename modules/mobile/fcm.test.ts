import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFcmSender, readServiceAccount, resetFcmTokenForTests } from "@/modules/mobile/fcm";
import type { AlertMessage } from "@/modules/mobile/message";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const account = { project_id: "p", client_email: "a@b.c", private_key: privateKey };
const message = { token: "t" } as AlertMessage;

function sender(status: number, body: object = {}) {
  const fetchMock = vi.fn(async (url: string | URL | Request) =>
    String(url).includes("oauth2")
      ? Response.json({ access_token: "at", expires_in: 3600 })
      : Response.json(body, { status })
  );
  return { fetchMock, send: createFcmSender(account, fetchMock as unknown as typeof fetch) };
}

describe("firebase sender", () => {
  beforeEach(resetFcmTokenForTests);
  it("reads the account from plain or base64 JSON and is off without one", () => {
    const raw = JSON.stringify(account);
    expect(readServiceAccount(raw)?.project_id).toBe("p");
    expect(readServiceAccount(Buffer.from(raw).toString("base64"))?.project_id).toBe("p");
    expect(readServiceAccount("")).toBeNull();
    expect(readServiceAccount("not json")).toBeNull();
  });
  it("signs in once for many messages", async () => {
    const { fetchMock, send } = sender(200);
    expect(await send(message)).toBe("sent");
    expect(await send(message)).toBe("sent");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it("separates an uninstalled app from a passing fault", async () => {
    expect(await sender(404, { error: { status: "NOT_FOUND" } }).send(message)).toBe("gone");
    expect(await sender(503).send(message)).toBe("retry");
  });
});
