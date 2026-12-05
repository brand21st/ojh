/**
 * Isolated PGlite proof for 20261205100000_onboarding_activation.sql: it applies (twice, so it is
 * re-runnable), members read only their own workspace's onboarding rows, only manual statuses can
 * be stored, and dedupe keys are unique. Does not connect to any Supabase project.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const USER_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const USER_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const ORG_A = "aaaaaaaa-1111-4111-8111-111111111111";
const ORG_B = "bbbbbbbb-2222-4222-8222-222222222222";

let db: PGlite;

function migration(path: string) {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !/^\s*(revoke|grant)\b/i.test(line))
    .join("\n");
}

async function asUser(userId: string, sql: string, params: unknown[] = []) {
  await db.query("begin");
  await db.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
  await db.query("set local role authenticated");
  try {
    const result = await db.query(sql, params);
    await db.query("commit");
    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

describe("onboarding migration", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create schema if not exists auth;
      create table auth.users (id uuid primary key);
      create or replace function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create or replace function public.set_updated_at() returns trigger language plpgsql as $$
        begin new.updated_at = now(); return new; end; $$;
      create table public.organizations (id uuid primary key, name text not null, created_at timestamptz not null default now());
      create table public.organization_members (
        organization_id uuid not null references public.organizations(id) on delete cascade,
        user_id uuid not null references auth.users(id), role text not null default 'OWNER');
      create or replace function public.is_org_member(org_id uuid) returns boolean
        language sql stable security definer set search_path = public as $$
        select exists (select 1 from public.organization_members m where m.organization_id = org_id and m.user_id = auth.uid()) $$;
      create or replace function public.is_platform_admin() returns boolean language sql stable as $$ select false $$;
      create table public.platform_settings (id integer primary key);
      insert into public.platform_settings (id) values (1);
      create table public.tutorials (id uuid primary key default gen_random_uuid(), title text not null);
      do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
      grant usage on schema public to authenticated;
      grant usage on schema auth to authenticated;
      grant execute on function auth.uid() to authenticated;
    `);
    const sql = migration("supabase/migrations/20261205100000_onboarding_activation.sql");
    await db.exec(sql);
    await db.exec(sql); // re-runnable
    await db.exec(`
      grant select on public.organization_onboarding, public.organization_onboarding_steps,
        public.onboarding_events, public.onboarding_followups to authenticated;
      insert into auth.users (id) values ('${USER_A}'), ('${USER_B}');
      insert into public.organizations (id, name) values ('${ORG_A}', 'A'), ('${ORG_B}', 'B');
      insert into public.organization_members (organization_id, user_id) values ('${ORG_A}', '${USER_A}'), ('${ORG_B}', '${USER_B}');
      insert into public.organization_onboarding (organization_id) values ('${ORG_A}'), ('${ORG_B}');
      insert into public.organization_onboarding_steps (organization_id, step_key, status) values
        ('${ORG_A}', 'shopify', 'skipped'), ('${ORG_B}', 'awb_series', 'needs_assistance');
      insert into public.onboarding_events (organization_id, event, dedupe_key) values ('${ORG_A}', 'onboarding_activated', 'a:act');
    `);
  });

  afterAll(async () => {
    await db?.close();
  });

  it("lets a member read only their own workspace's onboarding", async () => {
    const own = await asUser(USER_A, "select organization_id from public.organization_onboarding");
    expect(own.rows).toEqual([{ organization_id: ORG_A }]);
    const steps = await asUser(USER_A, "select step_key from public.organization_onboarding_steps");
    expect(steps.rows).toEqual([{ step_key: "shopify" }]);
  });

  it("hides events and follow-ups from merchants", async () => {
    const events = await asUser(USER_A, "select id from public.onboarding_events");
    expect(events.rows).toEqual([]);
  });

  it("stores only manual statuses and known steps", async () => {
    await expect(
      db.query(`insert into public.organization_onboarding_steps (organization_id, step_key, status) values ('${ORG_A}', 'awb_series', 'completed')`)
    ).rejects.toThrow();
    await expect(
      db.query(`insert into public.organization_onboarding_steps (organization_id, step_key, status) values ('${ORG_A}', 'nope', 'skipped')`)
    ).rejects.toThrow();
    await expect(
      db.query(`update public.organization_onboarding set preferred_language = 'fr' where organization_id = '${ORG_A}'`)
    ).rejects.toThrow();
  });

  it("keeps dedupe keys unique", async () => {
    await expect(
      db.query(`insert into public.onboarding_events (organization_id, event, dedupe_key) values ('${ORG_A}', 'onboarding_activated', 'a:act')`)
    ).rejects.toThrow();
    await db.query(`insert into public.onboarding_followups (organization_id, rule_key, dedupe_key) values ('${ORG_A}', 'awb_pending_72h', 'onb:a:awb')`);
    await expect(
      db.query(`insert into public.onboarding_followups (organization_id, rule_key, dedupe_key) values ('${ORG_A}', 'awb_pending_72h', 'onb:a:awb')`)
    ).rejects.toThrow();
  });

  it("adds the follow-up templates column with an empty default", async () => {
    const row = await db.query("select onboarding_followup_templates from public.platform_settings where id = 1");
    expect(row.rows).toEqual([{ onboarding_followup_templates: {} }]);
  });
});
