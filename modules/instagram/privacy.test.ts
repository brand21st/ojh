import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseSignedRequest, readSignedRequest } from "@/modules/instagram/privacy";

const SECRET = "private-app-secret";
const encode = (value: string) => Buffer.from(value).toString("base64url");
const sign = (payload: string, secret = SECRET) => `${createHmac("sha256", secret).update(payload).digest("base64url")}.${payload}`;
const request = (data: unknown, secret?: string) => sign(encode(JSON.stringify(data)), secret);
const GOOD = { algorithm: "HMAC-SHA256", issued_at: 1798000000, user_id: "27000000000000001" };

describe("parseSignedRequest", () => {
  it("reads the account id from a request Meta signed", () => {
    expect(parseSignedRequest(request(GOOD), SECRET)).toEqual({ userId: "27000000000000001", issuedAt: new Date(1798000000 * 1000) });
  });

  it("keeps every digit of an id sent as a number", () => {
    const payload = encode('{"algorithm":"HMAC-SHA256","user_id":27000000000000001}');
    expect(parseSignedRequest(sign(payload), SECRET)).toMatchObject({ userId: "27000000000000001" });
  });

  it("takes a request without a readable time as made now", () => {
    for (const issued_at of [undefined, "soon", -1, 1e30, null]) {
      const { issuedAt } = parseSignedRequest(request({ ...GOOD, issued_at }), SECRET)!;
      expect(Math.abs(issuedAt.getTime() - Date.now())).toBeLessThan(5000);
    }
  });

  it("refuses a forged signed_request", () => {
    const [signature] = request(GOOD).split(".");
    const other = encode(JSON.stringify({ ...GOOD, user_id: "1" }));
    for (const value of [request(GOOD, "another-secret"), `${signature}.${other}`, `${encode("short")}.${other}`, `.${other}`, `${signature}.`, signature, `${request(GOOD)}.x`, ""]) {
      expect(parseSignedRequest(value, SECRET)).toBeNull();
    }
    // Anyone can sign with an empty secret.
    expect(parseSignedRequest(request(GOOD, ""), "")).toBeNull();
  });

  it("refuses another algorithm, a missing id and text that is not JSON", () => {
    for (const data of [{ ...GOOD, algorithm: "HMAC-SHA1" }, { user_id: "1" }, { algorithm: "HMAC-SHA256" }, { ...GOOD, user_id: "" }, { ...GOOD, user_id: { a: 1 } }, null, "text"]) {
      expect(parseSignedRequest(request(data), SECRET)).toBeNull();
    }
    expect(parseSignedRequest(sign(encode("not json")), SECRET)).toBeNull();
  });

  it("refuses a body over 10 KB without reading all of it", async () => {
    const read = (body: BodyInit, headers = {}) => readSignedRequest(new Request("https://x.test", { method: "POST", body, headers, duplex: "half" } as RequestInit), SECRET);
    const good = `signed_request=${request(GOOD)}`;
    expect(await read(good)).toMatchObject({ userId: GOOD.user_id });
    expect(await read(`${good}&x=${"a".repeat(10_240)}`)).toBeNull();
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    expect(await read(endless)).toBeNull();
    expect(sent).toBeLessThan(20);
    expect(await read(good, { "content-length": "20000" })).toBeNull();
  });
});
