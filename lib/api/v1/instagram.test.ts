import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { permissionForTenantRoute } from "@/lib/api/v1-permissions";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";
import type { Permission } from "@/types/domain";

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => holder.db, hasAdminClient: () => true }));

import { dispatchTenantRoutes } from "@/lib/api/v1/dispatch";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const ASHA = "40000000-0000-4000-8000-0000000000a1";
const COUPON = (n: number) => `50000000-0000-4000-8000-00000000000${n}`;
const ROUTES = [["GET", "instagram"], ["POST", "instagram/connect"], ["POST", "instagram/disconnect"], ["PATCH", "instagram/settings"]] as const;
let pg: PGlite;

const member = (permissions: Permission[] = ["integrations.manage", "instagram.chat"], organizationId = ORG): TenantContext => ({
  userId: ASHA, email: null, fullName: null, organizationId, organizationName: "Shop", role: "OPERATOR", permissions,
});
function call(method: string, path: string, body?: unknown, ctx = member()) {
  const request = new NextRequest(`https://www.postbus.in/api/v1/${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  // The signed-in client must never be used: the table is closed to it.
  return dispatchTenantRoutes(request, {} as SupabaseClient, ctx, { key: `${method} ${path}`, path, method, slugs: path.split("/") });
}
const save = (body: unknown) => call("PATCH", "instagram/settings", body);
const row = async (org = ORG) =>
  (await pg.query<Record<string, unknown>>("select * from instagram_connections where organization_id = $1", [org])).rows[0];

describe("Instagram API", () => {
  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.organizations(id uuid primary key, name text, slug text);
      create table public.profiles(id uuid primary key);
      create table public.orders(id uuid primary key);
      create table public.products(id uuid primary key default gen_random_uuid(), organization_id uuid, active boolean, store_visible boolean);
      create table public.storefront_settings(organization_id uuid primary key, store_name text, published boolean not null default true);
      create table public.customer_order_links(id uuid primary key default gen_random_uuid(), organization_id uuid, status text,
        public_workspace text, public_code text, expires_at timestamptz, created_at timestamptz default now());
      create table public.storefront_coupons(id uuid primary key, organization_id uuid, status text, starts_at timestamptz, ends_at timestamptz);
      insert into organizations values ('${ORG}', 'Demo Shop', 'demo'), ('${OTHER_ORG}', 'Rival', 'rival');
      insert into customer_order_links(organization_id, status, public_workspace) values ('${ORG}', 'ACTIVE', 'demo'), ('${OTHER_ORG}', 'ACTIVE', 'rival');
      insert into storefront_coupons values
        ('${COUPON(1)}', '${ORG}', 'ACTIVE', null, null), ('${COUPON(2)}', '${ORG}', 'PAUSED', null, null),
        ('${COUPON(3)}', '${ORG}', 'ACTIVE', null, now() - interval '1 day'), ('${COUPON(4)}', '${OTHER_ORG}', 'ACTIVE', null, null);
    `);
    await pg.exec(readFileSync("supabase/migrations/20261227090000_instagram_automation.sql", "utf8"));
    holder.db = createPgSupabase(pg, []);
  }, 60_000);
  afterAll(() => pg.close());
  beforeEach(async () => {
    vi.stubEnv("INSTAGRAM_ENABLED", "true");
    vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", ORG);
    vi.stubEnv("INSTAGRAM_APP_ID", "990602627938098");
    vi.stubEnv("INSTAGRAM_APP_SECRET", "private-app-secret");
    await pg.exec(`
      delete from instagram_connections; delete from products; delete from storefront_settings;
      update customer_order_links set status = 'ACTIVE';
      insert into instagram_connections(organization_id, ig_user_id, username, encrypted_token) values
        ('${ORG}', '1784', 'demoshop', 'cipher'), ('${OTHER_ORG}', '1785', 'rival', 'cipher');
      insert into storefront_settings values ('${ORG}', 'Demo', true);
      insert into products(organization_id, active, store_visible) values ('${ORG}', true, true);
    `);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("returns 404 on every route when the workspace is not on the allowlist", async () => {
    vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", OTHER_ORG);
    for (const [method, path] of ROUTES) {
      await expect(call(method, path, method === "GET" ? undefined : {})).rejects.toMatchObject({ status: 404 });
    }
    expect(await row()).toMatchObject({ status: "CONNECTED" });
  });

  it("shows the connection without the token", async () => {
    const view = await call("GET", "instagram", undefined, member(["instagram.chat"]));
    expect(view).toEqual({
      connection: {
        status: "CONNECTED", username: "demoshop", aiOn: false, commentsOn: false, storiesOn: false,
        tone: "friendly", shopFacts: "", couponIds: [], pauseReason: null,
      },
    });
    await pg.exec("delete from instagram_connections");
    expect(await call("GET", "instagram")).toEqual({ connection: null });
  });

  it("starts the login with a 10-minute cookie", async () => {
    const response = (await call("POST", "instagram/connect")) as Response;
    const { data } = await response.json();
    const state = new URL(data.url).searchParams.get("state");
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`pb_instagram_oauth_state=${state};`);
    expect(cookie).toMatch(/Max-Age=600/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
  });

  it("asks for the right permission on every route", async () => {
    const needs = (method: string, path: string) => permissionForTenantRoute(method, path, path.split("/"));
    for (const [method, path] of [["GET", "instagram"], ["GET", "instagram/chats"], ["POST", "instagram/chats/1/messages"], ["PATCH", "instagram/chats/1"], ["GET", "instagram/stats"]]) {
      expect(needs(method, path)).toBe("instagram.chat");
    }
    for (const [method, path] of [["POST", "instagram"], ["POST", "instagram/connect"], ["POST", "instagram/disconnect"], ["PATCH", "instagram/settings"], ["POST", "instagram/try"]]) {
      expect(needs(method, path)).toBe("integrations.manage");
    }
    await expect(call("PATCH", "instagram/settings", { aiOn: true }, member(["instagram.chat"]))).rejects.toMatchObject({ status: 403 });
  });

  it("cannot turn AI on while the Mini Store is unpublished or empty", async () => {
    const refusal = (reason: string) => expect.objectContaining({ status: 422, details: { reason } });
    await pg.exec("update storefront_settings set published = false");
    await expect(save({ aiOn: true })).rejects.toEqual(refusal("unpublished"));
    await pg.exec("update storefront_settings set published = true; update customer_order_links set status = 'DISABLED'");
    await expect(save({ aiOn: true })).rejects.toEqual(refusal("unpublished"));
    await pg.exec("update customer_order_links set status = 'ACTIVE'; update products set store_visible = false");
    await pg.query("insert into products(organization_id, active, store_visible) values ($1, false, true), ($2, true, true)", [ORG, OTHER_ORG]);
    await expect(save({ aiOn: true })).rejects.toEqual(refusal("no_products"));
    expect(await row()).toMatchObject({ ai_on: false });
    // Turning it off and saving other settings must still work.
    await save({ aiOn: false, tone: "short" });
    await pg.exec("update products set store_visible = true");
    expect(await save({ aiOn: true })).toMatchObject({ connection: { aiOn: true, tone: "short", commentsOn: false } });
    expect(await row(OTHER_ORG)).toMatchObject({ ai_on: false });
  });

  it("saves only what was sent, with limits", async () => {
    await save({ shopFacts: "Stitching ₹200", couponIds: [COUPON(1), COUPON(1)], storiesOn: true });
    expect(await row()).toMatchObject({ shop_facts: "Stitching ₹200", coupon_ids: [COUPON(1)], stories_on: true, comments_on: false, tone: "friendly" });
    await save({ shopFacts: "x".repeat(2000) });
    for (const body of [
      { shopFacts: "x".repeat(2001) }, { tone: "rude" }, { aiOn: "yes" }, { status: "CONNECTED" },
      { couponIds: Array.from({ length: 6 }, (_, n) => COUPON(n + 1)) }, { couponIds: ["x"] },
    ]) {
      await expect(save(body)).rejects.toMatchObject({ name: "ZodError" });
    }
    for (const n of [2, 3, 4]) await expect(save({ couponIds: [COUPON(1), COUPON(n)] })).rejects.toThrow(/coupons/);
    expect(await row()).toMatchObject({ coupon_ids: [COUPON(1)] });
  });

  it("disconnects, then refuses settings until an account is connected", async () => {
    vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
    expect(await call("POST", "instagram/disconnect")).toMatchObject({ connection: { status: "DISCONNECTED" } });
    vi.unstubAllGlobals();
    expect(await row()).toMatchObject({ status: "DISCONNECTED", encrypted_token: null });
    expect(await row(OTHER_ORG)).toMatchObject({ status: "CONNECTED", encrypted_token: "cipher" });
    await expect(save({ tone: "short" })).rejects.toMatchObject({ status: 409 });
  });
});
