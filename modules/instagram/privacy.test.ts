import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseSignedRequest } from "@/modules/instagram/privacy";

const SECRET = "private-app-secret";
const encode = (value: string) => Buffer.from(value).toString("base64url");
const sign = (payload: string, secret = SECRET) => `${createHmac("sha256", secret).update(payload).digest("base64url")}.${payload}`;
const request = (data: unknown, secret?: string) => sign(encode(JSON.stringify(data)), secret);
const GOOD = { algorithm: "HMAC-SHA256", issued_at: 1798000000, user_id: "27000000000000001" };

describe("parseSignedRequest", () => {
  it("reads the account id from a request Meta signed", () => {
    expect(parseSignedRequest(request(GOOD), SECRET)).toEqual({ userId: "27000000000000001" });
  });

  it("keeps every digit of an id sent as a number", () => {
    const payload = encode('{"algorithm":"HMAC-SHA256","user_id":27000000000000001}');
    expect(parseSignedRequest(sign(payload), SECRET)).toEqual({ userId: "27000000000000001" });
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
});
