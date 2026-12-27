import { describe, expect, it } from "vitest";
import { appTokenFromHeaders, sessionIdFromHeaders } from "@/lib/supabase/app-token";

const jwt = "aaa.bbb-_1.ccc";
const read = (init: Record<string, string>) => appTokenFromHeaders(new Headers(init));

describe("mobile app access token", () => {
  it("reads the token only when the app header is present", () => {
    expect(read({ "x-postbus-app": "1", authorization: `Bearer ${jwt}` })).toBe(jwt);
    expect(read({ authorization: `Bearer ${jwt}` })).toBeNull();
  });
  it("ignores bearer values that are not a session token", () => {
    expect(read({ "x-postbus-app": "1", authorization: "Bearer pb_live_123" })).toBeNull();
    expect(read({ "x-postbus-app": "1" })).toBeNull();
  });
});

describe("mobile app sign-in id", () => {
  const session = "20000000-0000-4000-8000-000000000001";
  const token = (claims: object) => `aaa.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.ccc`;
  const id = (bearer: string, app = "1") => sessionIdFromHeaders(new Headers({ "x-postbus-app": app, authorization: `Bearer ${bearer}` }));

  it("names the sign-in the phone is using", () => {
    expect(id(token({ session_id: session, name: "അനു" }))).toBe(session);
  });
  it("is empty for browsers and for tokens without one", () => {
    expect(id(token({ session_id: session }), "0")).toBeNull();
    expect(id(token({}))).toBeNull();
    expect(id(token({ session_id: "not-an-id" }))).toBeNull();
    expect(id(jwt)).toBeNull();
  });
});
