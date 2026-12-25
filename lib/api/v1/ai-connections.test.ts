import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";
import type { Permission } from "@/types/domain";

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/auth/urls", async (original) => ({ ...(await original<object>()), publicAppOrigin: () => "https://www.postbus.in" }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => holder.db, hasAdminClient: () => true }));

import { dispatchTenantRoutes } from "@/lib/api/v1/dispatch";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const ASHA = "40000000-0000-4000-8000-0000000000a1";
const RAVI = "40000000-0000-4000-8000-0000000000a2";
const ID = (n: number) => `50000000-0000-4000-8000-00000000000${n}`;
let db: PGlite;

const member = (userId: string, permissions: Permission[] = ["orders.read"], organizationId = ORG): TenantContext => ({
  userId, email: null, fullName: null, organizationId, organizationName: "Shop", role: "OPERATOR", permissions,
});
const manager = member(ASHA, ["orders.read", "integrations.manage"]);

function call(ctx: TenantContext, method = "GET", id?: string) {
  const slugs = id ? ["ai-connections", id] : ["ai-connections"];
  const path = slugs.join("/");
  // The signed-in client must never be used: both tables are closed to it.
  return dispatchTenantRoutes(new NextRequest(`https://www.postbus.in/api/v1/${path}`, { method }), {} as SupabaseClient, ctx, {
    key: `${method} ${path}`, path, method, slugs,
  }) as Promise<{ enabled: boolean; url: string | null; items: Array<Record<string, unknown>> }>;
}
const ids = async (ctx: TenantContext) => (await call(ctx)).items.map((item) => item.id);
const revokedAt = async (id: string) =>
  (await db.query<{ revoked_at: Date | null }>("select revoked_at from ai_connections where id = $1", [id])).rows[0].revoked_at;

describe("AI connections API", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.organizations(id uuid primary key);
      create table public.profiles(id uuid primary key, full_name text, email text);
      create table public.audit_logs(id uuid primary key default gen_random_uuid(), organization_id uuid, actor_id uuid,
        action text, entity_type text, entity_id text, after jsonb);
      insert into public.organizations values ('${ORG}'), ('${OTHER_ORG}');
      insert into public.profiles values ('${ASHA}', 'Asha', 'asha@shop.test'), ('${RAVI}', null, 'ravi@shop.test');
    `);
    await db.exec(readFileSync("supabase/migrations/20261226090000_ai_connect.sql", "utf8"));
    holder.db = createPgSupabase(db, []);
  }, 60_000);
  afterAll(() => db.close());
  beforeEach(async () => {
    vi.stubEnv("AI_CONNECT_ENABLED", "true");
    vi.stubEnv("AI_CONNECT_ORG_ALLOWLIST", ORG);
    await db.exec(`
      delete from audit_logs; delete from ai_connections;
      insert into ai_connections(id, organization_id, user_id, client_key, created_at, activated_at, revoked_at) values
        ('${ID(1)}', '${ORG}', '${ASHA}', 'chatgpt', '2026-12-25T01:00:00Z', now(), null),
        ('${ID(2)}', '${ORG}', '${RAVI}', 'claude', '2026-12-25T02:00:00Z', now(), null),
        ('${ID(3)}', '${ORG}', '${ASHA}', 'claude', '2026-12-25T03:00:00Z', null, null),
        ('${ID(4)}', '${ORG}', '${ASHA}', 'claude', '2026-12-25T04:00:00Z', now(), now()),
        ('${ID(5)}', '${OTHER_ORG}', '${ASHA}', 'claude', '2026-12-25T05:00:00Z', now(), null);
    `);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("shows a member only their own live connections", async () => {
    expect(await call(member(ASHA))).toMatchObject({
      enabled: true,
      url: "https://www.postbus.in/mcp",
      items: [{ id: ID(1), app: "ChatGPT", member_name: "Asha", last_used_at: null, mine: true }],
    });
    expect(await ids(member(RAVI))).toEqual([ID(2)]);
  });

  it("shows a manager every live connection in this workspace, newest first", async () => {
    const { items } = await call(manager);
    expect(items.map((item) => [item.id, item.member_name, item.mine])).toEqual([
      [ID(2), "ravi@shop.test", false],
      [ID(1), "Asha", true],
    ]);
  });

  it("ends a member's own connection and records it", async () => {
    await call(member(RAVI), "DELETE", ID(2));
    expect(await revokedAt(ID(2))).not.toBeNull();
    const { rows } = await db.query("select organization_id, actor_id, action, entity_type, entity_id, after from audit_logs");
    expect(rows).toEqual([
      { organization_id: ORG, actor_id: RAVI, action: "ai_connection.revoked", entity_type: "ai_connection", entity_id: ID(2), after: { app: "claude" } },
    ]);
  });

  it("lets a manager end another member's connection", async () => {
    await call(manager, "DELETE", ID(2));
    expect(await revokedAt(ID(2))).not.toBeNull();
  });

  it("answers 404 for someone else's, another workspace's, an ended or an unreadable id", async () => {
    await expect(call(member(ASHA), "DELETE", ID(2))).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    for (const id of [ID(5), ID(4), "not-an-id"]) {
      await expect(call(manager, "DELETE", id)).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    }
    expect(await revokedAt(ID(2))).toBeNull();
    expect(await revokedAt(ID(5))).toBeNull();
    expect((await db.query("select 1 from audit_logs")).rows).toEqual([]);
  });

  it("offers nothing to a workspace that is not open", async () => {
    expect(await call(member(ASHA, ["orders.read"], "40000000-0000-4000-8000-00000000000c"))).toEqual({ enabled: false, url: null, items: [] });
  });

  it("still lists and ends connections after the workspace is closed", async () => {
    vi.stubEnv("AI_CONNECT_ENABLED", "");
    expect(await call(member(ASHA))).toMatchObject({ enabled: false, url: null, items: [{ id: ID(1) }] });
    await call(member(ASHA), "DELETE", ID(1));
    expect(await ids(member(ASHA))).toEqual([]);
  });
});
