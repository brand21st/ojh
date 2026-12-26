import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Real tables, events, store, coupons, plan check and Instagram client. The AI is scripted and Meta is a stand-in. */
vi.hoisted(() => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-key-test-key-test-key-test-key";
});
const mocks = vi.hoisted(() => ({ ai: { enabled: true, apiKey: "test" } }));
vi.mock("@/lib/auth/urls", async (original) => ({ ...(await original<object>()), publicAppOrigin: () => "https://www.postbus.in" }));
vi.mock("@/modules/openrouter/platform-config", async (original) => ({ ...(await original<object>()), getPlatformOpenRouterConfig: async () => mocks.ai }));

import { beginSendOnce } from "@/modules/instagram/chats";
import { claimEventsByKind, processClaimedEvent, processEvent } from "@/modules/instagram/process";
import { CARDS_LINE, runDueReply } from "@/modules/instagram/reply";
import { ORG, OTHER_ORG, addCoupon, addProduct, createShopDb, pretendMeta, resetShops, scriptedChat } from "@/modules/instagram/reply.testkit";
import { storyMentionRuleSchema, storyReplyRuleSchema } from "@/modules/instagram/rules";
import { THANK_YOU, isOnlyEmoji } from "@/modules/instagram/stories";
import { parseEvents, saveEvents } from "@/modules/instagram/webhook";

const IG = "1784";
const PERSON = "555";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MENTION_URL = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=99&signature=private-link";
const RATE_LIMIT = { status: 400, code: 613 };
const REFUSED = { status: 400, code: 551 };

let pg: PGlite;
let real: SupabaseClient;
let admin: SupabaseClient;
let meta: ReturnType<typeof pretendMeta>;
let urls: string[];
let saree: string;
let logs: string[];
/** Runs before each database call, with the table or function. Throwing there ends that call. */
let onCall: ((name: string) => void | Promise<void>) | null;

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
type Chat = { id: string; reply_due_at: Date | null; ai_state: string; window_ends_at: Date };
const chat = async () => (await rows<Chat>("select * from instagram_chats where organization_id = $1", [ORG]))[0];
const outbound = () => rows<{ sender: string; text: string | null; send_status: string; answers: string[] | null }>("select sender, text, send_status, answers from instagram_messages where direction = 'outbound' order by created_at");
const inboundId = async (mid: string) => (await rows<{ id: string }>("select id from instagram_messages where ig_message_id = $1", [mid]))[0].id;
const claims = () => rows("select kind, person_id, target_id from instagram_rule_sends");
const events = () => rows<{ id: string; status: string; attempts: number; run_after: Date; payload: Record<string, unknown> }>("select * from instagram_events order by created_at");
const usage = () => rows("select state from instagram_reply_usage where state <> 'released'");
const notices = async () => (await rows<{ type: string }>("select type from notifications")).map(({ type }) => type);
const waits = async () => (await rows<{ since: string }>("select reply_since::text as since from instagram_chats where reply_due_at is not null")).length === 1;
const texts = () => meta.sent.flatMap(({ text }) => text ?? []);
const cards = () => meta.sent.flatMap((message) => message.cards?.map(({ title }) => title) ?? []);

const addRule = (kind: "story_reply" | "story_mention", config: unknown, { org = ORG, enabled = true } = {}) =>
  rows("insert into instagram_rules (organization_id, kind, config, enabled) values ($1, $2, $3, $4)", [org, kind, JSON.stringify(config), enabled]);
const linkStory = (productIds: string[], over: { org?: string; enabled?: boolean } = {}) => addRule("story_reply", { storyId: "story-1", productIds }, over);
const thankMentions = (couponId: string | null = null, message = "Thanks for the mention!") => addRule("story_mention", { message, couponId });

let mids = 0;
type Dm = { mid?: string; text?: string; story?: string; mention?: string | null; at?: number; igsid?: string; deleted?: boolean };
function payload({ mid = `m${(mids += 1)}`, text, story, mention, at = Date.now(), igsid = PERSON, deleted }: Dm) {
  const message = {
    mid,
    ...(text ? { text } : {}),
    ...(story ? { reply_to: { story: { id: story, url: "https://cdn.test/story" } } } : {}),
    ...(mention !== undefined ? { attachments: [{ type: "story_mention", payload: { url: mention } }] } : {}),
    ...(deleted ? { is_deleted: true } : {}),
  };
  return { object: "instagram", entry: [{ id: IG, time: at, messaging: [{ sender: { id: igsid }, recipient: { id: IG }, timestamp: at, message }] }] };
}
const save = async (dm: Dm) => (await saveEvents(real, parseEvents(payload(dm))))[0];
/** Meta sends it and the event is worked on. The reply run is separate. */
const receive = async (dm: Dm) => processEvent(admin, await save(dm));
const replyTo = (text: string, over: Dm = {}) => receive({ text, story: "story-1", ...over });
const mentionUs = (over: Dm = {}) => receive({ mention: MENTION_URL, ...over });
/** The reply run, as if the 4 seconds were over. */
async function runReply(ai: ReturnType<typeof scriptedChat>) {
  await pg.exec("update instagram_chats set reply_due_at = reply_due_at - interval '5 seconds'");
  return runDueReply(admin, (await chat()).id, ai.chat);
}
/** As if this much time had passed. */
const later = (ms: number) => {
  const by = `interval '${ms} milliseconds'`;
  return pg.exec(`update instagram_events set run_after = run_after - ${by};
    update instagram_connections set send_after = send_after - ${by};
    update instagram_chats set reply_due_at = reply_due_at - ${by};
    update instagram_rule_sends set sent_at = sent_at - ${by};`);
};
/** What the minute job does with events that are due. */
async function runDue() {
  for (const event of await claimEventsByKind(admin, { limit: 50, comments: false })) await processClaimedEvent(admin, event);
}
/** The process stops while Instagram has the message: nothing after it is saved. */
const crashInSend = () =>
  meta.answers.push(() => {
    onCall = () => {
      throw new Error("the process is gone");
    };
  });
const restart = async () => {
  onCall = null;
  await later(3 * MINUTE);
  await runDue();
};

beforeAll(async () => {
  ({ pg, admin: real } = await createShopDb());
  const guard = <T extends object>(name: string, query: T): T =>
    new Proxy(query, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        if (key === "then") return (ok: never, bad: never) => Promise.resolve().then(() => onCall?.(name)).then(() => target as never).then(ok, bad);
        return (...args: unknown[]) => {
          const next = value.apply(target, args);
          return next && typeof next === "object" ? guard(name, next) : next;
        };
      },
    });
  admin = {
    from: (table: string) => guard(table, real.from(table)),
    rpc: async (name: string, args: Record<string, unknown>) => {
      await onCall?.(name);
      return real.rpc(name, args);
    },
  } as unknown as SupabaseClient;
}, 90_000);
afterAll(() => pg.close());
beforeEach(async () => {
  onCall = null;
  await resetShops(pg);
  await pg.exec("update instagram_connections set stories_on = true, ai_on = true");
  saree = await addProduct(pg, "Green Saree", { price: 1499 });
  await addProduct(pg, "Rival Kurta", { org: OTHER_ORG });
  meta = pretendMeta();
  urls = [];
  vi.stubGlobal("fetch", async (url: string, init: { method?: string; body?: string }) => {
    urls.push(url);
    // The customer's name.
    if (init.method === "GET" && url.includes("fields=username,name")) return new Response(JSON.stringify({ username: "asha.k" }));
    return meta.fetch(url, init);
  });
  vi.stubEnv("INSTAGRAM_ENABLED", "true");
  vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", "*");
  vi.stubEnv("STOREFRONT_SUBDOMAINS_ENABLED", "false");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://www.postbus.in");
  logs = [];
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void logs.push(JSON.stringify(args)));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("story replies", () => {
  it("sends the linked products for that story", async () => {
    const mundu = await addProduct(pg, "Kasavu Mundu", { price: 650 });
    await linkStory([saree, mundu]);
    await replyTo("Price?", { mid: "first" });
    expect(meta.sent).toMatchObject([{ to: PERSON, text: CARDS_LINE }, { to: PERSON, cards: [{ title: "Green Saree" }, { title: "Kasavu Mundu" }] }]);
    expect(await outbound()).toMatchObject([
      { sender: "rule", text: CARDS_LINE, send_status: "sent", answers: [await inboundId("first")] },
      { sender: "rule", text: null, send_status: "sent" },
    ]);
    // Taps and orders are counted, and nothing is paid for it.
    const { id, reply_due_at } = await chat();
    expect(await rows("select chat_id from instagram_clicks")).toEqual([{ chat_id: id }, { chat_id: id }]);
    expect([reply_due_at, await usage()]).toEqual([null, []]);

    // Once per person per story: the AI takes the next question. Another person gets the products too.
    await replyTo("Do you have it in blue?");
    expect(meta.sent).toHaveLength(2);
    expect((await chat()).reply_due_at).not.toBeNull();
    await replyTo("Price?", { igsid: "556" });
    expect(meta.sent.slice(2)).toMatchObject([{ to: "556", text: CARDS_LINE }, { to: "556" }]);
  });

  it("sends the linked products for a reply that is only an emoji", async () => {
    await linkStory([saree]);
    await replyTo("😍");
    expect([texts(), cards()]).toEqual([[CARDS_LINE], ["Green Saree"]]);
  });

  it("lets the AI answer a story with no linked products", async () => {
    const soldOut = await addProduct(pg, "Red Kurta", { stock: 0 });
    await linkStory([soldOut]);
    await addRule("story_reply", { storyId: "another-story", productIds: [saree] });
    await replyTo("Is this cotton?");
    expect(meta.sent).toEqual([]);
    expect(await runReply(scriptedChat("Yes, it is pure cotton."))).toBe("sent");
    expect(texts()).toEqual([expect.stringContaining("Yes, it is pure cotton.")]);
  });

  it("thanks an emoji-only reply once per story", async () => {
    await replyTo("😍", { mid: "first" });
    expect(texts()).toEqual(["Thank you!"]);
    expect(await outbound()).toMatchObject([{ sender: "rule", answers: [await inboundId("first")] }]);
    await replyTo("❤️");
    expect((await chat()).reply_due_at).toBeNull();
    expect(await runReply(scriptedChat())).toBe("not_due");
    expect(texts()).toEqual([THANK_YOU]);
    await replyTo("🔥", { story: "story-2" });
    await replyTo("🔥", { igsid: "556" });
    expect(texts()).toEqual([THANK_YOU, THANK_YOU, THANK_YOU]);
  });

  it("answers a story reply with the AI off by sending linked products only", async () => {
    await pg.exec("update instagram_connections set ai_on = false");
    await replyTo("Price?");
    expect(await runReply(scriptedChat())).toBe("skipped");
    expect(meta.sent).toEqual([]);
    await linkStory([saree]);
    await replyTo("Price?");
    expect([texts(), cards()]).toEqual([[CARDS_LINE], ["Green Saree"]]);
  });

  it("sends free products while the AI is paused for credits", async () => {
    await pg.exec("update instagram_connections set pause_reason = 'credits'");
    await linkStory([saree]);
    await replyTo("Price?");
    expect(cards()).toEqual(["Green Saree"]);
  });

  it("does not use another workspace's rule or product", async () => {
    const theirs = await addProduct(pg, "Rival Saree", { org: OTHER_ORG });
    await linkStory([saree], { org: OTHER_ORG });
    await rows("insert into instagram_rules (organization_id, kind, config) values ($1, 'story_mention', $2)", [OTHER_ORG, JSON.stringify({ message: "Rival says thanks", couponId: null })]);
    await replyTo("Price?");
    await mentionUs();
    await linkStory([theirs]);
    await replyTo("How much?");
    expect(meta.sent).toEqual([]);
    expect(await rows("select 1 from instagram_clicks")).toEqual([]);
  });

  it("leaves a story to the AI when its rule is switched off, or was linked more than 48 hours ago", async () => {
    await linkStory([saree], { enabled: false });
    await replyTo("Price?");
    await pg.exec("update instagram_rules set enabled = true, created_at = now() - interval '48 hours 1 minute'");
    await replyTo("Price?");
    expect(meta.sent).toEqual([]);
    expect((await chat()).reply_due_at).not.toBeNull();
    await pg.exec("update instagram_rules set created_at = now() - interval '47 hours 59 minutes'");
    await replyTo("Price?");
    expect(cards()).toEqual(["Green Saree"]);
  });

  it("ignores a saved rule that does not fit, and logs it without its content", async () => {
    await linkStory(["secret-not-a-product"]);
    await replyTo("Price?");
    expect(meta.sent).toEqual([]);
    expect(logs.join()).toContain("instagram.rule_not_usable");
    expect(logs.join()).not.toContain("secret-not-a-product");
  });
});

describe("mentions", () => {
  it("thanks a mention once in 24 hours, with the coupon when it is active", async () => {
    await thankMentions(await addCoupon(pg, "ONAM10"));
    await mentionUs();
    expect(texts()).toEqual([expect.stringMatching(/^Thanks for the mention!\nCoupon ONAM10: .*10%/)]);
    await later(23 * HOUR);
    await mentionUs();
    expect(texts()).toHaveLength(1);
    await later(2 * HOUR);
    await mentionUs();
    expect(texts()).toHaveLength(2);
    expect(await claims()).toEqual([{ kind: "story_mention", person_id: PERSON, target_id: "any" }]);
    // Never by the AI.
    expect([(await chat()).reply_due_at, await usage()]).toEqual([null, []]);
  });

  it("leaves out an expired or used-up coupon", async () => {
    const past = new Date(Date.now() - HOUR).toISOString();
    const used = await addCoupon(pg, "USEDUP", { usage_limit: 1 });
    await pg.exec(`insert into storefront_coupon_redemptions (organization_id, coupon_id, code, customer_phone, subtotal, discount_amount, order_total) values ('${ORG}', '${used}', 'USEDUP', '9876543210', 100, 10, 90)`);
    for (const [igsid, coupon] of [["1", await addCoupon(pg, "OLD10", { ends_at: past })], ["2", used], ["3", await addCoupon(pg, "RIVAL", { organization_id: OTHER_ORG })]]) {
      await pg.exec("delete from instagram_rules");
      await thankMentions(coupon);
      await mentionUs({ igsid });
    }
    expect(texts()).toEqual(Array(3).fill("Thanks for the mention!"));
  });

  it("shortens the seller's message, never the coupon", async () => {
    await thankMentions(await addCoupon(pg, "ONAM10", { first_order_only: true, prepaid_only: true }), "ക്ഷേമം ".repeat(43).slice(0, 300).trim());
    await mentionUs();
    const [text] = texts();
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1000);
    expect(text).toMatch(/^ക്ഷേമം .*\nCoupon ONAM10: .*first order only\)$/);
  });

  it("stores the mention link and downloads nothing", async () => {
    await thankMentions();
    const id = await save({ mid: "mention", mention: MENTION_URL });
    await processEvent(admin, id);
    const link = () => rows("select media, mention_url from instagram_messages where ig_message_id = 'mention'");
    expect(await link()).toEqual([{ media: "story_mention", mention_url: MENTION_URL }]);
    // The same event once more.
    await pg.exec("update instagram_events set status = 'new', run_after = now()");
    await processEvent(admin, id);
    expect(await link()).toEqual([{ media: "story_mention", mention_url: MENTION_URL }]);
    expect(texts()).toHaveLength(1);
    expect(urls.every((url) => url.startsWith("https://graph.instagram.com/"))).toBe(true);
    expect(logs.join()).not.toMatch(/lookaside|private-link/);

    await receive({ mid: "mention", deleted: true });
    expect(await link()).toEqual([{ media: null, mention_url: null }]);
    expect(JSON.stringify(await events())).not.toContain("private-link");
    // Also when it is worked on after that.
    await rows("update instagram_events set status = 'new', run_after = now(), payload = payload || $2 where id = $1", [id, JSON.stringify({ mentionUrl: MENTION_URL })]);
    await processEvent(admin, id);
    expect(await link()).toEqual([{ media: null, mention_url: null }]);
    expect(JSON.stringify(await events())).not.toContain("private-link");
  });

  it("stays silent without a rule, and gives nothing for one that was unsent first", async () => {
    await mentionUs();
    await thankMentions();
    await receive({ mid: "gone", deleted: true });
    await mentionUs({ mid: "gone" });
    await linkStory([saree]);
    await receive({ mid: "gone-2", deleted: true });
    await replyTo("Price?", { mid: "gone-2" });
    expect(meta.sent).toEqual([]);
    expect(await claims()).toEqual([]);
  });

  it("may be thanked again after a send that surely failed, not after an unclear one", async () => {
    await thankMentions();
    meta.answers.push(REFUSED, "lost");
    await mentionUs();
    expect(await claims()).toEqual([]);
    await mentionUs();
    expect(await notices()).toEqual(["instagram.check_chat"]);
    await mentionUs();
    expect(await outbound()).toMatchObject([{ send_status: "failed" }, { send_status: "unknown" }]);
  });
});

it("stays quiet when stories are off or the seller has joined the chat", async () => {
  await linkStory([saree]);
  await thankMentions();
  await replyTo("Hi there", { story: "story-9" });
  const quiet = async (sql: string, undo: string) => {
    await pg.exec(sql);
    await replyTo("Price?");
    await replyTo("😍");
    await mentionUs();
    expect([sql, meta.sent]).toEqual([sql, []]);
    await pg.exec(undo);
  };
  await quiet("update instagram_connections set stories_on = false", "update instagram_connections set stories_on = true");
  await quiet("update instagram_connections set status = 'RECONNECT_NEEDED'", "update instagram_connections set status = 'CONNECTED'");
  await quiet("update subscriptions set status = 'EXPIRED', current_period_end = now() - interval '9 days'", "update subscriptions set status = 'ACTIVE', current_period_end = now() + interval '90 days'");
  await quiet("update instagram_chats set ai_state = 'needs_you', ai_state_at = now()", "update instagram_chats set ai_state = 'on'");
  await quiet("update instagram_chats set ai_state = 'paused', ai_state_at = now()", "update instagram_chats set ai_state = 'on'");
  // The 24 hours are over.
  await pg.exec("update instagram_chats set window_ends_at = now() - interval '1 minute'");
  await replyTo("Price?", { at: Date.now() - 25 * HOUR });
  expect(meta.sent).toEqual([]);
  // The seller joins while the cards are being made.
  onCall = async (name) => {
    if (name === "instagram_clicks") await pg.exec("update instagram_chats set ai_state = 'paused', ai_state_at = now()");
  };
  await replyTo("Price?");
  expect(meta.sent).toEqual([]);
});

describe("one answer", () => {
  it("keeps an earlier question waiting for the AI", async () => {
    await receive({ text: "Do you have a red kurta?", at: Date.now() - 2000 });
    await replyTo("😍");
    expect(texts()).toEqual([THANK_YOU]);
    const ai = scriptedChat("We have a green saree.");
    expect(await runReply(ai)).toBe("sent");
    expect(JSON.stringify(ai.bodies[0].messages)).toContain("red kurta");
    expect(texts()).toHaveLength(2);
    expect(await runReply(scriptedChat())).toBe("not_due");
  });

  it("stops the AI when the products go out while it is thinking", async () => {
    await linkStory([saree]);
    // The event is slow, and a reply run takes the message first.
    const id = await save({ mid: "slow", text: "Price?", story: "story-1" });
    let ran: Promise<unknown> | undefined;
    onCall = async (name) => {
      if (name !== "instagram_rules" || ran) return;
      // The AI answers only after the products are out.
      let products = () => {};
      const out = new Promise<void>((resolve) => (products = resolve));
      await new Promise<void>((thinking) => {
        ran = runReply(scriptedChat(async () => {
          thinking();
          await out;
          return "It is a lovely saree.";
        }));
      });
      meta.answers.push(() => undefined, () => products());
    };
    await processEvent(admin, id);
    // Not "failed": it saw the answer before it tried to send its own.
    expect(await ran).toBe("skipped");
    expect([texts(), cards()]).toEqual([[CARDS_LINE], ["Green Saree"]]);
    expect(await usage()).toEqual([]);
  });

  it("sends nothing when the AI has the message already", async () => {
    await linkStory([saree]);
    const id = await save({ mid: "slow", text: "Price?", story: "story-1" });
    onCall = async (name) => {
      if (name !== "instagram_rules") return;
      onCall = null;
      await runReply(scriptedChat("It is a lovely saree."));
    };
    await processEvent(admin, id);
    expect(texts()).toEqual([expect.stringContaining("It is a lovely saree.")]);
    expect(cards()).toEqual([]);
  });

  it("saves only the first of two answers that begin at the same moment", async () => {
    await replyTo("Price?", { mid: "both" });
    const answers = [await inboundId("both")];
    const { id: chatId } = await chat();
    const begin = (sender: "ai" | "rule") => beginSendOnce(real, { organizationId: ORG, chatId, sender, text: "x", cards: null, sendKey: sender, answers });
    expect(await begin("rule")).not.toBeNull();
    expect(await begin("ai")).toBeNull();
    await pg.exec("update instagram_messages set send_status = 'failed' where sender = 'rule'");
    expect(await begin("ai")).not.toBeNull();
  });

  it("keeps an older question when its reply run died and a story reply came after", async () => {
    await receive({ text: "Do you have a red kurta?", at: Date.now() - 2000 });
    // A run takes it and dies.
    await pg.exec("update instagram_chats set reply_due_at = null, reply_lock_until = now() + interval '1 minute'");
    await linkStory([saree]);
    await replyTo("Price?");
    await pg.exec("update instagram_chats set reply_lock_until = now() - interval '1 second'");
    const ai = scriptedChat("We have a green saree.");
    expect(await runReply(ai)).toBe("sent");
    expect(JSON.stringify(ai.bodies[0].messages)).toContain("red kurta");
  });
});

describe("what still waits", () => {
  it("keeps the question the AI is answering when an emoji comes at the worst moment", async () => {
    await receive({ text: "Do you have a red kurta?", at: Date.now() - 2000 });
    let emoji: Promise<unknown> | undefined;
    const ai = scriptedChat(async () => {
      let chatCalls = 0;
      // The story has read what waits, and clears the reply only after the run has let go of the chat.
      await new Promise<void>((ready) => {
        onCall = async (name) => {
          if (name !== "instagram_chats" || !texts().length || (chatCalls += 1) !== 2) return;
          onCall = null;
          ready();
          for (let tries = 0; tries < 200 && (await rows("select 1 from instagram_chats where reply_lock_until is not null")).length; tries += 1) await new Promise((next) => setTimeout(next, 5));
        };
        emoji = replyTo("😍");
      });
      return "First try.";
    }, "We have a green saree.");
    await pg.exec("update instagram_chats set reply_due_at = now() - interval '1 second'");
    await runDueReply(real, (await chat()).id, ai.chat);
    await emoji;
    expect(texts()).toEqual([THANK_YOU, expect.stringContaining("We have a green saree.")]);
  }, 20_000);

  it("gives the second of two replies that waited to the AI, not the first one's result", async () => {
    await linkStory([saree]);
    meta.answers.push(RATE_LIMIT);
    await replyTo("Price?", { mid: "one", at: Date.now() - 2000 });
    await replyTo("Do you deliver to Kochi?", { mid: "two" });
    await later(6 * MINUTE);
    meta.sent.length = 0;
    // Both have looked for an earlier send before either sends.
    let looks = 0;
    let go = () => {};
    const both = new Promise<void>((resolve) => (go = resolve));
    onCall = async (name) => {
      if (name !== "instagram_clicks") return;
      if ((looks += 1) === 2) go();
      await both;
    };
    const due = await claimEventsByKind(real, { limit: 50, comments: false });
    expect(due).toHaveLength(2);
    await Promise.all(due.map((event) => processClaimedEvent(admin, event)));
    onCall = null;
    expect([texts(), cards(), await notices()]).toEqual([[CARDS_LINE], ["Green Saree"], []]);
    const ai = scriptedChat("Yes, we deliver to Kochi.");
    expect(await runReply(ai)).toBe("sent");
  });

  it("moves the reply back to a story reply that waited when a newer message has one due", async () => {
    await linkStory([saree]);
    meta.answers.push(RATE_LIMIT);
    await replyTo("Is this silk?", { mid: "older", at: Date.now() - 3000 });
    await pg.exec("delete from instagram_rules");
    await receive({ text: "And do you have a mundu?" });
    await later(6 * MINUTE);
    await runDue();
    expect(await rows("select 1 from instagram_chats c join instagram_messages m on m.chat_id = c.id and m.created_at = c.reply_since where m.ig_message_id = 'older'")).toHaveLength(1);
  });

  it("does not cancel the reply of an AI answer that fails while the story looks", async () => {
    await linkStory([saree]);
    const id = await save({ mid: "slow", text: "Price?", story: "story-1" });
    await pg.exec(`insert into instagram_chats (organization_id, connection_id, customer_igsid, username) select organization_id, id, '${PERSON}', 'asha.k' from instagram_connections where organization_id = '${ORG}'`);
    const { id: chatId } = await chat();
    let chatCalls = 0;
    let begun = false;
    onCall = async (name) => {
      if (name === "instagram_messages" && !begun && (await rows("select 1 from instagram_messages where ig_message_id = 'slow'")).length) {
        begun = true;
        await beginSendOnce(real, { organizationId: ORG, chatId, sender: "ai", text: "x", cards: null, sendKey: "ai", answers: [await inboundId("slow")] });
        chatCalls = 0;
      } else if (begun && name === "instagram_chats" && (chatCalls += 1) === 2) {
        // Instagram refuses the AI's answer, so its run asks again.
        await pg.exec("update instagram_messages set send_status = 'failed' where sender = 'ai'; update instagram_chats set reply_due_at = now() + interval '5 minutes'");
      }
    };
    await processEvent(admin, id);
    expect(chatCalls).toBeGreaterThanOrEqual(2);
    expect(await waits()).toBe(true);
  });

  it("does not have the AI start again for a second emoji", async () => {
    await replyTo("😍", { at: Date.now() - 5000 });
    await receive({ text: "Do you have a red kurta?", at: Date.now() - 2000 });
    const ai = scriptedChat(async () => {
      await replyTo("🔥");
      return "We have a green saree.";
    });
    expect(await runReply(ai)).toBe("sent");
    expect(texts()).toEqual([THANK_YOU, expect.stringContaining("We have a green saree.")]);
  });
});

describe("cards that do not follow their text", () => {
  const cardSends = async () => (await rows<{ send_status: string }>("select send_status from instagram_messages where cards is not null order by created_at")).map((row) => row.send_status);
  const price = async (answer: (typeof meta.answers)[number]) => {
    await linkStory([saree]);
    meta.answers.push(() => undefined, answer);
    await replyTo("Price?");
  };
  const next = async () => {
    await later(6 * MINUTE);
    await runDue();
  };
  const NO_CARDS = "Check this chat: the product cards could not be sent. Other people who replied to this story may have missed them too.";

  it("sends only the cards after Instagram's limit", async () => {
    await price(RATE_LIMIT);
    expect([(await events())[0].status, await notices()]).toEqual(["new", []]);
    await next();
    await next();
    expect([texts(), await cardSends()]).toEqual([[CARDS_LINE], ["failed", "sent"]]);
    expect([(await events())[0].status, await notices(), (await chat()).reply_due_at]).toEqual(["done", [], null]);
  });

  it("tells the seller when Instagram refuses the cards for good", async () => {
    await price(REFUSED);
    expect(await rows("select body from notifications")).toEqual([{ body: NO_CARDS }]);
    await next();
    expect([meta.sent.length, await runReply(scriptedChat())]).toEqual([2, "not_due"]);
  });

  it("tells the seller once a day for each story, not once for each customer", async () => {
    const told = async () => (await notices()).length;
    const refusedFor = async (igsid: string, story = "story-1") => {
      meta.answers.push(() => undefined, REFUSED);
      await replyTo("Price?", { igsid, story });
    };
    await linkStory([saree]);
    await addRule("story_reply", { storyId: "story-2", productIds: [saree] });
    await refusedFor("1");
    await refusedFor("2");
    expect([await told(), await cardSends()]).toEqual([1, ["failed", "failed"]]);
    await refusedFor("3", "story-2");
    expect(await told()).toBe(2);
    await later(25 * HOUR);
    await refusedFor("4");
    expect(await told()).toBe(3);
  });

  describe("the notice", () => {
    const refusedFor = async (igsid: string, story = "story-1") => {
      meta.answers.push(() => undefined, REFUSED);
      await replyTo("Price?", { igsid, story });
    };
    const told = async () => (await rows<{ body: string }>("select body from notifications order by created_at")).map(({ body }) => body);

    it("tells of a second story that the same customer missed, also after another notice about the chat", async () => {
      await linkStory([saree]);
      await addRule("story_reply", { storyId: "story-2", productIds: [saree] });
      await refusedFor("1");
      await refusedFor("1", "story-2");
      await refusedFor("2", "story-2");
      expect(await told()).toEqual([NO_CARDS, NO_CARDS]);
    });

    it("is tried again when it cannot be saved, and is left to the next customer when that fails too", async () => {
      await linkStory([saree]);
      await addRule("story_reply", { storyId: "story-2", productIds: [saree] });
      let failures = 1;
      onCall = (name) => {
        if (name === "notifications" && failures-- > 0) throw new Error("the database is busy");
      };
      await refusedFor("1");
      expect(await told()).toEqual([NO_CARDS]);
      failures = 2;
      await refusedFor("2", "story-2");
      expect([await told(), await claims()]).toEqual([[NO_CARDS], [{ kind: "story_notice", person_id: "seller", target_id: "story-1" }]]);
      await refusedFor("3", "story-2");
      expect(await told()).toEqual([NO_CARDS, NO_CARDS]);
      expect((await events()).every(({ status }) => status === "done")).toBe(true);
    });
  });

  it("sends no cards when the message is unsent while they are made", async () => {
    await price(RATE_LIMIT);
    onCall = async (name) => {
      if (name === "instagram_clicks") await pg.exec("update instagram_messages set text = null where direction = 'inbound'");
    };
    await next();
    expect([meta.sent.length, (await events())[0].status, await notices()]).toEqual([2, "done", []]);
  });

  it("tells the seller when the products sold out before the cards could go again", async () => {
    await price(RATE_LIMIT);
    await rows("update inventory_balances set on_hand = 0 where product_id = $1", [saree]);
    await next();
    expect([meta.sent.length, (await events())[0].status]).toEqual([2, "done"]);
    expect(await rows("select body from notifications")).toEqual([{ body: NO_CARDS }]);
  });

  describe("when another reply to the same story is sending them", () => {
    beforeEach(async () => {
      await linkStory([saree]);
      onCall = async (name) => {
        if (name !== "instagram_chats" || !texts().length) return;
        onCall = null;
        const { id: chatId } = await chat();
        await beginSendOnce(real, { organizationId: ORG, chatId, sender: "rule", text: null, cards: [{ title: "Green Saree", subtitle: "", imageUrl: null, url: "https://www.postbus.in/ig/a" }], sendKey: `story:${chatId}:story-1:products:cards` });
      };
      await replyTo("Price?");
      expect([texts(), cards(), (await events())[0].status, await notices()]).toEqual([[CARDS_LINE], [], "new", []]);
    });
    const ends = (status: string) => pg.exec(`update instagram_messages set send_status = '${status}' where cards is not null`);

    it("sends them after the other one was refused", async () => {
      await ends("failed");
      await next();
      expect([texts(), cards(), await notices(), (await events())[0].status]).toEqual([[CARDS_LINE], ["Green Saree"], [], "done"]);
    });

    it("adds nothing when the other one went through", async () => {
      await ends("sent");
      await next();
      expect([cards(), await notices(), (await events())[0].status]).toEqual([[], [], "done"]);
    });

    it("closes them and tells the seller when the other one broke off", async () => {
      await next();
      expect([cards(), await cardSends(), await notices(), (await events())[0].status]).toEqual([[], ["unknown"], ["instagram.check_chat"], "done"]);
    });
  });

  it("never repeats cards with an unknown result", async () => {
    await price("lost");
    await next();
    expect([meta.sent.length, await cardSends(), await notices()]).toEqual([2, ["unknown"], ["instagram.check_chat"]]);
  });

  it("sends the cards that a crash left out", async () => {
    await linkStory([saree]);
    // The text is saved as sent. The next read of the chat, before the cards, never comes.
    onCall = async (name) => {
      if (name === "instagram_chats" && (await rows("select 1 from instagram_messages where sender = 'rule' and send_status = 'sent'")).length) {
        onCall = () => {
          throw new Error("the process is gone");
        };
        throw new Error("the process is gone");
      }
    };
    await replyTo("Price?");
    expect([texts(), cards()]).toEqual([[CARDS_LINE], []]);
    await restart();
    expect([texts(), cards(), await notices()]).toEqual([[CARDS_LINE], ["Green Saree"], []]);
  });

  it.each([
    ["the seller has joined", "update instagram_chats set ai_state = 'paused', ai_state_at = now(), last_seller_at = now()"],
    ["the 24 hours are over", "update instagram_chats set window_ends_at = now() - interval '1 minute'"],
    ["the message was unsent", "update instagram_messages set text = null where direction = 'inbound'"],
  ])("sends nothing after the wait when %s", async (_, sql) => {
    await price(RATE_LIMIT);
    await pg.exec(sql);
    await next();
    expect([meta.sent.length, (await events())[0].status]).toEqual([2, "done"]);
  });

  it("closes the send of a message that was unsent after a crash", async () => {
    crashInSend();
    await replyTo("😍", { mid: "gone" });
    onCall = null;
    await receive({ mid: "gone", deleted: true });
    await restart();
    expect([await outbound(), meta.sent.length]).toMatchObject([[{ send_status: "unknown" }], 1]);
  });
});

describe("sends that do not go through", () => {
  it("leaves words to the AI after a refusal, and tries the products again for the next reply", async () => {
    await linkStory([saree]);
    meta.answers.push(REFUSED);
    await replyTo("Price?");
    expect((await chat()).reply_due_at).not.toBeNull();
    await replyTo("Price please?");
    expect(cards()).toEqual(["Green Saree"]);
    meta.answers.push(REFUSED);
    await replyTo("😍", { igsid: "556", story: "story-2" });
    expect(await rows("select reply_due_at from instagram_chats where customer_igsid = '556'")).toEqual([{ reply_due_at: null }]);
  });

  it("waits for Instagram's limit and then sends once", async () => {
    await linkStory([saree]);
    await thankMentions();
    meta.answers.push(RATE_LIMIT);
    await replyTo("Price?");
    await mentionUs();
    expect(meta.sent).toHaveLength(1);
    expect(await claims()).toEqual([]);
    const [waiting] = await events();
    expect(waiting).toMatchObject({ status: "new", attempts: 0 });
    expect(waiting.run_after.getTime()).toBeGreaterThan(Date.now() + 4 * MINUTE);
    // The AI would otherwise answer first.
    expect((await chat()).reply_due_at).toBeNull();
    await later(6 * MINUTE);
    await runDue();
    await later(6 * MINUTE);
    await runDue();
    expect(texts()).toEqual([CARDS_LINE, CARDS_LINE, "Thanks for the mention!"]);
    expect(cards()).toEqual(["Green Saree"]);
    expect(await runReply(scriptedChat())).toBe("not_due");
  });

  it("asks the AI after the wait when the products cannot be sent any more", async () => {
    await linkStory([saree]);
    meta.answers.push(RATE_LIMIT);
    await replyTo("Price?");
    await pg.exec("delete from instagram_rules");
    await later(6 * MINUTE);
    await runDue();
    expect(await runReply(scriptedChat("Please tell me which one."))).toBe("sent");
  });

  it("sends nothing again after a crash and tells the seller", async () => {
    await linkStory([saree]);
    crashInSend();
    await replyTo("Price?");
    expect(await outbound()).toMatchObject([{ send_status: "sending" }]);
    await restart();
    expect(await outbound()).toMatchObject([{ text: CARDS_LINE, send_status: "unknown" }]);
    expect([meta.sent.length, await notices(), (await chat()).reply_due_at]).toEqual([1, ["instagram.check_chat"], null]);
    expect((await events())[0]).toMatchObject({ status: "done", attempts: 2 });
  });

  it("closes cards that a crash left open, and a mention too", async () => {
    await linkStory([saree]);
    await thankMentions();
    meta.answers.push(() => undefined);
    crashInSend();
    await replyTo("Price?");
    await restart();
    expect(await outbound()).toMatchObject([{ send_status: "sent" }, { text: null, send_status: "unknown" }]);
    crashInSend();
    await mentionUs({ igsid: "556" });
    await restart();
    expect((await outbound()).at(-1)).toMatchObject({ text: "Thanks for the mention!", send_status: "unknown" });
    expect(meta.sent).toHaveLength(3);
  });
});

describe("rules", () => {
  it("takes 1 to 3 different products and a message that is not empty", () => {
    const ids = ["a", "b", "c", "d"].map((letter) => `${letter.repeat(8)}-0000-4000-8000-000000000000`);
    const reply = (productIds: string[]) => storyReplyRuleSchema.safeParse({ storyId: " story-1 ", productIds });
    expect(reply([ids[0], ids[0].toUpperCase()]).data).toEqual({ storyId: "story-1", productIds: [ids[0]] });
    for (const wrong of [[], ids, ["x"]]) expect(reply(wrong).success).toBe(false);
    const mention = (message: string, couponId: string | null = null) => storyMentionRuleSchema.safeParse({ message, couponId });
    expect(mention("  Thanks! ", ids[1]).data).toEqual({ message: "Thanks!", couponId: ids[1] });
    for (const wrong of ["   ", "x".repeat(301)]) expect(mention(wrong).success).toBe(false);
    expect(mention("Thanks", "ONAM10").success).toBe(false);
  });

  it("knows a reply that is only emoji", () => {
    for (const text of ["😍", "❤️", "❤", "❤️❤️ 🔥", "👍🏽", "🇮🇳", "1️⃣", "👨‍👩‍👧‍👦", "❤️‍🔥", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", " 😂\n"]) expect([text, isOnlyEmoji(text)]).toEqual([text, true]);
    for (const text of ["1", "100", ".", "?", "😍?", "ok 😍", "നന്ദി", "", "  ", "#", "*"]) expect([text, isOnlyEmoji(text)]).toEqual([text, false]);
    expect(isOnlyEmoji(`${"❤️".repeat(500)}x`)).toBe(false);
  });
});

describe("saving a rule", () => {
  type Saved = { organization_id: string; kind: string; enabled: boolean; config: { storyId?: string; productIds?: string[]; message?: string } };
  const saved = () => rows<Saved>("select organization_id, kind, enabled, config from instagram_rules order by created_at, config->>'storyId'");
  const connection = async (org = ORG) => (await rows<{ id: string }>("select id from instagram_connections where organization_id = $1", [org]))[0].id;
  const put = async (kind: string, config: unknown, { org = ORG, on = true, conn }: { org?: string; on?: boolean; conn?: string } = {}) => {
    const { data, error } = await real.rpc("instagram_save_story_rule", { p_org: org, p_connection: conn ?? (await connection(org)), p_kind: kind, p_config: config, p_enabled: on });
    if (error) throw new Error(error.message);
    return data;
  };
  const link = (productIds: string[], storyId = "story-1") => put("story_reply", { storyId, productIds });

  it("keeps one rule for each story and one for mentions, also when saved twice at once", async () => {
    await linkStory(["theirs"], { org: OTHER_ORG });
    expect(await Promise.all([link(["a"]), link(["b"]), link(["c"], "story-2")])).toEqual([true, true, true]);
    await Promise.all([put("story_mention", { message: "One" }), put("story_mention", { message: "Two" }, { on: false })]);
    await expect(linkStory(["d"])).rejects.toThrow(/duplicate/);
    await expect(thankMentions()).rejects.toThrow(/duplicate/);
    const mine = (await saved()).filter((row) => row.organization_id === ORG);
    expect(mine.map(({ kind, config }) => [kind, config.storyId ?? null]).sort()).toEqual([["story_mention", null], ["story_reply", "story-1"], ["story_reply", "story-2"]]);
    expect((await saved()).filter((row) => row.organization_id === OTHER_ORG)).toMatchObject([{ config: { productIds: ["theirs"] } }]);
  });

  it("changes the products without making the link last longer, and removes it without products", async () => {
    await link(["a"]);
    await pg.exec("update instagram_rules set created_at = now() - interval '40 hours', enabled = false");
    await link(["b"]);
    expect(await rows("select enabled, config->'productIds' as ids from instagram_rules where created_at < now() - interval '39 hours'")).toEqual([{ enabled: true, ids: ["b"] }]);
    await link(["c"], "story-2");
    await link([]);
    expect(await saved()).toMatchObject([{ config: { storyId: "story-2" } }]);
  });

  it("clears this workspace's links of more than 48 hours, and links such a story anew", async () => {
    await linkStory(["theirs"], { org: OTHER_ORG });
    await link(["a"]);
    await link(["b"], "story-2");
    await put("story_mention", { message: "Thanks" });
    await pg.exec("update instagram_rules set created_at = now() - interval '49 hours'");
    await link(["c"]);
    expect(await rows("select 1 from instagram_rules where organization_id = $1 and kind = 'story_reply' and created_at > now() - interval '1 hour'", [ORG])).toHaveLength(1);
    expect((await saved()).map(({ config }) => config.storyId ?? config.message).sort()).toEqual(["Thanks", "story-1", "story-1"]);
  });

  it("saves nothing for an account that is gone, being deleted or another workspace's", async () => {
    const theirs = await connection(OTHER_ORG);
    expect(await put("story_mention", { message: "x" }, { conn: theirs })).toBe(false);
    await expect(put("comment", {})).rejects.toThrow(/not a story rule/);
    await pg.exec("update instagram_connections set status = 'DISCONNECTED'");
    expect(await link(["a"])).toBe(false);
    await pg.exec("update instagram_connections set status = 'RECONNECT_NEEDED'");
    expect(await link(["a"])).toBe(true);
    await link([]);
    await pg.exec("update instagram_connections set deletion_code = 'abc'");
    expect(await link(["a"])).toBe(false);
    expect(await saved()).toEqual([]);
  });

  it("runs the migration again, and keeps the newest of rules that were doubled before it", async () => {
    await pg.exec("drop index instagram_rules_story_idx; drop index instagram_rules_mention_idx");
    await linkStory(["old"]);
    await linkStory(["new"]);
    await linkStory(["theirs"], { org: OTHER_ORG });
    await thankMentions(null, "old");
    await thankMentions(null, "new");
    await pg.exec("update instagram_rules set created_at = now() - interval '1 hour' where config->>'message' = 'old' or config->'productIds' ? 'old'");
    const file = readFileSync("supabase/migrations/20261227120000_instagram_stories.sql", "utf8");
    await pg.exec(file);
    await pg.exec(file);
    expect((await saved()).map(({ config }) => config.message ?? config.productIds?.[0]).sort()).toEqual(["new", "new", "theirs"]);
  });

  it("is closed to signed-in users", async () => {
    expect(await rows("select has_function_privilege('authenticated', 'public.instagram_save_story_rule(uuid, uuid, text, jsonb, boolean)', 'execute') as open")).toEqual([{ open: false }]);
  });
});
