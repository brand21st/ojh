/**
 * Real PostgreSQL RLS proof for PostBus Sidekick tables.
 * Uses in-process PGlite and loads the real migration file (grants included).
 * Does not connect to production or any hosted Supabase project.
 *
 * JWT claims used: request.jwt.claim.sub (auth.uid), request.jwt.claim.role.
 * Merchant sessions run as SET ROLE authenticated; the API path runs as service_role.
 *
 * Run: npx vitest run modules/sidekick/rls.pg.test.ts
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const ORG_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const USER_A = "11111111-1111-1111-1111-111111111111";
const USER_A2 = "22222222-2222-2222-2222-222222222222";
const USER_B = "33333333-3333-3333-3333-333333333333";
const THREAD_A = "aaaaaaaa-0000-0000-0000-000000000001";
const THREAD_A2 = "aaaaaaaa-0000-0000-0000-000000000002";
const MSG_A = "aaaaaaaa-1111-0000-0000-000000000001";
const ACTION_A = "aaaaaaaa-2222-0000-0000-000000000001";
const ACTION_A2 = "aaaaaaaa-2222-0000-0000-000000000002";

let db: PGlite;

async function asRole(role: "authenticated" | "anon" | "service_role", userId: string | null, sql: string, params: unknown[] = []) {
  await db.query("begin");
  await db.query("select set_config('request.jwt.claim.sub', $1, true)", [userId ?? ""]);
  await db.query("select set_config('request.jwt.claim.role', $1, true)", [role]);
  await db.query(`set local role ${role}`);
  try {
    const result = await db.query<Record<string, unknown>>(sql, params);
    await db.query("commit");
    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

const asUser = (userId: string, sql: string, params: unknown[] = []) => asRole("authenticated", userId, sql, params);
const asService = (sql: string, params: unknown[] = []) => asRole("service_role", null, sql, params);

function ids(rows: Record<string, unknown>[]) {
  return rows.map((row) => String(row.id)).sort();
}

function istYear() {
  return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", year: "numeric" }).format(new Date());
}

describe("Sidekick schema + RLS", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
      do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
      do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
      grant usage on schema public to anon, authenticated, service_role;

      create schema if not exists auth;
      grant usage on schema auth to anon, authenticated, service_role;
      create or replace function auth.uid() returns uuid
      language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create or replace function auth.role() returns text
      language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
      $$;
      create or replace function public.set_updated_at() returns trigger language plpgsql as $$
      begin new.updated_at = now(); return new; end; $$;

      create table public.organizations (id uuid primary key, name text);
      create table public.profiles (id uuid primary key, email text);
      create table public.organization_members (
        organization_id uuid not null references public.organizations(id),
        user_id uuid not null,
        status text not null default 'ACTIVE',
        primary key (organization_id, user_id)
      );
      create or replace function public.is_org_member(org_id uuid) returns boolean
      language sql stable security definer set search_path = public as $$
        select exists (
          select 1 from public.organization_members m
          where m.organization_id = org_id and m.user_id = auth.uid() and m.status = 'ACTIVE'
        );
      $$;

      insert into public.organizations values ('${ORG_A}', 'A'), ('${ORG_B}', 'B');
      insert into public.profiles (id) values ('${USER_A}'), ('${USER_A2}'), ('${USER_B}');
      insert into public.organization_members (organization_id, user_id) values
        ('${ORG_A}', '${USER_A}'), ('${ORG_A}', '${USER_A2}'), ('${ORG_B}', '${USER_B}');
    `);
    await db.exec(readFileSync("supabase/migrations/20261202100000_sidekick.sql", "utf8"));
    await db.exec(`
      insert into public.sidekick_threads (id, organization_id, created_by, title) values
        ('${THREAD_A}', '${ORG_A}', '${USER_A}', 'A thread'),
        ('${THREAD_A2}', '${ORG_A}', '${USER_A2}', 'A2 thread');
      insert into public.sidekick_messages (id, organization_id, thread_id, role, content) values
        ('${MSG_A}', '${ORG_A}', '${THREAD_A}', 'user', '{"text":"hi"}');
      insert into public.sidekick_pending_actions (id, organization_id, thread_id, user_id, kind, payload, preview, expires_at) values
        ('${ACTION_A}', '${ORG_A}', '${THREAD_A}', '${USER_A}', 'retry_bookings', '{}', '{}', now() + interval '10 minutes'),
        ('${ACTION_A2}', '${ORG_A}', '${THREAD_A2}', '${USER_A2}', 'retry_bookings', '{}', '{}', now() + interval '10 minutes');
    `);
  });

  afterAll(async () => {
    await db?.close();
  });

  it("user sees own thread", async () => {
    const threads = await asUser(USER_A, "select id from public.sidekick_threads");
    expect(ids(threads.rows)).toEqual([THREAD_A]);
    const messages = await asUser(USER_A, "select id from public.sidekick_messages");
    expect(ids(messages.rows)).toEqual([MSG_A]);
    const actions = await asUser(USER_A, "select id from public.sidekick_pending_actions");
    expect(ids(actions.rows)).toEqual([ACTION_A]);
  });

  it("same-org other user cannot see thread or messages", async () => {
    const threads = await asUser(USER_A2, "select id from public.sidekick_threads");
    expect(ids(threads.rows)).toEqual([THREAD_A2]);
    const messages = await asUser(USER_A2, "select id from public.sidekick_messages where thread_id = $1", [THREAD_A]);
    expect(messages.rows).toEqual([]);
    await expect(
      asUser(
        USER_A2,
        "insert into public.sidekick_messages (organization_id, thread_id, role, content) values ($1, $2, 'user', '{}')",
        [ORG_A, THREAD_A]
      )
    ).rejects.toThrow();
    await expect(
      asUser(
        USER_A2,
        "insert into public.sidekick_threads (organization_id, created_by, title) values ($1, $2, 'spoof')",
        [ORG_A, USER_A]
      )
    ).rejects.toThrow();
  });

  it("other org cannot see", async () => {
    expect((await asUser(USER_B, "select id from public.sidekick_threads")).rows).toEqual([]);
    expect((await asUser(USER_B, "select id from public.sidekick_messages")).rows).toEqual([]);
    expect((await asUser(USER_B, "select id from public.sidekick_pending_actions")).rows).toEqual([]);
    await expect(
      asUser(
        USER_B,
        "insert into public.sidekick_threads (organization_id, created_by, title) values ($1, $2, 'cross')",
        [ORG_A, USER_B]
      )
    ).rejects.toThrow();
  });

  it("cannot update another user's pending action", async () => {
    await expect(
      asUser(USER_A2, "update public.sidekick_pending_actions set status = 'cancelled' where id = $1", [ACTION_A])
    ).rejects.toThrow(/permission denied/);
    const unchanged = await asService("select status from public.sidekick_pending_actions where id = $1", [ACTION_A]);
    expect(unchanged.rows[0].status).toBe("pending");
  });

  it("authenticated cannot insert a message", async () => {
    await expect(
      asUser(
        USER_A,
        "insert into public.sidekick_messages (organization_id, thread_id, role, content) values ($1, $2, 'user', '{}')",
        [ORG_A, THREAD_A]
      )
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(
        USER_A,
        "insert into public.sidekick_threads (organization_id, created_by, title) values ($1, $2, 'new')",
        [ORG_A, USER_A]
      )
    ).rejects.toThrow(/permission denied/);
  });

  it("authenticated cannot update own pending action status", async () => {
    await expect(
      asUser(USER_A, "update public.sidekick_pending_actions set status = 'done' where id = $1", [ACTION_A])
    ).rejects.toThrow(/permission denied/);
    const unchanged = await asService("select status from public.sidekick_pending_actions where id = $1", [ACTION_A]);
    expect(unchanged.rows[0].status).toBe("pending");
  });

  it("authenticated cannot set last_admin_reply_at", async () => {
    await expect(
      asUser(USER_A, "update public.sidekick_threads set last_admin_reply_at = now() where id = $1", [THREAD_A])
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(USER_A, "delete from public.sidekick_messages where id = $1", [MSG_A])
    ).rejects.toThrow(/permission denied/);
    const thread = await asService("select last_admin_reply_at from public.sidekick_threads where id = $1", [THREAD_A]);
    expect(thread.rows[0].last_admin_reply_at).toBeNull();
  });

  it("service_role can insert thread, message, pending action", async () => {
    const thread = await asService(
      "insert into public.sidekick_threads (organization_id, created_by, title) values ($1, $2, 'svc') returning id",
      [ORG_A, USER_A]
    );
    const threadId = String(thread.rows[0].id);
    const msg = await asService(
      "insert into public.sidekick_messages (organization_id, thread_id, role, content) values ($1, $2, 'assistant', '{}') returning id",
      [ORG_A, threadId]
    );
    const action = await asService(
      `insert into public.sidekick_pending_actions (organization_id, thread_id, user_id, kind, payload, preview, expires_at)
       values ($1, $2, $3, 'book_ready_orders', '{}', '{}', now() + interval '10 minutes') returning id`,
      [ORG_A, threadId, USER_A]
    );
    const claimed = await asService(
      "update public.sidekick_pending_actions set status = 'running' where id = $1 and status = 'pending' returning id",
      [action.rows[0].id]
    );
    expect(claimed.rows).toHaveLength(1);
    // Owner now sees the service-written rows.
    expect(ids((await asUser(USER_A, "select id from public.sidekick_messages where thread_id = $1", [threadId])).rows)).toEqual([
      String(msg.rows[0].id),
    ]);
    // Composite FK keeps child rows in the thread's org.
    await expect(
      asService(
        "insert into public.sidekick_messages (organization_id, thread_id, role, content) values ($1, $2, 'user', '{}')",
        [ORG_B, threadId]
      )
    ).rejects.toThrow();
  });

  it("ticket numbers are sequential PBS-2026-0001, PBS-2026-0002", async () => {
    const year = istYear();
    const first = await asService("select public.next_sidekick_ticket_number() as n");
    const second = await asService("select public.next_sidekick_ticket_number() as n");
    expect(first.rows[0].n).toBe(`PBS-${year}-0001`);
    expect(second.rows[0].n).toBe(`PBS-${year}-0002`);

    await asService(
      `insert into public.sidekick_tickets (organization_id, thread_id, public_number, summary, page_context, created_by)
       values ($1, $2, $3, 'help', '{}', $4)`,
      [ORG_A, THREAD_A, first.rows[0].n, USER_A]
    );
    const owner = await asUser(USER_A, "select public_number from public.sidekick_tickets");
    expect(owner.rows.map((row) => row.public_number)).toEqual([`PBS-${year}-0001`]);
    expect((await asUser(USER_A2, "select id from public.sidekick_tickets")).rows).toEqual([]);
    expect((await asUser(USER_B, "select id from public.sidekick_tickets")).rows).toEqual([]);

    // Merchants cannot mint numbers or insert tickets directly.
    await expect(asUser(USER_A, "select public.next_sidekick_ticket_number()")).rejects.toThrow();
    await expect(
      asUser(
        USER_A,
        `insert into public.sidekick_tickets (organization_id, thread_id, public_number, summary, page_context, created_by)
         values ($1, $2, 'PBS-FAKE', 'x', '{}', $3)`,
        [ORG_A, THREAD_A2, USER_A]
      )
    ).rejects.toThrow();
    await expect(asUser(USER_A, "select * from public.sidekick_ticket_counters")).rejects.toThrow();
  });

  it("anon has no access", async () => {
    for (const table of [
      "sidekick_threads",
      "sidekick_messages",
      "sidekick_pending_actions",
      "sidekick_tickets",
      "sidekick_ticket_counters",
    ]) {
      await expect(asRole("anon", null, `select 1 from public.${table}`)).rejects.toThrow(/permission denied/);
    }
    await expect(asRole("anon", null, "select public.next_sidekick_ticket_number()")).rejects.toThrow(/permission denied/);
  });
});
