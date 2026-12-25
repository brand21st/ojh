import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://www.postbus.in";
});

const mocks = vi.hoisted(() => ({ exchangeCode: vi.fn(), refreshTokens: vi.fn(), admin: vi.fn(() => ({})) }));
vi.mock("@/modules/ai-connect/store", async (original) => ({
  ...(await original<typeof import("@/modules/ai-connect/store")>()),
  exchangeCode: mocks.exchangeCode,
  refreshTokens: mocks.refreshTokens,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));

import { AI_CLIENTS } from "@/modules/ai-connect/clients";
import {
  authorizationServerMetadata,
  authorizeRedirect,
  checkAuthorizeRequest,
  handleTokenRequest,
  protectedResourceMetadata,
} from "@/modules/ai-connect/oauth";
import { AiGrantError } from "@/modules/ai-connect/store";

const [CHATGPT] = AI_CLIENTS;
const db = {} as SupabaseClient;

function params(base: Record<string, string>, override: Record<string, string | null>) {
  const merged = Object.entries({ ...base, ...override }).filter((entry): entry is [string, string] => entry[1] !== null);
  return new URLSearchParams(merged);
}

const check = (override: Record<string, string | null>) =>
  checkAuthorizeRequest(
    params(
      {
        response_type: "code",
        client_id: CHATGPT.clientId,
        redirect_uri: CHATGPT.redirectUri,
        state: "s1",
        scope: "postbus.read",
        code_challenge: "A".repeat(43),
        code_challenge_method: "S256",
        resource: "https://www.postbus.in/mcp",
      },
      override
    )
  );

const tokenRequest = (fields: Record<string, string | null>) =>
  new Request("https://www.postbus.in/api/oauth/token", {
    method: "POST",
    body: params({ client_id: CHATGPT.clientId, redirect_uri: CHATGPT.redirectUri, resource: "https://www.postbus.in/mcp" }, fields),
  });
const token = (fields: Record<string, string | null>) => handleTokenRequest(tokenRequest(fields), db);
const exchange = { grant_type: "authorization_code", code: "c", code_verifier: "v".repeat(64) };

beforeEach(() => {
  vi.unstubAllEnvs();
  mocks.exchangeCode.mockReset().mockResolvedValue({ accessToken: "a", refreshToken: "r", expiresIn: 3600 });
  mocks.refreshTokens.mockReset().mockResolvedValue({ accessToken: "a2", refreshToken: "r2", expiresIn: 3600 });
});

describe("metadata", () => {
  it("publishes matching metadata", () => {
    expect(protectedResourceMetadata()).toEqual({
      resource: "https://www.postbus.in/mcp",
      authorization_servers: ["https://www.postbus.in"],
      scopes_supported: ["postbus.read"],
      bearer_methods_supported: ["header"],
    });
    expect(authorizationServerMetadata()).toEqual({
      issuer: "https://www.postbus.in",
      authorization_endpoint: "https://www.postbus.in/oauth/authorize",
      token_endpoint: "https://www.postbus.in/api/oauth/token",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      scopes_supported: ["postbus.read", "offline_access"],
    });
  });
});

describe("authorize request", () => {
  it("never redirects for an unknown app or return address", () => {
    expect(check({ client_id: "https://evil.example/client.json" })).toHaveProperty("show");
    expect(check({ redirect_uri: "https://chatgpt.com/other" })).toHaveProperty("show");
  });

  it.each([
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ code_challenge: "" }, "invalid_request"],
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ resource: "https://www.postbus.in/other" }, "invalid_target"],
  ])("returns %o to the app as %s", (override, error) => {
    const url = new URL((check(override as Record<string, string>) as { redirect: string }).redirect);
    expect(url.origin + url.pathname).toBe("https://chatgpt.com/connector_platform_oauth_redirect");
    expect(Object.fromEntries(url.searchParams)).toEqual({ error, state: "s1", iss: "https://www.postbus.in" });
  });

  it("accepts a valid request with or without resource, and ignores unknown scopes", () => {
    expect(check({})).toMatchObject({ ok: true, request: { client: { key: "chatgpt" }, state: "s1" } });
    expect(check({ resource: null, scope: "openid postbus.read" })).toMatchObject({ ok: true });
  });

  it("sends the code back with the state it was given, or none", () => {
    const url = new URL(authorizeRedirect(CHATGPT, "a b&c", { code: "k" }));
    expect(Object.fromEntries(url.searchParams)).toEqual({ code: "k", state: "a b&c", iss: "https://www.postbus.in" });
    expect(new URL(authorizeRedirect(CHATGPT, null, { code: "k" })).searchParams.has("state")).toBe(false);
  });
});

describe("token endpoint", () => {
  it("answers a form-encoded exchange", async () => {
    const response = await token(exchange);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ access_token: "a", refresh_token: "r", token_type: "Bearer", expires_in: 3600, scope: "postbus.read offline_access" });
    expect(mocks.exchangeCode).toHaveBeenCalledWith(db, {
      code: "c",
      client: CHATGPT,
      redirectUri: CHATGPT.redirectUri,
      codeVerifier: "v".repeat(64),
    });
  });

  it("answers a refresh", async () => {
    const response = await token({ grant_type: "refresh_token", refresh_token: "old", redirect_uri: null });
    expect(await response.json()).toMatchObject({ access_token: "a2", refresh_token: "r2" });
    expect(mocks.refreshTokens).toHaveBeenCalledWith(db, { refreshToken: "old", client: CHATGPT });
  });

  it.each([
    ["an unknown app", { ...exchange, client_id: "https://evil.example/c.json" }, 401, "invalid_client"],
    ["another grant type", { grant_type: "client_credentials" }, 400, "unsupported_grant_type"],
    ["no grant type", {}, 400, "invalid_request"],
    ["a missing code", { ...exchange, code: null }, 400, "invalid_request"],
    ["a missing verifier", { ...exchange, code_verifier: null }, 400, "invalid_request"],
    ["a missing return address", { ...exchange, redirect_uri: null }, 400, "invalid_request"],
    ["a missing refresh key", { grant_type: "refresh_token" }, 400, "invalid_request"],
    ["a wrong resource", { ...exchange, resource: "https://www.postbus.in/other" }, 400, "invalid_target"],
  ])("refuses %s", async (_name, fields, status, error) => {
    const response = await token(fields as Record<string, string | null>);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error });
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
    expect(mocks.refreshTokens).not.toHaveBeenCalled();
  });

  it("reports an unusable code as invalid_grant", async () => {
    mocks.exchangeCode.mockRejectedValue(new AiGrantError("used"));
    const response = await token(exchange);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("reports a database fault as temporary, without its details", async () => {
    mocks.exchangeCode.mockRejectedValue(new Error("relation secret_table"));
    const response = await token(exchange);
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ error: "temporarily_unavailable" });
    expect(text).not.toContain("secret_table");
  });

  it("stops reading a body over 16 KB even when its size is not declared", async () => {
    let sent = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (sent >= 1_000_000) return controller.close();
        sent += 4096;
        controller.enqueue(new TextEncoder().encode("a".repeat(4096)));
      },
    });
    const response = await handleTokenRequest(
      new Request("https://www.postbus.in/api/oauth/token", {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, duplex: "half",
      } as RequestInit),
      db
    );
    expect(response.status).toBe(400);
    expect(sent).toBeLessThan(65_536);
  });

  it("refuses a body that is not a form", async () => {
    const response = await handleTokenRequest(
      new Request("https://www.postbus.in/api/oauth/token", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
      db
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_request" });
  });
});

describe("routes", () => {
  const routes = async () => ({
    root: (await import("@/app/.well-known/oauth-protected-resource/route")).GET,
    mcp: (await import("@/app/.well-known/oauth-protected-resource/mcp/route")).GET,
    server: (await import("@/app/.well-known/oauth-authorization-server/route")).GET,
    token: (await import("@/app/api/oauth/token/route")).POST,
  });

  it("are hidden while the connector is off", async () => {
    vi.stubEnv("AI_CONNECT_ENABLED", "false");
    const { root, mcp, server, token: post } = await routes();
    for (const response of [await root(), await mcp(), await server(), await post(tokenRequest(exchange))]) {
      expect(response.status).toBe(404);
    }
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
  });

  it("answer when the connector is on", async () => {
    vi.stubEnv("AI_CONNECT_ENABLED", "true");
    const { root, mcp, server, token: post } = await routes();
    for (const [response, body] of [
      [await root(), protectedResourceMetadata()],
      [await mcp(), protectedResourceMetadata()],
      [await server(), authorizationServerMetadata()],
    ] as const) {
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(await response.json()).toEqual(body);
    }
    expect((await post(tokenRequest(exchange))).status).toBe(200);
  });
});
