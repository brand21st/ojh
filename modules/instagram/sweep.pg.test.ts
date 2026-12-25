import { createHash, createHmac } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Real tables, events, replies, credits and plan check. The AI and Meta are stand-ins behind fetch. */
vi.hoisted(() => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-key-test-key-test-key-test-key";
  process.env.CRON_SECRET = "cron-secret";
});
const mocks = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.db, hasAdminClient: () => true }));
vi.mock("@/lib/auth/urls", async (original) => ({ ...(await original<object>()), publicAppOrigin: () => "https://www.postbus.in" }));
vi.mock("@/modules/openrouter/platform-config", async (original) => ({
  ...(await original<object>()),
  getPlatformOpenRouterConfig: async () => ({ enabled: true, apiKey: "test" }),
}));

import InstagramDataPage from "@/app/(site)/(marketing)/instagram-data/page";
import { POST as cron } from "@/app/api/cron/instagram/route";
import { POST as dataDeletion } from "@/app/api/instagram/data-deletion/route";
import { POST as deauthorize } from "@/app/api/instagram/deauthorize/route";
import { encryptSecret } from "@/lib/security/crypto";
import { disconnect, renewDueTokens } from "@/modules/instagram/connection";
import { HANDOVER_LINE, runDueReply } from "@/modules/instagram/reply";
import { ORG, OTHER_ORG, addProduct, createShopDb, pretendMeta, resetShops } from "@/modules/instagram/reply.testkit";
import { runInstagramSweep } from "@/modules/instagram/sweep";
import { reserveReply, settleReply } from "@/modules/instagram/usage";

const SECRET = "private-app-secret";
const OWNER = "27000000000000001";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let pg: PGlite;
let meta: ReturnType<typeof pretendMeta>;
let logs: string[];
let chatId: string;
/** Tokens Meta refuses to renew. */
let refusedTokens: Set<string>;
let renewals: string[];
/** Database functions that fail. */
let broken: Set<string>;
/** Runs once, just before this database function. */
let before: Record<string, (() => Promise<unknown>) | undefined>;
/** Runs once, while the AI is writing. */
let whileWriting: (() => Promise<unknown>) | undefined;
/** Tokens for which events were turned off, and what Meta does with the request. */
let unsubscribed: string[];
let unsubscribe: () => Promise<Response>;
/** As if the server stopped: nothing reaches the database any more. */
let dead: boolean;

const db = () => mocks.db as SupabaseClient;
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const count = async (table: string, where = "true") => (await rows<{ n: number }>(`select count(*)::int as n from ${table} where ${where}`))[0].n;
const connection = async (org = ORG) => (await rows("select * from instagram_connections where organization_id = $1", [org]))[0];
const texts = () => meta.sent.flatMap((message) => message.text ?? []);
const at = (ago: number) => new Date(Date.now() - ago).toISOString();

async function newChat(customer: string, org = ORG, lastMessageAgo = 0) {
  const [row] = await rows<{ id: string }>(
    `insert into instagram_chats (organization_id, connection_id, customer_igsid, username, last_message_at)
     select $1, id, $2, 'asha.k', $3 from instagram_connections where organization_id = $1 returning id`,
    [org, customer, at(lastMessageAgo)]
  );
  return row.id;
}
let mids = 0;
const says = async (text: string, { id = chatId, ago = 0, org = ORG } = {}) => {
  mids += 1;
  await rows("select instagram_save_message(p_org => $1, p_chat => $2, p_sender => 'customer', p_status => 'received', p_at => $3, p_text => $4, p_mid => $5)", [org, id, at(ago), text, `c${mids}`]);
};
const savedEvent = async (mid: string, igsid: string, { org = ORG, ago = 0 } = {}) => {
  const payload = { kind: "message", key: `1784:message:${mid}`, igUserId: "1784", at: at(ago), igsid, mid, text: "Do you have a kurta?", media: null, story: null, mention: false };
  await rows(
    `insert into instagram_events (dedupe_key, organization_id, connection_id, kind, payload, created_at)
     select $2, $1, id, 'message', $3::jsonb, $4 from instagram_connections where organization_id = $1`,
    [org, `${org}:message:${mid}`, JSON.stringify(payload), at(ago)]
  );
};
/** A reservation left open by a run that died. */
const openReply = async (key: string, { kind = "free", ago = 11 * MINUTE } = {}) => {
  const reservedAt = at(ago);
  await rows(
    `insert into instagram_reply_usage (key, organization_id, chat_id, month, day, kind, created_at)
     values ($1, $2, $3, to_char($5::timestamptz at time zone 'Asia/Kolkata', 'YYYY-MM'), ($5::timestamptz at time zone 'Asia/Kolkata')::date, $4, $5)`,
    [key, ORG, chatId, kind, reservedAt]
  );
  if (kind === "credit") {
    await rows("select reserve_ai_credits($1, 1, 'AI_INSTAGRAM_REPLY', $2)", [ORG, `instagram:${key}:${new Date(reservedAt).getTime()}`]);
    await rows("update ai_credit_ledger set created_at = $1", [reservedAt]);
  }
};
const aiMessage = (key: string, status: string, { text = "The kurta is ₹650.", chargeable = true } = {}) =>
  rows(
    "insert into instagram_messages (organization_id, chat_id, direction, sender, text, send_status, send_key, created_at, chargeable) values ($1, $2, 'outbound', 'ai', $3, $4, $5, $6, $7)",
    [ORG, chatId, text, status, key, at(11 * MINUTE), chargeable]
  );
/** The key that reply.ts makes for these messages. */
const replyKey = async (id = chatId) => {
  const ids = (await rows<{ id: string }>("select id from instagram_messages where chat_id = $1 and direction = 'inbound'", [id])).map((row) => row.id);
  return `${id}:${createHash("sha256").update(ids.sort().join()).digest("hex").slice(0, 32)}`;
};
const dueNow = () => pg.exec("update instagram_chats set reply_due_at = now() - interval '1 minute' where reply_due_at is not null");
const usage = async (key: string) => (await rows<{ state: string }>("select state from instagram_reply_usage where key = $1", [key]))[0].state;
const setCredits = (credits: number) => rows("update organizations set ai_credits_balance = $2 where id = $1", [ORG, credits]);
const credits = async () => (await rows<{ n: number }>("select ai_credits_balance as n from organizations where id = $1", [ORG]))[0].n;
/** As if the hourly parts last ran long ago. */
const nextHour = () => pg.exec("update instagram_jobs set started_at = started_at - interval '61 minutes'");
const pauseFor = (reason: string) => rows("update instagram_connections set pause_reason = $2 where organization_id = $1", [ORG, reason]);

const signed = (userId: string, secret = SECRET, issuedAgo?: number) => {
  const issued = issuedAgo === undefined ? {} : { issued_at: Math.floor((Date.now() - issuedAgo) / 1000) };
  const payload = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: userId, ...issued })).toString("base64url");
  return `${createHmac("sha256", secret).update(payload).digest("base64url")}.${payload}`;
};
const callback = (path: string, body: string) =>
  new NextRequest(`https://www.postbus.in/api/instagram/${path}`, { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" } });
const askDeletion = (userId = OWNER, issuedAgo?: number) =>
  dataDeletion(callback("data-deletion", new URLSearchParams({ signed_request: signed(userId, SECRET, issuedAgo) }).toString()));
const page = async (code?: string) => renderToStaticMarkup(await InstagramDataPage({ searchParams: Promise.resolve(code ? { code } : {}) }));

beforeAll(async () => {
  const shop = await createShopDb();
  pg = shop.pg;
  const failure = { data: null, error: { code: "XX000", message: "broken" } };
  mocks.db = {
    from: (table: string) => {
      if (dead) throw new Error("the server stopped");
      return shop.admin.from(table);
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (dead) throw new Error("the server stopped");
      const first = before[name];
      before[name] = undefined;
      await first?.();
      return broken.has(name) ? failure : shop.admin.rpc(name, args);
    },
  };
}, 90_000);
afterAll(() => pg.close());
beforeEach(async () => {
  broken = new Set();
  before = {};
  whileWriting = undefined;
  unsubscribed = [];
  dead = false;
  unsubscribe = async () => new Response(JSON.stringify({ success: true }));
  await resetShops(pg);
  await pg.exec("delete from instagram_jobs; delete from instagram_deletions; delete from ai_credit_ledger;");
  await rows("update instagram_connections set app_scoped_id = $2, token_expires_at = now() + interval '50 days' where organization_id = $1", [ORG, OWNER]);
  await rows("update instagram_connections set app_scoped_id = '27000000000000002', token_expires_at = now() + interval '50 days' where organization_id = $1", [OTHER_ORG]);
  await addProduct(pg, "Cotton Kurta", { price: 650 });
  chatId = await newChat("555");
  refusedTokens = new Set();
  renewals = [];
  meta = pretendMeta();
  vi.stubGlobal("fetch", async (input: unknown, init: { body?: string; headers?: Record<string, string> } = {}) => {
    const url = String(input);
    if (url.includes("/subscribed_apps")) {
      unsubscribed.push(init.headers!.Authorization);
      return unsubscribe();
    }
    if (url.includes("openrouter")) {
      const first = whileWriting;
      whileWriting = undefined;
      await first?.();
      return new Response(JSON.stringify({ choices: [{ message: { content: "Yes, we have cotton kurtas." } }], usage: { prompt_tokens: 10, completion_tokens: 5 }, model: "test-model" }));
    }
    if (url.includes("/refresh_access_token")) {
      const token = new URL(url).searchParams.get("access_token")!;
      renewals.push(token);
      return refusedTokens.has(token)
        ? new Response(JSON.stringify({ error: { code: 100 } }), { status: 400 })
        : new Response(JSON.stringify({ access_token: `${token}-new`, expires_in: 5183944 }));
    }
    if (url.includes("fields=username")) return new Response(JSON.stringify({ username: "asha.k", name: "Asha" }));
    return meta.fetch(url, init);
  });
  vi.stubEnv("INSTAGRAM_ENABLED", "true");
  vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", "*");
  vi.stubEnv("INSTAGRAM_APP_SECRET", SECRET);
  vi.stubEnv("STOREFRONT_SUBDOMAINS_ENABLED", "false");
  logs = [];
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void logs.push(JSON.stringify(args)));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("events and replies", () => {
  it("processes a saved event that was never handled", async () => {
    await savedEvent("m1", "777");
    expect(await runInstagramSweep(db())).toMatchObject({ events: 1, replies: 1 });
    expect(await rows("select status from instagram_events")).toEqual([{ status: "done" }]);
    expect(texts()).toEqual([expect.stringContaining("Yes, we have cotton kurtas.")]);
    expect(await runInstagramSweep(db())).toMatchObject({ events: 0, replies: 0 });
  }, 20_000);

  it("answers a chat whose reply was missed, inside the window only", async () => {
    const late = await newChat("556");
    await says("Hello?", { ago: 2 * MINUTE });
    await says("Anyone there?", { id: late, ago: DAY + MINUTE });
    await pg.exec("update instagram_chats set reply_due_at = now() - interval '1 minute'");
    expect(await runInstagramSweep(db())).toMatchObject({ replies: 1 });
    expect(meta.sent.map(({ to }) => to)).toEqual(["555"]);
    // The late one is not looked at again.
    expect(await rows("select reply_due_at, reply_lock_until from instagram_chats where id = $1", [late])).toEqual([{ reply_due_at: null, reply_lock_until: null }]);
  });

  it("answers a chat whose reply run died, once its lock has ended", async () => {
    await says("Hello?", { ago: 3 * MINUTE });
    await pg.exec("update instagram_chats set reply_due_at = null, reply_lock_until = now() + interval '1 minute'");
    expect(await runInstagramSweep(db())).toMatchObject({ replies: 0 });
    await pg.exec("update instagram_chats set reply_lock_until = now() - interval '1 second'");
    expect(await runInstagramSweep(db())).toMatchObject({ replies: 1 });
    expect(await runInstagramSweep(db())).toMatchObject({ replies: 0 });
    expect(texts()).toHaveLength(1);
  });

  it("leaves the chats of a slowed-down account alone until it may send", async () => {
    await says("Hello?", { ago: 12 * MINUTE });
    await pg.exec("update instagram_chats set reply_due_at = null, reply_lock_until = now() - interval '9 minutes'");
    // The key that reply.ts makes for this message, so its run knows the answer may have gone out.
    const key = await replyKey();
    await openReply(key);
    await aiMessage(key, "sending");
    await pg.exec("update instagram_connections set send_after = now() + interval '20 minutes'");
    expect(await runInstagramSweep(db())).toMatchObject({ replies: 0 });
    expect(await count("instagram_chats", "reply_lock_until is not null")).toBe(1);
    // The reply run closes it, because it also tells the seller.
    expect(await usage(key)).toBe("reserved");
    expect(await count("instagram_messages", "send_status = 'sending'")).toBe(1);

    await pg.exec("update instagram_connections set send_after = now() - interval '1 second'");
    await runInstagramSweep(db());
    await runInstagramSweep(db());
    expect(await usage(key)).toBe("released");
    expect(await count("instagram_messages", "send_status = 'unknown'")).toBe(1);
    expect(meta.sent).toEqual([]);
  });

  it("clears a dead run's lock when the window has ended", async () => {
    await says("Hello?", { ago: DAY + MINUTE });
    await pg.exec("update instagram_chats set reply_due_at = null, reply_lock_until = now() - interval '1 minute'");
    await runInstagramSweep(db());
    expect(await count("instagram_chats", "reply_lock_until is not null")).toBe(0);
    expect(meta.sent).toEqual([]);
  });

  it("answers the other chats when one fails", async () => {
    await says("First", { ago: 3 * MINUTE });
    const second = await newChat("556");
    await says("Second", { id: second, ago: 2 * MINUTE });
    meta.answers.push({ code: 100 });
    expect(await runInstagramSweep(db())).toMatchObject({ replies: 1 });
    expect(meta.sent.map(({ to }) => to).sort()).toEqual(["555", "556"]);
  });

  it("answers once when two runs overlap", async () => {
    await savedEvent("m1", "777");
    await says("Hello?", { ago: 2 * MINUTE });
    const results = await Promise.all([runInstagramSweep(db()), runInstagramSweep(db())]);
    expect(results.reduce((sum, { events }) => sum + events, 0)).toBe(1);
    expect(meta.sent.map(({ to }) => to).sort()).toEqual(["555", "777"]);
    expect(await count("instagram_reply_usage")).toBe(2);
  }, 20_000);

  it("takes 50 events and 10 replies at most", async () => {
    await rows(`insert into instagram_events (dedupe_key, organization_id, connection_id, kind, payload)
      select 'x' || n, $1, c.id, 'comment', '{"kind":"comment"}' from instagram_connections c, generate_series(1, 55) n where c.organization_id = $1`, [ORG]);
    for (let n = 0; n < 12; n += 1) await says("Hello?", { id: await newChat(`6${n}`), ago: 2 * MINUTE });
    await pg.exec("update instagram_chats set reply_due_at = now() - interval '1 minute' where reply_due_at is not null");
    expect(await runInstagramSweep(db())).toMatchObject({ events: 50, replies: 10 });
    expect(await count("instagram_events", "status = 'new'")).toBe(5);
  }, 30_000);

  it("answers chats while comments are still being answered", async () => {
    // Ten comments, so that the message waits behind a full batch of them.
    await rows("update instagram_connections set comments_on = true where organization_id = $1", [ORG]);
    await rows(
      `insert into instagram_campaigns (organization_id, connection_id, name, message, post_ids, product_ids, launched_at)
       select $1, c.id, 'Kurtas', 'Here it is', '{post}', array[p.id], now() - interval '1 day' from instagram_connections c, products p where c.organization_id = $1 and p.organization_id = $1`,
      [ORG]
    );
    for (let n = 0; n < 10; n += 1) {
      const payload = { kind: "comment", igUserId: "1784", at: at(MINUTE), commentId: `c${n}`, mediaId: "post", originalMediaId: null, parentId: null, from: { id: `80${n}`, username: "ravi" }, text: "Price?" };
      await rows("insert into instagram_events (dedupe_key, organization_id, connection_id, kind, payload, run_after) select $2, $1, id, 'comment', $3::jsonb, now() - interval '1 minute' from instagram_connections where organization_id = $1", [ORG, `comment-${n}`, JSON.stringify(payload)]);
    }
    await savedEvent("m1", "777");
    await says("Hello?", { ago: 2 * MINUTE });
    await pg.exec("update instagram_chats set reply_due_at = now() - interval '1 minute' where reply_due_at is not null");

    let finish: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    let waiting = 0;
    const usual = fetch;
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
      if (init?.body?.includes('"comment_id"')) {
        waiting += 1;
        await slow;
        return new Response(JSON.stringify({ message_id: `dm-${Math.random()}`, recipient_id: "800" }));
      }
      return usual(url, init);
    });
    const run = runInstagramSweep(db());
    await vi.waitFor(() => expect(meta.sent.map(({ to }) => to).sort()).toEqual(["555", "777"]), 10_000);
    expect([waiting, await count("instagram_campaign_sends", "state = 'sending'")]).toEqual([10, 10]);
    finish();
    expect(await run).toMatchObject({ events: 11, replies: 2 });
    expect(await count("instagram_campaign_sends", "state = 'sent'")).toBe(10);
  }, 20_000);

  describe("comments of two shops", () => {
    const IG = { [ORG]: "1784", [OTHER_ORG]: "1785" };
    let dms: string[];
    const running = async (org: string, mode: "pick" | "ai" = "pick") => {
      await rows("update instagram_connections set comments_on = true where organization_id = $1", [org]);
      const product = await addProduct(pg, "Saree", { org });
      await rows(
        `insert into instagram_campaigns (organization_id, connection_id, name, message, post_ids, product_mode, product_ids, launched_at)
         select $1, id, 'Sarees', 'Here it is', '{post}', $2, $3, now() - interval '30 days' from instagram_connections where organization_id = $1`,
        [org, mode, mode === "pick" ? [product] : []]
      );
    };
    const waiting = (org: string, comments: number, { ago = MINUTE, due = MINUTE } = {}) =>
      rows(
        `insert into instagram_events (dedupe_key, organization_id, connection_id, kind, payload, run_after, created_at)
         select $1 || n || $4, $1::uuid, c.id, 'comment', $3::jsonb || jsonb_build_object('commentId', $1 || '-' || n || $4, 'from', jsonb_build_object('id', 'p' || n || $4, 'username', 'ravi')), $5, $6
           from instagram_connections c, generate_series(1, $2::int) n where c.organization_id = $1::uuid`,
        [org, comments, JSON.stringify({ kind: "comment", igUserId: IG[org], at: at(ago), mediaId: "post", originalMediaId: null, parentId: null, text: "Price?" }), `:${ago}`, at(due), at(ago)]
      );
    beforeEach(() => {
      dms = [];
      const usual = fetch;
      vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
        if (!init?.body?.includes('"comment_id"')) return usual(url, init);
        const account = /\/(\d+)\/messages$/.exec(url)![1];
        dms.push(account);
        if (account === "1784") return new Response(JSON.stringify({ error: { code: 613 } }), { status: 400 });
        return new Response(JSON.stringify({ message_id: `dm-${Math.random()}`, recipient_id: `r${dms.length}` }));
      });
    });
    const shares = async () => Object.fromEntries((await rows<{ org: string; n: number }>("select organization_id as org, count(*)::int as n from instagram_events where kind = 'comment' and status = 'done' group by 1")).map(({ org, n }) => [org, n]));

    it("answers the other shop at once while a busy one has met Instagram's limit", async () => {
      await running(ORG);
      await running(OTHER_ORG);
      await waiting(ORG, 120, { due: 5 * MINUTE });
      await waiting(OTHER_ORG, 3);
      await runInstagramSweep(db());
      expect(await shares()).toEqual({ [OTHER_ORG]: 3 });
      expect(await count("instagram_campaign_sends", "state = 'sent'")).toBe(3);
      // Only the first few met the limit. The rest were left alone, and still are in the next minute.
      const asked = dms.filter((account) => account === "1784").length;
      expect(asked).toBeLessThanOrEqual(10);
      expect(await count("instagram_events", "status = 'new' and attempts = 0 and run_after < now()")).toBeGreaterThanOrEqual(110);
      expect(await runInstagramSweep(db())).toMatchObject({ events: 0 });
      expect(dms.filter((account) => account === "1784")).toHaveLength(asked);
    }, 40_000);

    it("answers the other shop at once while the AI cannot choose for a busy one", async () => {
      await running(ORG, "ai");
      await running(OTHER_ORG);
      await rows(
        "insert into instagram_posts (organization_id, connection_id, media_id, caption, details_at, pick_tried_at) select $1, id, 'post', 'New sarees', now(), now() - interval '5 minutes' from instagram_connections where organization_id = $1",
        [ORG]
      );
      await waiting(ORG, 120, { due: 5 * MINUTE });
      await waiting(OTHER_ORG, 3);
      expect(await runInstagramSweep(db())).toMatchObject({ events: 50 });
      expect(await shares()).toEqual({ [OTHER_ORG]: 3 });
      expect(dms).toEqual(["1785", "1785", "1785"]);
    }, 40_000);

    it("ends a comment after 7 days also while its shop has to wait", async () => {
      await running(ORG);
      await rows("update instagram_connections set comments_after = now() + interval '1 hour' where organization_id = $1", [ORG]);
      await waiting(ORG, 1, { ago: 7 * DAY + MINUTE });
      await waiting(ORG, 1, { ago: 7 * DAY - 5 * MINUTE });
      // Came in at the last moment and has waited since.
      await pg.exec("update instagram_events set payload = payload || jsonb_build_object('at', (payload->>'at')::timestamptz - interval '1 second')");
      expect(await runInstagramSweep(db())).toMatchObject({ events: 1 });
      expect(await rows("select state, comment_id like '%:' || $1 as old from instagram_campaign_sends", [7 * DAY + MINUTE])).toEqual([{ state: "failed", old: true }]);
      expect(await rows("select status, attempts from instagram_events where status <> 'done'")).toEqual([{ status: "new", attempts: 0 }]);
      expect(dms).toEqual([]);
    });
  });

  it("starts nothing when there is no time left, and does not wait past the total", async () => {
    await savedEvent("m1", "777");
    await says("Hello?", { ago: 2 * MINUTE });
    await pg.exec("update instagram_chats set reply_due_at = now() - interval '1 minute' where reply_due_at is not null");
    expect(await runInstagramSweep(db(), { eventsMs: 0, repliesMs: 0, tidyMs: 0, totalMs: 5000 })).toEqual({ events: 0, replies: 0, renewed: 0, deleted: 0 });
    expect(await rows("select attempts from instagram_events")).toEqual([{ attempts: 0 }]);
    expect(await count("instagram_jobs")).toBe(0);

    let sendFinished: () => void = () => undefined;
    meta.answers.push(() => new Promise<void>((resolve) => { sendFinished = resolve; }));
    expect(await runInstagramSweep(db(), { eventsMs: 0, totalMs: 1500 })).toMatchObject({ replies: 0 });
    // The reply goes on by itself and is not lost.
    await vi.waitFor(() => expect(meta.sent).toHaveLength(1));
    sendFinished();
    await vi.waitFor(async () => expect(await count("instagram_messages", "send_status = 'sent'")).toBe(1));
    await vi.waitFor(async () => expect(await count("instagram_chats", "reply_lock_until is not null")).toBe(0));
  }, 20_000);

  it("keeps answering when every slower part fails", async () => {
    broken.add("instagram_claim_job");
    await says("Hello?", { ago: 2 * MINUTE });
    await pg.exec("update instagram_chats set reply_due_at = now() - interval '1 minute' where reply_due_at is not null");
    expect(await runInstagramSweep(db())).toMatchObject({ replies: 1 });
    expect(logs.join()).toContain("instagram.sweep_step_failed");
  });
});

describe("hourly parts", () => {
  const nearlyOver = () => pg.exec("update instagram_connections set token_expires_at = now() + interval '5 days', token_issued_at = now() - interval '55 days'");

  it("renews tokens once an hour, also when two servers run", async () => {
    await nearlyOver();
    const results = await Promise.all([runInstagramSweep(db()), runInstagramSweep(db())]);
    expect(results.map(({ renewed }) => renewed).sort()).toEqual([0, 2]);
    refusedTokens = new Set(["token-1784-new"]);
    await nearlyOver();
    await runInstagramSweep(db());
    expect(renewals).toHaveLength(2);
    await nextHour();
    expect(await runInstagramSweep(db())).toMatchObject({ renewed: 1 });
  });

  it("does not let many rejected tokens hold back a healthy one", async () => {
    for (let n = 0; n < 25; n += 1) {
      refusedTokens.add(`bad-${n}`);
      const [org] = await rows<{ id: string }>("insert into organizations (id, name) values (gen_random_uuid(), 'Shop') returning id");
      await rows(
        `insert into instagram_connections (organization_id, ig_user_id, encrypted_token, token_expires_at, token_issued_at)
         values ($1, $2, $3, now() + interval '4 days' + make_interval(secs => $4::int), now() - interval '55 days')`,
        [org.id, `9${n}`, encryptSecret(`bad-${n}`), n]
      );
    }
    await rows("update instagram_connections set token_expires_at = now() + interval '9 days', token_issued_at = now() - interval '51 days' where organization_id = $1", [ORG]);
    expect(await runInstagramSweep(db())).toMatchObject({ renewed: 1 });
    expect(renewals).toHaveLength(26);
  }, 20_000);

  it("deletes event contents after 7 days and quiet chats after 180 days", async () => {
    await savedEvent("old", "555", { ago: 7 * DAY + MINUTE });
    await savedEvent("new", "555", { ago: 7 * DAY - MINUTE });
    await pg.exec("update instagram_events set status = 'done'");
    const quiet = await newChat("quiet", ORG, 180 * DAY + MINUTE);
    const kept = await newChat("kept", ORG, 180 * DAY - MINUTE);
    // Its first message was never saved.
    const empty = await newChat("empty");
    await rows("update instagram_chats set last_message_at = null, created_at = $2 where id = $1", [empty, at(181 * DAY)]);
    await rows("insert into instagram_messages (organization_id, chat_id, direction, sender, text, send_status) values ($1, $2, 'inbound', 'customer', 'hi', 'received'), ($1, $3, 'inbound', 'customer', 'hi', 'received')", [ORG, quiet, kept]);
    await rows("insert into instagram_clicks (code, organization_id, chat_id, tapped_at, created_at) values ('sent-link', $1, $2, now(), $3)", [ORG, quiet, at(200 * DAY)]);
    await rows("insert into instagram_reply_usage (key, organization_id, chat_id, month, day, kind, state) values ('billed', $1, $2, '2026-06', '2026-06-01', 'credit', 'sent')", [ORG, quiet]);
    await rows("insert into notifications (organization_id, type, title, body, entity_type, entity_id) values ($1, 'instagram.needs_you', 't', '@asha.k wants to talk', 'instagram_chat', $2), ($1, 'instagram.needs_you', 't', 'kept', 'instagram_chat', $3)", [ORG, quiet, kept]);

    expect(await runInstagramSweep(db())).toMatchObject({ deleted: 3 });
    expect((await rows<{ dedupe_key: string }>("select dedupe_key from instagram_events")).map((row) => row.dedupe_key)).toEqual([`${ORG}:message:new`]);
    expect((await rows<{ id: string }>("select id from instagram_chats")).map((row) => row.id).sort()).toEqual([chatId, kept].sort());
    expect(await rows("select chat_id from instagram_messages")).toEqual([{ chat_id: kept }]);
    expect(await rows("select code, chat_id, tapped_at is not null as tapped from instagram_clicks")).toEqual([{ code: "sent-link", chat_id: null, tapped: true }]);
    expect(await rows("select key, chat_id, state from instagram_reply_usage")).toEqual([{ key: "billed", chat_id: null, state: "sent" }]);
    expect(await rows("select body from notifications")).toEqual([{ body: "kept" }]);
  });

  it("deletes more than one batch in a run", async () => {
    await rows(`insert into instagram_chats (organization_id, connection_id, customer_igsid, last_message_at)
      select $1, c.id, 'q' || n, now() - interval '190 days' from instagram_connections c, generate_series(1, 230) n where c.organization_id = $1`, [ORG]);
    expect(await runInstagramSweep(db())).toMatchObject({ deleted: 230 });
  });

  it("still deletes old data while Instagram is off, and does nothing else", async () => {
    vi.stubEnv("INSTAGRAM_ENABLED", "false");
    await savedEvent("old", "555", { ago: 8 * DAY });
    await savedEvent("new", "555");
    await says("Hello?", { ago: 2 * MINUTE });
    expect(await runInstagramSweep(db())).toEqual({ events: 0, replies: 0, renewed: 0, deleted: 1 });
    expect(await count("instagram_events", "status = 'new'")).toBe(1);
    expect(meta.sent).toEqual([]);
  });
});

describe("money", () => {
  it("gives back a reply that was reserved and never sent", async () => {
    await setCredits(5);
    await openReply("dead", { kind: "credit" });
    await openReply("fresh", { ago: 9 * MINUTE });
    expect(await credits()).toBe(4);
    await runInstagramSweep(db());
    expect([await usage("dead"), await usage("fresh"), await credits()]).toEqual(["released", "reserved", 5]);
  });

  it("charges a reply that was sent before the run died", async () => {
    await setCredits(5);
    await openReply("sent", { kind: "credit" });
    await aiMessage("sent", "sent");
    await runInstagramSweep(db());
    expect([await usage("sent"), await credits()]).toEqual(["sent", 4]);
  });

  it("charges a hand-over line that the AI chose", async () => {
    await openReply("chosen");
    await aiMessage("chosen", "sent", { text: HANDOVER_LINE, chargeable: true });
    await runInstagramSweep(db());
    expect(await usage("chosen")).toBe("sent");
  });

  it("leaves a stuck reservation alone while a run uses it again", async () => {
    await setCredits(5);
    await says("Hello?", { ago: 12 * MINUTE });
    await dueNow();
    const key = await replyKey();
    await openReply(key, { kind: "credit" });
    // The run cannot give it back, so it keeps it for its own answer.
    broken.add("release_ai_credit_reservation");
    whileWriting = async () => {
      broken.clear();
      await runInstagramSweep(db());
      expect(await usage(key)).toBe("reserved");
    };
    expect(await runDueReply(db(), chatId)).toBe("sent");
    expect(whileWriting).toBeUndefined();
    expect([await usage(key), await credits()]).toEqual(["sent", 4]);
  });

  it("holds the chat while it settles, so no run can start on that reservation", async () => {
    await setCredits(5);
    await says("Hello?", { ago: 12 * MINUTE });
    await pg.exec("update instagram_chats set reply_due_at = null");
    await openReply("open", { kind: "credit" });
    let result = "";
    before.release_ai_credit_reservation = async () => {
      await dueNow();
      await pg.exec("update instagram_chats set reply_due_at = now() - interval '1 second'");
      result = await runDueReply(db(), chatId);
    };
    await runInstagramSweep(db());
    expect(result).toBe("not_due");
    expect(await usage("open")).toBe("released");
    expect(await count("instagram_chats", "reply_lock_until is not null")).toBe(0);
    // The message that came in meanwhile is answered by the next run.
    expect(await runDueReply(db(), chatId)).toBe("sent");
  });

  it("lets go of the chat when settling fails", async () => {
    await setCredits(5);
    await openReply("stuck", { kind: "credit" });
    broken.add("release_ai_credit_reservation");
    await runInstagramSweep(db());
    expect([await usage("stuck"), await count("instagram_chats", "reply_lock_until is not null")]).toEqual(["reserved", 0]);
  });

  it("settles rows behind more than a page that keep failing", async () => {
    await setCredits(100);
    for (let n = 0; n < 55; n += 1) await openReply(`a${String(n).padStart(2, "0")}`, { kind: "credit", ago: 30 * MINUTE });
    // All made in the same moment.
    await pg.exec("update instagram_reply_usage set created_at = now() - interval '30 minutes'");
    await openReply("z-free");
    broken.add("release_ai_credit_reservation");
    await runInstagramSweep(db());
    expect(await usage("z-free")).toBe("released");
    expect(await count("instagram_reply_usage", "state = 'reserved'")).toBe(55);
  }, 20_000);

  it("gives back stray credits behind more than a page that keep failing", async () => {
    await setCredits(100);
    for (let n = 0; n < 55; n += 1) await openReply(`s${n}`, { kind: "credit" });
    await pg.exec("update instagram_reply_usage set state = 'released'");
    const seen = new Set<string>();
    const real = mocks.db as { rpc: (name: string, args: Record<string, unknown>) => Promise<unknown> };
    const spy = vi.spyOn(real, "rpc");
    broken.add("release_ai_credit_reservation");
    await runInstagramSweep(db());
    for (const [name, args] of spy.mock.calls) if (name === "release_ai_credit_reservation") seen.add(String(args.p_idempotency_key));
    expect(seen.size).toBe(55);
  }, 20_000);

  it.each(["sending", "unknown"])("tells the seller once about a %s message that no run comes back for", async (status) => {
    await openReply("first");
    await aiMessage("first", status);
    // The run died and the 24 hours ended, so the chat waits for nothing any more.
    await pg.exec("update instagram_chats set window_ends_at = now() - interval '1 hour', reply_due_at = null, reply_lock_until = now() - interval '1 minute'");
    await runInstagramSweep(db());
    await runInstagramSweep(db());
    await openReply("second");
    await aiMessage("second", status);
    await runInstagramSweep(db());
    expect([await usage("first"), await usage("second")]).toEqual(["released", "released"]);
    expect(await rows("select organization_id, title, body, entity_type, entity_id from notifications where type = 'instagram.check_chat'")).toEqual([
      { organization_id: ORG, title: "Check a chat on Instagram", body: "Check this chat: we could not confirm the AI's reply.", entity_type: "instagram_chat", entity_id: chatId },
    ]);
  });

  it("has nothing to tell about a message that was sent or refused", async () => {
    await openReply("sent");
    await aiMessage("sent", "sent");
    await openReply("refused");
    await aiMessage("refused", "failed");
    await runInstagramSweep(db());
    expect([await usage("sent"), await usage("refused")]).toEqual(["sent", "released"]);
    expect(await count("notifications", "type = 'instagram.check_chat'")).toBe(0);
  });

  it("does not charge an unclear send, a refused one or a fixed line", async () => {
    await openReply("sending");
    await aiMessage("sending", "sending");
    await openReply("unknown");
    await aiMessage("unknown", "unknown");
    await openReply("refused");
    await aiMessage("refused", "failed");
    await openReply("line");
    await aiMessage("line", "sent", { text: HANDOVER_LINE, chargeable: false });
    await runInstagramSweep(db());
    for (const key of ["sending", "unknown", "refused", "line"]) expect(await usage(key)).toBe("released");
    expect(await rows("select send_status from instagram_messages where send_key = 'sending'")).toEqual([{ send_status: "unknown" }]);
    expect(meta.sent).toEqual([]);
  });

  it("settles the rest when one fails, and tries that one again", async () => {
    await setCredits(5);
    await openReply("stuck", { kind: "credit", ago: 20 * MINUTE });
    await openReply("fine");
    broken.add("release_ai_credit_reservation");
    await runInstagramSweep(db());
    expect([await usage("stuck"), await usage("fine")]).toEqual(["reserved", "released"]);
    broken.clear();
    await runInstagramSweep(db());
    expect([await usage("stuck"), await credits()]).toEqual(["released", 5]);
  });

  it("gives back a held credit that has no open reply", async () => {
    await setCredits(5);
    await openReply("stray", { kind: "credit" });
    await pg.exec("update instagram_reply_usage set state = 'released'");
    expect(await credits()).toBe(4);
    await runInstagramSweep(db());
    expect(await credits()).toBe(5);
  });

  it("does not give back a reply that a newer run has reserved with the same key", async () => {
    await reserveReply(db(), { organizationId: ORG, chatId, key: "again" });
    await settleReply(db(), { organizationId: ORG, key: "again", sent: false, reservedAt: at(11 * MINUTE) });
    expect(await usage("again")).toBe("reserved");
  });

  it("ends a pause once its cause is gone, and only then", async () => {
    const runLater = async () => {
      await nextHour();
      await runInstagramSweep(db());
      return (await connection()).pause_reason;
    };
    await pauseFor("plan");
    await rows("update subscriptions set current_period_end = now() - interval '9 days', status = 'EXPIRED' where organization_id = $1", [ORG]);
    expect(await runLater()).toBe("plan");
    await rows("update subscriptions set current_period_end = now() + interval '9 days', status = 'ACTIVE' where organization_id = $1", [ORG]);
    expect(await runLater()).toBeNull();

    await pauseFor("credits");
    await pg.exec("update instagram_free_replies set monthly_replies = 0");
    expect(await runLater()).toBe("credits");
    await setCredits(1);
    expect(await runLater()).toBeNull();
    await setCredits(0);
    await pauseFor("credits");
    await pg.exec("update instagram_free_replies set monthly_replies = 100");
    expect(await runLater()).toBeNull();

    const sentDaysAgo = (days: number) => rows(
      `insert into instagram_reply_usage (key, organization_id, month, day, kind, state)
       select gen_random_uuid()::text, $1, to_char(d, 'YYYY-MM'), d, 'credit', 'sent' from generate_series(1, 1000), (select (now() at time zone 'Asia/Kolkata')::date - $2::int as d) x`,
      [ORG, days]
    );
    await pauseFor("daily_cap");
    await sentDaysAgo(0);
    expect(await runLater()).toBe("daily_cap");
    await pg.exec("delete from instagram_reply_usage");
    await sentDaysAgo(1);
    expect(await runLater()).toBeNull();
    expect(await count("notifications")).toBe(0);
  });
});

describe("the cron address", () => {
  const call = (headers: Record<string, string> = {}) => cron(new NextRequest("https://www.postbus.in/api/cron/instagram", { method: "POST", headers }));

  it("refuses the cron route without the secret", async () => {
    await savedEvent("m1", "777");
    expect((await call()).status).toBe(401);
    expect((await call({ authorization: "Bearer wrong" })).status).toBe(401);
    expect(await count("instagram_events", "status = 'new'")).toBe(1);
  });

  it("runs the job with the secret", async () => {
    await says("Hello?", { ago: 2 * MINUTE });
    await pg.exec("update instagram_chats set reply_due_at = now() - interval '1 minute' where reply_due_at is not null");
    const response = await call({ authorization: "Bearer cron-secret" });
    expect([response.status, await response.json()]).toEqual([200, { success: true, data: { events: 0, replies: 1, renewed: 0, deleted: 0 } }]);
  });
});

describe("requests from Meta", () => {
  it("refuses a forged signed_request on both addresses", async () => {
    for (const [path, route] of [["deauthorize", deauthorize], ["data-deletion", dataDeletion]] as const) {
      for (const body of [`signed_request=${signed(OWNER, "another-secret")}`, "", "signed_request=x"]) {
        expect((await route(callback(path, body))).status).toBe(401);
      }
    }
    expect(await connection()).toMatchObject({ status: "CONNECTED" });
    vi.stubEnv("INSTAGRAM_APP_SECRET", "");
    expect((await askDeletion()).status).toBe(503);
  });

  it("removes the token, chats and rules for a deletion request and returns url and confirmation_code", async () => {
    // Also while Instagram is switched off.
    vi.stubEnv("INSTAGRAM_ENABLED", "false");
    const theirs = await newChat("999", OTHER_ORG);
    await says("Hello");
    await savedEvent("m1", "555");
    await rows("insert into instagram_rules (organization_id, kind) values ($1, 'comment'), ($2, 'comment')", [ORG, OTHER_ORG]);
    await rows("insert into instagram_rule_sends (organization_id, connection_id, kind, person_id, target_id) select organization_id, id, 'comment', 'person', 'post' from instagram_connections");
    await rows("insert into instagram_clicks (code, organization_id, chat_id) values ('link', $1, $2)", [ORG, chatId]);
    await openReply("billed", { ago: 0 });
    await rows("insert into notifications (organization_id, type, title, body, entity_type, entity_id) select $1, 'instagram.reconnect_needed', 't', '@demoshop', 'instagram_connection', id from instagram_connections where organization_id = $1", [ORG]);
    await rows("insert into notifications (organization_id, type, title, body) values ($1, 'order.created', 't', 'other')", [ORG]);

    const response = await askDeletion();
    expect(response.status).toBe(200);
    const answer = (await response.json()) as { url: string; confirmation_code: string };
    expect(answer).toEqual({ url: `https://www.postbus.in/instagram-data?code=${answer.confirmation_code}`, confirmation_code: expect.stringMatching(/^[0-9a-f]{20}$/) });

    expect(await connection()).toBeUndefined();
    expect(await rows("select id from instagram_chats")).toEqual([{ id: theirs }]);
    for (const table of ["instagram_messages", "instagram_events"]) expect(await count(table)).toBe(0);
    for (const table of ["instagram_rules", "instagram_rule_sends"]) expect(await rows(`select organization_id from ${table}`)).toEqual([{ organization_id: OTHER_ORG }]);
    expect(await connection(OTHER_ORG)).toMatchObject({ status: "CONNECTED", encrypted_token: expect.any(String) });
    // Kept: sent links and what billing needs.
    expect(await rows("select code, chat_id from instagram_clicks")).toEqual([{ code: "link", chat_id: null }]);
    expect(await rows("select key, chat_id from instagram_reply_usage")).toEqual([{ key: "billed", chat_id: null }]);
    expect(await rows("select type from notifications")).toEqual([{ type: "order.created" }]);
    expect(JSON.stringify(await rows("select * from instagram_deletions"))).not.toContain(OWNER);
    expect(logs.join()).not.toContain(OWNER);

    expect(await page(answer.confirmation_code)).toContain("has been deleted");
  });

  it("finishes a deletion that broke off, and shows it as running until then", async () => {
    broken.add("instagram_delete_chats");
    await says("Hello");
    const { confirmation_code: code } = (await (await askDeletion()).json()) as { confirmation_code: string };
    const [row] = await rows("select * from instagram_connections where deletion_code = $1", [code]);
    expect(row).toMatchObject({ status: "DISCONNECTED", encrypted_token: null, username: null, app_scoped_id: OWNER, shop_facts: "", ai_on: false });
    expect(row.ig_user_id).not.toBe("1784");
    expect(await page(code)).toContain("Automatic replies are off and the data is being deleted. This is usually finished within a few hours.");

    // The owner connects the same account again before the rest is gone. That login is new data.
    await rows("insert into instagram_connections (organization_id, ig_user_id, app_scoped_id, encrypted_token) values ($1, '1784', $2, 'new')", [ORG, OWNER]);
    await rows("insert into instagram_rules (organization_id, kind) values ($1, 'comment')", [ORG]);
    broken.clear();
    await runInstagramSweep(db());
    expect(await rows("select ig_user_id, status from instagram_connections where organization_id = $1", [ORG])).toEqual([{ ig_user_id: "1784", status: "CONNECTED" }]);
    expect(await count("instagram_chats")).toBe(0);
    expect(await count("instagram_rules")).toBe(1);
    expect(await page(code)).toContain("has been deleted");
  });

  it("gives a repeat of a request the first code while the deletion runs, and leaves a newer login alone", async () => {
    await pg.exec("update instagram_connections set login_at = now() - interval '1 day'");
    broken.add("instagram_delete_chats");
    const ask = async () => ((await (await askDeletion(OWNER, MINUTE)).json()) as { confirmation_code: string }).confirmation_code;
    const first = await ask();
    expect(await ask()).toBe(first);
    expect(await page(first)).toContain("being deleted");

    // The owner logs in again, after Meta made the request.
    await rows("insert into instagram_connections (organization_id, ig_user_id, app_scoped_id, encrypted_token, login_at) values ($1, '1784', $2, 'new', now())", [ORG, OWNER]);
    expect(await ask()).toBe(first);
    broken.clear();
    await nextHour();
    await runInstagramSweep(db());
    expect(await page(first)).toContain("has been deleted");

    // Nothing is left that the request is about.
    const late = await ask();
    expect(late).not.toBe(first);
    expect(await page(late)).toContain("no connected account");
    expect(await rows("select ig_user_id, status, encrypted_token, deletion_code from instagram_connections where organization_id = $1", [ORG])).toEqual([
      { ig_user_id: "1784", status: "CONNECTED", encrypted_token: "new", deletion_code: null },
    ]);
  });

  it("gives a proper answer for an account it does not know", async () => {
    const response = await askDeletion("123");
    const { confirmation_code: code } = (await response.json()) as { confirmation_code: string };
    expect(response.status).toBe(200);
    expect(await connection()).toMatchObject({ status: "CONNECTED" });
    expect(await page(code)).toContain("We found no connected account for this request. It may already have been deleted, or an earlier request is still deleting it. If you are unsure, email us this code.");
    expect(await page("0".repeat(20))).toContain("do not know this code");
    expect(await page("<b>x</b>")).not.toContain("<b>x</b>");
    expect((await deauthorize(callback("deauthorize", `signed_request=${signed("123")}`))).status).toBe(200);
  });

  it("ignores a request that is older than the current login", async () => {
    // The token was renewed since, which is not a new login.
    await pg.exec("update instagram_connections set login_at = now() - interval '1 hour', token_issued_at = now()");
    // An old connection of the same account in another workspace, which the owner did leave.
    await rows("update instagram_connections set app_scoped_id = $2, status = 'DISCONNECTED', encrypted_token = null, token_issued_at = null, login_at = null where organization_id = $1", [OTHER_ORG, OWNER]);
    const stop = (ago: number) => deauthorize(callback("deauthorize", `signed_request=${signed(OWNER, SECRET, ago)}`));
    expect((await stop(2 * 60 * MINUTE)).status).toBe(200);
    expect((await askDeletion(OWNER, 2 * 60 * MINUTE)).status).toBe(200);
    expect(await connection()).toMatchObject({ status: "CONNECTED", encrypted_token: expect.any(String), ig_user_id: "1784" });
    expect(await count("instagram_chats")).toBe(1);
    expect(await connection(OTHER_ORG)).toBeUndefined();

    await stop(30 * MINUTE);
    expect(await connection()).toMatchObject({ status: "DISCONNECTED" });
    await askDeletion(OWNER, 30 * MINUTE);
    expect(await connection()).toBeUndefined();
  });

  it("turns events off at Meta before the token goes, and does not depend on it", async () => {
    await deauthorize(callback("deauthorize", `signed_request=${signed(OWNER)}`));
    expect(unsubscribed).toEqual(["Bearer token-1784"]);
    // No token is left, so there is nothing to ask.
    await askDeletion();
    expect(unsubscribed).toHaveLength(1);

    unsubscribe = async () => { throw new TypeError("fetch failed"); };
    expect((await askDeletion("27000000000000002")).status).toBe(200);
    expect(unsubscribed).toHaveLength(2);
    expect(await count("instagram_connections")).toBe(0);
  });

  describe("while Instagram is being asked to stop the events", () => {
    /** Runs once in the middle of the request. */
    const during = (work: () => Promise<unknown>) => {
      const answer = unsubscribe;
      unsubscribe = async () => {
        unsubscribe = answer;
        await work();
        return answer();
      };
    };
    const code = async (response: Promise<Response>) => ((await (await response).json()) as { confirmation_code: string }).confirmation_code;
    const stop = () => deauthorize(callback("deauthorize", `signed_request=${signed(OWNER)}`));
    const renew = async () => {
      await pg.exec("update instagram_connections set token_expires_at = now() + interval '5 days', token_issued_at = now() - interval '55 days'");
      expect(await renewDueTokens(db())).toBe(2);
    };
    beforeEach(() => pg.exec("update instagram_connections set login_at = now() - interval '55 days', token_issued_at = now() - interval '1 day'"));

    it.each([
      ["a deauthorize call", stop],
      ["a disconnect in the dashboard", () => disconnect(db(), ORG)],
      ["a renewal", renew],
    ])("%s does not stop the deletion", async (_name, work) => {
      during(work);
      const answer = await code(askDeletion(OWNER, MINUTE));
      expect(await connection()).toBeUndefined();
      expect(await count("instagram_chats")).toBe(0);
      expect(await page(answer)).toContain("has been deleted");
    });

    it("a renewal does not stop a deauthorize call", async () => {
      during(renew);
      await stop();
      expect(await connection()).toMatchObject({ status: "DISCONNECTED", encrypted_token: null });
    });

    it("a repeat of the request joins the first one", async () => {
      let second = "";
      during(async () => {
        second = await code(askDeletion());
      });
      expect(await code(askDeletion())).toBe(second);
      expect(await connection()).toBeUndefined();
      expect(await page(second)).toContain("has been deleted");
    });

    it("a crash leaves the rest to the hourly job", async () => {
      let saved = "";
      during(async () => {
        saved = String((await connection()).deletion_code);
        dead = true;
      });
      await askDeletion();
      dead = false;
      expect(await connection()).toMatchObject({ ig_user_id: "1784", ai_on: false });
      expect(await page(saved)).toContain("being deleted");
      await runInstagramSweep(db());
      expect(await connection()).toBeUndefined();
      expect(await count("instagram_chats")).toBe(0);
      expect(await page(saved)).toContain("has been deleted");
    });
  });

  it("does not wait for a Meta that never answers", async () => {
    unsubscribe = () => new Promise(() => undefined);
    const startedAt = Date.now();
    expect((await askDeletion()).status).toBe(200);
    expect(Date.now() - startedAt).toBeLessThan(5000);
    expect(await connection()).toBeUndefined();
  }, 10_000);

  it("keeps the rules and sent rules of another account that is live", async () => {
    await rows("update instagram_connections set status = 'DISCONNECTED' where organization_id = $1", [ORG]);
    const send = (person: string, account: string, ago: number) =>
      rows("insert into instagram_rule_sends (organization_id, connection_id, kind, person_id, target_id, sent_at) select $1, id, 'comment', $2, 'post', $4 from instagram_connections where ig_user_id = $3", [ORG, person, account, at(ago)]);
    // The account of a send decides, not its time.
    await send("old", "1784", MINUTE);
    await rows("insert into instagram_connections (organization_id, ig_user_id, app_scoped_id, encrypted_token, created_at) values ($1, '1799', 'another', 'x', $2)", [ORG, at(DAY)]);
    await send("new", "1799", 3 * DAY);
    await rows("insert into instagram_rules (organization_id, kind) values ($1, 'comment')", [ORG]);
    await askDeletion();
    expect(await rows("select person_id from instagram_rule_sends")).toEqual([{ person_id: "new" }]);
    expect(await count("instagram_rules")).toBe(1);
    expect(await connection()).toMatchObject({ ig_user_id: "1799", status: "CONNECTED" });
  });

  it("leaves no notice that names a customer whose chat a batch passed over", async () => {
    await rows("insert into notifications (organization_id, type, title, body, entity_type, entity_id) values ($1, 'instagram.needs_you', 't', '@asha.k wants to talk', 'instagram_chat', $2)", [ORG, chatId]);
    // As when another run holds the row: the batches find nothing to delete.
    const real = mocks.db as { rpc: (name: string, args: Record<string, unknown>) => Promise<unknown> };
    const rpc = real.rpc;
    vi.spyOn(real, "rpc").mockImplementation(async (name, args) => (name === "instagram_delete_chats" ? { data: 0, error: null } : rpc(name, args)));
    await askDeletion();
    expect(await connection()).toBeUndefined();
    expect(await count("notifications")).toBe(0);
  });

  it("finishes requests behind more than a page that keep failing", async () => {
    for (let n = 0; n < 25; n += 1) {
      const [org] = await rows<{ id: string }>("insert into organizations (id, name) values (gen_random_uuid(), 'Shop') returning id");
      await rows("insert into instagram_connections (organization_id, ig_user_id, status, deletion_code) values ($1, $2, 'DISCONNECTED', 'code')", [org.id, `deleted:${n}`]);
    }
    const tried = new Set<unknown>();
    const real = mocks.db as { rpc: (name: string, args: Record<string, unknown>) => Promise<unknown> };
    const rpc = real.rpc;
    vi.spyOn(real, "rpc").mockImplementation(async (name, args) => {
      if (name !== "instagram_delete_chats" || !args.p_connection) return rpc(name, args);
      tried.add(args.p_connection);
      return { data: null, error: { code: "XX000" } };
    });
    await runInstagramSweep(db());
    expect(tried.size).toBe(25);
  }, 20_000);

  it("deauthorize stops automation and keeps chats", async () => {
    await says("Hello?", { ago: 2 * MINUTE });
    await pg.exec("update instagram_chats set reply_due_at = now() - interval '1 minute' where reply_due_at is not null");
    const response = await deauthorize(callback("deauthorize", `signed_request=${signed(OWNER)}`));
    expect(response.status).toBe(200);
    expect(await connection()).toMatchObject({ status: "DISCONNECTED", encrypted_token: null, ai_on: false, comments_on: false, stories_on: false, username: "demoshop" });
    expect(await connection(OTHER_ORG)).toMatchObject({ status: "CONNECTED", ai_on: true });
    expect(await count("instagram_messages")).toBe(1);
    expect(await runInstagramSweep(db())).toMatchObject({ replies: 0 });
    expect(meta.sent).toEqual([]);
  });
});
