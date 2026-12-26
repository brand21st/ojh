/**
 * Dashboard actions pass the signed-in user's client, and webhook_events has no insert policy for
 * users. Runs the shipped policies in an in-process PGlite. Never production.
 */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";

const holder = vi.hoisted(() => {
  process.env.JOB_RUNNER = "database";
  process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST = "*";
  return { service: null as unknown, logError: vi.fn() };
});
vi.mock("@/lib/supabase/admin", () => ({ hasAdminClient: () => true, createAdminClient: () => holder.service }));
vi.mock("@/lib/logger", () => ({ logError: holder.logError, logInfo: vi.fn() }));

import { publishBookingRequested, publishOrderCreated } from "@/modules/webhooks/publish";
import { sendWebhookTest } from "@/modules/webhooks/subscriptions";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const OWNER_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const OPERATOR_A = "aaaaaaaa-0000-4000-8000-0000000000a2";
const OWNER_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const ORDER_A = "aaaaaaaa-1111-4000-8000-000000000001";
const ORDER_B = "bbbbbbbb-1111-4000-8000-000000000001";
const SHIPMENT_A = "aaaaaaaa-2222-4000-8000-000000000001";
const SHIPMENT_B = "bbbbbbbb-2222-4000-8000-000000000001";
const ENDPOINT_A = "aaaaaaaa-3333-4000-8000-000000000001";

let db: PGlite;

/** A Supabase client whose every query runs as this signed-in user, under row-level security. */
function signedIn(userId: string) {
  const asUser = {
    query: (sql: string, params: unknown[], options: object) =>
      db.transaction(async (tx) => {
        await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
        await tx.query("set local role authenticated");
        return tx.query(sql, params, options);
      }),
  };
  return createPgSupabase(asUser as never, []) as never;
}

const events = async () =>
  (
    await db.query<{ organization_id: string; event_type: string; resource_id: string }>(
      "select organization_id, event_type, resource_id from webhook_events order by created_at"
    )
  ).rows;
const jobs = async () =>
  (await db.query("select organization_id, job_type, entity_type from background_jobs")).rows;

/** One `create function` or `create policy` statement, taken from the shipped migration. */
function shipped(file: string, start: string, end: string) {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf8").replace(/\r\n/g, "\n");
  const from = sql.indexOf(start);
  if (from < 0) throw new Error(`${start} not found in ${file}`);
  return sql.slice(from, sql.indexOf(end, from) + end.length);
}

describe("webhook events under row-level security", () => {
  beforeAll(async () => {
    const roles = "20260920190000_role_aware_rls_and_webhook_secrets.sql";
    db = new PGlite();
    await db.exec(`
      create role authenticated nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create type public.member_role as enum ('OWNER','ADMIN','MANAGER','OPERATOR','VIEWER');
      create table organizations(id uuid primary key);
      create table organization_members(organization_id uuid, user_id uuid, role public.member_role);
      create table orders(id uuid primary key, organization_id uuid);
      create table shipments(id uuid primary key, organization_id uuid);
      create table webhook_endpoints(id uuid primary key, organization_id uuid, url text, events text[] default '{}',
        is_active boolean default true, encrypted_secret text, mode text default 'live',
        created_at timestamptz default now(), updated_at timestamptz default now());
      create table webhook_deliveries(id uuid primary key default gen_random_uuid(), organization_id uuid,
        endpoint_id uuid, event text, payload jsonb, status text);
      create table background_jobs(id uuid primary key default gen_random_uuid(), organization_id uuid, job_type text,
        entity_type text, entity_id uuid, status text, created_by uuid, progress jsonb);
    `);
    await db.exec(shipped("20260919090000_init_enums_identity.sql", "create or replace function public.is_org_member", "$$;"));
    await db.exec(shipped(roles, "create or replace function public.has_org_role", "\n$$;"));
    await db.exec(readFileSync("supabase/migrations/20261018200000_merchant_webhook_platform.sql", "utf8"));
    await db.exec(`
      alter table orders enable row level security;
      alter table shipments enable row level security;
      alter table webhook_endpoints enable row level security;
      alter table background_jobs enable row level security;
      create policy orders_member on orders for all using (is_org_member(organization_id));
      create policy shipments_member on shipments for all using (is_org_member(organization_id));
      create policy jobs_member on background_jobs for all using (is_org_member(organization_id));
      ${shipped(roles, "create policy webhook_endpoints_select", ";")}
      grant usage on schema public, auth to authenticated;
      grant all on all tables in schema public to authenticated;
      insert into organizations values ('${ORG_A}'), ('${ORG_B}');
      insert into organization_members values
        ('${ORG_A}', '${OWNER_A}', 'OWNER'), ('${ORG_A}', '${OPERATOR_A}', 'OPERATOR'), ('${ORG_B}', '${OWNER_B}', 'OWNER');
      insert into orders values ('${ORDER_A}', '${ORG_A}'), ('${ORDER_B}', '${ORG_B}');
      insert into shipments values ('${SHIPMENT_A}', '${ORG_A}'), ('${SHIPMENT_B}', '${ORG_B}');
      insert into webhook_endpoints (id, organization_id, url) values ('${ENDPOINT_A}', '${ORG_A}', 'https://hooks.example.com/in');
    `);
    holder.service = createPgSupabase(db, []);
  }, 60_000);
  afterAll(() => db.close());
  beforeEach(async () => {
    holder.logError.mockClear();
    await db.exec("delete from webhook_events; delete from background_jobs;");
  });

  it.each([
    ["owner", OWNER_A],
    ["operator", OPERATOR_A],
  ])("saves the events of an order and a booking made in the dashboard by an %s", async (_role, user) => {
    await publishOrderCreated(signedIn(user), { organizationId: ORG_A, orderId: ORDER_A, orderNumber: "PB-1" });
    await publishBookingRequested(signedIn(user), {
      organizationId: ORG_A,
      shipmentId: SHIPMENT_A,
      orderId: ORDER_A,
      previousStatus: "DRAFT",
    });
    expect(await events()).toEqual([
      { organization_id: ORG_A, event_type: "order.created", resource_id: ORDER_A },
      { organization_id: ORG_A, event_type: "shipment.booking_requested", resource_id: SHIPMENT_A },
    ]);
    expect(await jobs()).toHaveLength(2);
    expect(holder.logError).not.toHaveBeenCalled();
  });

  it("saves the test event sent from the webhook settings page", async () => {
    await sendWebhookTest(signedIn(OWNER_A), ORG_A, ENDPOINT_A);
    expect(await events()).toEqual([{ organization_id: ORG_A, event_type: "webhook.test", resource_id: ENDPOINT_A }]);
  });

  it("still saves events for background work that uses the service client", async () => {
    await publishOrderCreated(holder.service as never, { organizationId: ORG_B, orderId: ORDER_B });
    expect(await events()).toHaveLength(1);
  });

  it("does not let a member of one workspace write an event for another", async () => {
    // Another workspace's own record, and an own record claimed for the other workspace.
    await publishOrderCreated(signedIn(OWNER_A), { organizationId: ORG_B, orderId: ORDER_B });
    await publishOrderCreated(signedIn(OWNER_A), { organizationId: ORG_B, orderId: ORDER_A });
    await publishBookingRequested(signedIn(OWNER_A), { organizationId: ORG_B, shipmentId: SHIPMENT_B, previousStatus: "NEW" });
    // The other workspace's record claimed for the own workspace.
    await publishOrderCreated(signedIn(OWNER_A), { organizationId: ORG_A, orderId: ORDER_B });
    expect(await events()).toEqual([]);
    expect(await jobs()).toEqual([]);
  });

  it("does not let the service client attach one workspace's record to another", async () => {
    await publishOrderCreated(holder.service as never, { organizationId: ORG_A, orderId: ORDER_B });
    expect(await events()).toEqual([]);
  });

  it("keeps direct inserts by signed-in users blocked, even for their own workspace", async () => {
    const { error } = await (signedIn(OWNER_A) as ReturnType<typeof createPgSupabase>).from("webhook_events").insert({
      organization_id: ORG_A,
      event_type: "order.created",
      resource_type: "order",
      dedupe_key: "forged",
      payload: {},
    }) as { error: { code: string } | null };
    expect(error?.code).toBe("42501");
    expect(await events()).toEqual([]);
  });
});
