import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";

/** Real tables, credit and wallet functions, and plan check. Every test has its own workspace. */
const mocks = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.db, hasAdminClient: () => true }));

import { loadConnection } from "@/modules/instagram/connection";
import { currentPause } from "@/modules/instagram/dashboard";
import { clearEndedPauses, freeRepliesLeft, reserveReply, settleReply } from "@/modules/instagram/usage";

const NOW = new Date("2027-01-10T06:00:00Z");
const DAY = 86_400_000;
const MIGRATIONS = "supabase/migrations/";
const PRICE = `${MIGRATIONS}20261227091000_instagram_wallet_price.sql`;
const sql = (file: string) => readFileSync(file, "utf8");

let pg: PGlite;
let org: string;
let chatId: string;
/** Makes a database function fail: before it runs, or after it has run and only its answer is lost. */
let broken: Record<string, "before" | "after">;
/** Makes every read of the subscriptions table fail, or only the first. */
let planReads: "ok" | "fail" | "fail once";
let logs: string[];

const db = () => mocks.db as SupabaseClient;
const rows = async <T = Record<string, unknown>>(query: string, params: unknown[] = []) => (await pg.query<T>(query, params)).rows;
const reserve = (key: string, chat = chatId, organizationId = org) => reserveReply(db(), { organizationId, chatId: chat, key });
const settle = (key: string, sent: boolean, organizationId = org) => settleReply(db(), { organizationId, key, sent });

const usage = async (key: string) =>
  (await rows<{ kind: string; state: string }>("select kind, state from instagram_reply_usage where organization_id = $1 and key = $2", [org, key]))[0];
const credits = async () =>
  (await rows<{ balance: number; used: number }>("select ai_credits_balance as balance, ai_credits_used as used from organizations where id = $1", [org]))[0];
const setCredits = (count: number) => pg.query("update organizations set ai_credits_balance = $2 where id = $1", [org, count]);
const ledger = async () =>
  (await rows<{ status: string }>("select status from ai_credit_ledger where organization_id = $1 and reason_code = 'AI_INSTAGRAM_REPLY' order by created_at", [org])).map((row) => row.status);
const pause = async () => (await rows<{ pause_reason: string | null }>("select pause_reason from instagram_connections where organization_id = $1", [org]))[0].pause_reason;
const notices = async () => (await rows<{ title: string }>("select title from notifications where organization_id = $1 order by created_at", [org])).map((row) => row.title);
const wallet = async () =>
  (await rows<{ balance: number; held: number }>("select balance_micros::float8 as balance, reserved_micros::float8 as held from wallets where organization_id = $1", [org]))[0];

/** Replies that were already sent, spread over other chats so no chat limit is met. */
const alreadySent = (count: number, kind = "free") =>
  pg.query(
    `insert into instagram_reply_usage (key, organization_id, month, day, kind, state, created_at)
     select gen_random_uuid()::text, $1, '2027-01', '2027-01-10', $3, 'sent', $4 from generate_series(1, $2::int)`,
    [org, count, kind, NOW.toISOString()]
  );
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const useWallet = async (creditsMoved: number, first?: () => Promise<void>) => {
  // A reserved credit blocks the move.
  await first?.();
  vi.stubEnv("WALLET_ENABLED", "true");
  await setCredits(creditsMoved);
  await rows("select wallet_migrate_ai_credits($1)", [org]);
};

async function addWorkspace() {
  const id = randomUUID();
  await pg.query("insert into organizations (id, name, ai_credits_balance) values ($1, 'Demo Shop', 5)", [id]);
  await pg.query("insert into subscriptions (organization_id, status, current_period_end) values ($1, 'ACTIVE', '2027-06-01')", [id]);
  const [conn] = await rows<{ id: string }>("insert into instagram_connections (organization_id, ig_user_id) values ($1, $2) returning id", [id, id]);
  const [chat] = await rows<{ id: string }>(
    "insert into instagram_chats (organization_id, connection_id, customer_igsid) values ($1, $2, 'customer') returning id",
    [id, conn.id]
  );
  return { id, connectionId: conn.id, chatId: chat.id };
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
    create function public.is_org_member(uuid) returns boolean language sql as $$ select false $$;
    create function public.is_platform_admin() returns boolean language sql as $$ select false $$;
    create table public.organizations(id uuid primary key, name text, updated_at timestamptz default now());
    create table public.profiles(id uuid primary key);
    create table public.products(id uuid primary key);
    create table public.orders(id uuid primary key);
    create table public.platform_admins(user_id uuid, email text);
    create table public.platform_settings(id integer primary key default 1, updated_at timestamptz default now());
    insert into platform_settings(id) values (1);
    create table public.payments(
      id uuid primary key default gen_random_uuid(), organization_id uuid, subscription_id uuid, amount_paise bigint, currency text, status text,
      razorpay_payment_id text, razorpay_order_id text, billing_cycle text, method text, failure_reason text, paid_at timestamptz,
      refunded_at timestamptz, created_at timestamptz default now(), payment_purpose text not null default 'subscription');
    create table public.subscriptions(
      id uuid primary key default gen_random_uuid(), organization_id uuid not null, status text not null, current_period_end timestamptz,
      expires_at timestamptz, trial_end timestamptz, trial_cohort text, cancel_at_period_end boolean not null default false,
      razorpay_subscription_id text, shopify_subscription_id text, created_at timestamptz not null default now());
    create table public.notifications(
      id uuid primary key default gen_random_uuid(), organization_id uuid not null, type text not null, title text not null, body text,
      entity_type text, entity_id uuid, created_at timestamptz not null default clock_timestamp());
  `);
  await pg.exec(sql(`${MIGRATIONS}20261008120000_ai_credits.sql`));
  await pg.exec(sql(`${MIGRATIONS}20261008180000_ai_credit_wallet.sql`));
  // The rest of this file is about images and needs many more tables.
  const studio = sql(`${MIGRATIONS}20261011140000_ai_image_studio.sql`);
  await pg.exec(`
    alter table ai_credit_ledger drop constraint ai_credit_ledger_status_chk;
    alter table ai_credit_ledger add constraint ai_credit_ledger_status_chk check (status in ('POSTED','REVERSED','RESERVED','RELEASED'));
  `);
  await pg.exec(studio.slice(studio.indexOf("create or replace function public.reserve_ai_credits(")));
  // Without the wallet tables the price is skipped, not an error.
  await pg.exec(sql(PRICE));
  await pg.exec(sql(`${MIGRATIONS}20261121120000_tenant_wallet.sql`));
  await pg.exec(sql(`${MIGRATIONS}20261121180000_wallet_ai_usage.sql`));
  await pg.exec(sql(`${MIGRATIONS}20261227090000_instagram_automation.sql`));
  await pg.exec(sql(`${MIGRATIONS}20261227094000_instagram_sweep.sql`));
  await pg.exec(sql(`${MIGRATIONS}20261227100000_instagram_campaigns.sql`));
  await pg.exec(sql(PRICE));
  await pg.exec(sql(PRICE));

  const real = createPgSupabase(pg, []);
  mocks.db = {
    from(table: string) {
      const query = real.from(table);
      if (table === "subscriptions") {
        // The test client does not know joins. The plan's own row does not matter here.
        const select = query.select.bind(query);
        const fails = planReads !== "ok";
        if (planReads === "fail once") planReads = "ok";
        query.select = () => (fails ? select("no_such_column") : select("*"));
      }
      return query;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      if (broken[name] === "before") return { data: null, error: { message: "connection lost" } };
      const result = await real.rpc(name, args);
      return broken[name] === "after" ? { data: null, error: { message: "connection lost" } } : result;
    },
  };
}, 60_000);
afterAll(() => pg.close());
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  broken = {};
  planReads = "ok";
  logs = [];
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void logs.push(JSON.stringify(args)));
  // A key is unique across workspaces.
  await pg.exec("delete from instagram_reply_usage");
  const workspace = await addWorkspace();
  org = workspace.id;
  chatId = workspace.chatId;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("free replies and credits", () => {
  it("uses free replies before credits", async () => {
    await alreadySent(99);
    expect(await freeRepliesLeft(db(), org)).toEqual({ left: 1, total: 100 });
    expect(await reserve("a")).toEqual({ ok: true, kind: "free" });
    await settle("a", true);
    expect(await usage("a")).toEqual({ kind: "free", state: "sent" });
    expect(await credits()).toEqual({ balance: 5, used: 0 });
    expect(await freeRepliesLeft(db(), org)).toEqual({ left: 0, total: 100 });
    expect(await reserve("b")).toEqual({ ok: true, kind: "credit" });
  });

  it("charges exactly 1 credit after the free ones", async () => {
    await alreadySent(100);
    await reserve("a");
    expect(await ledger()).toEqual(["RESERVED"]);
    await settle("a", true);
    expect(await ledger()).toEqual(["POSTED"]);
    expect(await credits()).toEqual({ balance: 4, used: 1 });
    expect(await usage("a")).toEqual({ kind: "credit", state: "sent" });
  });

  it("gives back the reply when the send failed or its result is unknown", async () => {
    await reserve("free");
    expect((await freeRepliesLeft(db(), org)).left).toBe(99);
    await settle("free", false);
    expect((await freeRepliesLeft(db(), org)).left).toBe(100);
    await alreadySent(100);
    await reserve("paid");
    expect((await credits()).balance).toBe(4);
    await settle("paid", false);
    expect(await credits()).toEqual({ balance: 5, used: 0 });
    expect(await ledger()).toEqual(["RELEASED"]);
    expect((await usage("paid")).state).toBe("released");
  });

  it("does not charge twice for one key", async () => {
    await alreadySent(100);
    const answers = await Promise.all([reserve("a"), reserve("a")]);
    expect(answers).toContainEqual({ ok: true, kind: "credit" });
    expect(answers).toContainEqual({ ok: false, reason: "duplicate" });
    await Promise.all([settle("a", true), settle("a", true)]);
    await settle("a", true);
    expect(await reserve("a")).toEqual({ ok: false, reason: "duplicate" });
    expect(await credits()).toEqual({ balance: 4, used: 1 });
  });

  it("charges a second try with the same key, after the first was given back", async () => {
    await alreadySent(100);
    await reserve("a");
    await settle("a", false);
    later(2000);
    expect(await reserve("a")).toEqual({ ok: true, kind: "credit" });
    await settle("a", true);
    expect(await ledger()).toEqual(["RELEASED", "POSTED"]);
    expect(await credits()).toEqual({ balance: 4, used: 1 });
  });

  it("never gives back a reply that was sent, and never charges one that was given back", async () => {
    await alreadySent(100);
    await reserve("sent");
    await settle("sent", true);
    await settle("sent", false);
    expect((await usage("sent")).state).toBe("sent");
    await reserve("back");
    await settle("back", false);
    await settle("back", true);
    expect((await usage("back")).state).toBe("released");
    expect(await credits()).toEqual({ balance: 4, used: 1 });
  });

  it("uses a workspace's own free amount and starts again each month, India time", async () => {
    await pg.query("insert into instagram_free_replies values ($1, 2)", [org]);
    await alreadySent(2);
    expect(await freeRepliesLeft(db(), org)).toEqual({ left: 0, total: 2 });
    vi.setSystemTime(new Date("2027-01-31T18:29:00Z"));
    expect((await freeRepliesLeft(db(), org)).left).toBe(0);
    vi.setSystemTime(new Date("2027-01-31T18:31:00Z"));
    expect((await freeRepliesLeft(db(), org)).left).toBe(2);
    expect(await reserve("a")).toEqual({ ok: true, kind: "free" });
  });

  it("does not touch another workspace's reply", async () => {
    const other = await addWorkspace();
    await alreadySent(100);
    await reserve("a");
    await settle("a", true, other.id);
    expect((await usage("a")).state).toBe("reserved");
    await expect(reserve("b", chatId, other.id)).rejects.toThrow("reserve a reply");
    expect(await freeRepliesLeft(db(), other.id)).toEqual({ left: 100, total: 100 });
  });
});

describe("a process that stops half way", () => {
  beforeEach(() => alreadySent(100));

  it("logs a sent reply whose credit was already given back, and does not charge it", async () => {
    await reserve("a");
    await settle("a", false);
    await pg.query("update instagram_reply_usage set state = 'reserved' where key = 'a'");
    await settle("a", true);
    expect((await usage("a")).state).toBe("sent");
    expect(await credits()).toEqual({ balance: 5, used: 0 });
    await reserve("b");
    await settle("b", false);
    await settle("b", true);
    expect((await usage("b")).state).toBe("released");
    expect(logs.filter((line) => line.includes("instagram.reply_not_charged"))).toHaveLength(2);
  });

  it("frees the reply when the credit cannot be reserved", async () => {
    for (const when of ["before", "after"] as const) {
      broken = { reserve_ai_credits: when };
      await expect(reserve("a")).rejects.toThrow();
      expect((await usage("a")).state).toBe("released");
      expect((await credits()).balance).toBe(5);
      later(1000);
    }
    broken = {};
    expect(await reserve("a")).toEqual({ ok: true, kind: "credit" });
    expect(await pause()).toBeNull();
  });

  it("is cleaned up by settling with sent: false, whatever step it reached", async () => {
    // After the usage row, before the credit.
    await pg.query(
      "insert into instagram_reply_usage (key, organization_id, chat_id, month, day, kind, created_at) values ('no-credit', $1, $2, '2027-01', '2027-01-10', 'credit', $3)",
      [org, chatId, NOW.toISOString()]
    );
    await settle("no-credit", false);
    expect((await usage("no-credit")).state).toBe("released");

    // After the credit was given back, before the usage row.
    await reserve("given-back");
    await settle("given-back", false);
    await pg.query("update instagram_reply_usage set state = 'reserved' where key = 'given-back'");
    await settle("given-back", false);
    expect((await usage("given-back")).state).toBe("released");
    expect((await credits()).balance).toBe(5);

    // After the credit was charged, before the usage row.
    await reserve("charged");
    await settle("charged", true);
    await pg.query("update instagram_reply_usage set state = 'reserved' where key = 'charged'");
    await settle("charged", false);
    expect((await usage("charged")).state).toBe("sent");
    expect(await credits()).toEqual({ balance: 4, used: 1 });
  });

  it("keeps the reply open when the credit could not be settled, so it can be settled again", async () => {
    await reserve("a");
    broken = { finalize_ai_credit_reservation: "before", release_ai_credit_reservation: "before" };
    await expect(settle("a", true)).rejects.toThrow("settle a credit");
    await expect(settle("a", false)).rejects.toThrow("settle a credit");
    expect((await usage("a")).state).toBe("reserved");
    broken = {};
    await settle("a", true);
    expect(await credits()).toEqual({ balance: 4, used: 1 });
  });

  it("keeps the reservation when only the owner's notice fails", async () => {
    await pg.exec("alter table notifications rename to notifications_away");
    try {
      expect(await reserve("a")).toEqual({ ok: true, kind: "credit" });
    } finally {
      await pg.exec("alter table notifications_away rename to notifications");
    }
    expect(logs.join()).toContain("instagram.reply_notice_failed");
  });
});

describe("pauses and notices", () => {
  it("tells the owner once a month when credits take over", async () => {
    await alreadySent(100);
    await Promise.all([reserve("a"), reserve("b")]);
    await reserve("c");
    expect(await notices()).toEqual(["Free Instagram replies are used up"]);
    expect(await pause()).toBeNull();
  });

  it("sets pause_reason and tells the owner once when both run out", async () => {
    await alreadySent(100);
    await setCredits(0);
    expect(await Promise.all([reserve("a"), reserve("b")])).toEqual([{ ok: false, reason: "credits" }, { ok: false, reason: "credits" }]);
    expect(await reserve("c")).toEqual({ ok: false, reason: "credits" });
    expect(await pause()).toBe("credits");
    expect(await notices()).toEqual(["Instagram replies are paused"]);
    expect((await usage("a")).state).toBe("released");
  });

  it("clears a credits pause after a top-up, and a daily pause the next day", async () => {
    await alreadySent(100);
    await setCredits(0);
    await reserve("a");
    await setCredits(500);
    later(1000);
    expect(await reserve("a")).toEqual({ ok: true, kind: "credit" });
    expect(await pause()).toBeNull();
    // The first notice already said the free replies are finished.
    expect(await notices()).toHaveLength(1);

    await alreadySent(900, "credit");
    expect(await reserve("b")).toEqual({ ok: false, reason: "daily_cap" });
    expect(await reserve("c")).toEqual({ ok: false, reason: "daily_cap" });
    expect(await pause()).toBe("daily_cap");
    expect(await notices()).toHaveLength(2);
    later(DAY);
    expect(await reserve("b")).toEqual({ ok: true, kind: "credit" });
    expect(await pause()).toBeNull();
  });

  it("refuses a 31st reply in one chat without pausing the workspace", async () => {
    await alreadySent(30);
    await pg.query("update instagram_reply_usage set chat_id = $2 where organization_id = $1", [org, chatId]);
    expect(await reserve("a")).toEqual({ ok: false, reason: "chat_cap" });
    expect(await pause()).toBeNull();
    expect(await notices()).toEqual([]);
    // Yesterday's pause is over, also when the first message of the day is in a full chat.
    await pg.query("update instagram_connections set pause_reason = 'daily_cap' where organization_id = $1", [org]);
    await reserve("a");
    expect(await pause()).toBeNull();
    // This chat says nothing about credits.
    await pg.query("update instagram_connections set pause_reason = 'credits' where organization_id = $1", [org]);
    await reserve("a");
    expect(await pause()).toBe("credits");
  });

  it("refuses when the plan or trial has ended", async () => {
    await pg.query("update subscriptions set status = 'TRIAL', current_period_end = '2027-01-09' where organization_id = $1", [org]);
    expect(await reserve("a")).toEqual({ ok: false, reason: "plan" });
    expect(await reserve("a")).toEqual({ ok: false, reason: "plan" });
    expect(await usage("a")).toBeUndefined();
    expect(await pause()).toBe("plan");
    expect(await notices()).toHaveLength(1);
    await pg.query("update subscriptions set status = 'ACTIVE', current_period_end = '2027-06-01' where organization_id = $1", [org]);
    expect(await reserve("a")).toEqual({ ok: true, kind: "free" });
    expect(await pause()).toBeNull();
  });

  it("refuses a workspace that has no plan at all", async () => {
    await pg.query("delete from subscriptions where organization_id = $1", [org]);
    expect(await reserve("a")).toEqual({ ok: false, reason: "plan" });
    expect(await pause()).toBe("plan");
  });

  it("fails when the plan cannot be read, and never takes that for an ended plan", async () => {
    // The newest row is an unpaid checkout, so reading only that one would look like an ended plan.
    await pg.query("insert into subscriptions (organization_id, status, current_period_end, created_at) values ($1, 'EXPIRED', '2027-01-01', now() + interval '1 day')", [org]);
    for (const reads of ["fail", "fail once"] as const) {
      planReads = reads;
      await expect(reserve("a")).rejects.toThrow("subscription");
    }
    planReads = "ok";
    expect(await usage("a")).toBeUndefined();
    expect(await pause()).toBeNull();
    expect(await notices()).toEqual([]);
    expect(await reserve("a")).toEqual({ ok: true, kind: "free" });
  });

  it("never tells a workspace without free replies that they are used up", async () => {
    await pg.query("insert into instagram_free_replies values ($1, 0)", [org]);
    expect(await reserve("a")).toEqual({ ok: true, kind: "credit" });
    await useWallet(1, async () => settle("a", false));
    expect(await reserve("b")).toEqual({ ok: true, kind: "credit" });
    expect(await notices()).toEqual([]);
    expect(await reserve("c")).toEqual({ ok: false, reason: "credits" });
    const [notice] = await rows<{ title: string; body: string }>("select title, body from notifications where organization_id = $1", [org]);
    expect(notice.title).toBe("Instagram replies are paused");
    expect(notice.body).not.toMatch(/free/i);
  });

  it("tells a workspace what one reply costs it from now on", async () => {
    const lastNotice = async () => (await rows<{ body: string }>("select body from notifications where organization_id = $1 order by created_at desc limit 1", [org]))[0].body;
    await alreadySent(100);
    expect(await reserve("a")).toEqual({ ok: true, kind: "credit" });
    expect(await lastNotice()).toContain("each reply uses 1 AI credit. Free replies start again on the 1st.");

    ({ id: org, chatId } = await addWorkspace());
    await alreadySent(100);
    await useWallet(5);
    await pg.query("insert into wallet_pricing_rules (service, organization_id, ai_feature, per_unit_micros, effective_from) values ('ai', $1, 'instagram_reply', 350000, '2026-01-01')", [org]);
    expect(await reserve("b")).toEqual({ ok: true, kind: "credit" });
    expect(await lastNotice()).toContain("each reply uses ₹0.35 from your wallet.");

    // The reply does not wait for a price that cannot be read.
    ({ id: org, chatId } = await addWorkspace());
    await alreadySent(100);
    await useWallet(5);
    broken = { wallet_ai_quote: "before" };
    expect(await reserve("c")).toEqual({ ok: true, kind: "credit" });
    expect(await lastNotice()).toContain("each reply is paid from your wallet.");
  });
});

describe("ending a pause without a new message", () => {
  const sweep = () => clearEndedPauses(db(), () => true);
  const DAILY = "Instagram replies are paused";
  /** The test database stamps notices with the real time. */
  const stamp = () => pg.query("update notifications set created_at = $1 where created_at < '2027-01-01'", [new Date().toISOString()]);
  const endPause = () => pg.query("update instagram_connections set pause_reason = null where organization_id = $1", [org]);
  const topUp = async (micros: number) => {
    const admin = randomUUID();
    await pg.query("insert into platform_admins (user_id) values ($1)", [admin]);
    await pg.query("select wallet_admin_adjust($1, 'MANUAL_CREDIT', $2, 'A top-up in a test', $3, 'a@b.test', 'top-up')", [org, micros, admin]);
  };

  it("keeps the pause while the balance is below the price of a reply", async () => {
    await alreadySent(100);
    await useWallet(1);
    await pg.query("insert into wallet_pricing_rules (service, organization_id, ai_feature, per_unit_micros, effective_from) values ('ai', $1, 'instagram_reply', 300000, '2026-01-01')", [org]);
    // Enough for the general price of a credit, not for a reply.
    expect(await wallet()).toEqual({ balance: 200_000, held: 0 });
    const shown = async () => currentPause(db(), (await loadConnection(db(), org))!);
    for (const key of ["a", "b", "c"]) {
      expect(await reserve(key)).toEqual({ ok: false, reason: "credits" });
      await sweep();
      expect(await pause()).toBe("credits");
      expect(await shown()).toBe("credits");
      later(5 * 60_000);
    }
    expect(await notices()).toEqual([DAILY]);
    await topUp(100_000);
    expect(await shown()).toBeNull();
    await sweep();
    expect(await pause()).toBeNull();
    expect(await reserve("d")).toEqual({ ok: true, kind: "credit" });
  });

  it("keeps the pause while a reply has no price or the price cannot be read", async () => {
    await alreadySent(100);
    await useWallet(5);
    await pg.query("update instagram_connections set pause_reason = 'credits' where organization_id = $1", [org]);
    await pg.exec("begin; alter table wallet_pricing_rules disable trigger all; update wallet_pricing_rules set effective_from = '2099-01-01' where service = 'ai';");
    try {
      await sweep();
      expect(await pause()).toBe("credits");
    } finally {
      await pg.exec("rollback");
    }
    broken = { wallet_ai_quote: "before" };
    await sweep();
    expect(await pause()).toBe("credits");
    broken = {};
    await sweep();
    expect(await pause()).toBeNull();
  });

  it("tells the owner about the same pause once a day, unless a reply was reserved in between", async () => {
    await alreadySent(100);
    await setCredits(0);
    const pausedAgain = async (key: string) => {
      expect(await reserve(key)).toEqual({ ok: false, reason: "credits" });
      await stamp();
      return (await notices()).length;
    };
    expect(await pausedAgain("a")).toBe(1);
    await endPause();
    later(60_000);
    expect(await pausedAgain("b")).toBe(1);
    expect(await pause()).toBe("credits");

    await setCredits(1);
    later(60_000);
    expect(await reserve("c")).toEqual({ ok: true, kind: "credit" });
    later(60_000);
    expect(await pausedAgain("d")).toBe(2);

    await endPause();
    later(DAY + 60_000);
    expect(await pausedAgain("e")).toBe(3);
  });

  it("counts the day as the reservation does: replies under way too, abandoned ones not", async () => {
    await alreadySent(999, "credit");
    const underWay = (ago: number) =>
      pg.query("insert into instagram_reply_usage (key, organization_id, month, day, kind, created_at) values ('open', $1, '2027-01', '2027-01-10', 'free', $2)", [org, new Date(NOW.getTime() - ago).toISOString()]);
    await pg.query("update instagram_connections set pause_reason = 'daily_cap' where organization_id = $1", [org]);
    await underWay(60_000);
    await sweep();
    expect(await pause()).toBe("daily_cap");
    await pg.exec("update instagram_reply_usage set created_at = created_at - interval '11 minutes' where key = 'open'");
    await sweep();
    expect(await pause()).toBeNull();
  });

  it("goes on where the last run ran out of time", async () => {
    await pg.exec("update instagram_connections set pause_reason = null");
    for (let n = 0; n < 3; n += 1) {
      const { id } = await addWorkspace();
      await pg.query("update instagram_connections set pause_reason = 'plan' where organization_id = $1", [id]);
    }
    const left = async () => (await rows("select id from instagram_connections where pause_reason is not null")).length;
    let looks = 0;
    // Time for one of them.
    const next = await clearEndedPauses(db(), () => (looks += 1) <= 2);
    expect([await left(), typeof next]).toEqual([2, "string"]);
    looks = 0;
    const [first] = await rows<{ id: string }>("select id from instagram_connections where id <= $1 order by id desc limit 1", [next]);
    await pg.query("update instagram_connections set pause_reason = 'plan' where id = $1", [first.id]);
    expect(await clearEndedPauses(db(), () => true, next)).toBeNull();
    expect(await rows("select id from instagram_connections where pause_reason is not null")).toEqual([{ id: first.id }]);
  });
});

describe("a workspace that pays from its wallet", () => {
  beforeEach(() => alreadySent(100));

  it("prices a wallet workspace at a flat 200000 micros", async () => {
    await useWallet(5);
    expect(await wallet()).toEqual({ balance: 1_000_000, held: 0 });
    expect(await reserve("a")).toEqual({ ok: true, kind: "credit" });
    expect(await wallet()).toEqual({ balance: 1_000_000, held: 200_000 });
    await settle("a", true);
    await settle("a", true);
    expect(await wallet()).toEqual({ balance: 800_000, held: 0 });
    expect(await rows("select feature, model, units::int, charge_micros::int, status from ai_usage_records where organization_id = $1", [org])).toEqual([
      { feature: "instagram_reply", model: "*", units: 1, charge_micros: 200_000, status: "CHARGED" },
    ]);
    expect(await credits()).toEqual({ balance: 0, used: 0 });
    // One rule, although the migration ran twice after the wallet's own.
    expect(
      await rows("select per_unit_micros::int as unit, per_1k_input_tokens_micros::int as input, per_1k_output_tokens_micros::int as output, markup_bps as markup from wallet_pricing_rules where organization_id is null and ai_feature = 'instagram_reply'")
    ).toEqual([{ unit: 200_000, input: 0, output: 0, markup: 0 }]);
  });

  it("gives the hold back, and can hold again for the same key", async () => {
    await useWallet(5);
    await reserve("a");
    await settle("a", false);
    expect(await wallet()).toEqual({ balance: 1_000_000, held: 0 });
    later(1000);
    expect(await reserve("a")).toEqual({ ok: true, kind: "credit" });
    await settle("a", true);
    expect(await wallet()).toEqual({ balance: 800_000, held: 0 });
  });

  it("keeps a charged reply as sent when it is cleaned up later", async () => {
    await useWallet(5);
    await reserve("a");
    await settle("a", true);
    await pg.query("update instagram_reply_usage set state = 'reserved' where key = 'a'");
    await settle("a", false);
    expect((await usage("a")).state).toBe("sent");
    expect(await wallet()).toEqual({ balance: 800_000, held: 0 });
  });

  it("pauses when the wallet is empty", async () => {
    await useWallet(0);
    expect(await reserve("a")).toEqual({ ok: false, reason: "credits" });
    expect(await pause()).toBe("credits");
    expect((await usage("a")).state).toBe("released");
  });

  it("reserves nothing when the wallet cannot be asked", async () => {
    await useWallet(5);
    broken = { wallet_ai_mode: "before" };
    await expect(reserve("a")).rejects.toThrow("wallet");
    expect((await usage("a")).state).toBe("released");
    expect(await pause()).toBeNull();
    expect(await notices()).toEqual([]);
    broken = {};
    expect(await wallet()).toEqual({ balance: 1_000_000, held: 0 });
    later(1000);
    expect(await reserve("a")).toEqual({ ok: true, kind: "credit" });
  });

  it("keeps a held reply open until the wallet can be asked, then gives it back", async () => {
    await useWallet(5);
    await reserve("a");
    broken = { wallet_ai_mode: "before" };
    await expect(settle("a", false)).rejects.toThrow("wallet");
    expect((await usage("a")).state).toBe("reserved");
    broken = {};
    await settle("a", false);
    expect((await usage("a")).state).toBe("released");
    expect(await wallet()).toEqual({ balance: 1_000_000, held: 0 });
  });

  it("keeps a charged reply open until the wallet can be asked, then counts it as sent", async () => {
    await useWallet(5);
    await reserve("a");
    broken = { wallet_ai_settle: "after" };
    await expect(settle("a", true)).rejects.toThrow("settle a credit");
    expect(await wallet()).toEqual({ balance: 800_000, held: 0 });
    broken = { wallet_ai_mode: "before" };
    await expect(settle("a", false)).rejects.toThrow("wallet");
    expect((await usage("a")).state).toBe("reserved");
    broken = {};
    await settle("a", false);
    expect((await usage("a")).state).toBe("sent");
    expect(await wallet()).toEqual({ balance: 800_000, held: 0 });
  });

  it("logs a sent reply whose hold was lost, and does not charge it", async () => {
    await useWallet(5);
    await reserve("a");
    await pg.query("update wallet_reservations set expires_at = now() - interval '1 minute' where organization_id = $1", [org]);
    await rows("select wallet_expire_reservations(10)");
    await settle("a", true);
    expect((await usage("a")).state).toBe("sent");
    expect(await wallet()).toEqual({ balance: 1_000_000, held: 0 });
    expect(logs.filter((line) => line.includes("instagram.reply_not_charged"))).toHaveLength(1);
    expect(logs.join()).toContain("HOLD_LOST");
  });

  it("does not lose a charge when the wallet cannot be asked", async () => {
    await useWallet(5);
    await reserve("a");
    broken = { wallet_ai_mode: "before" };
    await expect(settle("a", true)).rejects.toThrow("wallet");
    broken = {};
    await settle("a", true);
    expect(logs.join()).not.toContain("instagram.reply_not_charged");
    expect(await wallet()).toEqual({ balance: 800_000, held: 0 });
  });
});
