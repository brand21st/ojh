import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { permissionForTenantRoute } from "@/lib/api/v1-permissions";
import type { ChatFetch } from "@/modules/agent-core/loop";
import type { Permission } from "@/types/domain";

/** Real tables, store, counters and Instagram client. The AI is scripted and Meta is a stand-in. */
vi.hoisted(() => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-key-test-key-test-key-test-key";
});
const holder = vi.hoisted(() => ({ db: null as unknown, ai: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => holder.db, hasAdminClient: () => true }));
vi.mock("@/lib/auth/urls", async (original) => ({ ...(await original<object>()), publicAppOrigin: () => "https://www.postbus.in" }));
vi.mock("@/modules/openrouter/platform-config", async (original) => ({
  ...(await original<object>()),
  getPlatformOpenRouterConfig: async () => ({ enabled: true, apiKey: "test" }),
}));
vi.mock("@/modules/agent-core/loop", async (original) => ({
  ...(await original<object>()),
  openRouterFetch: (): ChatFetch => (...args) => (holder.ai as ChatFetch)(...args),
}));

import { dispatchTenantRoutes } from "@/lib/api/v1/dispatch";
import { InstagramError } from "@/modules/instagram/client";
import { beginSend, finishSend } from "@/modules/instagram/chats";
import { instagramMenu, instagramNotificationHref } from "@/modules/instagram/menu";
import { ORG, OTHER_ORG, addCoupon, addProduct, createShopDb, pretendMeta, resetShops, scriptedChat } from "@/modules/instagram/reply.testkit";

const ASHA = "40000000-0000-4000-8000-0000000000a1";
const NOBODY = "40000000-0000-4000-8000-0000000000ff";
const COUPON = (n: number) => `50000000-0000-4000-8000-00000000000${n}`;
const ROUTES = [
  ["GET", "instagram"], ["POST", "instagram/connect"], ["POST", "instagram/disconnect"], ["PATCH", "instagram/settings"], ["POST", "instagram/try"],
  ["GET", "instagram/stats"], ["GET", "instagram/chats"], ["GET", `instagram/chats/${ASHA}`], ["PATCH", `instagram/chats/${ASHA}`], ["POST", `instagram/chats/${ASHA}/messages`],
  ["GET", "instagram/campaigns"], ["POST", "instagram/campaigns"], ["GET", `instagram/campaigns/${ASHA}`], ["PATCH", `instagram/campaigns/${ASHA}`], ["DELETE", `instagram/campaigns/${ASHA}`],
  ["POST", `instagram/campaigns/${ASHA}/launch`], ["GET", "instagram/media"], ["GET", "instagram/products"],
  ["GET", `instagram/campaigns/${ASHA}/report`], ["GET", "instagram/analytics"], ["GET", "instagram/analytics/export"],
  ["GET", "instagram/stories"], ["PUT", "instagram/stories/link"], ["PUT", "instagram/stories/mention"],
] as const;
let pg: PGlite;
let admin: SupabaseClient;
let meta: ReturnType<typeof pretendMeta>;

const member = (permissions: Permission[] = ["integrations.manage", "instagram.chat"], organizationId = ORG): TenantContext => ({
  userId: ASHA, email: null, fullName: null, organizationId, organizationName: "Shop", role: "OPERATOR", permissions,
});
const operator = () => member(["instagram.chat"]);
function call(method: string, address: string, body?: unknown, ctx = member()) {
  const [path] = address.split("?");
  const request = new NextRequest(`https://www.postbus.in/api/v1/${address}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  // The signed-in client must never be used: the tables are closed to it.
  return dispatchTenantRoutes(request, {} as SupabaseClient, ctx, { key: `${method} ${path}`, path, method, slugs: path.split("/") });
}
const save = (body: unknown) => call("PATCH", "instagram/settings", body);
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const row = async (org = ORG) => (await rows("select * from instagram_connections where organization_id = $1", [org]))[0];

beforeAll(async () => {
  ({ pg, admin } = await createShopDb());
  await pg.exec(readFileSync("supabase/migrations/20261023101000_shared_rate_limit.sql", "utf8"));
  await pg.exec("alter table orders add column if not exists total_amount numeric, add column if not exists payment_mode text, add column if not exists payment_status text, add column if not exists metadata jsonb");
  // Whether an order counts can depend on these.
  await pg.exec(`
    create table audit_logs (id bigserial primary key, organization_id uuid, actor_id uuid, action text, entity_type text, entity_id text, after jsonb);
    create table idempotency_keys (organization_id uuid, key text, request_hash text, response jsonb, primary key (organization_id, key));
  `);
  for (const file of ["20261120090000_merchant_razorpay_payments.sql", "20261120100000_merchant_cashfree_payments.sql"]) {
    await pg.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
  }
  await pg.query("insert into profiles(id) values ($1)", [ASHA]);
  holder.db = admin;
}, 90_000);
afterAll(() => pg.close());
beforeEach(async () => {
  vi.stubEnv("INSTAGRAM_ENABLED", "true");
  vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", `${ORG},${OTHER_ORG}`);
  vi.stubEnv("INSTAGRAM_APP_ID", "990602627938098");
  vi.stubEnv("INSTAGRAM_APP_SECRET", "private-app-secret");
  vi.stubEnv("STOREFRONT_SUBDOMAINS_ENABLED", "false");
  await resetShops(pg);
  await pg.exec("delete from rate_limit_buckets; update instagram_connections set ai_on = false");
  await addProduct(pg, "Cotton Kurta", { price: 650 });
  await addProduct(pg, "Rival Kurta", { org: OTHER_ORG, price: 640 });
  meta = pretendMeta();
  vi.stubGlobal("fetch", meta.fetch);
  holder.ai = scriptedChat().chat;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Meta's answers to a request for posts, in order. */
function pretendPosts(...answers: Array<Record<string, unknown> | "offline">) {
  const asked: URL[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(new URL(url));
    const answer = answers.shift();
    if (!answer || answer === "offline") throw new TypeError("offline");
    return new Response(JSON.stringify(answer), { status: answer.error ? 400 : 200 });
  });
  return asked;
}
const metaPost = (id: string, over: Record<string, unknown> = {}) => ({
  id, permalink: `https://www.instagram.com/reel/${id}/`, media_type: "VIDEO", thumbnail_url: `https://cdn.test/${id}.jpg`, caption: `About ${id}`, timestamp: "2026-12-20T10:00:00+0000", ...over,
});

describe("Instagram API", () => {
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
        tone: "friendly", shopFacts: "", couponIds: [], pauseReason: null, insightsAllowed: false,
      },
      freeReplies: { left: 100, total: 100 },
      storeProblem: null,
      billing: "credits",
      replyPrice: null,
    });
    await pg.exec("delete from instagram_connections");
    expect(await call("GET", "instagram")).toEqual({ connection: null, freeReplies: null, storeProblem: null, billing: null, replyPrice: null });
  });

  it("says what really pays for a reply, and nothing when that cannot be read", async () => {
    const billing = async () => ((await call("GET", "instagram")) as { billing: string | null }).billing;
    const mode = (body: string) => pg.exec(`create or replace function wallet_ai_mode(p_org uuid) returns text language plpgsql as $$ begin ${body} end $$`);
    vi.stubEnv("WALLET_ENABLED", "true");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      // The wallet is on for PostBus, but this workspace still pays with credits.
      await mode("return 'legacy';");
      expect(await billing()).toBe("credits");
      await mode("return 'wallet';");
      expect(await billing()).toBe("wallet");
      // Without a price function the price is not known. What pays is.
      expect(await call("GET", "instagram")).toMatchObject({ replyPrice: null });
      await pg.exec("create function wallet_ai_quote(p_org uuid, p_feature text) returns jsonb language sql as $$ select '{\"status\":\"OK\",\"chargeMicros\":\"300000\",\"affordable\":false}'::jsonb $$");
      expect(await call("GET", "instagram")).toMatchObject({ billing: "wallet", replyPrice: "300000" });
      await mode("raise exception 'down';");
      expect(await billing()).toBeNull();
    } finally {
      await pg.exec("drop function if exists wallet_ai_mode(uuid); drop function if exists wallet_ai_quote(uuid, text)");
    }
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
    for (const [method, path] of [
      ["GET", "instagram"], ["GET", "instagram/chats"], ["POST", "instagram/chats/1/messages"], ["PATCH", "instagram/chats/1"], ["GET", "instagram/stats"],
      ["GET", "instagram/campaigns"], ["GET", "instagram/campaigns/1"], ["GET", "instagram/campaigns/1/report"], ["GET", "instagram/analytics"], ["GET", "instagram/analytics/export"],
    ]) {
      expect(needs(method, path)).toBe("instagram.chat");
    }
    for (const [method, path] of [
      ["POST", "instagram"], ["POST", "instagram/connect"], ["POST", "instagram/disconnect"], ["PATCH", "instagram/settings"], ["POST", "instagram/try"],
      ["GET", "instagram/stories"], ["PUT", "instagram/stories/link"], ["PUT", "instagram/stories/mention"],
      ["GET", "instagram/media"], ["GET", "instagram/products"], ["POST", "instagram/campaigns"], ["PATCH", "instagram/campaigns/1"], ["DELETE", "instagram/campaigns/1"],
      ...["launch", "pause", "resume", "end", "archive"].map((action) => ["POST", `instagram/campaigns/1/${action}`]),
    ]) {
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
    await pg.exec("update customer_order_links set status = 'ACTIVE'");
    await pg.query("update products set store_visible = false where organization_id = $1", [ORG]);
    expect(await call("GET", "instagram")).toMatchObject({ storeProblem: "no_products" });
    await expect(save({ aiOn: true })).rejects.toEqual(refusal("no_products"));
    expect(await row()).toMatchObject({ ai_on: false });
    // Turning it off and saving other settings must still work.
    await save({ aiOn: false, tone: "short" });
    await pg.exec("update products set store_visible = true");
    expect(await save({ aiOn: true })).toMatchObject({ connection: { aiOn: true, tone: "short", commentsOn: false } });
    expect(await row(OTHER_ORG)).toMatchObject({ ai_on: false });
  });

  it("saves only what was sent, with limits", async () => {
    await addCoupon(pg, "GOOD", { id: COUPON(1) });
    await addCoupon(pg, "RESTING", { id: COUPON(2), status: "PAUSED" });
    await addCoupon(pg, "OVER", { id: COUPON(3), ends_at: new Date(Date.now() - 86_400_000).toISOString() });
    await addCoupon(pg, "RIVAL", { id: COUPON(4), organization_id: OTHER_ORG });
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
    expect(await row(OTHER_ORG)).toMatchObject({ status: "CONNECTED", encrypted_token: expect.any(String) });
    await expect(save({ tone: "short" })).rejects.toMatchObject({ status: 409 });
  });

  it("does not turn anything on again while the account's data is being deleted", async () => {
    await pg.query("update instagram_connections set deletion_code = 'code' where organization_id = $1", [ORG]);
    await expect(save({ aiOn: true })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("is being deleted") });
    expect(await row()).toMatchObject({ ai_on: false });
    await pg.exec("update instagram_connections set deletion_code = null");
    expect(await save({ aiOn: true })).toMatchObject({ connection: { aiOn: true } });
  });
});

// ---------------------------------------------------------------- chats

let mids = 0;
const HOUR = 3_600_000;
async function newChat(org = ORG, username = "asha.k") {
  const [made] = await rows<{ id: string }>(
    "insert into instagram_chats (organization_id, connection_id, customer_igsid, username) select $1, id, $2, $3 from instagram_connections where organization_id = $1 returning id",
    [org, `c-${(mids += 1)}`, username]
  );
  return made.id;
}
async function says(chatId: string, sender: "customer" | "ai" | "seller", text: string | null, { ago = 0, org = ORG, media = null }: { ago?: number; org?: string; media?: string | null } = {}) {
  const { error } = await admin.rpc("instagram_save_message", {
    p_org: org, p_chat: chatId, p_sender: sender, p_status: sender === "customer" ? "received" : "sent",
    p_at: new Date(Date.now() - ago).toISOString(), p_text: text, p_media: media, p_mid: `m-${(mids += 1)}`,
  });
  if (error) throw new Error(error.message);
}
const chatRow = async (id: string) => (await rows("select * from instagram_chats where id = $1", [id]))[0];
const reply = (id: string, text: string, requestId: string, ctx = operator()) => call("POST", `instagram/chats/${id}/messages`, { text, requestId }, ctx);
const ONE = "request-0000-0001";
const TWO = "request-0000-0002";

type List = { items: Array<{ id: string; waiting: boolean; aiState: string; preview: { sender: string; text: string | null } | null }>; next: string | null };
const list = async (query = "", ctx = operator()) => (await call("GET", `instagram/chats${query}`, undefined, ctx)) as List;

describe("answering a chat", () => {
  it("sends a seller reply once per requestId and pauses the AI", async () => {
    const id = await newChat();
    await says(id, "customer", "Is it cotton?");
    const both = await Promise.all([reply(id, " Yes, pure cotton. ", ONE), reply(id, "Yes, pure cotton.", ONE)]);
    expect(await reply(id, "Yes, pure cotton.", ONE)).toEqual({ status: "sent" });
    expect(meta.sent.map(({ text }) => text)).toEqual(["Yes, pure cotton."]);
    // The second press may arrive while the first is still on its way.
    expect(both).toContainEqual({ status: "sent" });
    expect(await rows("select sender, sent_by, send_status from instagram_messages where direction = 'outbound'")).toEqual([{ sender: "seller", sent_by: ASHA, send_status: "sent" }]);
    expect(await chatRow(id)).toMatchObject({ ai_state: "paused", reply_due_at: null });
    expect(await reply(id, "Yes, pure cotton.", TWO)).toEqual({ status: "sent" });
    expect(meta.sent).toHaveLength(2);
  });

  it("never repeats a send without a clear answer, and says so", async () => {
    const id = await newChat();
    await says(id, "customer", "Hi");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    meta.answers.push("lost");
    expect(await reply(id, "Hello", ONE)).toEqual({ status: "unknown" });
    expect(await reply(id, "Hello", ONE)).toEqual({ status: "unknown" });
    expect(meta.sent).toHaveLength(1);
  });

  it("answers a repeated request also after the window has closed", async () => {
    const id = await newChat();
    await says(id, "customer", "Hi");
    await reply(id, "Hello", ONE);
    await pg.exec("update instagram_chats set window_ends_at = now() - interval '1 minute'");
    expect(await reply(id, "Hello", ONE)).toEqual({ status: "sent" });
  });

  it("refuses a seller reply after the window with a pointer to the Instagram app", async () => {
    const id = await newChat();
    await says(id, "customer", "Hi", { ago: 25 * HOUR });
    await expect(reply(id, "Hello", ONE)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Instagram app") });
    expect(meta.sent).toEqual([]);
    expect(await chatRow(id)).toMatchObject({ ai_state: "on" });
  });

  it("sends nothing while access is gone, Instagram asks to slow down, or the text is too long", async () => {
    const id = await newChat();
    await says(id, "customer", "Hi");
    await expect(reply(id, "ക".repeat(334), ONE)).rejects.toMatchObject({ status: 422 });
    await expect(reply(id, "   ", ONE)).rejects.toMatchObject({ name: "ZodError" });
    await expect(reply(id, "Hi", "short")).rejects.toMatchObject({ name: "ZodError" });
    await pg.exec("update instagram_connections set send_after = now() + interval '4 minutes'");
    await expect(reply(id, "Hello", ONE)).rejects.toMatchObject({ status: 429 });
    await pg.exec("update instagram_connections set send_after = null, status = 'RECONNECT_NEEDED'");
    await expect(reply(id, "Hello", ONE)).rejects.toMatchObject({ status: 409, message: "Instagram must be reconnected before anyone can reply here." });
    expect(meta.sent).toEqual([]);
  });

  it("returns 404 for another workspace's chat", async () => {
    const theirs = await newChat(OTHER_ORG);
    await says(theirs, "customer", "Private question", { org: OTHER_ORG });
    for (const id of [theirs, ASHA, "not-an-id"]) {
      await expect(call("GET", `instagram/chats/${id}`)).rejects.toMatchObject({ status: 404 });
      await expect(reply(id, "Hello", ONE)).rejects.toMatchObject({ status: 404 });
      await expect(call("PATCH", `instagram/chats/${id}`, { aiState: "paused" })).rejects.toMatchObject({ status: 404 });
    }
    expect(await chatRow(theirs)).toMatchObject({ ai_state: "on" });
    expect(meta.sent).toEqual([]);
    expect((await list()).items).toEqual([]);
  });

  it("pauses AI and turns it back on, and Pause never weakens Needs you", async () => {
    const id = await newChat();
    await says(id, "customer", "Hi");
    const change = (aiState: string) => call("PATCH", `instagram/chats/${id}`, { aiState }, operator());
    expect(await change("paused")).toEqual({ aiState: "paused" });
    expect(await change("on")).toEqual({ aiState: "on" });
    await pg.exec("update instagram_chats set ai_state = 'needs_you'");
    expect(await change("paused")).toEqual({ aiState: "needs_you" });
    expect(await change("on")).toEqual({ aiState: "on" });
    await expect(change("needs_you")).rejects.toMatchObject({ name: "ZodError" });
  });

  it("keeps Needs you when the AI hands over while Pause is on its way", async () => {
    const id = await newChat();
    await says(id, "customer", "Hi");
    // The handover lands after the row was read and before it is changed.
    const from = admin.from.bind(admin);
    let raced = false;
    vi.spyOn(admin, "from").mockImplementation(((table: string) => {
      const query = from(table);
      if (table !== "instagram_chats") return query;
      const update = query.update.bind(query);
      query.update = ((values: Record<string, unknown>) => {
        const change = update(values as never);
        const then = change.then.bind(change);
        change.then = ((...args: Parameters<typeof then>) =>
          pg.query("update instagram_chats set ai_state = 'needs_you' where id = $1", [id]).then(() => ((raced = true), then(...args)))) as typeof change.then;
        return change;
      }) as typeof query.update;
      return query;
    }) as typeof admin.from);
    expect(await call("PATCH", `instagram/chats/${id}`, { aiState: "paused" }, operator())).toEqual({ aiState: "needs_you" });
    expect(raced).toBe(true);
    expect(await chatRow(id)).toMatchObject({ ai_state: "needs_you" });
  });

  it("lets an operator read chats but not change settings", async () => {
    const id = await newChat();
    await says(id, "customer", "Hi");
    expect((await list()).items).toHaveLength(1);
    expect(await call("GET", `instagram/chats/${id}`, undefined, operator())).toMatchObject({ id });
    for (const [method, path, body] of [["PATCH", "instagram/settings", { aiOn: false }], ["POST", "instagram/try", { question: "Hi" }], ["POST", "instagram/disconnect", {}], ["POST", "instagram/connect", {}]] as const) {
      await expect(call(method, path, body, operator())).rejects.toMatchObject({ status: 403 });
    }
    const viewer = member(["orders.read"]);
    for (const path of ["instagram", "instagram/chats", `instagram/chats/${id}`, "instagram/stats"]) {
      await expect(call("GET", path, undefined, viewer)).rejects.toMatchObject({ status: 403 });
    }
    await expect(reply(id, "Hello", ONE, viewer)).rejects.toMatchObject({ status: 403 });
  });
});

describe("the chat list", () => {
  it("filters by who must act, and shows the last message", async () => {
    const [answered, waiting, needsYou, refused] = [await newChat(ORG, "a"), await newChat(ORG, "b"), await newChat(ORG, "c"), await newChat(ORG, "d")];
    await says(answered, "customer", "Hi", { ago: 9000 });
    await says(answered, "ai", "Hello!", { ago: 8000 });
    await says(waiting, "customer", "Price?", { ago: 7000 });
    await says(needsYou, "customer", "Refund", { ago: 6000 });
    await says(needsYou, "ai", "I'll ask the shop to reply here.", { ago: 5000 });
    await pg.query("update instagram_chats set ai_state = 'needs_you' where id = $1", [needsYou]);
    await says(refused, "customer", "Anyone?", { ago: 4000 });
    // A message Instagram refused did not answer the customer.
    const failed = await beginSend(admin, { organizationId: ORG, chatId: refused, sender: "seller", text: "Yes", cards: null });
    await finishSend(admin, ORG, failed, { failed: new InstagramError("no", "rejected") });

    const all = await list();
    expect(all.items.map(({ id }) => id)).toEqual([refused, needsYou, waiting, answered]);
    expect(all.items[2]).toMatchObject({ waiting: true, aiState: "on", preview: { sender: "customer", text: "Price?" } });
    expect(all.items[3]).toMatchObject({ waiting: false, preview: { sender: "ai", text: "Hello!" } });
    expect((await list("?filter=needs_you")).items.map(({ id }) => id)).toEqual([needsYou]);
    expect((await list("?filter=waiting")).items.map(({ id }) => id)).toEqual([refused, waiting]);
    await expect(list("?filter=mine")).rejects.toMatchObject({ name: "ZodError" });
  });

  it("goes on after the last chat shown, also when many have the same time", async () => {
    const ids: string[] = [];
    for (let index = 0; index < 35; index += 1) ids.push(await newChat());
    await pg.query("update instagram_chats set last_message_at = '2026-12-25T10:00:00.123456Z' where organization_id = $1", [ORG]);
    const first = await list();
    expect(first.items).toHaveLength(30);
    const second = await list(`?before=${encodeURIComponent(first.next!)}`);
    expect(second.items).toHaveLength(5);
    expect(second.next).toBeNull();
    expect(new Set([...first.items, ...second.items].map(({ id }) => id))).toEqual(new Set(ids));
    await expect(list("?before=yesterday")).rejects.toMatchObject({ status: 422 });
  });

  it("shows a pause that ended by itself as on, and an unfinished send as unclear", async () => {
    const id = await newChat();
    await says(id, "customer", "Hi", { ago: 30 * HOUR });
    await says(id, "seller", "Hello", { ago: 29 * HOUR });
    await beginSend(admin, { organizationId: ORG, chatId: id, sender: "ai", text: null, cards: [{ title: "Saree", subtitle: "₹1,499", imageUrl: null, url: "https://www.postbus.in/ig/abc" }] });
    await pg.exec("update instagram_messages set created_at = now() - interval '3 minutes' where send_status = 'sending'");
    const chat = (await call("GET", `instagram/chats/${id}`)) as { aiState: string; windowOpen: boolean; messages: Array<Record<string, unknown>> };
    expect(chat).toMatchObject({ aiState: "on", windowOpen: false });
    expect(chat.messages.map(({ sender, status }) => [sender, status])).toEqual([["customer", "received"], ["seller", "sent"], ["ai", "unknown"]]);
    // A tap on the real link would count as a customer's.
    expect(chat.messages[2].cards).toEqual([{ title: "Saree", subtitle: "₹1,499", imageUrl: null }]);
  });
});

describe("numbers, pauses and Try it", () => {
  it("gives the numbers for the period asked", async () => {
    await says(await newChat(), "customer", "Hi", { ago: 20 * 24 * HOUR });
    expect(await call("GET", "instagram/stats?days=30")).toEqual({ days: 30, chats: 1, taps: 0, orders: 0, sales: 0 });
    expect(await call("GET", "instagram/stats?days=7")).toMatchObject({ days: 7, chats: 0 });
    expect(await call("GET", "instagram/stats")).toMatchObject({ days: 30 });
    await expect(call("GET", "instagram/stats?days=365")).rejects.toMatchObject({ name: "ZodError" });
  });

  it("hides a pause whose cause is gone, and shows an ended plan at once", async () => {
    const reason = async () => ((await call("GET", "instagram")) as { connection: { pauseReason: string | null } }).connection.pauseReason;
    const pause = (value: string) => pg.query("update instagram_connections set pause_reason = $2 where organization_id = $1", [ORG, value]);
    for (const old of ["plan", "daily_cap", "credits"]) {
      await pause(old);
      expect(await reason(), old).toBeNull();
    }
    await pg.query("insert into instagram_free_replies (organization_id, monthly_replies) values ($1, 0)", [ORG]);
    expect(await reason()).toBe("credits");
    await pg.query("update organizations set ai_credits_balance = 5 where id = $1", [ORG]);
    expect(await reason()).toBeNull();
    await pause("daily_cap");
    await pg.query(
      `insert into instagram_reply_usage (key, organization_id, month, day, kind, state)
       select 'k' || n, $1, to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM'), (now() at time zone 'Asia/Kolkata')::date, 'free', 'sent' from generate_series(1, 1000) n`,
      [ORG]
    );
    expect(await reason()).toBe("daily_cap");
    await pg.query("update instagram_connections set pause_reason = null where organization_id = $1", [ORG]);
    await pg.query("update subscriptions set current_period_end = now() - interval '9 days' where organization_id = $1", [ORG]);
    expect(await reason()).toBe("plan");
  });

  it("limits Try it to 20 a day and creates no message, click or charge", async () => {
    const saree = await addProduct(pg, "Green Saree", { price: 1499 });
    const ai = scriptedChat({ tool: "search_products", args: { query: "green saree" } }, { tool: "show_products", args: { productIds: [saree] } }, "The Green Saree is ₹1,499.");
    holder.ai = ai.chat;
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await call("POST", "instagram/try", { question: "Green saree? Call 9876543210" })).toEqual({
      text: "Hi! I'm Demo Shop's automated assistant.\nThe Green Saree is ₹1,499.",
      cards: [expect.objectContaining({ title: "Green Saree", subtitle: "₹1,499 · In stock" })],
      handover: null,
    });
    expect(JSON.stringify(ai.bodies)).not.toContain("9876543210");

    let asked = 1;
    holder.ai = (async () => {
      asked += 1;
      return { choices: [{ message: { content: "Yes." } }], usage: {}, model: "test-model" };
    }) as unknown as ChatFetch;
    const results = await Promise.allSettled(Array.from({ length: 24 }, () => call("POST", "instagram/try", { question: "Hi" })));
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(19);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { status: 429 } });
    expect(asked).toBe(20);
    await expect(call("POST", "instagram/try", { question: "Hi" }, member(undefined, OTHER_ORG))).resolves.toMatchObject({ text: expect.stringContaining("Yes.") });
    for (const table of ["instagram_chats", "instagram_messages", "instagram_clicks", "instagram_reply_usage", "ai_credit_ledger"]) {
      expect(await rows(`select 1 from ${table}`), table).toEqual([]);
    }
    expect(meta.sent).toEqual([]);
  });

  it("refuses Try it only for an ended plan, before a try is used or the AI is asked", async () => {
    const ask = () => call("POST", "instagram/try", { question: "Hi" });
    const ai = scriptedChat("Hello.");
    holder.ai = ai.chat;
    await pg.query("update instagram_connections set pause_reason = 'credits' where organization_id = $1", [ORG]);
    await pg.query("insert into instagram_free_replies (organization_id, monthly_replies) values ($1, 0)", [ORG]);
    await expect(ask()).resolves.toMatchObject({ text: expect.stringContaining("Hello.") });
    await pg.exec("delete from rate_limit_buckets");
    const asked = ai.bodies.length;
    await pg.query("update subscriptions set current_period_end = now() - interval '9 days' where organization_id = $1", [ORG]);
    await expect(ask()).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Choose a plan") });
    expect(ai.bodies).toHaveLength(asked);
    expect(await rows("select 1 from rate_limit_buckets")).toEqual([]);
  });

  it("asks the AI nothing when the limit cannot be checked, the store is closed or no account is connected", async () => {
    const ask = () => call("POST", "instagram/try", { question: "Hi" });
    await pg.exec("alter table rate_limit_buckets rename to elsewhere");
    await expect(ask()).rejects.toThrow(/limit/);
    await pg.exec("alter table elsewhere rename to rate_limit_buckets; update storefront_settings set published = false");
    await expect(ask()).rejects.toMatchObject({ status: 422, details: { reason: "unpublished" } });
    await pg.exec("update storefront_settings set published = true; update instagram_connections set status = 'DISCONNECTED'");
    await expect(ask()).rejects.toMatchObject({ status: 409 });
  });
});

describe("campaigns", () => {
  type Detail = { id: string; status: string; updatedAt: string; current: boolean; chosenPosts: Array<Record<string, unknown>>; chosenProducts: Array<Record<string, unknown>> };
  type Row = { id: string; name: string; status: string; current: boolean; products: { total: number; notForSale: string[] } | null };
  type View = { campaigns: Row[]; repliesWaitUntil: string | null };
  let kurta: string;
  const input = (over: Record<string, unknown> = {}) => ({
    name: "Onam sarees", posts: ["p1"], words: ["price"], products: { mode: "pick", ids: [kurta] }, message: "Here it is", publicReplies: [], startsAt: null, endsAt: null, ...over,
  });
  const create = async (over: Record<string, unknown> = {}, ctx = member()) => (await call("POST", "instagram/campaigns", input(over), ctx)) as Detail;
  /** A launch names the version that was saved. */
  const act = async (id: string, action: string, ctx = member()) => {
    const [saved] = await rows<{ at: string }>("select to_json(updated_at) #>> '{}' as at from instagram_campaigns where id::text = $1", [id]);
    return (await call("POST", `instagram/campaigns/${id}/${action}`, action === "launch" ? { updatedAt: saved?.at ?? new Date().toISOString() } : undefined, ctx)) as Detail;
  };
  const campaigns = async (query = "", ctx = operator()) => (await call("GET", `instagram/campaigns${query}`, undefined, ctx)) as View;
  beforeEach(async () => {
    [{ id: kurta }] = await rows<{ id: string }>("select id from products where name = 'Cotton Kurta'");
  });

  it("lets a chat member read campaigns but not change them", async () => {
    const { id } = await create();
    expect((await campaigns()).campaigns).toMatchObject([{ id, name: "Onam sarees", status: "draft", current: true, dmed: 0, sales: 0, products: { total: 1, notForSale: [] } }]);
    expect(await call("GET", `instagram/campaigns/${id}`, undefined, operator())).toMatchObject({ id, words: ["price"], chosenProducts: [{ name: "Cotton Kurta" }] });
    for (const [method, path, body] of [
      ["POST", "instagram/campaigns", input()], ["PATCH", `instagram/campaigns/${id}`, input()], ["DELETE", `instagram/campaigns/${id}`, undefined], ["GET", "instagram/media", undefined], ["GET", "instagram/products", undefined],
      ...["launch", "pause", "resume", "end", "archive"].map((action) => ["POST", `instagram/campaigns/${id}/${action}`, undefined] as const),
    ] as const) {
      await expect(call(method, path, body, operator())).rejects.toMatchObject({ status: 403 });
    }
    await expect(campaigns("", member(["orders.read"]))).rejects.toMatchObject({ status: 403 });
    expect(await rows("select name, launched_at from instagram_campaigns")).toEqual([{ name: "Onam sarees", launched_at: null }]);
  });

  it("returns 404 for another workspace's campaign", async () => {
    const { id, updatedAt } = await create();
    const rival = member(undefined, OTHER_ORG);
    const [{ id: theirs }] = await rows<{ id: string }>("select id from products where name = 'Rival Kurta'");
    const change = input({ products: { mode: "pick", ids: [theirs] }, updatedAt });
    for (const [ctx, target] of [[rival, id], [member(), NOBODY], [member(), "not-an-id"]] as const) {
      await expect(call("GET", `instagram/campaigns/${target}`, undefined, ctx)).rejects.toMatchObject({ status: 404 });
      await expect(call("PATCH", `instagram/campaigns/${target}`, change, ctx)).rejects.toMatchObject({ status: 404 });
      await expect(call("DELETE", `instagram/campaigns/${target}`, undefined, ctx)).rejects.toMatchObject({ status: 404 });
      for (const action of ["launch", "pause", "resume", "end", "archive"]) await expect(act(target, action, ctx)).rejects.toMatchObject({ status: 404 });
    }
    expect((await campaigns("", rival)).campaigns).toEqual([]);
    expect((await campaigns()).campaigns).toMatchObject([{ id, status: "draft" }]);
    // Their products stay theirs too.
    expect(await call("GET", `instagram/products?ids=${theirs}`)).toMatchObject([{ id: theirs, state: "deleted", name: null }]);
  });

  it("returns 404 when Instagram is off for the workspace", async () => {
    const { id } = await create();
    vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", OTHER_ORG);
    await expect(campaigns()).rejects.toMatchObject({ status: 404 });
    await expect(act(id, "launch")).rejects.toMatchObject({ status: 404 });
    await expect(call("GET", "instagram/media")).rejects.toMatchObject({ status: 404 });
    expect(await rows("select launched_at from instagram_campaigns")).toEqual([{ launched_at: null }]);
  });

  it("answers every change with the campaign as it is now", async () => {
    const draft = await create();
    expect(draft).toMatchObject({ status: "draft", current: true, posts: ["p1"], chosenPosts: [{ id: "p1", caption: null, missingAt: null }], chosenProducts: [{ id: kurta, name: "Cotton Kurta", price: "₹650", state: "for_sale" }] });
    expect(await act(draft.id, "launch")).toMatchObject({ status: "active" });
    expect(await row()).toMatchObject({ comments_on: true });
    expect(await act(draft.id, "pause")).toMatchObject({ status: "paused" });
    const resumed = await act(draft.id, "resume");
    expect(resumed).toMatchObject({ status: "active" });
    expect(await call("PATCH", `instagram/campaigns/${draft.id}`, input({ message: "New words", posts: "all", updatedAt: resumed.updatedAt }))).toMatchObject({ message: "New words", chosenPosts: [] });
    expect(await act(draft.id, "end")).toMatchObject({ status: "ended" });
    expect(await act(draft.id, "archive")).toMatchObject({ status: "archived" });
    const other = await create();
    expect(await call("DELETE", `instagram/campaigns/${other.id}`)).toEqual({ deleted: true });
    await expect(act(draft.id, "delete")).rejects.toMatchObject({ status: 404 });
    await expect(create({ message: "x".repeat(301) })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("does not write over a change that someone else made since the editor was opened", async () => {
    const opened = await create();
    const theirs = (await call("PATCH", `instagram/campaigns/${opened.id}`, input({ message: "Theirs", updatedAt: opened.updatedAt }))) as Detail;
    const mine = (updatedAt?: string) => call("PATCH", `instagram/campaigns/${opened.id}`, input({ message: "Mine", updatedAt }));
    await expect(mine(opened.updatedAt)).rejects.toMatchObject({ status: 409, details: { reason: "changed" } });
    await expect(mine()).rejects.toMatchObject({ name: "ZodError" });
    expect(await call("GET", `instagram/campaigns/${opened.id}`)).toMatchObject({ message: "Theirs" });
    expect(await mine(theirs.updatedAt)).toMatchObject({ message: "Mine" });
  });

  it("launches only what was saved, and creates one draft for one id", async () => {
    const id = "50000000-0000-4000-8000-000000000001";
    const opened = await create({ id });
    expect(opened.id).toBe(id);
    await expect(create({ id })).rejects.toMatchObject({ status: 409, details: { reason: "changed" } });
    await expect(create({ id: "x" })).rejects.toMatchObject({ name: "ZodError" });
    await call("PATCH", `instagram/campaigns/${id}`, input({ message: "Theirs", updatedAt: opened.updatedAt }));
    await expect(call("POST", `instagram/campaigns/${id}/launch`, { updatedAt: opened.updatedAt })).rejects.toMatchObject({ status: 409, details: { reason: "changed" } });
    await expect(call("POST", `instagram/campaigns/${id}/launch`)).rejects.toMatchObject({ name: "ZodError" });
    // Stopping needs no version.
    await act(id, "launch");
    expect(await call("POST", `instagram/campaigns/${id}/pause`)).toMatchObject({ status: "paused", message: "Theirs" });
  });

  it("names the products of a campaign that customers cannot buy, and archived campaigns only when asked", async () => {
    const sold = await addProduct(pg, "Silk Saree", { stock: 0 });
    const hidden = await addProduct(pg, "Old Dupatta");
    await pg.query("update products set store_visible = false where id = $1", [hidden]);
    const { id } = await create({ products: { mode: "pick", ids: [kurta, sold, hidden] } });
    const ai = await create({ name: "By AI", products: { mode: "ai" } });
    expect((await campaigns()).campaigns.map(({ products }) => products)).toEqual([null, { total: 3, notForSale: ["Silk Saree", "Old Dupatta"] }]);
    expect(await call("GET", `instagram/products?ids=${sold},${kurta},${NOBODY}`)).toMatchObject([
      { id: sold, name: "Silk Saree", price: "₹1,499", state: "sold_out" }, { id: kurta, state: "for_sale" }, { id: NOBODY, state: "deleted" },
    ]);
    await expect(call("GET", "instagram/products?ids=x")).rejects.toMatchObject({ name: "ZodError" });
    await pg.query("insert into instagram_campaign_sends (organization_id, connection_id, campaign_id, media_id, comment_id, person_id, state) select $1, connection_id, id, 'p1', 'c' || id, 'person', 'sent' from instagram_campaigns where id = $2", [ORG, id]);
    await act(id, "archive");
    expect((await campaigns()).campaigns.map((item) => item.id)).toEqual([ai.id]);
    expect((await campaigns("?archived=1")).campaigns).toMatchObject([{ id, status: "archived", dmed: 1, orders: 0, current: true }]);
    expect((await campaigns("?archived=1", member(undefined, OTHER_ORG))).campaigns).toEqual([]);
  });

  it("marks campaigns of an earlier account, and says until when replies wait", async () => {
    const { id } = await create();
    expect(await campaigns()).toMatchObject({ repliesWaitUntil: null });
    const until = new Date(Date.now() + HOUR).toISOString();
    await pg.query("update instagram_connections set comments_after = $2 where organization_id = $1", [ORG, until]);
    expect(await campaigns()).toMatchObject({ repliesWaitUntil: until });
    await pg.query("update instagram_connections set status = 'DISCONNECTED' where organization_id = $1", [ORG]);
    await pg.query("insert into instagram_connections (organization_id, ig_user_id, username, status) values ($1, '1799', 'newshop', 'CONNECTED')", [ORG]);
    expect(await campaigns()).toMatchObject({ repliesWaitUntil: null, campaigns: [{ id, current: false, products: null }] });
    expect(await call("GET", `instagram/campaigns/${id}`)).toMatchObject({ current: false });
  });

  it("lists posts page by page, and saves them for the campaign", async () => {
    const asked = pretendPosts(
      { data: [metaPost("p2"), metaPost("p1", { permalink: "https://www.instagram.com/p/p1/", caption: undefined })], paging: { cursors: { after: "next-24" }, next: "https://more" } },
      { data: [metaPost("p0")], paging: { cursors: { after: "end" } } }
    );
    expect(await call("GET", "instagram/media")).toEqual({
      posts: [
        { id: "p2", permalink: "https://www.instagram.com/reel/p2/", thumbnailUrl: "https://cdn.test/p2.jpg", caption: "About p2", isReel: true, postedAt: expect.stringMatching(/^2026-12-20/), missingAt: null },
        expect.objectContaining({ id: "p1", caption: null, isReel: false }),
      ],
      next: "next-24",
    });
    expect(await call("GET", "instagram/media?after=next-24")).toMatchObject({ posts: [{ id: "p0" }], next: null });
    expect(asked.map((url) => url.searchParams.get("after"))).toEqual([null, "next-24"]);
    await pg.exec("update instagram_posts set missing_at = now() where media_id = 'p2'");
    expect((await create({ posts: ["p0", "p2"] })).chosenPosts).toMatchObject([{ id: "p0", caption: "About p0", missingAt: null }, { id: "p2", caption: "About p2", missingAt: expect.any(String) }]);
  });

  it("says in plain words why the posts are not shown", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    pretendPosts({ error: { code: 4 } }, "offline", { error: { code: 10 } }, { error: { code: 190 } });
    const media = () => call("GET", "instagram/media");
    await expect(media()).rejects.toMatchObject({ status: 429, message: "Instagram is busy with your account. Wait a few minutes, then try again." });
    // Looking at posts must not hold up answers to customers.
    expect(await row()).toMatchObject({ status: "CONNECTED", send_after: null, comments_after: null });
    await expect(media()).rejects.toMatchObject({ status: 422, message: "Instagram did not show your posts just now. Try again in a minute." });
    await expect(media()).rejects.toMatchObject({ status: 409, details: { reason: "reconnect" } });
    expect(await row()).toMatchObject({ status: "CONNECTED" });
    await expect(media()).rejects.toMatchObject({ status: 409, details: { reason: "reconnect" } });
    expect(await row()).toMatchObject({ status: "RECONNECT_NEEDED" });
    // Known now, so Instagram is not asked again.
    await expect(media()).rejects.toMatchObject({ status: 409, details: { reason: "reconnect" } });
    expect(JSON.stringify(log.mock.calls)).not.toContain("token-1784");
  });
});

describe("reports", () => {
  const read = async <T>(path: string, ctx = operator()) => (await call("GET", path, undefined, ctx)) as T;
  type Report = { funnel: Record<string, number>; days: Array<{ day: string }>; posts: Array<{ id: string }>; products: Array<{ name: string }> };
  type Account = { days: number; now: Record<string, number>; campaigns: Array<{ name: string }>; posts: Array<{ id: string }> };
  /** A campaign with one DM an hour ago, whose link was opened and led to an order. */
  async function campaignWithOrder(org: string, name: string, product: string, total: number) {
    const [{ id: connection }] = await rows<{ id: string }>("select id from instagram_connections where organization_id = $1", [org]);
    const [{ id: productId }] = await rows<{ id: string }>("select id from products where name = $1", [product]);
    const [{ id }] = await rows<{ id: string }>(
      "insert into instagram_campaigns(organization_id, connection_id, name, message, post_ids, launched_at) values ($1, $2, $3, 'Hi', array[$4], now() - interval '2 days') returning id",
      [org, connection, name, `post-${name}`]
    );
    const [{ id: send }] = await rows<{ id: string }>(
      "insert into instagram_campaign_sends(organization_id, connection_id, campaign_id, media_id, comment_id, person_id, person_key, state, created_at) values ($1, $2, $3, $4, $5, $5, gen_random_uuid(), 'sent', now() - interval '1 hour') returning id",
      [org, connection, id, `post-${name}`, `comment-${name}`]
    );
    const [{ id: order }] = await rows<{ id: string }>("insert into orders(organization_id, status, payment_mode, payment_status, total_amount, created_at) values ($1, 'IMPORTED', 'COD', 'COD', $2, now()) returning id", [org, total]);
    await rows("insert into instagram_clicks(code, organization_id, product_id, campaign_send_id, tapped_at, last_opened_at, order_id) values ($1, $2, $3, $4, now() - interval '30 minutes', now() - interval '30 minutes', $5)", [`code-${name}`.padEnd(16, "0"), org, productId, send, order]);
    return id;
  }

  it("gives a chat member a campaign's results, for its whole life or for days", async () => {
    const id = await campaignWithOrder(ORG, "Onam", "Cotton Kurta", 650);
    const whole = await read<Report>(`instagram/campaigns/${id}/report`);
    expect(whole).toMatchObject({ funnel: { dmed: 1, tapped: 1, ordered: 1, orders: 1, sales: 650 }, posts: [{ id: "post-Onam", whyMissing: "not_shared" }], products: [{ name: "Cotton Kurta" }] });
    expect(whole.days.length).toBeGreaterThanOrEqual(3);
    const before = await read<Report>(`instagram/campaigns/${id}/report?from=2026-01-01&to=2026-01-31`);
    expect(before).toMatchObject({ funnel: { dmed: 0, sales: 0 } });
    expect(before.days).toHaveLength(31);
    await expect(read(`instagram/campaigns/${id}/report`, member(["orders.read"]))).rejects.toMatchObject({ status: 403 });
  });

  it("refuses a range over 366 days", async () => {
    const id = await campaignWithOrder(ORG, "Onam", "Cotton Kurta", 650);
    const report = (query: string) => read<Report>(`instagram/campaigns/${id}/report?${query}`);
    expect((await report("from=2025-01-01&to=2026-01-01")).days).toHaveLength(366);
    for (const query of ["from=2025-01-01&to=2026-01-02", "from=2026-02-01&to=2026-01-01", "from=2026-02-30&to=2026-03-01", "from=2026-01-01", "to=2026-01-01"]) {
      await expect(report(query)).rejects.toMatchObject({ status: 422 });
    }
    for (const query of ["days=365", "days=0", "days=x"]) {
      await expect(read(`instagram/analytics?${query}`)).rejects.toMatchObject({ name: "ZodError" });
      await expect(read(`instagram/analytics/export?${query}`)).rejects.toMatchObject({ name: "ZodError" });
    }
  });

  it("returns 404 for the report of another workspace's campaign", async () => {
    const id = await campaignWithOrder(ORG, "Onam", "Cotton Kurta", 650);
    for (const [target, ctx] of [[id, member(undefined, OTHER_ORG)], [ASHA, member()], ["not-an-id", member()]] as const) {
      await expect(read(`instagram/campaigns/${target}/report`, ctx)).rejects.toMatchObject({ status: 404 });
    }
    // Only this address, and only to read.
    for (const [method, path] of [["GET", `instagram/campaigns/${id}/report/more`], ["GET", `instagram/campaigns/${id}/launch`], ["POST", `instagram/campaigns/${id}/report`], ["GET", "instagram/analytics/other"]]) {
      expect(await Promise.resolve(call(method, path, method === "POST" ? {} : undefined)).catch((error: { status: number }) => error.status)).toBeOneOf([null, 404]);
    }
  });

  it("gives the same totals as the overview for the same days", async () => {
    await campaignWithOrder(ORG, "Onam", "Cotton Kurta", 650);
    await campaignWithOrder(OTHER_ORG, "Rival", "Rival Kurta", 640);
    await says(await newChat(), "customer", "Hi", { ago: 20 * 24 * HOUR });
    for (const days of [7, 30, 90]) {
      const { days: asked, ...stats } = await read<{ days: number }>(`instagram/stats?days=${days}`);
      expect(await read<Account>(`instagram/analytics?days=${days}`)).toMatchObject({ days: asked, now: stats, campaigns: [{ name: "Onam" }], posts: [{ id: "post-Onam" }] });
    }
    expect(await read<Account>("instagram/analytics")).toMatchObject({ days: 30, now: { chats: 1, taps: 1, orders: 1, sales: 650 } });
  });

  it("exports only this workspace's rows", async () => {
    await campaignWithOrder(ORG, "Onam", "Cotton Kurta", 650);
    await campaignWithOrder(OTHER_ORG, "Rival", "Rival Kurta", 640);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(Date.now()) });
    const india = (daysAgo: number) => new Date(Date.now() + 5.5 * HOUR - daysAgo * 24 * HOUR).toISOString().slice(0, 10);
    try {
      const file = await read<Response>("instagram/analytics/export?days=7");
      expect(file.headers.get("content-type")).toBe("text/csv; charset=utf-8");
      expect(file.headers.get("cache-control")).toBe("no-store");
      expect(file.headers.get("content-disposition")).toBe(`attachment; filename="instagram-results-${india(6)}-to-${india(0)}.csv"`);
      const text = await file.text();
      expect(text).toContain("Onam,Active");
      expect(text).toContain("Post post-Onam");
      expect(text).not.toContain("Rival");
      expect(await (await read<Response>("instagram/analytics/export", member(undefined, OTHER_ORG))).text()).not.toContain("Onam");
    } finally {
      vi.useRealTimers();
    }
    await expect(read("instagram/analytics/export", member(["orders.read"]))).rejects.toMatchObject({ status: 403 });
  });
});

describe("the menu and the bell", () => {
  it("shows the menu item only while open and connected", async () => {
    expect(await instagramMenu(ORG)).toEqual({ open: true, connected: true });
    await pg.exec("update instagram_connections set status = 'RECONNECT_NEEDED'");
    expect(await instagramMenu(ORG)).toEqual({ open: true, connected: true });
    await pg.exec("update instagram_connections set status = 'DISCONNECTED'");
    expect(await instagramMenu(ORG)).toEqual({ open: true, connected: false });
    vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", OTHER_ORG);
    expect(await instagramMenu(ORG)).toEqual({ open: false, connected: false });
    expect(await instagramMenu(undefined)).toEqual({ open: false, connected: false });
  });

  it("shows Instagram notices only to members who may read the chats, and still fills their list", async () => {
    await pg.query("insert into notifications (organization_id, type, title, body, created_at) select $1, 'order.created', 'Order', 'o', now() - interval '1 day' from generate_series(1, 3)", [ORG]);
    await pg.query("insert into notifications (organization_id, type, title, body) select $1, 'instagram.needs_you', 'Needs you', '@asha.k wants to talk' from generate_series(1, 30)", [ORG]);
    const types = async (ctx: TenantContext) => {
      const request = new NextRequest("https://www.postbus.in/api/v1/notifications");
      const { items } = (await dispatchTenantRoutes(request, admin, ctx, { key: "GET notifications", path: "notifications", method: "GET", slugs: ["notifications"] })) as { items: Array<{ type: string }> };
      return items.map((item) => item.type);
    };
    expect(await types(member(["orders.read"]))).toEqual(["order.created", "order.created", "order.created"]);
    expect(new Set(await types(operator()))).toEqual(new Set(["instagram.needs_you"]));
  });

  it("links a notice to the page or the chat, for members who may open it", () => {
    const page = "/dashboard/integrations/instagram";
    expect(instagramNotificationHref({ type: "instagram.reconnect_needed", entity_type: "instagram_connection", entity_id: "x" }, member())).toBe(page);
    expect(instagramNotificationHref({ type: "instagram.needs_you", entity_type: "instagram_chat", entity_id: "c1" }, operator())).toBe(`${page}?tab=chats&chat=c1`);
    expect(instagramNotificationHref({ type: "instagram.needs_you", entity_type: "instagram_chat", entity_id: "c1" }, member(["orders.read"]))).toBeNull();
    expect(instagramNotificationHref({ type: "labels.ready", entity_type: null, entity_id: null }, member())).toBeNull();
    vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", OTHER_ORG);
    expect(instagramNotificationHref({ type: "instagram.reconnect_needed", entity_type: "instagram_connection", entity_id: "x" }, member())).toBeNull();
  });
});

describe("stories", () => {
  type View = {
    stories: Array<{ id: string; postedAt: string | null; thumbnailUrl: string | null; products: Array<{ id: string; name: string; state: string }> }> | null;
    storiesError: { message: string; reconnect: boolean } | null;
    mention: { on: boolean; message: string; couponId: string | null } | null;
    coupons: Array<{ id: string; code: string; text: string }>;
    repliesWaitUntil: string | null;
  };
  const read = async (ctx = member()) => (await call("GET", "instagram/stories", undefined, ctx)) as View;
  const live = (...ids: string[]) => ({ data: ids.map((id, index) => metaPost(id, { media_type: "IMAGE", thumbnail_url: undefined, media_url: `https://cdn.test/${id}.jpg`, timestamp: `2026-12-25T1${index}:00:00+0000` })) });
  const link = (storyId: string, productIds: string[], ctx = member()) => call("PUT", "instagram/stories/link", { storyId, productIds }, ctx);
  const mention = (body: Record<string, unknown>, ctx = member()) => call("PUT", "instagram/stories/mention", { on: true, message: "Thanks!", couponId: null, ...body }, ctx);
  const rules = () => rows<{ organization_id: string; kind: string; enabled: boolean; config: Record<string, unknown> }>("select organization_id, kind, enabled, config from instagram_rules order by created_at");
  let kurta: string;
  beforeEach(async () => {
    [{ id: kurta }] = await rows<{ id: string }>("select id from products where name = 'Cotton Kurta'");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("lists live stories, newest first, with their linked products", async () => {
    const soldOut = await addProduct(pg, "Red Saree", { stock: 0 });
    const asked = pretendPosts(live("s1", "s2"), live("s1", "s2"));
    await link("s1", [kurta, soldOut]);
    const view = await read();
    expect(asked.map(({ pathname }) => pathname.split("/").at(-1))).toEqual(["stories", "stories"]);
    expect(view).toMatchObject({ storiesError: null, mention: null, coupons: [], repliesWaitUntil: null });
    expect(view.stories).toMatchObject([
      { id: "s2", postedAt: "2026-12-25T11:00:00.000Z", thumbnailUrl: "https://cdn.test/s2.jpg", products: [] },
      { id: "s1", products: [{ id: kurta, name: "Cotton Kurta", state: "for_sale" }, { id: soldOut, state: "sold_out" }] },
    ]);
    expect(JSON.stringify(view)).not.toContain("token-");
  });

  it("links up to 3 products to a story, and none removes the link", async () => {
    const more = [await addProduct(pg, "A"), await addProduct(pg, "B"), await addProduct(pg, "C")];
    pretendPosts(...Array.from({ length: 6 }, () => live("s1")));
    expect(await link("s1", [kurta, more[0], more[1]])).toMatchObject({ products: [{ id: kurta }, { id: more[0] }, { id: more[1] }] });
    await expect(link("s1", [kurta, ...more])).rejects.toMatchObject({ name: "ZodError" });
    await link("s1", [more[2], more[2]]);
    expect(await rules()).toEqual([{ organization_id: ORG, kind: "story_reply", enabled: true, config: { storyId: "s1", productIds: [more[2]] } }]);
    expect(await link("s1", [])).toEqual({ products: [] });
    expect(await rules()).toEqual([]);
  });

  it("links a story from the second page of Instagram's list", async () => {
    pretendPosts({ ...live("s1"), paging: { cursors: { after: "more" }, next: "https://more" } }, live("s2"));
    expect(await link("s2", [kurta])).toMatchObject({ products: [{ id: kurta }] });
  });

  it("reads many coupons in parts, without those that have ended", async () => {
    for (let n = 0; n < 103; n++) await addCoupon(pg, `CODE${String(n).padStart(3, "0")}`, n < 2 ? { ends_at: new Date(Date.now() - 60_000).toISOString() } : {});
    const from = admin.from.bind(admin);
    const parts: number[] = [];
    vi.spyOn(admin, "from").mockImplementation(((table: string) => {
      const query = from(table) as unknown as { in: (column: string, ids: string[]) => unknown };
      const pick = query.in.bind(query);
      query.in = (column, ids) => (table === "storefront_coupons" && parts.push(ids.length), pick(column, ids));
      return query;
    }) as never);
    pretendPosts(live());
    const { coupons } = await read();
    expect([coupons.length, coupons[0].code, coupons.at(-1)!.code]).toEqual([101, "CODE002", "CODE102"]);
    expect(parts).toEqual([100, 1]);
  });

  it("refuses another account's story, another workspace's product and a story that cannot be checked", async () => {
    const [{ id: theirs }] = await rows<{ id: string }>("select id from products where name = 'Rival Kurta'");
    pretendPosts(live("s1"), live("s1"), "offline");
    await expect(link("other", [kurta])).rejects.toMatchObject({ status: 409, message: "This story is not live any more. Load your stories again." });
    await expect(link("s1", [theirs])).rejects.toMatchObject({ status: 422, details: { field: "products" } });
    await expect(link("s1", [NOBODY])).rejects.toMatchObject({ status: 422 });
    await expect(link("s1", [kurta])).rejects.toMatchObject({ status: 422, message: "Instagram did not show your stories just now. Try again in a minute." });
    expect(await rules()).toEqual([]);
    // Taking a link away does not wait for Instagram.
    expect(await link("s1", [])).toEqual({ products: [] });
  });

  it("saves the mention message, and changes it", async () => {
    const id = await addCoupon(pg, "ONAM10", { first_order_only: true });
    expect(await mention({ message: "  Thanks for the mention! ", couponId: id })).toEqual({ on: true, message: "Thanks for the mention!", couponId: id });
    await mention({ on: false, message: "Thank you!" });
    expect(await rules()).toEqual([{ organization_id: ORG, kind: "story_mention", enabled: false, config: { message: "Thank you!", couponId: null } }]);
    pretendPosts(live());
    // The line is the one a customer gets.
    expect(await read()).toMatchObject({ stories: [], mention: { on: false, message: "Thank you!", couponId: null }, coupons: [{ id, code: "ONAM10", text: expect.stringMatching(/^Coupon ONAM10: .*10%.*\(first order only\)$/) }] });
    await expect(mention({ message: " " })).rejects.toMatchObject({ name: "ZodError" });
    await expect(mention({ message: "x".repeat(301) })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("refuses a coupon from another workspace, or one that does not work now", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    for (const id of [await addCoupon(pg, "RIVAL", { organization_id: OTHER_ORG }), await addCoupon(pg, "OLD", { ends_at: past }), await addCoupon(pg, "PAUSED", { status: "PAUSED" }), NOBODY]) {
      await expect(mention({ couponId: id })).rejects.toMatchObject({ status: 422, message: "Choose only coupons that are active now.", details: { field: "couponId" } });
    }
    expect(await rules()).toEqual([]);
    pretendPosts(live());
    expect((await read()).coupons).toEqual([]);
  });

  it("refuses a message that does not fit in one DM with its coupon", async () => {
    const couponId = await addCoupon(pg, "ONAM10");
    const long = "ക്ഷ".repeat(100);
    await expect(mention({ message: `${long} hi`.slice(0, 300) })).resolves.toMatchObject({ couponId: null });
    const emoji = "😀".repeat(150);
    await expect(mention({ message: emoji })).resolves.toMatchObject({ on: true });
    const wide = "ക".repeat(300);
    expect(new TextEncoder().encode(wide).length).toBe(900);
    const bigCoupon = await addCoupon(pg, "C".repeat(30), { first_order_only: true, prepaid_only: true, max_discount: 200, min_order_amount: 999 });
    await expect(mention({ message: wide, couponId: bigCoupon })).rejects.toMatchObject({ status: 422, details: { field: "message" }, message: "This message is too long for one Instagram DM together with the coupon. Make it shorter." });
    await expect(mention({ message: wide, couponId })).resolves.toMatchObject({ couponId });
  });

  it("still gives the rest when Instagram cannot be read, and never its words", async () => {
    await mention({});
    await pg.exec("update instagram_connections set send_after = now() + interval '10 minutes'");
    pretendPosts("offline", { error: { code: 4 } }, { error: { code: 190, message: "secret detail token-1784" } });
    const offline = await read();
    expect(offline).toMatchObject({ stories: null, storiesError: { message: "Instagram did not show your stories just now. Try again in a minute.", reconnect: false }, mention: { message: "Thanks!" } });
    expect(Date.parse(offline.repliesWaitUntil!)).toBeGreaterThan(Date.now());
    expect((await read()).storiesError).toMatchObject({ message: expect.stringContaining("busy"), reconnect: false });
    const lost = await read();
    expect(lost.storiesError).toEqual({ message: "Instagram asks you to log in again before PostBus can show your stories.", reconnect: true });
    expect(JSON.stringify(lost)).not.toMatch(/secret|token-/);
    expect(await row()).toMatchObject({ status: "RECONNECT_NEEDED" });
  });

  it("keeps a link of more than 48 hours out of the answer", async () => {
    pretendPosts(live("s1"), live("s1"));
    await link("s1", [kurta]);
    await pg.exec("update instagram_rules set created_at = now() - interval '49 hours'");
    expect((await read()).stories).toMatchObject([{ id: "s1", products: [] }]);
  });

  it("is only for members who may change integrations, each for their own workspace", async () => {
    for (const ctx of [operator(), member(["orders.read"])]) {
      await expect(read(ctx)).rejects.toMatchObject({ status: 403 });
      await expect(link("s1", [], ctx)).rejects.toMatchObject({ status: 403 });
      await expect(mention({}, ctx)).rejects.toMatchObject({ status: 403 });
    }
    await mention({ message: "Rival" }, member(undefined, OTHER_ORG));
    pretendPosts(live("s1"), live("s1"));
    await link("s1", [kurta]);
    expect((await read()).mention).toBeNull();
    expect((await rules()).map(({ organization_id }) => organization_id)).toEqual([OTHER_ORG, ORG]);
  });

  it("saves nothing without a connected account, or while its data is being deleted", async () => {
    await pg.query("update instagram_connections set deletion_code = 'abc' where organization_id = $1", [ORG]);
    await expect(mention({})).rejects.toMatchObject({ status: 409 });
    await pg.exec("update instagram_connections set status = 'DISCONNECTED'");
    await expect(mention({})).rejects.toMatchObject({ message: "Connect an Instagram account first." });
    await expect(link("s1", [])).rejects.toMatchObject({ message: "Connect an Instagram account first." });
    await expect(read()).rejects.toMatchObject({ message: "Connect an Instagram account first." });
    expect(await rules()).toEqual([]);
    expect(await call("GET", "instagram/stories/link").catch(() => null)).toBeNull();
  });
});

it("calls the messages of story rules Story, and links the story of a mention", async () => {
  const id = await newChat(ORG, "story-fan");
  await says(id, "customer", "x", { ago: 5000 });
  await pg.query("update instagram_messages set text = null, media = 'story_mention', mention_url = 'https://lookaside.fbsbx.com/x' where chat_id = $1", [id]);
  const send = (sendKey: string) => beginSend(admin, { organizationId: ORG, chatId: id, sender: "rule", text: "Hi", cards: null, sendKey });
  await send("campaign:1");
  const preview = async () => (await list()).items.find((chat) => chat.id === id)?.preview?.sender;
  expect(await preview()).toBe("rule");
  await send(`mention:${ASHA}`);
  expect(await preview()).toBe("story");
  await send(`story:${id}:s1:products:cards`);
  const thread = async () => ((await call("GET", `instagram/chats/${id}`)) as { messages: Array<{ sender: string; mentionUrl: string | null }> }).messages;
  expect((await thread()).map(({ sender, mentionUrl }) => [sender, mentionUrl])).toEqual([["customer", "https://lookaside.fbsbx.com/x"], ["rule", null], ["story", null], ["story", null]]);
  expect(JSON.stringify(await thread())).not.toContain("send_key");
  for (const bad of ["javascript:alert(1)", "http://insecure.test/x", "nonsense"]) {
    await pg.query("update instagram_messages set mention_url = $1 where media is not null", [bad]);
    expect((await thread())[0].mentionUrl).toBeNull();
  }
});
