import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The real Supabase client runs here; only the network is faked.
const authServer = vi.hoisted(() => vi.fn());

vi.mock("@/lib/env", () => ({
  env: { supabaseUrl: "https://abc123.supabase.co", supabaseAnonKey: "anon-key", platformAdminEmail: "" },
}));
vi.mock("@/lib/logger", () => ({ logInfo: vi.fn(), logError: vi.fn() }));
vi.mock("@/lib/supabase/fetch-timeout", () => ({ supabaseFetch: authServer }));

import { updateSession } from "@/lib/supabase/proxy";

const KEY = "sb-abc123-auth-token";

function sessionCookie(expiresAt: number) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const access_token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ exp: expiresAt, sub: "user-1" })}.c2ln`;
  const session = { access_token, refresh_token: "refresh", token_type: "bearer", expires_in: 3600, expires_at: expiresAt, user: { id: "user-1" } };
  return `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
}

function open(path: string, cookie: string) {
  return updateSession(new NextRequest(`https://www.postbus.in${path}`, { headers: { cookie } }));
}

function authError(status: number, code: string) {
  return new Response(JSON.stringify({ code, message: code }), {
    status,
    headers: { "content-type": "application/json", "x-supabase-api-version": "2024-01-01" },
  });
}

const now = () => Math.floor(Date.now() / 1000);

describe("updateSession with a session that no longer exists", () => {
  beforeEach(() => {
    authServer.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sends a signed-out seller to login when only the forgot-password cookie is left", async () => {
    const response = await open("/dashboard/orders", `${KEY}-code-verifier=base64-InZlcmlmaWVyIg`);
    expect(authServer).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toContain("/login?next=%2Fdashboard%2Forders");
  });

  it("sends the seller to login and clears the cookie when the server has ended the session", async () => {
    authServer.mockImplementation(async () => authError(403, "session_not_found"));
    // Inside the proxy's refresh window but outside expiry, so the library asks for the user or a new token.
    const response = await open("/dashboard/orders", `${KEY}=${sessionCookie(now() + 30)}`);
    expect(authServer).toHaveBeenCalled();
    expect(response.headers.get("location")).toContain("/login?next=%2Fdashboard%2Forders");
    expect(response.cookies.get(KEY)?.value).toBe("");
  });

  it("still opens the login page itself, without a redirect loop", async () => {
    const response = await open("/login", `${KEY}-code-verifier=base64-InZlcmlmaWVyIg`);
    expect(response.headers.get("location")).toBeNull();
  });

  it("does not sign anyone out while the sign-in server is down", async () => {
    authServer.mockImplementation(async () => new Response("{}", { status: 503 }));
    vi.useFakeTimers(); // the library retries for about 25 seconds
    const pending = open("/dashboard/orders", `${KEY}=${sessionCookie(now() + 30)}`);
    await vi.advanceTimersByTimeAsync(60_000);
    const response = await pending;
    expect(authServer.mock.calls.length).toBeGreaterThan(1);
    expect(response.headers.get("location")).toBeNull();
    expect(response.cookies.get(KEY)?.value ?? "kept").not.toBe("");
  });
});
