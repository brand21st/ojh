import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Real tables, events, store, plan check and Instagram client. Meta and the AI are stand-ins behind fetch. */
vi.hoisted(() => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-key-test-key-test-key-test-key";
});
const mocks = vi.hoisted(() => ({ ai: { enabled: true, apiKey: "test" } }));
vi.mock("@/lib/auth/urls", async (original) => ({ ...(await original<object>()), publicAppOrigin: () => "https://www.postbus.in" }));
vi.mock("@/modules/openrouter/platform-config", async (original) => ({ ...(await original<object>()), getPlatformOpenRouterConfig: async () => mocks.ai }));

import { sendToCustomer } from "@/modules/instagram/reply";
import { campaignText } from "@/modules/instagram/comments";
import { loadConnection } from "@/modules/instagram/connection";
import { processEvent } from "@/modules/instagram/process";
import { ORG, OTHER_ORG, addProduct, addSizes, createShopDb, resetShops } from "@/modules/instagram/reply.testkit";
import { parseEvents, saveEvents } from "@/modules/instagram/webhook";

const IG = "1784";
const PERSON = "555";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const LINK = /https:\/\/www\.postbus\.in\/ig\/[A-Za-z0-9_-]{16}/g;

type Answer = { status?: number; code?: number; subcode?: number } | "lost" | "unreadable" | (() => Promise<unknown>);
type Dm = { commentId: string; text: string; mid: string };

let pg: PGlite;
let real: SupabaseClient;
let admin: SupabaseClient;
let saree: string;
let logs: string[];
let dms: Dm[];
let publicReplies: Array<{ commentId: string; text: string }>;
let postReads: string[];
let aiCalls: Array<{ messages: Array<{ role: string; content: string }> }>;
/** Used in order. Without one the call succeeds. */
let dmAnswers: Answer[];
let replyAnswers: Answer[];
let postAnswers: Answer[];
let post: { caption?: string };
let aiSays: () => Promise<string> | string;
let recipient: string;
/** Database calls so far, and where one goes wrong: before it runs or after, for good (a crash) or once. */
let calls: number;
let fault: { at: number; when: "before" | "after"; dies: boolean } | null;
let dead: boolean;

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const sends = () => rows<{ id: string; state: string; campaign_id: string; media_id: string; person_id: string; chat_id: string | null }>("select * from instagram_campaign_sends order by created_at");
const states = async () => (await sends()).map(({ state }) => state);
const claims = () => rows("select person_id, target_id from instagram_rule_sends");
const chats = () => rows<{ id: string; customer_igsid: string; username: string | null; ai_state: string; window_ends_at: Date | null; reply_due_at: Date | null; last_seller_at: Date | null }>("select * from instagram_chats order by customer_igsid");
const messages = () => rows("select sender, direction, text, send_status, ig_message_id from instagram_messages order by created_at");
const events = () => rows<{ id: string; kind: string; status: string; attempts: number; run_after: Date }>("select * from instagram_events order by created_at");
const connection = async (org = ORG) => (await rows<{ id: string; status: string; send_after: Date | null; slow_downs: number }>("select * from instagram_connections where organization_id = $1 and status <> 'DISCONNECTED'", [org]))[0];

/** An error answer, or null when the call goes on to succeed. */
async function play(answer: Answer | undefined): Promise<Response | null> {
  if (answer === "lost") throw new TypeError("fetch failed");
  if (answer === "unreadable") return new Response("<html>");
  if (typeof answer === "function") return void (await answer()) ?? null;
  return answer ? new Response(JSON.stringify({ error: { code: answer.code, error_subcode: answer.subcode } }), { status: answer.status ?? 400 }) : null;
}
let mids = 0;
async function fetchStub(url: string, init: { method?: string; body?: string }) {
  const body = JSON.parse(init.body ?? "{}");
  if (url.includes("openrouter.ai")) {
    aiCalls.push(body);
    return new Response(JSON.stringify({ choices: [{ message: { content: await aiSays() } }], usage: { prompt_tokens: 90, completion_tokens: 9 }, model: "test-model" }));
  }
  const path = new URL(url).pathname.replace("/v27.0/", "");
  if (path === `${IG}/messages`) {
    const dm = { commentId: body.recipient.comment_id, text: body.message.text, mid: `dm-${(mids += 1)}` };
    dms.push(dm);
    return (await play(dmAnswers.shift())) ?? new Response(JSON.stringify({ recipient_id: recipient, message_id: dm.mid }));
  }
  if (path.endsWith("/replies")) {
    publicReplies.push({ commentId: path.split("/")[0], text: body.message });
    return (await play(replyAnswers.shift())) ?? new Response(JSON.stringify({ id: "reply" }));
  }
  if (init.method === "GET" && !path.includes("/")) {
    if (!url.includes("permalink")) return new Response(JSON.stringify({ error: { code: 230 } }), { status: 400 });
    postReads.push(path);
    return (await play(postAnswers.shift())) ?? new Response(JSON.stringify({ id: path, permalink: `https://www.instagram.com/reel/${path}/`, media_type: "VIDEO", timestamp: "2026-12-20T10:00:00+0000", ...post }));
  }
  throw new Error("Unexpected request in a test.");
}

async function newCampaign({ org = ORG, ...over }: Record<string, unknown> & { org?: string } = {}) {
  const values: Record<string, unknown> = {
    organization_id: org, connection_id: (await connection(org as string)).id, name: "Onam sarees", post_ids: ["reel"], product_ids: [saree],
    message: "Thank you for asking!", launched_at: new Date(Date.now() - 30 * DAY).toISOString(), ...over,
  };
  const keys = Object.keys(values);
  const [{ id }] = await rows<{ id: string }>(
    `insert into instagram_campaigns (${keys.join(", ")}) values (${keys.map((_, index) => `$${index + 1}`).join(", ")}) returning id`,
    keys.map((key) => values[key])
  );
  return id;
}

let comments = 0;
type Comment = { id?: string; from?: string; username?: string; text?: string; media?: string; original?: string; parent?: string; ago?: number };
const payload = ({ id = `c${(comments += 1)}`, from = PERSON, username = "asha.k", text = "Price?", media = "reel", original, parent, ago = 0 }: Comment = {}) => ({
  object: "instagram",
  entry: [{ id: IG, time: Date.now() - ago, changes: [{ field: "comments", value: { id, from: { id: from, username }, text, media: { id: media, ...(original ? { original_media_id: original } : {}) }, ...(parent ? { parent_id: parent } : {}) } }] }],
});
const save = async (body: unknown) => saveEvents(real, parseEvents(body));
async function receive(body: unknown) {
  for (const id of await save(body)) await processEvent(admin, id);
}
const comment = (input: Comment = {}) => receive(payload(input));
const incoming = (mid: string, text: string | undefined, { outgoing = false, igsid = PERSON, at = Date.now() } = {}) => ({
  object: "instagram",
  entry: [{ id: IG, time: at, messaging: [{ sender: { id: outgoing ? IG : igsid }, recipient: { id: outgoing ? igsid : IG }, timestamp: at, message: { mid, ...(text ? { text } : {}), ...(outgoing ? { is_echo: true } : {}) } }] }],
});
const echo = (dm: { mid: string; text?: string }, options: { igsid?: string; at?: number } = {}) => receive(incoming(dm.mid, dm.text, { outgoing: true, ...options }));
/** As if this much time had passed. */
const later = (ms: number) => {
  const by = `interval '${ms} milliseconds'`;
  return pg.exec(`update instagram_events set run_after = run_after - ${by}, payload = jsonb_set(payload, '{at}', to_jsonb((payload->>'at')::timestamptz - ${by}));
    update instagram_connections set send_after = send_after - ${by};
    update instagram_rule_sends set sent_at = sent_at - ${by};
    update instagram_campaign_sends set created_at = created_at - ${by};
    update instagram_messages set created_at = created_at - ${by};
    update instagram_posts set picked_at = picked_at - ${by};`);
};
/** What the minute job does with events that are due. */
async function runDue() {
  for (const { id } of await rows<{ id: string }>("select id from instagram_events where status in ('new', 'working') and run_after <= now() order by run_after")) await processEvent(admin, id);
}

beforeAll(async () => {
  ({ pg, admin: real } = await createShopDb());
  const step = async <T>(run: () => PromiseLike<T>): Promise<T> => {
    if (dead) throw new Error("the process is gone");
    calls += 1;
    const hit = fault?.at === calls ? fault : null;
    const fail = () => {
      dead = hit!.dies;
      throw new Error("the database did not answer");
    };
    if (hit?.when === "before") fail();
    const result = await run();
    if (hit) fail();
    return result;
  };
  admin = {
    from(table: string) {
      const guard = (query: object): unknown =>
        new Proxy(query, {
          get(target, key) {
            const value = Reflect.get(target, key);
            if (typeof value !== "function") return value;
            if (key === "then") return (ok: never, bad: never) => step(() => new Promise((resolve, reject) => value.call(target, resolve, reject))).then(ok, bad);
            return (...args: unknown[]) => {
              const next = value.apply(target, args);
              return next && typeof next === "object" ? guard(next) : next;
            };
          },
        });
      return guard(real.from(table));
    },
    rpc: (name: string, args: Record<string, unknown>) => step(() => real.rpc(name, args)),
  } as unknown as SupabaseClient;
}, 90_000);
afterAll(() => pg.close());
beforeEach(() => reset());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function reset() {
  fault = null;
  dead = false;
  calls = 0;
  mocks.ai = { enabled: true, apiKey: "test" };
  await resetShops(pg);
  await pg.exec("update instagram_connections set comments_on = true, ai_on = false");
  saree = await addProduct(pg, "Green Saree", { price: 1499 });
  [dms, publicReplies, postReads, aiCalls, dmAnswers, replyAnswers, postAnswers] = [[], [], [], [], [], [], []];
  post = { caption: "New green saree for Onam" };
  aiSays = () => JSON.stringify([saree]);
  recipient = PERSON;
  vi.stubGlobal("fetch", fetchStub);
  vi.stubEnv("INSTAGRAM_ENABLED", "true");
  vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", "*");
  vi.stubEnv("STOREFRONT_SUBDOMAINS_ENABLED", "false");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://www.postbus.in");
  logs = [];
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void logs.push(JSON.stringify(args)));
}

const RATE_LIMIT = { status: 400, code: 613 };

describe("the message", () => {
  const url = "https://www.postbus.in/ig/abcdefghijklmnop";
  const bytes = (text: string) => Buffer.byteLength(text, "utf8");

  it("sends one DM with name, price and link, within 1000 bytes in Malayalam", async () => {
    const message = `നമസ്കാരം! ${"ഓണം സാരി കളക്ഷൻ എത്തി ".repeat(12)}`.slice(0, 300).trim();
    await rows("update products set name = $1", ["പച്ച കസവു സാരി ".repeat(8).trim()]);
    const second = await addProduct(pg, "Kasavu Mundu", { price: 650 });
    await newCampaign({ message, product_ids: [saree, second] });
    await comment({ id: "c-first" });

    expect(dms).toHaveLength(1);
    const { commentId, text } = dms[0];
    expect(commentId).toBe("c-first");
    expect(bytes(text)).toBeLessThanOrEqual(1000);
    expect(text).toContain("നമസ്കാരം!");
    expect(text).toContain("₹1,499");
    expect(text).toContain("Kasavu Mundu - ₹650\nhttps://");
    expect(text.match(LINK)).toHaveLength(2);
    expect(text).not.toContain("\ufffd");
    const [send] = await sends();
    expect(send).toMatchObject({ state: "sent", media_id: "reel", person_id: PERSON });
    expect(await rows("select product_id, campaign_send_id from instagram_clicks order by product_id")).toEqual(
      [saree, second].sort().map((product_id) => ({ product_id, campaign_send_id: send.id }))
    );
    for (const link of text.match(LINK)!) expect(await rows("select 1 from instagram_clicks where code = $1", [link.slice(-16)])).toHaveLength(1);
    expect(await events()).toMatchObject([{ status: "done", attempts: 1 }]);
  });

  it("shortens names first, then the message, never a link or a price", () => {
    const products = ["₹1,499", "From ₹2,599", "₹12,49,999.50"].map((price) => ({ name: "പച്ച കസവു സാരി ".repeat(20), price, url }));
    const roomy = campaignText({ message: "Here it is", products });
    expect(bytes(roomy)).toBeLessThanOrEqual(1000);
    expect(roomy.startsWith("Here it is\n\n")).toBe(true);
    expect(roomy).toContain("പച്ച കസവു");

    const long = "ക്ഷേമം ".repeat(43).slice(0, 300);
    const tight = campaignText({ message: long, products });
    expect(bytes(tight)).toBeLessThanOrEqual(1000);
    expect(tight.startsWith("ക്ഷേമം ക്ഷേമം")).toBe(true);
    for (const text of [roomy, tight]) {
      for (const { price } of products) expect(text).toContain(` - ${price}\n${url}`);
      expect(text).not.toContain("\ufffd");
    }
    expect(campaignText({ message: "Hi", products: [{ name: " Green\n Saree ", price: "₹1,499", url }] })).toBe(`Hi\n\nGreen Saree - ₹1,499\n${url}`);
  });

  it("shows the price of the store's card for a product with sizes", async () => {
    const large = await addProduct(pg, "Kurta L", { price: 799 });
    await addSizes(pg, "Kurta", [["M", saree], ["L", large]]);
    await newCampaign();
    await comment();
    expect(dms[0].text).toContain("Kurta - From ₹799\n");
  });
});

describe("who gets one", () => {
  it("sends once when Meta repeats the comment event", async () => {
    await newCampaign();
    const body = payload();
    await receive(body);
    await receive(body);
    // The event was done, but the worker died before it could say so.
    await pg.exec("update instagram_events set status = 'working', run_after = now() - interval '1 second'");
    await runDue();
    expect(dms).toHaveLength(1);
    expect(await states()).toEqual(["sent"]);
  });

  it("sends once per person per post in 24 hours across two campaigns", async () => {
    const first = await newCampaign({ words: ["price"] });
    const second = await newCampaign({ words: ["link"] });
    await comment({ text: "price" });
    await comment({ text: "link" });
    expect(dms).toHaveLength(1);
    await comment({ text: "link", from: "556" });
    expect(dms).toHaveLength(2);
    await newCampaign({ post_ids: ["other"] });
    await comment({ media: "other" });
    expect(dms).toHaveLength(3);
    await later(DAY + MINUTE);
    await comment({ text: "link" });
    expect(dms).toHaveLength(4);
    expect((await sends()).filter(({ media_id }) => media_id === "reel").map(({ campaign_id }) => campaign_id)).toEqual([first, second, second]);
  });

  it("sends one DM for two comments of one person handled at the same moment", async () => {
    await newCampaign();
    const ids = [...(await save(payload())), ...(await save(payload()))];
    await Promise.all(ids.map((id) => processEvent(admin, id)));
    expect(dms).toHaveLength(1);
    expect(await states()).toEqual(["sent"]);
    expect((await events()).map(({ status }) => status)).toEqual(["done", "done"]);
  });

  it("ignores the shop's own comments and replies to other people", async () => {
    await newCampaign();
    await comment({ from: IG });
    await comment({ from: "scoped", username: "DemoShop" });
    await comment({ parent: "c0" });
    expect(dms).toEqual([]);
    expect(await sends()).toEqual([]);
  });

  it("does not DM for a comment older than 7 days", async () => {
    await newCampaign();
    await comment({ ago: 7 * DAY + MINUTE });
    expect(dms).toEqual([]);
    await comment({ ago: 7 * DAY - HOUR });
    expect(dms).toHaveLength(1);
  });

  it("answers a comment on a boosted copy under the original post", async () => {
    await newCampaign();
    await comment({ media: "copy", original: "reel" });
    await comment({ media: "reel" });
    expect(dms).toHaveLength(1);
    expect(await sends()).toMatchObject([{ media_id: "reel" }]);
    expect(await claims()).toEqual([{ person_id: PERSON, target_id: "reel" }]);
  });

  it("does nothing when comments are off, the plan ended or the account is disconnected", async () => {
    await newCampaign();
    for (const change of [
      "update instagram_connections set comments_on = false",
      "update subscriptions set status = 'EXPIRED'",
      "update instagram_connections set status = 'RECONNECT_NEEDED'",
      "update instagram_connections set pause_reason = 'credits'; update instagram_free_replies set monthly_replies = 0",
    ]) {
      await pg.exec(change);
      await comment();
      expect((await events()).at(-1), change).toMatchObject({ status: "done" });
      await pg.exec(`update instagram_connections set comments_on = true, status = 'CONNECTED', pause_reason = null; update subscriptions set status = 'ACTIVE'; update instagram_free_replies set monthly_replies = 100`);
    }
    vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", "");
    const [id] = await rows<{ id: string }>("update instagram_events set status = 'new', run_after = now() returning id");
    await processEvent(admin, id.id);
    vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", "*");
    const [waiting] = await save(payload());
    await pg.exec("update instagram_connections set status = 'DISCONNECTED'");
    await processEvent(admin, waiting);
    expect(dms).toEqual([]);
    expect(await sends()).toEqual([]);
    expect(await claims()).toEqual([]);
  });

  it("goes on when the cause of a pause is over but the pause is still saved", async () => {
    await newCampaign();
    await pg.exec("update instagram_connections set pause_reason = 'credits'");
    await comment();
    expect(dms).toHaveLength(1);
  });

  it("uses only campaigns of the account that was commented on", async () => {
    const [{ id }] = await rows<{ id: string }>("insert into instagram_connections (organization_id, ig_user_id, status) values ($1, '1700', 'DISCONNECTED') returning id", [ORG]);
    await newCampaign({ connection_id: id });
    await newCampaign({ org: OTHER_ORG });
    await comment();
    expect(dms).toEqual([]);
  });

  it("leaves a comment that no campaign fits, also while paused, and answers one made before the end", async () => {
    const id = await newCampaign({ words: ["price"], paused_at: new Date().toISOString() });
    await comment({ text: "Nice!" });
    await comment();
    expect(await events()).toMatchObject([{ status: "done" }, { status: "done" }]);
    await rows("update instagram_campaigns set paused_at = null, ends_at = $2 where id = $1", [id, new Date(Date.now() - MINUTE).toISOString()]);
    await comment();
    expect(dms).toEqual([]);
    await comment({ ago: 2 * MINUTE });
    expect(dms).toHaveLength(1);
  });

  it("uses no free reply and no credit", async () => {
    await newCampaign({ product_mode: "ai", product_ids: [] });
    await comment();
    expect(dms).toHaveLength(1);
    expect(await rows("select * from instagram_reply_usage")).toEqual([]);
    expect(await rows("select * from ai_credit_ledger")).toEqual([]);
  });

  it("keeps words, names, ids and tokens out of the logs", async () => {
    await newCampaign({ public_replies: ["Sent!"] });
    dmAnswers.push(RATE_LIMIT, "lost");
    await comment({ text: "secret price", from: "5550001112223", username: "secret.name" });
    await later(6 * MINUTE);
    await runDue();
    replyAnswers.push({ code: 10 });
    await comment({ from: "5550001112224" });
    expect(logs.join()).toContain("instagram.campaign_dm_failed");
    expect(logs.join()).toContain("instagram.public_reply_failed");
    expect(logs.join()).not.toMatch(/secret|555000111|token-1784|Thank you|Green Saree/);
  });
});

describe("when something goes wrong", () => {
  it("marks a send left half-done by a crash as unknown and never repeats it", async () => {
    await newCampaign({ public_replies: ["Sent!"] });
    dmAnswers.push(async () => void (dead = true));
    await comment();
    expect(await states()).toEqual(["sending"]);
    dead = false;
    for (let round = 0; round < 3; round += 1) {
      await later(3 * MINUTE);
      await runDue();
    }
    expect(dms).toHaveLength(1);
    expect(publicReplies).toEqual([]);
    expect(await states()).toEqual(["unknown"]);
    expect(await events()).toMatchObject([{ status: "done", attempts: 2 }]);
    await comment();
    expect(dms).toHaveLength(1);
  });

  it("closes a half-done send also when the campaign has stopped since", async () => {
    await newCampaign();
    dmAnswers.push(async () => void (dead = true));
    await comment();
    dead = false;
    await pg.exec("update instagram_connections set comments_on = false; update instagram_campaigns set archived_at = now()");
    await later(3 * MINUTE);
    await runDue();
    expect(await states()).toEqual(["unknown"]);
  });

  it("waits after a rate limit without using up an attempt, then sends once", async () => {
    await newCampaign();
    dmAnswers.push(...Array(6).fill(RATE_LIMIT));
    await comment();
    for (const minutes of [5, 10, 20, 40, 60, 60]) {
      expect(await sends()).toEqual([]);
      expect(await claims()).toEqual([]);
      expect(await rows("select * from instagram_clicks")).toEqual([]);
      const [event] = await events();
      expect(event).toMatchObject({ status: "new", attempts: 0 });
      expect(event.run_after).toEqual((await connection()).send_after);
      expect((event.run_after.getTime() - Date.now()) / MINUTE).toBeCloseTo(minutes, 0);
      await later(minutes * MINUTE + 1000);
      await runDue();
    }
    expect(dms).toHaveLength(7);
    expect(await states()).toEqual(["sent"]);
    expect(await events()).toMatchObject([{ status: "done", attempts: 1 }]);
    expect(await connection()).toMatchObject({ slow_downs: 0 });
    expect(await chats()).toHaveLength(1);
  });

  it("does not call Meta while the account has to wait", async () => {
    await newCampaign({ product_mode: "ai", product_ids: [] });
    await pg.exec("update instagram_connections set send_after = now() + interval '9 minutes'");
    await comment();
    expect([dms, postReads, aiCalls]).toEqual([[], [], []]);
    expect(await events()).toMatchObject([{ status: "new", attempts: 0 }]);
    await later(10 * MINUTE);
    await runDue();
    expect(dms).toHaveLength(1);
  });

  it("answers everyone after a popular reel hit the limit", async () => {
    await newCampaign();
    dmAnswers.push(RATE_LIMIT, RATE_LIMIT, RATE_LIMIT);
    const ids = (await Promise.all(Array.from({ length: 8 }, (_, index) => save(payload({ from: `60${index}` }))))).flat();
    await Promise.all(ids.map((id) => processEvent(admin, id)));
    expect((await connection()).slow_downs).toBe(1);
    await later(6 * MINUTE);
    await runDue();
    expect((await sends()).map(({ person_id, state }) => [person_id, state]).sort()).toEqual(Array.from({ length: 8 }, (_, index) => [`60${index}`, "sent"]));
    expect(dms).toHaveLength(11);
  });

  it.each([["no answer", "lost"], ["an unreadable answer", "unreadable"], ["a server error", { status: 500, code: 2 }]] as Array<[string, Answer]>)(
    "never repeats an unclear send and saves it as unknown (%s)",
    async (_name, answer) => {
      await newCampaign({ public_replies: ["Sent!"] });
      dmAnswers.push(answer);
      await comment();
      await later(3 * MINUTE);
      await runDue();
      await comment();
      expect(dms).toHaveLength(1);
      expect(publicReplies).toEqual([]);
      const [chat] = await chats();
      expect(await sends()).toMatchObject([{ state: "unknown", chat_id: chat.id }]);
      expect(await messages()).toMatchObject([{ sender: "rule", send_status: "unknown", text: dms[0].text }]);
      expect(await claims()).toHaveLength(1);
      expect((await events())[0]).toMatchObject({ status: "done" });
    }
  );

  it.each([["refused", { code: 100 }], ["window closed", { code: 10, subcode: 2534022 }]] as Array<[string, Answer]>)(
    "saves a refused DM as failed and answers the person's next comment (%s)",
    async (_name, answer) => {
      await newCampaign({ public_replies: ["Sent!"] });
      dmAnswers.push(answer);
      await comment();
      expect(await states()).toEqual(["failed"]);
      expect([await claims(), await chats(), publicReplies]).toEqual([[], [], []]);
      expect(await events()).toMatchObject([{ status: "done", attempts: 1 }]);
      await comment();
      expect(dms).toHaveLength(2);
      expect(await states()).toEqual(["failed", "sent"]);
    }
  );

  it("asks the seller to connect again when access is gone", async () => {
    await newCampaign();
    dmAnswers.push({ status: 401, code: 190 });
    await comment();
    expect(await states()).toEqual(["failed"]);
    expect(await claims()).toEqual([]);
    expect(await connection()).toMatchObject({ status: "RECONNECT_NEEDED" });
    await comment();
    expect(dms).toHaveLength(1);
    expect((await events()).map(({ status }) => status)).toEqual(["done", "done"]);
  });

  it("tries again when a link could not be saved", async () => {
    await newCampaign();
    await pg.exec("alter table instagram_clicks add constraint broken check (campaign_send_id is null)");
    await comment();
    await pg.exec("alter table instagram_clicks drop constraint broken");
    expect(dms).toEqual([]);
    expect([await sends(), await claims()]).toEqual([[], []]);
    expect(await events()).toMatchObject([{ status: "working", attempts: 1 }]);
    await later(3 * MINUTE);
    await runDue();
    expect(dms).toHaveLength(1);
  });

  it("lets the slower of two workers do nothing", async () => {
    await newCampaign();
    const [id] = await save(payload());
    // The first worker hangs in its last look before the claim, for longer than an event is held.
    let second: Promise<unknown> | null = null;
    const slow = {
      from: (table: string) => admin.from(table),
      rpc: async (name: string, args: Record<string, unknown>) => {
        if (name === "instagram_claim_campaign_send" && !second) {
          await later(3 * MINUTE);
          second = processEvent(admin, id);
          await second;
        }
        return admin.rpc(name, args);
      },
    } as unknown as SupabaseClient;
    await processEvent(slow, id);
    expect(dms).toHaveLength(1);
    expect(await states()).toEqual(["sent"]);
    expect(await events()).toMatchObject([{ status: "done", attempts: 2 }]);
  });

  /** Every database call of one comment goes wrong once. The echo of a DM that went out comes at the end. */
  const FAULTS = [
    ["the server stops before a call", { when: "before", dies: true }],
    ["the server stops after a call", { when: "after", dies: true }],
    ["one call fails", { when: "before", dies: false }],
    ["one answer is lost", { when: "after", dies: false }],
  ] as const;
  it.each([
    ...FAULTS.map(([name, kind]) => [name, kind, [] as Answer[]] as const),
    ...FAULTS.map(([name, kind]) => [`${name}, with a rate limit`, kind, [RATE_LIMIT] as Answer[]] as const),
  ])("never doubles a DM and never loses a comment without a trace: %s", async (_name, kind, refusals) => {
    await newCampaign({ public_replies: ["Sent!"] });
    dmAnswers.push(...refusals);
    await comment();
    const total = calls;
    expect(total).toBeGreaterThan(15);
    for (let at = 1; at <= total; at += 1) {
      await reset();
      await newCampaign({ public_replies: ["Sent!"] });
      dmAnswers.push(...refusals);
      fault = { at, ...kind };
      const [id] = await save(payload());
      await processEvent(admin, id).catch(() => null);
      fault = null;
      dead = false;
      for (let round = 0; round < 3; round += 1) {
        await later(3 * MINUTE);
        await runDue();
      }
      const where = `call ${at} of ${total}`;
      const arrived = dms.slice(refusals.length);
      expect(arrived.length, where).toBeLessThanOrEqual(1);
      expect(publicReplies.length, where).toBeLessThanOrEqual(1);
      if (arrived.length) await echo(arrived[0], { at: Date.now() - 9 * MINUTE });
      expect(await states(), where).toEqual([arrived.length ? "sent" : "unknown"]);
      expect(await messages(), where).toMatchObject(arrived.map(({ text, mid }) => ({ sender: "rule", send_status: "sent", text, ig_message_id: mid })));
      expect(await claims(), where).toHaveLength(1);
      expect((await events())[0], where).toMatchObject({ status: "done" });
    }
  }, 240_000);
});

describe("products", () => {
  it("records no_products and sends nothing when no product is left", async () => {
    await newCampaign({ public_replies: ["Sent!"] });
    await pg.exec("update inventory_balances set on_hand = 0");
    await comment();
    expect([dms, publicReplies, await chats(), await claims()]).toEqual([[], [], [], []]);
    expect(await states()).toEqual(["no_products"]);
    await pg.exec("update instagram_events set status = 'new', run_after = now()");
    await runDue();
    expect(await states()).toEqual(["no_products"]);
    // The person is answered once there is something to buy.
    await pg.exec("update inventory_balances set on_hand = 5");
    await comment();
    expect(dms).toHaveLength(1);
    expect(await states()).toEqual(["no_products", "sent"]);
  });

  it("leaves out a sold-out product, and sends nothing while the store is closed", async () => {
    const gone = await addProduct(pg, "Sold Out Kurta", { stock: 0 });
    await newCampaign({ product_ids: [gone, saree] });
    await comment();
    expect(dms[0].text).not.toContain("Sold Out");
    expect(dms[0].text.match(LINK)).toHaveLength(1);
    await pg.exec("update storefront_settings set published = false");
    await comment({ from: "556" });
    expect(dms).toHaveLength(1);
    expect(await states()).toEqual(["sent", "no_products"]);
  });

  describe("chosen by AI", () => {
    const pickRow = async () => (await rows<{ picked_product_ids: string[] | null; picked_at: Date | null; caption: string | null }>("select * from instagram_posts"))[0];
    beforeEach(() => newCampaign({ product_mode: "ai", product_ids: [] }));

    it("asks once for a post, keeps only products it was offered, and hides personal details", async () => {
      const kurta = await addProduct(pg, "Silk Kurta", { price: 650 });
      const rival = await addProduct(pg, "Rival Saree", { org: OTHER_ORG });
      const gone = await addProduct(pg, "Green Saree Old", { stock: 0 });
      post = { caption: "New green saree! Order on 98765 43210" };
      aiSays = () => `Here: ["${rival}", "${kurta}", "${gone}", "${saree}", "40000000-0000-4000-8000-0000000000ff"]`;
      await comment();
      await comment({ from: "556" });
      expect(aiCalls).toHaveLength(1);
      expect(postReads).toEqual(["reel"]);
      const said = JSON.stringify(aiCalls[0]);
      expect(said).toContain("New green saree!");
      expect(said).toContain("Silk Kurta");
      expect(said).not.toMatch(/98765|43210|Rival|Saree Old/);
      expect((await pickRow()).picked_product_ids).toEqual([kurta, saree]);
      expect(dms).toHaveLength(2);
      expect(dms[1].text).toMatch(/Silk Kurta - ₹650\n[^]*Green Saree - ₹1,499\n/);
      await later(DAY + MINUTE);
      await comment({ from: "557" });
      expect(aiCalls).toHaveLength(2);
      expect(postReads).toHaveLength(1);
    });

    it("keeps at most 3 products", async () => {
      const ids = [saree];
      for (const name of ["Red Saree", "Blue Saree", "Pink Saree"]) ids.push(await addProduct(pg, name));
      aiSays = () => JSON.stringify(ids);
      await comment();
      expect((await pickRow()).picked_product_ids).toEqual(ids.slice(0, 3));
      expect(dms[0].text.match(LINK)).toHaveLength(3);
    });

    it("lets one of many comments take the pick while the others wait", async () => {
      const ids = (await Promise.all(Array.from({ length: 6 }, (_, index) => save(payload({ from: `60${index}` }))))).flat();
      await Promise.all(ids.map((id) => processEvent(admin, id)));
      expect(aiCalls).toHaveLength(1);
      expect((await events()).filter(({ status, attempts }) => status === "new" && attempts === 0).length).toBe(6 - dms.length);
      await later(MINUTE);
      await runDue();
      expect(aiCalls).toHaveLength(1);
      expect(dms).toHaveLength(6);
    });

    it("does not ask again for every comment after a failed call, nor stop for a day", async () => {
      aiSays = () => { throw new TypeError("fetch failed"); };
      await comment();
      const failed = aiCalls.length;
      expect(await events()).toMatchObject([{ status: "working", attempts: 1 }]);
      await comment({ from: "556" });
      await later(3 * MINUTE);
      await runDue();
      expect(aiCalls).toHaveLength(failed);
      expect(await sends()).toEqual([]);
      aiSays = () => JSON.stringify([saree]);
      await later(11 * MINUTE);
      await runDue();
      await later(MINUTE);
      await runDue();
      expect(aiCalls).toHaveLength(failed + 1);
      expect(dms).toHaveLength(2);
    }, 20_000);

    it("takes over from a worker that died while the AI was choosing", async () => {
      aiSays = async () => { dead = true; return "[]"; };
      await comment();
      dead = false;
      aiSays = () => JSON.stringify([saree]);
      await later(3 * MINUTE);
      await runDue();
      expect(aiCalls).toHaveLength(1);
      await later(11 * MINUTE);
      await runDue();
      expect(aiCalls).toHaveLength(2);
      expect(dms).toHaveLength(1);
    });

    it("saves no_products for a post without a caption, or when nothing fits or is left, without asking again", async () => {
      post = {};
      await comment();
      expect([aiCalls, dms]).toEqual([[], []]);
      await pg.exec("update instagram_posts set caption = 'Good morning'");
      aiSays = () => "[]";
      await comment();
      await comment();
      expect(aiCalls).toHaveLength(1);
      await rows("update instagram_posts set picked_product_ids = $1", [[saree]]);
      await pg.exec("update inventory_balances set on_hand = 0");
      await comment();
      expect(aiCalls).toHaveLength(1);
      expect(dms).toEqual([]);
      expect(await states()).toEqual(Array(4).fill("no_products"));
    });

    it("reads a post again later when Instagram does not answer, waits when it asks for that, and gives up when it refuses", async () => {
      postAnswers.push({ status: 500, code: 2 }, RATE_LIMIT);
      await comment();
      expect(await events()).toMatchObject([{ status: "working", attempts: 1 }]);
      await later(3 * MINUTE);
      await runDue();
      expect(await events()).toMatchObject([{ status: "new", attempts: 1 }]);
      expect((await connection()).slow_downs).toBe(1);
      await later(6 * MINUTE);
      await runDue();
      expect(dms).toHaveLength(1);
      await pg.exec("delete from instagram_posts");
      postAnswers.push({ code: 10 }, { code: 100, subcode: 33 });
      await comment({ from: "556" });
      expect(await rows("select * from instagram_posts")).toEqual([]);
      await comment({ from: "557" });
      expect(await rows("select missing_at is not null as gone from instagram_posts")).toEqual([{ gone: true }]);
      expect(await connection()).toMatchObject({ status: "CONNECTED" });
      expect(await states()).toEqual(["sent", "no_products", "no_products"]);
    });

    it("does not send when the seller switched replies off while the AI was choosing", async () => {
      aiSays = async () => {
        await pg.exec("update instagram_connections set comments_on = false");
        return JSON.stringify([saree]);
      };
      await comment();
      expect([dms, await sends()]).toEqual([[], []]);
    });
  });
});

describe("the public reply", () => {
  it("rotates public replies", async () => {
    await newCampaign({ public_replies: ["Sent!", "Check your DM", "Done"] });
    for (const from of ["601", "602", "603", "604"]) await comment({ id: `c-${from}`, from });
    expect(publicReplies).toEqual([
      { commentId: "c-601", text: "Sent!" }, { commentId: "c-602", text: "Check your DM" }, { commentId: "c-603", text: "Done" }, { commentId: "c-604", text: "Sent!" },
    ]);
  });

  it("skips the public reply when the DM failed or is unknown", async () => {
    await newCampaign({ public_replies: ["Sent!"] });
    dmAnswers.push({ code: 100 }, "lost");
    await comment();
    await comment();
    expect(await states()).toEqual(["failed", "unknown"]);
    expect(publicReplies).toEqual([]);
  });

  it("keeps the DM as sent when the public reply fails, and does not repeat it", async () => {
    await newCampaign({ public_replies: ["Sent!"] });
    replyAnswers.push({ code: 10 }, "lost", RATE_LIMIT);
    for (const from of ["601", "602", "603"]) await comment({ from });
    await later(3 * MINUTE);
    await runDue();
    expect(await states()).toEqual(["sent", "sent", "sent"]);
    expect(publicReplies).toHaveLength(3);
    expect((await events()).map(({ status }) => status)).toEqual(["done", "done", "done"]);
    // A missing permission for public replies is not a lost login, and a limit slows the account down.
    expect(await connection()).toMatchObject({ status: "CONNECTED", slow_downs: 1 });
  });
});

describe("the chat", () => {
  const talk = async (igsid = PERSON) => receive(incoming(`m-${(mids += 1)}`, "Hello", { igsid }));

  it("saves the DM in a new chat without a window or a reply that is due", async () => {
    await newCampaign();
    recipient = "9001";
    await comment();
    const [chat, ...others] = await chats();
    expect(others).toEqual([]);
    expect(chat).toMatchObject({ customer_igsid: "9001", username: "asha.k", ai_state: "on", window_ends_at: null, reply_due_at: null, last_seller_at: null });
    expect(await messages()).toEqual([{ sender: "rule", direction: "outbound", text: dms[0].text, send_status: "sent", ig_message_id: dms[0].mid }]);
    expect(await sends()).toMatchObject([{ state: "sent", chat_id: chat.id }]);
    const conn = (await loadConnection(real, ORG))!;
    expect(await sendToCustomer(real, { conn, chatId: chat.id, sender: "ai", text: "Hi", cards: [] })).toBe("failed");
  });

  it("sends to a person whose chat is paused and leaves it paused", async () => {
    await newCampaign();
    await talk();
    await pg.exec("update instagram_chats set ai_state = 'paused', ai_state_at = now(), reply_due_at = null");
    const [before] = await chats();
    await comment();
    await echo(dms[0]);
    expect(dms).toHaveLength(1);
    expect(await chats()).toEqual([{ ...before, last_message_at: expect.any(Date), username: expect.any(String) }]);
    expect((await messages()).map(({ sender }) => sender)).toEqual(["customer", "rule"]);
  });

  it("takes an echo that comes before Instagram's answer as its own", async () => {
    await newCampaign({ public_replies: ["Sent!"] });
    dmAnswers.push(() => echo(dms[0]));
    await comment();
    expect(await states()).toEqual(["sent"]);
    expect(await messages()).toMatchObject([{ sender: "rule", send_status: "sent", ig_message_id: dms[0].mid }]);
    expect(await chats()).toMatchObject([{ ai_state: "on", last_seller_at: null, username: "asha.k" }]);
    expect(publicReplies).toHaveLength(1);
    await echo({ ...dms[0], mid: dms[0].mid });
    expect(await messages()).toHaveLength(1);
  });

  it("does not take an echo without our link for the seller while a DM is on its way to someone new", async () => {
    await newCampaign();
    dmAnswers.push(() => echo({ mid: dms[0].mid }));
    await comment();
    const waiting = (await events()).find(({ kind }) => kind === "echo")!;
    expect(waiting).toMatchObject({ status: "new", attempts: 0 });
    await later(MINUTE);
    await runDue();
    expect(await messages()).toMatchObject([{ sender: "rule" }]);
    expect(await chats()).toMatchObject([{ ai_state: "on" }]);
  });

  it("learns from the echo that an unclear DM did arrive", async () => {
    await newCampaign();
    dmAnswers.push("lost");
    await comment();
    expect(await states()).toEqual(["unknown"]);
    // The DM names the person by another id than the comment did.
    await echo(dms[0], { igsid: "9001" });
    const [chat, ...others] = await chats();
    expect(others).toEqual([]);
    expect(chat).toMatchObject({ customer_igsid: "9001", ai_state: "on" });
    expect(await sends()).toMatchObject([{ state: "sent", chat_id: chat.id }]);
    expect(await messages()).toMatchObject([{ sender: "rule", send_status: "sent", ig_message_id: dms[0].mid }]);
  });

  it("keeps the older chat when the unclear DM was for another id", async () => {
    await newCampaign();
    await talk();
    dmAnswers.push("lost");
    await comment();
    await echo(dms[0], { igsid: "9001" });
    expect((await chats()).map(({ customer_igsid }) => customer_igsid)).toEqual([PERSON, "9001"]);
  });

  it("still pauses AI when the seller writes, also with a copied campaign message", async () => {
    await newCampaign();
    await comment();
    await echo({ mid: "typed", text: dms[0].text }, { igsid: "700" });
    await echo({ mid: "typed-2", text: "Any questions?" });
    expect(await chats()).toMatchObject([{ customer_igsid: PERSON, ai_state: "paused" }, { customer_igsid: "700", ai_state: "paused" }]);
    expect((await messages()).map(({ sender }) => sender).sort()).toEqual(["rule", "seller", "seller"]);
  });

  it("leaves another workspace's send alone", async () => {
    await newCampaign();
    dmAnswers.push("lost");
    await comment();
    const theirs = incoming("their-mid", dms[0].text, { outgoing: true });
    theirs.entry[0].id = "1785";
    theirs.entry[0].messaging[0].sender.id = "1785";
    await receive(theirs);
    expect(await states()).toEqual(["unknown"]);
  });
});
