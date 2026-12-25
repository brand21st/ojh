import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** A seller's whole visit through the real routes and tables. Only the order service and rate counter are stand-ins. */

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://www.postbus.in";
});
const mocks = vi.hoisted(() => ({ db: null as unknown, listOrders: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.db, hasAdminClient: () => true }));
vi.mock("@/modules/orders/service", async (original) => ({ ...(await original<object>()), listOrders: mocks.listOrders }));
vi.mock("@/modules/merchant-api/rate-limit", async (original) => ({ ...(await original<object>()), consumeMerchantRate: async () => undefined }));
vi.mock("@/modules/sidekick/gates", async (original) => ({ ...(await original<object>()), routePlanRefusal: async () => null }));

import { GET as serverMetadata } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as resourceMetadata } from "@/app/.well-known/oauth-protected-resource/mcp/route";
import { POST as tokenRoute } from "@/app/api/oauth/token/route";
import { POST as mcpRoute } from "@/app/mcp/route";
import { dispatchTenantRoutes } from "@/lib/api/v1/dispatch";
import { AI_CLIENTS } from "@/modules/ai-connect/clients";
import { handleConsent } from "@/modules/ai-connect/consent";
import { loadAiTenant } from "@/modules/ai-connect/tenant";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";

const SITE = "https://www.postbus.in";
const ORG_A = "40000000-0000-4000-8000-00000000000a";
const ORG_B = "40000000-0000-4000-8000-00000000000b";
const USER_A = "40000000-0000-4000-8000-0000000000aa";
const USER_B = "40000000-0000-4000-8000-0000000000bb";
const [CHATGPT] = AI_CLIENTS;
const verifier = randomBytes(48).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
type Pair = { access_token: string; refresh_token: string };
let pg: PGlite;
const db = () => mocks.db as SupabaseClient;

async function discoverFrom401() {
  const refused = await rawCall(null);
  expect(refused.status).toBe(401);
  const address = /resource_metadata="([^"]+)"/.exec(refused.headers.get("www-authenticate") ?? "")?.[1];
  expect(address).toBe(`${SITE}/.well-known/oauth-protected-resource/mcp`);
  const resource = await (await resourceMetadata()).json();
  expect(resource).toMatchObject({ resource: `${SITE}/mcp`, authorization_servers: [SITE] });
  return (await serverMetadata()).json();
}

async function allowAs(userId: string, organizationId: string) {
  const query = new URLSearchParams({
    response_type: "code", client_id: CHATGPT.clientId, redirect_uri: CHATGPT.redirectUri, state: "s1",
    code_challenge: challenge, code_challenge_method: "S256", resource: `${SITE}/mcp`, scope: "postbus.read offline_access",
  }).toString();
  const response = await handleConsent(
    new Request(`${SITE}/api/oauth/consent`, {
      method: "POST",
      headers: { origin: SITE, "content-type": "application/json" },
      body: JSON.stringify({ decision: "allow", organization_id: organizationId, query }),
    }),
    { db: db(), userId }
  );
  const back = new URL((await response.json()).redirect_to);
  expect(back.origin + back.pathname).toBe(CHATGPT.redirectUri);
  expect(back.searchParams.get("state")).toBe("s1");
  expect(back.searchParams.get("iss")).toBe(SITE);
  return back.searchParams.get("code")!;
}

async function token(fields: Record<string, string>): Promise<Pair> {
  const response = await tokenRoute(
    new Request(`${SITE}/api/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({ client_id: CHATGPT.clientId, resource: `${SITE}/mcp`, ...fields }),
    })
  );
  expect(response.status).toBe(200);
  return response.json();
}
const exchange = (code: string) =>
  token({ grant_type: "authorization_code", code, redirect_uri: CHATGPT.redirectUri, code_verifier: verifier });
const refresh = (refresh_token: string) => token({ grant_type: "refresh_token", refresh_token });
const connect = async (userId: string, organizationId: string) => exchange(await allowAs(userId, organizationId));

function rawCall(accessToken: string | null, name = "list_orders", args: Record<string, unknown> = {}) {
  return mcpRoute(
    new Request(`${SITE}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18",
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    })
  );
}
async function callTool(accessToken: string, name: string, args: Record<string, unknown> = {}) {
  const response = await rawCall(accessToken, name, args);
  expect(response.status).toBe(200);
  const text = await response.text();
  const reply = JSON.parse(text.startsWith("{") ? text : /^data: (\{.*)$/m.exec(text)![1]);
  return reply.result?.structuredContent;
}

/** Uses the same API as the Disconnect button. */
async function disconnect(userId: string, organizationId: string) {
  const tenant = (await loadAiTenant(db(), userId, organizationId))!;
  const call = (method: string, slugs: string[]) =>
    dispatchTenantRoutes(new NextRequest(`${SITE}/api/v1/${slugs.join("/")}`, { method }), {} as SupabaseClient, tenant, {
      key: `${method} ${slugs.join("/")}`, path: slugs.join("/"), method, slugs,
    });
  const { items } = (await call("GET", ["ai-connections"])) as { items: Array<{ id: string }> };
  expect(items).toHaveLength(1);
  await call("DELETE", ["ai-connections", items[0].id]);
}

describe("AI connector, start to finish", () => {
  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.organizations(id uuid primary key, name text, account_status text);
      create table public.profiles(id uuid primary key, full_name text, email text);
      create table public.organization_members(organization_id uuid, user_id uuid, role text, status text,
        extra_permissions text[], revoked_permissions text[]);
      create table public.audit_logs(id uuid primary key default gen_random_uuid(), organization_id uuid, actor_id uuid,
        action text, entity_type text, entity_id text, after jsonb);
      insert into public.organizations values ('${ORG_A}', 'Shop A', 'ACTIVE'), ('${ORG_B}', 'Shop B', 'ACTIVE');
      insert into public.profiles values ('${USER_A}', 'Asha', null), ('${USER_B}', 'Ravi', null);
    `);
    await pg.exec(readFileSync("supabase/migrations/20261226090000_ai_connect.sql", "utf8"));
    mocks.db = createPgSupabase(pg, []);
  }, 60_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await pg.close();
  });
  beforeEach(async () => {
    vi.stubEnv("AI_CONNECT_ENABLED", "true");
    vi.stubEnv("AI_CONNECT_ORG_ALLOWLIST", `${ORG_A},${ORG_B}`);
    mocks.listOrders.mockReset().mockResolvedValue({ items: [], total: 0 });
    await pg.exec(`
      delete from ai_connections; delete from audit_logs; delete from organization_members;
      insert into organization_members values
        ('${ORG_A}', '${USER_A}', 'OWNER', 'ACTIVE', null, null), ('${ORG_B}', '${USER_B}', 'OWNER', 'ACTIVE', null, null);
    `);
  });

  it("connects, answers, refreshes and stops at once", async () => {
    const metadata = await discoverFrom401();
    expect(metadata).toMatchObject({ issuer: SITE, token_endpoint: `${SITE}/api/oauth/token` });
    const pair = await exchange(await allowAs(USER_A, ORG_A));
    expect(await callTool(pair.access_token, "list_orders")).toMatchObject({ workspace: "Shop A", total: 0 });
    const next = await refresh(pair.refresh_token);
    expect(await callTool(next.access_token, "list_orders")).toMatchObject({ workspace: "Shop A" });
    await disconnect(USER_A, ORG_A);
    expect((await rawCall(next.access_token)).status).toBe(401);
    expect((await rawCall(pair.access_token)).status).toBe(401);
    const { rows } = await pg.query<{ action: string }>("select action from audit_logs");
    expect(rows.map((row) => row.action).sort()).toEqual(["ai_connection.created", "ai_connection.revoked"]);
  });

  it("keeps two sellers apart, even when the arguments name the other workspace", async () => {
    const a = await connect(USER_A, ORG_A);
    const b = await connect(USER_B, ORG_B);
    await callTool(a.access_token, "list_orders", { organization_id: ORG_B, organizationId: ORG_B });
    await callTool(a.access_token, "list_orders");
    expect(mocks.listOrders.mock.calls.length).toBeGreaterThan(0);
    expect(mocks.listOrders.mock.calls.every(([, tenant]) => tenant.organizationId === ORG_A)).toBe(true);
    expect(await callTool(b.access_token, "list_orders")).toMatchObject({ workspace: "Shop B" });
  });

  it("refuses a removed member on the next call", async () => {
    const a = await connect(USER_A, ORG_A);
    await callTool(a.access_token, "list_orders");
    await pg.query("delete from organization_members where user_id = $1", [USER_A]);
    expect((await rawCall(a.access_token)).status).toBe(401);
  });

  it("hides every address while the connector is off", async () => {
    vi.stubEnv("AI_CONNECT_ENABLED", "");
    expect((await rawCall(null)).status).toBe(404);
    expect((await serverMetadata()).status).toBe(404);
    expect((await resourceMetadata()).status).toBe(404);
  });
});
