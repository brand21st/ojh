import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";

/** The real route, admin check, tables and functions. Only the login is pretended. */
const mocks = vi.hoisted(() => ({ db: null as unknown, user: null as { id: string; email: string } | null, platformAdmin: false }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.db, hasAdminClient: () => true }));
vi.mock("@/lib/supabase/request-auth", () => ({
  getRequestAuthUser: async () => {
    const query = { select: () => query, or: () => query, maybeSingle: async () => ({ data: mocks.platformAdmin ? { id: "1", user_id: mocks.user?.id } : null }) };
    return { user: mocks.user, supabase: { from: () => query } };
  },
}));

import { GET, PATCH } from "@/app/api/admin/[...slug]/route";
import { freeRepliesLeft } from "@/modules/instagram/usage";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const NOBODY = "40000000-0000-4000-8000-0000000000ff";
const ADMIN = "50000000-0000-4000-8000-000000000001";
const ACTION = "instagram.free_replies_updated";
const sql = (file: string) => readFileSync(`supabase/migrations/${file}`, "utf8");

let pg: PGlite;
const params = { params: Promise.resolve({ slug: ["instagram", "free-replies"] }) };
const url = "http://localhost/api/admin/instagram/free-replies";
const read = async (query = "") => {
  const response = await GET(new NextRequest(url + query), params);
  return { status: response.status, body: await response.json() };
};
const change = async (body: unknown) => {
  const response = await PATCH(new NextRequest(url, { method: "PATCH", body: JSON.stringify(body), headers: { "x-forwarded-for": "10.0.0.1, 10.0.0.2" } }), params);
  return { status: response.status, body: await response.json() };
};
const audits = async () =>
  (await pg.query<Record<string, unknown>>("select actor_id, actor_type, action, target_id, organization_id, ip, metadata from billing_audit_logs order by created_at, id")).rows;
const total = async (org: string) => (await freeRepliesLeft(mocks.db as SupabaseClient, org)).total;

beforeAll(async () => {
  pg = new PGlite();
  // Hosted Supabase gives new functions to every role, so the migration must take that back.
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    create schema auth;
    create table auth.users(id uuid primary key);
    insert into auth.users(id) values ('${ADMIN}');
    create table organizations(id uuid primary key, name text);
    create table profiles(id uuid primary key);
    create table products(id uuid primary key);
    create table orders(id uuid primary key);
    create table admin_staff(user_id uuid, role text);
  `);
  const billing = sql("20260924120000_billing_razorpay.sql");
  const start = billing.indexOf("create table if not exists public.billing_audit_logs");
  await pg.exec(billing.slice(start, billing.indexOf(";", start) + 1));
  await pg.exec(sql("20261227090000_instagram_automation.sql"));
  await pg.exec(sql("20261227096000_instagram_admin.sql"));
  mocks.db = createPgSupabase(pg, []);
}, 60_000);
afterAll(() => pg.close());

beforeEach(async () => {
  await pg.exec(`
    truncate organizations, billing_audit_logs, admin_staff cascade;
    delete from instagram_free_replies;
    insert into instagram_free_replies (organization_id, monthly_replies) values (null, 100);
    insert into organizations (id, name) values ('${ORG}', 'Demo Shop'), ('${OTHER_ORG}', 'Rival');
  `);
  mocks.user = { id: ADMIN, email: "admin@example.com" };
  mocks.platformAdmin = true;
});

describe("who may use it", () => {
  const refused = async (status: number) => {
    expect((await read()).status).toBe(status);
    expect((await change({ organizationId: null, monthlyReplies: 5 })).status).toBe(status);
    expect(await total(ORG)).toBe(100);
    expect(await audits()).toEqual([]);
  };

  it("lets only a platform admin read or change the amount", async () => {
    mocks.platformAdmin = false;
    await refused(403);
    mocks.user = null;
    await refused(401);
  });

  it("refuses the Sales & Marketing team", async () => {
    mocks.platformAdmin = false;
    await pg.query("insert into admin_staff values ($1, 'sales_marketing')", [ADMIN]);
    await refused(403);
  });
});

describe("the amount", () => {
  it("is 100 for everyone until it is changed", async () => {
    expect((await read()).body.data).toEqual({ everyone: 100, workspaces: [] });
  });

  it("stays right when the database returns only part of a long list", async () => {
    await pg.query("insert into instagram_free_replies (organization_id, monthly_replies) values ($1, 5), ($2, 6)", [ORG, OTHER_ORG]);
    await pg.exec("update instagram_free_replies set monthly_replies = 70 where organization_id is null");
    const whole = mocks.db as SupabaseClient;
    // Supabase cuts a list off at its row limit and does not say so.
    mocks.db = {
      rpc: whole.rpc.bind(whole),
      from: (table: string) => {
        const query = whole.from(table);
        return table === "instagram_free_replies" ? Object.assign(query, { max: 1 }) : query;
      },
    };
    try {
      const { body } = await read();
      expect(body.data.everyone).toBe(70);
      expect(body.data.workspaces).toHaveLength(1);
    } finally {
      mocks.db = whole;
    }
  });

  it.each([0, 1, 10_000])("accepts %i", async (amount) => {
    const answer = await change({ organizationId: null, monthlyReplies: amount });
    expect(answer.status).toBe(200);
    expect(answer.body.data.everyone).toBe(amount);
    expect(await total(ORG)).toBe(amount);
  });

  it.each([-1, 10_001, 1.5, "50", true])("refuses %s", async (amount) => {
    expect((await change({ organizationId: null, monthlyReplies: amount })).status).toBe(422);
    expect((await change({ organizationId: ORG, monthlyReplies: amount })).status).toBe(422);
    expect(await total(ORG)).toBe(100);
    expect(await audits()).toEqual([]);
  });

  it("refuses a request that does not say whose amount it is, or no amount for everyone", async () => {
    expect((await change({ monthlyReplies: 5 })).status).toBe(422);
    expect((await change({ organizationId: ORG })).status).toBe(422);
    expect((await change({ organizationId: "demo", monthlyReplies: 5 })).status).toBe(422);
    expect((await change({ organizationId: null, monthlyReplies: null })).status).toBe(422);
    expect(await total(ORG)).toBe(100);
  });

  it("answers 404 for a workspace that does not exist", async () => {
    expect((await change({ organizationId: NOBODY, monthlyReplies: 5 })).status).toBe(404);
    expect((await change({ organizationId: NOBODY, monthlyReplies: null })).status).toBe(404);
    expect(await audits()).toEqual([]);
  });
});

describe("a workspace's own amount", () => {
  it("beats the amount for everyone, also when it is 0", async () => {
    await change({ organizationId: ORG, monthlyReplies: 250 });
    await change({ organizationId: null, monthlyReplies: 40 });
    expect([await total(ORG), await total(OTHER_ORG)]).toEqual([250, 40]);
    const answer = await change({ organizationId: ORG, monthlyReplies: 0 });
    expect([await total(ORG), await total(OTHER_ORG)]).toEqual([0, 40]);
    expect(answer.body.data).toEqual({ everyone: 40, workspaces: [{ organizationId: ORG, name: "Demo Shop", monthlyReplies: 0 }] });
    expect((await read()).body.data).toEqual(answer.body.data);
  });

  it("can go back to the amount for everyone", async () => {
    await change({ organizationId: ORG, monthlyReplies: 0 });
    const answer = await change({ organizationId: ORG, monthlyReplies: null });
    expect(answer.body.data.workspaces).toEqual([]);
    expect(await total(ORG)).toBe(100);
  });
});

describe("the audit log", () => {
  it("records every change with the old and new value", async () => {
    await change({ organizationId: null, monthlyReplies: 40 });
    await change({ organizationId: ORG, monthlyReplies: 0 });
    await change({ organizationId: ORG, monthlyReplies: 7 });
    await change({ organizationId: ORG, monthlyReplies: null });
    const row = (organizationId: string | null, oldValue: number | null, newValue: number | null) => ({
      actor_id: ADMIN, actor_type: "SUPER_ADMIN", action: ACTION, target_id: organizationId, organization_id: organizationId, ip: "10.0.0.1",
      metadata: { old: oldValue, new: newValue },
    });
    expect(await audits()).toEqual([row(null, 100, 40), row(ORG, null, 0), row(ORG, 0, 7), row(ORG, 7, null)]);
  });

  it("records nothing when the amount stays the same", async () => {
    await change({ organizationId: null, monthlyReplies: 100 });
    await change({ organizationId: ORG, monthlyReplies: null });
    expect(await audits()).toEqual([]);
  });

  it("changes nothing when the log cannot be written", async () => {
    mocks.user = { id: NOBODY, email: "ghost@example.com" };
    const answer = await change({ organizationId: ORG, monthlyReplies: 7 });
    expect(answer.status).toBe(500);
    expect(JSON.stringify(answer.body)).not.toContain("billing_audit_logs");
    expect(await total(ORG)).toBe(100);
  });
});

it("only the server may call the database function, and it checks the limits itself", async () => {
  const may = (role: string) => pg.query<{ ok: boolean }>("select has_function_privilege($1, 'instagram_set_free_replies(uuid,int,uuid,text)', 'execute') as ok", [role]).then(({ rows }) => rows[0].ok);
  expect([await may("anon"), await may("authenticated"), await may("service_role")]).toEqual([false, false, true]);
  for (const amount of [-1, 10_001, null]) {
    await expect(pg.query("select instagram_set_free_replies(null, $1, $2, null)", [amount, ADMIN])).rejects.toThrow();
  }
});
