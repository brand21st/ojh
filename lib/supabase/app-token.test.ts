import { describe, expect, it } from "vitest";
import { appTokenFromHeaders } from "@/lib/supabase/app-token";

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
