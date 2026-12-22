/**
 * Applies the Sales & Support CRM migration to in-process Postgres (PGlite) on top of minimal stubs,
 * then checks the lifecycle flags on admin_crm_accounts and auto follow-up dedupe. No hosted database is touched.
 *
 * Run: npx vitest run modules/crm/crm-migration.pg.test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { autoFollowupsFor, type CrmAutoSource } from "@/modules/crm/schema";

const migration = (name: string) =>
  readFileSync(path.join(process.cwd(), "supabase/migrations", name), "utf8")
    .split("\n")
    .filter((line) => !/^\s*(revoke|grant)\b/i.test(line))
    .join("\n");

let db: PGlite;
const ids: Record<string, string> = {};

async function one<T>(sql: string, params: unknown[] = []) {
  return (await db.query<T>(sql, params)).rows[0];
}

async function makeOrg(key: string, createdDaysAgo: number, ownerSeenDaysAgo: number | null) {
  const org = await one<{ id: string }>(
    `insert into public.organizations (name, slug, created_at) values ($1, $1, now() - ($2 || ' days')::interval) returning id`,
    [key, String(createdDaysAgo)]
  );
  const user = await one<{ id: string }>("insert into auth.users default values returning id");
  await db.query(
    `insert into public.profiles (id, full_name, email, last_active_at)
     values ($1, $2, $3, case when $4::text is null then null else now() - ($4 || ' days')::interval end)`,
    [user.id, `${key} owner`, `${key}@example.test`, ownerSeenDaysAgo === null ? null : String(ownerSeenDaysAgo)]
  );
  await db.query("insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'OWNER')", [org.id, user.id]);
  ids[key] = org.id;
  return org.id;
}

async function subscribe(
  org: string,
  status: string,
  extra: { paid?: boolean; trialEndsInDays?: number; createdDaysAgo?: number; periodEndedDaysAgo?: number } = {}
) {
  await db.query(
    `insert into public.subscriptions (organization_id, plan_id, status, amount_paise, razorpay_subscription_id, trial_end, current_period_end, created_at)
     values ($1, $2, $3, $4, $5,
       case when $6::text is null then null else now() + ($6 || ' days')::interval end,
       case when $7::text is null then null else now() - ($7 || ' days')::interval end,
       now() - ($8 || ' days')::interval)`,
    [
      org,
      ids.plan,
      status,
      extra.paid ? 99900 : 0,
      extra.paid ? `sub_${org.slice(0, 8)}` : null,
      extra.trialEndsInDays === undefined ? null : String(extra.trialEndsInDays),
      extra.periodEndedDaysAgo === undefined ? null : String(extra.periodEndedDaysAgo),
      String(extra.createdDaysAgo ?? 1),
    ]
  );
}

async function ship(org: string, daysAgo: number, quantity = 1) {
  await db.query(
    `insert into public.usage_events (organization_id, metric, quantity, occurred_at) values ($1, 'shipments', $2, now() - ($3 || ' days')::interval)`,
    [org, quantity, String(daysAgo)]
  );
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create schema if not exists auth;
    create table auth.users (id uuid primary key default gen_random_uuid());
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create table public.organizations (
      id uuid primary key default gen_random_uuid(), name text not null, slug text not null,
      account_status text not null default 'ACTIVE', created_at timestamptz not null default now()
    );
    create table public.profiles (
      id uuid primary key references auth.users(id), full_name text, email text, whatsapp_number text, city text,
      india_post_contractual_customer boolean, last_active_at timestamptz
    );
    create table public.organization_members (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
      user_id uuid not null references auth.users(id), role text not null, created_at timestamptz not null default now()
    );
    create table public.plans (id uuid primary key default gen_random_uuid(), name text not null);
    create table public.subscriptions (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
      plan_id uuid not null references public.plans(id), billing_cycle text not null default 'monthly',
      status text not null, amount_paise bigint not null default 0, trial_end timestamptz, current_period_end timestamptz,
      razorpay_subscription_id text, created_at timestamptz not null default now(),
      current_period_start timestamptz default now() - interval '45 days', renews_at timestamptz,
      expires_at timestamptz, trial_manual_override boolean not null default false,
      updated_at timestamptz not null default now()
    );
    create table public.subscription_history (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null, subscription_id uuid,
      from_status text, to_status text, reason text, actor text, metadata jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now()
    );
    create table public.billing_audit_logs (
      id uuid primary key default gen_random_uuid(), actor_id uuid, actor_type text not null default 'SYSTEM',
      action text not null, target_type text, target_id text, organization_id uuid, ip text,
      metadata jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
    );
    create table public.usage_events (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
      metric text not null, quantity integer not null default 1, occurred_at timestamptz not null default now()
    );
    create table public.payments (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
      status text not null, amount_paise bigint not null default 0
    );
    create table public.shipments (
      id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
      status text not null
    );
    create table public.platform_admins (id uuid primary key default gen_random_uuid(), user_id uuid, email text);
    create function public.is_platform_admin() returns boolean language sql stable as $$ select false $$;
  `);
  // Re-running each migration must be safe (deploy retries).
  await db.exec(migration("20261201120000_merchant_crm.sql"));
  await db.exec(migration("20261201120000_merchant_crm.sql"));
  await db.exec(migration("20261201130000_crm_trial_expired_segment.sql"));
  await db.exec(migration("20261201130000_crm_trial_expired_segment.sql"));
  await db.exec(migration("20261202013000_crm_owner_india_post.sql"));
  await db.exec(migration("20261202013000_crm_owner_india_post.sql"));
  await db.exec(migration("20261201150000_admin_staff_roles.sql"));
  await db.exec(migration("20261201150000_admin_staff_roles.sql"));
  await db.exec(migration("20261202110000_crm_trial_reopens.sql"));
  await db.exec(migration("20261202110000_crm_trial_reopens.sql"));
  await db.exec(migration("20261202120000_crm_period_start.sql"));
  await db.exec(migration("20261202120000_crm_period_start.sql"));
  await db.exec(migration("20261203090000_crm_expired_at.sql"));
  await db.exec(migration("20261203090000_crm_expired_at.sql"));

  ids.plan = (await one<{ id: string }>("insert into public.plans (name) values ('Growth') returning id")).id;

  const fresh = await makeOrg("fresh_trial", 2, 0);
  await subscribe(fresh, "TRIAL", { trialEndsInDays: 2 });

  const idle = await makeOrg("paid_idle", 60, 30);
  await subscribe(idle, "ACTIVE", { paid: true });
  await ship(idle, 20, 4); // older than 14 days: still at risk

  const busy = await makeOrg("paid_busy", 60, 20);
  await subscribe(busy, "ACTIVE", { paid: true });
  await ship(busy, 3, 5);
  await ship(busy, 40, 100); // outside 30-day window

  const failed = await makeOrg("payment_failed", 90, 10);
  await subscribe(failed, "PAYMENT_FAILED", { paid: true });

  const gone = await makeOrg("churned", 120, null);
  await subscribe(gone, "CANCELLED", { paid: true, createdDaysAgo: 100, periodEndedDaysAgo: 20 });

  const expired = await makeOrg("trial_expired", 45, 40);
  await subscribe(expired, "EXPIRED", { trialEndsInDays: -30, createdDaysAgo: 45 });

  // Expired trial that once bought something (captured payment) counts as churned, not trial expired.
  const paidOnce = await makeOrg("paid_once", 80, 50);
  await subscribe(paidOnce, "EXPIRED", { trialEndsInDays: -60, createdDaysAgo: 80 });
  await db.query("insert into public.payments (organization_id, status, amount_paise) values ($1, 'CAPTURED', 49900)", [paidOnce]);

  // Admin-assigned paid plan (no payment row, no Razorpay) that lapsed is still churn.
  const assigned = await makeOrg("assigned_lapsed", 100, 60);
  await db.query(
    "insert into public.subscriptions (organization_id, plan_id, status, amount_paise, created_at) values ($1, $2, 'EXPIRED', 99900, now() - interval '90 days')",
    [assigned, ids.plan]
  );

  const freeActive = await makeOrg("free_trial_active", 30, 1);
  await subscribe(freeActive, "TRIAL", { trialEndsInDays: 10, createdDaysAgo: 30 });

  // Trial ended yesterday but billing never flipped the row from TRIAL (seen on prod: 58 accounts).
  const stale = await makeOrg("stale_trial", 8, 3);
  await subscribe(stale, "TRIAL", { trialEndsInDays: -1, createdDaysAgo: 8 });

  // Signed up today.
  const today = await makeOrg("signed_up_today", 0, 0);
  await subscribe(today, "TRIAL", { trialEndsInDays: 7, createdDaysAgo: 0 });

  // Young trial that already booked a shipment.
  const booked = await makeOrg("booked_trial", 5, 0);
  await subscribe(booked, "TRIAL", { trialEndsInDays: 5, createdDaysAgo: 5 });
  await db.query("insert into public.shipments (organization_id, status) values ($1, 'BOOKED')", [booked]);
  await db.query("insert into public.shipments (organization_id, status) values ($1, 'DRAFT')", [stale]);

  // Profiles written under the old not-null default 'new', before the lifecycle fix.
  await db.query("insert into public.crm_account_profiles (organization_id, pipeline_stage) values ($1, 'new')", [stale]);
  await db.query("insert into public.crm_account_profiles (organization_id, pipeline_stage) values ($1, 'contacted')", [expired]);

  // Expired trial that shipped real parcels: a warm win-back lead.
  const expiredBooked = await makeOrg("expired_booked", 20, 0);
  await subscribe(expiredBooked, "EXPIRED", { trialEndsInDays: -3, createdDaysAgo: 20 });
  await db.query("insert into public.shipments (organization_id, status) values ($1, 'DELIVERED')", [expiredBooked]);

  await db.exec(migration("20261205120000_crm_lifecycle_fix.sql"));
  await db.exec(migration("20261205120000_crm_lifecycle_fix.sql"));
  await db.exec(migration("20261205140000_crm_expired_activated_stage.sql"));
  await db.exec(migration("20261205140000_crm_expired_activated_stage.sql"));
});

afterAll(async () => {
  await db?.close();
});

type Flags = {
  is_new: boolean;
  is_active: boolean;
  is_paid: boolean;
  is_trial_ending: boolean;
  is_at_risk: boolean;
  is_payment_failed: boolean;
  is_churned: boolean;
  is_trial_expired: boolean;
  ever_paid: boolean;
  shipments_14d: number;
  shipments_30d: number;
  owner_email: string | null;
  current_period_start: string | null;
  expired_at: string | null;
  subscription_status: string | null;
  pipeline_stage: string;
  stage_is_manual: boolean;
  is_on_trial: boolean;
  has_booked: boolean;
};

async function flags(key: string) {
  return one<Flags>("select * from public.admin_crm_accounts where organization_id = $1", [ids[key]]);
}

describe("admin_crm_accounts lifecycle flags", () => {
  it("fresh signup on a trial ending in 2 days is new + trial ending, not paid", async () => {
    expect(await flags("fresh_trial")).toMatchObject({
      is_new: true,
      is_active: true,
      is_paid: false,
      is_trial_ending: true,
      is_at_risk: false,
      owner_email: "fresh_trial@example.test",
    });
  });

  it("paid account with no shipments in 14 days is at risk and inactive", async () => {
    expect(await flags("paid_idle")).toMatchObject({
      is_paid: true,
      is_at_risk: true,
      is_active: false,
      shipments_14d: 0,
      shipments_30d: 4,
    });
  });

  it("paid account shipping this week is active, not at risk; old usage is ignored", async () => {
    const row = await flags("paid_busy");
    expect(row).toMatchObject({
      is_paid: true,
      is_active: true,
      is_at_risk: false,
      shipments_14d: 5,
      shipments_30d: 5,
    });
    expect(row.current_period_start).toBeTruthy();
  });

  it("failed payment and churned accounts are flagged", async () => {
    expect(await flags("payment_failed")).toMatchObject({ is_payment_failed: true, is_paid: false });
    const churned = await flags("churned");
    expect(churned).toMatchObject({ is_churned: true, is_trial_expired: false, ever_paid: true, is_paid: false, is_active: false });
    expect(churned.expired_at).toBeTruthy();
    expect(new Date(churned.expired_at!).getTime()).toBeLessThan(Date.now());
  });

  it("expired trial that never paid is trial expired, not churned", async () => {
    const row = await flags("trial_expired");
    expect(row).toMatchObject({ is_trial_expired: true, is_churned: false, ever_paid: false });
    expect(row.expired_at).toBeTruthy();
    expect(new Date(row.expired_at!).getTime()).toBeLessThan(Date.now());
  });

  it("expired subscription with a captured payment is churned", async () => {
    expect(await flags("paid_once")).toMatchObject({ is_churned: true, is_trial_expired: false, ever_paid: true });
  });

  it("lapsed admin-assigned paid plan is churned", async () => {
    expect(await flags("assigned_lapsed")).toMatchObject({ is_churned: true, is_trial_expired: false, ever_paid: true });
  });

  it("live paying account is neither churned nor trial expired", async () => {
    expect(await flags("paid_busy")).toMatchObject({ is_churned: false, is_trial_expired: false, ever_paid: true, expired_at: null });
  });

  it("long trial still running is neither new nor trial ending", async () => {
    expect(await flags("free_trial_active")).toMatchObject({ is_new: false, is_trial_ending: false, is_active: true });
  });
});

describe("lifecycle fix: ended trials are never New", () => {
  it("a TRIAL row past its end date is an expired trial, not new, with an automatic 'lost' stage", async () => {
    const row = await flags("stale_trial");
    expect(row).toMatchObject({
      is_new: false,
      is_on_trial: false,
      is_trial_expired: true,
      is_churned: false,
      subscription_status: "EXPIRED",
      pipeline_stage: "lost",
      stage_is_manual: false,
      has_booked: false,
    });
    expect(new Date(row.expired_at!).getTime()).toBeLessThan(Date.now());
  });

  it("a live trial is new and on trial; a same-day signup has the automatic stage new", async () => {
    expect(await flags("signed_up_today")).toMatchObject({
      is_new: true,
      is_on_trial: true,
      is_trial_expired: false,
      subscription_status: "TRIAL",
      pipeline_stage: "new",
      stage_is_manual: false,
    });
  });

  it("automatic stages follow the lifecycle", async () => {
    expect((await flags("booked_trial")).pipeline_stage).toBe("activated");
    expect((await flags("booked_trial")).has_booked).toBe(true);
    expect((await flags("free_trial_active")).pipeline_stage).toBe("onboarding");
    // Two days in, nothing booked yet: being onboarded.
    expect(await flags("fresh_trial")).toMatchObject({ is_new: true, is_on_trial: true, pipeline_stage: "onboarding" });
    expect((await flags("paid_busy")).pipeline_stage).toBe("paying");
    expect((await flags("paid_idle")).pipeline_stage).toBe("at_risk");
    expect((await flags("payment_failed")).pipeline_stage).toBe("at_risk");
    expect((await flags("churned")).pipeline_stage).toBe("churned");
    // Expired but already shipped: activated (win-back), still flagged as an expired trial.
    expect(await flags("expired_booked")).toMatchObject({ pipeline_stage: "activated", is_trial_expired: true, has_booked: true });
  });

  it("a stage the team set wins; the old default 'new' became automatic", async () => {
    expect(await flags("trial_expired")).toMatchObject({ pipeline_stage: "contacted", stage_is_manual: true });
    const stored = await one<{ pipeline_stage: string | null }>(
      "select pipeline_stage from public.crm_account_profiles where organization_id = $1",
      [ids.stale_trial]
    );
    expect(stored.pipeline_stage).toBeNull();
  });

  it("no account is ever both new and ended", async () => {
    const { count } = await one<{ count: number }>(
      "select count(*)::int as count from public.admin_crm_accounts where is_new and (is_trial_expired or is_churned)"
    );
    expect(count).toBe(0);
  });
});

describe("crm follow-ups", () => {
  it("rejects a follow-up with no account and no signup", async () => {
    await expect(db.query("insert into public.crm_followups (title) values ('orphan')")).rejects.toThrow();
  });

  it("auto rules create each follow-up once across repeated runs", async () => {
    const run = async () => {
      const sources = (
        await db.query<CrmAutoSource>(
          `select organization_id, name, created_at, subscription_id, subscription_status, trial_end::text, current_period_end::text,
                  is_new, is_paid, is_trial_ending, is_at_risk, is_payment_failed, owner_admin_id
           from public.admin_crm_accounts where account_status = 'ACTIVE'`
        )
      ).rows;
      const rows = sources.flatMap((row) => autoFollowupsFor(row, new Date()));
      for (const row of rows) {
        await db.query(
          `insert into public.crm_followups (organization_id, auto_key, reason, team, kind, title, priority, due_at, assigned_to)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (auto_key) do nothing`,
          [row.organization_id, row.auto_key, row.reason, row.team, row.kind, row.title, row.priority, row.due_at, row.assigned_to]
        );
      }
      return rows.length;
    };
    const candidates = await run();
    await run();
    const { count } = await one<{ count: number }>("select count(*)::int as count from public.crm_followups");
    expect(count).toBe(candidates);
    const reasons = (await db.query<{ reason: string }>("select reason from public.crm_followups order by reason")).rows.map((r) => r.reason);
    expect([...new Set(reasons)]).toEqual(["inactive_paid", "new_signup", "payment_failed", "trial_ending"]);
    // The welcome call goes to live new trials only, never to the trial that already ended.
    const welcomed = (
      await db.query<{ organization_id: string }>("select organization_id from public.crm_followups where reason = 'new_signup'")
    ).rows.map((r) => r.organization_id);
    expect(welcomed).not.toContain(ids.stale_trial);
  });

  it("open follow-ups surface on the account row", async () => {
    const row = await one<{ open_followups: number; next_followup_at: string | null }>(
      "select open_followups, next_followup_at from public.admin_crm_accounts where organization_id = $1",
      [ids.fresh_trial]
    );
    expect(row.open_followups).toBe(2);
    expect(row.next_followup_at).not.toBeNull();
  });

  it("account profile defaults and stage constraint", async () => {
    // A profile row (e.g. owner assigned) without a stage keeps the automatic stage.
    await db.query("insert into public.crm_account_profiles (organization_id) values ($1)", [ids.paid_busy]);
    expect((await one<{ pipeline_stage: string }>("select pipeline_stage from public.admin_crm_accounts where organization_id = $1", [ids.paid_busy])).pipeline_stage).toBe("paying");
    await expect(
      db.query("update public.crm_account_profiles set pipeline_stage = 'vip' where organization_id = $1", [ids.paid_busy])
    ).rejects.toThrow();
  });
});

describe("admin_staff", () => {
  it("accepts the sales_marketing role once per user and email, rejects other roles", async () => {
    const user = (await one<{ id: string }>("insert into auth.users default values returning id")).id;
    await db.query("insert into public.admin_staff (user_id, email) values ($1, 'Sales@Example.test')", [user]);
    expect((await one<{ role: string }>("select role from public.admin_staff where user_id = $1", [user])).role).toBe("sales_marketing");
    const other = (await one<{ id: string }>("insert into auth.users default values returning id")).id;
    await expect(db.query("insert into public.admin_staff (user_id, email) values ($1, 'sales@example.test')", [other])).rejects.toThrow();
    await expect(
      db.query("insert into public.admin_staff (user_id, email, role) values ($1, 'x@example.test', 'super')", [other])
    ).rejects.toThrow();
  });
});

describe("crm_reopen_trial", () => {
  async function agent() {
    return (await one<{ id: string }>("insert into auth.users default values returning id")).id;
  }

  it("reopens an expired trial for 7 days and records everything", async () => {
    const actor = await agent();
    const { end } = await one<{ end: string }>("select public.crm_reopen_trial($1, 7, $2, 'sales_marketing')::text as end", [
      ids.trial_expired,
      actor,
    ]);
    const days = (new Date(end).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);

    const sub = await one<{ status: string; trial_manual_override: boolean; same_end: boolean }>(
      `select status, trial_manual_override, (trial_end = $2::timestamptz and current_period_end = $2::timestamptz) as same_end
       from public.subscriptions where organization_id = $1 order by created_at desc limit 1`,
      [ids.trial_expired, end]
    );
    expect(sub).toEqual({ status: "TRIAL", trial_manual_override: true, same_end: true });

    // Usage quotas are keyed on current_period_start: a reopen must start a fresh period, not inherit
    // the orders used in the original trial.
    const period = await one<{ fresh_start: boolean; renews_at_end: boolean }>(
      `select (current_period_start > now() - interval '1 minute') as fresh_start, (renews_at = $2::timestamptz) as renews_at_end
       from public.subscriptions where organization_id = $1 order by created_at desc limit 1`,
      [ids.trial_expired, end]
    );
    expect(period).toEqual({ fresh_start: true, renews_at_end: true });
    expect((await flags("trial_expired")).is_trial_expired).toBe(false);

    const counts = await one<{ reopens: number; history: number; audit: number }>(
      `select
         (select count(*)::int from public.crm_trial_reopens where organization_id = $1 and days = 7 and granted_by = $2) as reopens,
         (select count(*)::int from public.subscription_history where organization_id = $1 and to_status = 'TRIAL' and reason = 'sales_trial_reopen') as history,
         (select count(*)::int from public.billing_audit_logs where organization_id = $1 and action = 'subscription.trial_reopened'
            and actor_type = 'USER' and metadata->>'via' = 'sales' and metadata->>'days' = '7') as audit`,
      [ids.trial_expired, actor]
    );
    expect(counts).toEqual({ reopens: 1, history: 1, audit: 1 });
  });

  it("second call is refused", async () => {
    await expect(db.query("select public.crm_reopen_trial($1, 3, $2, 'sales_marketing')", [ids.trial_expired, await agent()])).rejects.toThrow(
      /ALREADY_REOPENED/
    );
  });

  it("refuses non-expired", async () => {
    const before = await one<{ status: string }>(
      "select status from public.subscriptions where organization_id = $1 order by created_at desc limit 1",
      [ids.paid_busy]
    );
    await expect(db.query("select public.crm_reopen_trial($1, 7, $2, 'super')", [ids.paid_busy, await agent()])).rejects.toThrow(
      /NOT_EXPIRED_TRIAL/
    );
    const after = await one<{ status: string }>(
      "select status from public.subscriptions where organization_id = $1 order by created_at desc limit 1",
      [ids.paid_busy]
    );
    expect(after.status).toBe(before.status);
    expect((await one<{ n: number }>("select count(*)::int as n from public.crm_trial_reopens where organization_id = $1", [ids.paid_busy])).n).toBe(0);
  });

  it("reopens a trial whose end passed but was never flipped from TRIAL", async () => {
    const { end } = await one<{ end: string }>("select public.crm_reopen_trial($1, 3, $2, 'sales_marketing')::text as end", [
      ids.stale_trial,
      await agent(),
    ]);
    expect(new Date(end).getTime()).toBeGreaterThan(Date.now());
    expect(await flags("stale_trial")).toMatchObject({ is_trial_expired: false, is_on_trial: true, subscription_status: "TRIAL" });
  });

  it("refuses a trial that is still running", async () => {
    await expect(db.query("select public.crm_reopen_trial($1, 7, $2, 'super')", [ids.fresh_trial, await agent()])).rejects.toThrow(
      /NOT_EXPIRED_TRIAL/
    );
  });

  it("refuses 5 days", async () => {
    await expect(db.query("select public.crm_reopen_trial($1, 5, $2, 'super')", [ids.churned, await agent()])).rejects.toThrow(/BAD_DAYS/);
  });
});
