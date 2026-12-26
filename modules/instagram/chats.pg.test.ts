import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "@/lib/security/crypto";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";

/** Real tables, route and Instagram client. Only Meta's profile answer and `after` are stand-ins. */
vi.hoisted(() => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-key-test-key-test-key-test-key";
});
const mocks = vi.hoisted(() => ({ db: null as unknown, after: [] as Array<() => Promise<unknown>>, replies: [] as string[][] }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.db, hasAdminClient: () => true }));
vi.mock("next/server", async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => mocks.after.push(work),
}));

/** The answer itself is tested in reply.pg.test.ts. */
vi.mock("@/modules/instagram/reply", async (original) => ({ ...(await original<object>()), runDueReplies: async (_admin: unknown, chatIds: Iterable<string>) => void mocks.replies.push([...chatIds]) }));

import { POST } from "@/app/api/webhooks/instagram/route";
import { beginSend, effectiveAiState, finishSend, setAiState } from "@/modules/instagram/chats";
import { InstagramError } from "@/modules/instagram/client";
import { claimEvents, processClaimedEvent, processEvent } from "@/modules/instagram/process";
import { parseEvents, saveEvents } from "@/modules/instagram/webhook";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const IG = "17841405793187218";
const OTHER_IG = "17841405793187219";
const CUSTOMER = "1254477777772919";
const SECRET = "private-app-secret";
const HOUR = 3_600_000;

let pg: PGlite;
let logs: string[];
let profile: () => Response;
let profileCalls: number;
const db = () => mocks.db as SupabaseClient;
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
type Chat = {
  id: string; organization_id: string; username: string | null; name: string | null; ai_state: "on" | "paused" | "needs_you"; ai_state_at: Date | null;
  window_ends_at: Date | null; last_customer_at: Date | null; last_seller_at: Date | null; last_message_at: Date | null; reply_due_at: Date | null;
};
const chat = async () => (await rows<Chat>("select * from instagram_chats"))[0];
const messages = () => rows("select sender, direction, text, media, ig_message_id, send_status from instagram_messages order by created_at, ig_message_id");
const events = () => rows<{ id: string; kind: string; status: string; attempts: number; payload: Record<string, unknown>; run_after: Date }>("select * from instagram_events order by created_at");
const seconds = (date: Date | null) => (date!.getTime() - Date.now()) / 1000;

type Item = { ig?: string; at?: number; outgoing?: boolean; message?: object; postback?: object };
const payload = ({ ig = IG, at = Date.now(), outgoing = false, ...content }: Item) => ({
  object: "instagram",
  entry: [{ id: ig, time: at, messaging: [{ sender: { id: outgoing ? ig : CUSTOMER }, recipient: { id: outgoing ? CUSTOMER : ig }, timestamp: at, ...content }] }],
});
const customer = (mid: string, text: string, item: Item = {}) => payload({ ...item, message: { mid, text } });
const echo = (mid: string, text: string | null, item: Item = {}) =>
  payload({ ...item, outgoing: true, message: { mid, is_echo: true, ...(text ? { text } : {}) } });
const unsent = (mid: string) => payload({ message: { mid, is_deleted: true } });

const deliver = async (content: unknown) => {
  const raw = typeof content === "string" ? content : JSON.stringify(content);
  const signature = `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;
  const response = await POST(new NextRequest("https://x.test/api/webhooks/instagram", { method: "POST", body: raw, headers: { "x-hub-signature-256": signature } }));
  return response.status;
};
const runAfter = async () => {
  for (const work of mocks.after.splice(0)) await work();
};
/** Meta sends an event, we answer, and then do the work. */
const receive = async (content: unknown) => {
  expect(await deliver(content)).toBe(200);
  await runAfter();
};
/** The reply run takes the chat, 4 seconds later. */
const claimReply = async () => {
  await pg.exec("update instagram_chats set reply_due_at = reply_due_at - interval '5 seconds'");
  return (await rows<{ ok: boolean }>("select instagram_claim_reply(id, 60) as ok from instagram_chats"))[0].ok;
};
const makeDue = () => pg.exec("update instagram_events set run_after = now() - interval '1 second' where status <> 'done'");
const connect = (org: string, ig: string, status = "CONNECTED") =>
  pg.query(
    "insert into instagram_connections (organization_id, ig_user_id, username, encrypted_token, status) values ($1, $2, 'demoshop', $3, $4)",
    [org, ig, encryptSecret("IGAA-private-token"), status]
  );

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.organizations(id uuid primary key, name text);
    create table public.profiles(id uuid primary key);
    create table public.products(id uuid primary key);
    create table public.orders(id uuid primary key);
    insert into organizations values ('${ORG}', 'Demo Shop'), ('${OTHER_ORG}', 'Rival Traders');
  `);
  for (const file of ["090000_instagram_automation", "094000_instagram_sweep", "100000_instagram_campaigns", "120000_instagram_stories"]) {
    await pg.exec(readFileSync(`supabase/migrations/20261227${file}.sql`, "utf8"));
  }
  mocks.db = createPgSupabase(pg, []);
}, 60_000);
afterAll(() => pg.close());
beforeEach(async () => {
  await pg.exec("delete from instagram_connections");
  await connect(ORG, IG);
  mocks.after.length = 0;
  mocks.replies.length = 0;
  profileCalls = 0;
  profile = () => new Response(JSON.stringify({ username: "asha.k", name: "Asha" }));
  vi.stubGlobal("fetch", async () => {
    profileCalls++;
    return profile();
  });
  logs = [];
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((line) => void logs.push(String(line)));
  vi.stubEnv("INSTAGRAM_ENABLED", "true");
  vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", "*");
  vi.stubEnv("INSTAGRAM_APP_SECRET", SECRET);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("receiving", () => {
  it("answers 200 and saves nothing for an unknown account", async () => {
    await pg.exec("update instagram_connections set status = 'DISCONNECTED'");
    expect(await deliver(customer("m1", "Hi"))).toBe(200);
    expect(await deliver(customer("m2", "Hi", { ig: "17849999999999999" }))).toBe(200);
    expect([await events(), await rows("select * from instagram_chats"), mocks.after]).toEqual([[], [], []]);
  });

  it("saves nothing for a workspace where Instagram is closed", async () => {
    vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", OTHER_ORG);
    expect(await deliver(customer("m1", "Hi"))).toBe(200);
    expect(await events()).toEqual([]);
  });

  it("asks for one reply per chat with new customer messages", async () => {
    const both = customer("m1", "Hi");
    both.entry[0].messaging.push(...customer("m2", "Price?").entry[0].messaging);
    await receive(both);
    expect(mocks.replies).toEqual([[(await chat()).id]]);
    await receive(echo("e1", "Hello"));
    await receive(both);
    expect(mocks.replies.slice(1)).toEqual([[]]);
  });

  it("still saves chats while the account needs a new login", async () => {
    await pg.exec("update instagram_connections set status = 'RECONNECT_NEEDED'");
    await receive(customer("m1", "Hi"));
    expect(await messages()).toHaveLength(1);
    expect(profileCalls).toBe(0);
  });

  it("reads ids sent as numbers without changing a digit", async () => {
    const [entry] = payload({ message: { mid: "m1", text: "Hi" } }).entry;
    const comment = { ...entry, messaging: undefined, field: "comments", value: { comment_id: "17900000000000003", parent_id: "17900000000000005", from: { id: CUSTOMER, username: "asha.k" }, text: "Price?", media: { id: "17900000000000007" } } };
    const raw = JSON.stringify({ object: "instagram", entry: [entry, comment] }).replace(/"(\d{16,})"/g, "$1");
    expect(raw).toContain(`"id":${IG}`);
    await receive(raw);
    expect(await rows("select customer_igsid from instagram_chats")).toEqual([{ customer_igsid: CUSTOMER }]);
    expect((await events()).find((event) => event.kind === "comment")?.payload).toMatchObject({
      commentId: "17900000000000003", parentId: "17900000000000005", mediaId: "17900000000000007", from: { id: CUSTOMER },
    });
  });

  it("saves the good message from a request that also holds bad entries", async () => {
    const entry = (item: ReturnType<typeof payload>) => item.entry[0];
    await receive({ object: "instagram", entry: [null, entry(customer("m1", "Lost", { ig: "17849999999999999" })), entry(customer("m2", "Price?"))] });
    expect(await events()).toMatchObject([{ status: "done", payload: { mid: "m2" } }]);
    expect(await messages()).toMatchObject([{ text: "Price?" }]);
  });

  it("logs one line of counts for each request", async () => {
    const line = (received: number, saved: number, dropped: number) =>
      JSON.stringify({ level: "info", event: "instagram.webhook_received", fields: { received, saved, dropped } });
    const known = customer("m1", "secret words");
    await deliver({ object: "instagram", entry: [...known.entry, ...customer("m2", "Hi", { ig: "17849999999999999" }).entry] });
    await deliver(known);
    await deliver({ object: "instagram", entry: [] });
    expect(logs).toEqual([line(2, 1, 1), line(1, 0, 0), line(0, 0, 0)]);
  });

  it("asks Meta to send again when saving fails", async () => {
    const real = mocks.db;
    mocks.db = createPgSupabase({ query: async () => { throw new Error("down: secret words"); } } as unknown as PGlite, []);
    try {
      expect(await deliver(customer("m1", "secret words"))).toBe(500);
    } finally {
      mocks.db = real;
    }
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain("secret words");
  });

  it("handles one message once when Meta repeats it", async () => {
    const same = customer("m1", "Price?");
    await receive(same);
    await receive(same);
    expect(await messages()).toEqual([
      { sender: "customer", direction: "inbound", text: "Price?", media: null, ig_message_id: "m1", send_status: "received" },
    ]);
    expect(await events()).toMatchObject([{ kind: "message", status: "done", attempts: 1 }]);
  });

  it("keeps two workspaces apart", async () => {
    await connect(OTHER_ORG, OTHER_IG);
    await receive(customer("m1", "For the first shop"));
    await receive(customer("m1", "For the second shop", { ig: OTHER_IG }));
    expect(
      await rows("select c.organization_id, m.organization_id as message_org, m.text from instagram_messages m join instagram_chats c on c.id = m.chat_id order by m.text")
    ).toEqual([
      { organization_id: ORG, message_org: ORG, text: "For the first shop" },
      { organization_id: OTHER_ORG, message_org: OTHER_ORG, text: "For the second shop" },
    ]);
  });

  it("saves a comment, but not the shop's own", async () => {
    const comment = (id: string, username: string) => ({
      object: "instagram",
      entry: [{ id: IG, time: Date.now(), changes: [{ field: "comments", value: { id, from: { id: `scoped-${username}`, username }, text: "Price?", media: { id: "media-1" } } }] }],
    });
    await receive(comment("c1", "asha.k"));
    await receive(comment("c2", "DemoShop"));
    expect(await events()).toMatchObject([{ kind: "comment", status: "done", payload: { commentId: "c1", text: "Price?" } }]);
    expect(await chat()).toBeUndefined();
  });
});

describe("claiming events", () => {
  const save = async (content: unknown) => (await saveEvents(db(), parseEvents(content)))[0];

  it("lets one worker process an event taken by two at once", async () => {
    const id = await save(customer("m1", "Hi"));
    const [batch] = await Promise.all([claimEvents(db(), { limit: 10 }), processEvent(db(), id), processEvent(db(), id)]);
    for (const event of batch) await processClaimedEvent(db(), event);
    expect(await events()).toMatchObject([{ status: "done", attempts: 1 }]);
    await processEvent(db(), id);
    expect(await events()).toMatchObject([{ status: "done", attempts: 1 }]);
  });

  it("processes only the event it was given", async () => {
    await save(customer("m1", "First"));
    await processEvent(db(), await save(customer("m2", "Second")));
    expect(await messages()).toMatchObject([{ text: "Second" }]);
    expect(await events()).toMatchObject([{ status: "new", attempts: 0 }, { status: "done", attempts: 1 }]);
  });

  it("leaves a failed event for a later try, without its text in the log", async () => {
    const id = await save(customer("m1", "secret words"));
    await pg.exec("alter table instagram_messages rename to hidden");
    try {
      await processEvent(db(), id);
    } finally {
      await pg.exec("alter table hidden rename to instagram_messages");
    }
    expect(await events()).toMatchObject([{ status: "working", attempts: 1 }]);
    expect(logs.join()).toContain("instagram.event_failed");
    expect(logs.join()).not.toContain("secret words");
    await makeDue();
    await processEvent(db(), id);
    expect(await events()).toMatchObject([{ status: "done", attempts: 2 }]);
    expect(await messages()).toHaveLength(1);
  });

  it("lets a worker that lost its claim change nothing about the event", async () => {
    await save(customer("m1", "Hi"));
    const [stale] = await claimEvents(db(), { limit: 1 });
    await makeDue();
    // Really 2 minutes apart. Within one millisecond the test database gives both claims the same time.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const [current] = await claimEvents(db(), { limit: 1 });
    const [before] = await events();
    await processClaimedEvent(db(), stale);
    expect(await events()).toEqual([before]);
    expect(before).toMatchObject({ status: "working", attempts: 2 });
    await processClaimedEvent(db(), current);
    expect(await events()).toMatchObject([{ status: "done", attempts: 2 }]);
    expect(await messages()).toHaveLength(1);
  });

  it("does not ask for a second reply when finished work is repeated after a crash", async () => {
    const id = await save(customer("m1", "Price?"));
    await processEvent(db(), id);
    const { id: chatId } = await chat();
    await pg.exec("update instagram_chats set reply_due_at = null");
    await finishSend(db(), ORG, await beginSend(db(), { organizationId: ORG, chatId, sender: "ai", text: "₹499", cards: null }), { igMessageId: "ours" });
    await pg.exec("update instagram_events set status = 'working', run_after = now() - interval '1 second'");
    await processEvent(db(), id);
    expect((await chat()).reply_due_at).toBeNull();
    expect(await messages()).toHaveLength(2);
  });

  it("drops an event whose account was disconnected in the meantime", async () => {
    const id = await save(customer("m1", "Hi"));
    await pg.exec("update instagram_connections set status = 'DISCONNECTED'");
    await processEvent(db(), id);
    expect(await events()).toMatchObject([{ status: "done", payload: {} }]);
    expect(await chat()).toBeUndefined();
  });
});

describe("customer messages", () => {
  it("opens the 24-hour window and waits 4 seconds", async () => {
    const at = Date.now() - 60_000;
    await receive(customer("m1", "Hi", { at }));
    const row = await chat();
    expect(row.window_ends_at).toEqual(new Date(at + 24 * HOUR));
    expect([row.last_customer_at, row.last_message_at]).toEqual([new Date(at), new Date(at)]);
    expect(seconds(row.reply_due_at)).toBeGreaterThan(2);
    expect(seconds(row.reply_due_at)).toBeLessThanOrEqual(4.1);
  });

  it("groups three quick messages into one due time", async () => {
    for (const [mid, text] of [["m1", "Hi"], ["m2", "Green saree"], ["m3", "Price?"]]) await receive(customer(mid, text));
    expect(await messages()).toHaveLength(3);
    expect(await rows("select id from instagram_chats")).toHaveLength(1);
    await pg.exec("update instagram_chats set reply_due_at = reply_due_at - interval '5 seconds'");
    const claim = async () => (await rows<{ ok: boolean }>("select instagram_claim_reply(id, 60) as ok from instagram_chats"))[0].ok;
    expect([await claim(), await claim()]).toEqual([true, false]);
    // One more, while that reply is being written.
    await receive(customer("m4", "And the red one?"));
    expect((await chat()).reply_due_at).not.toBeNull();
  });

  it("never moves times backwards for a late message", async () => {
    const now = Date.now();
    await receive(customer("new", "Second", { at: now }));
    await receive(customer("old", "First", { at: now - 3 * HOUR }));
    expect(await chat()).toMatchObject({ window_ends_at: new Date(now + 24 * HOUR), last_customer_at: new Date(now), last_message_at: new Date(now) });
    expect((await messages()).map((row) => row.text)).toEqual(["First", "Second"]);
    await receive(echo("old-echo", "Hello", { at: now - 4 * HOUR }));
    expect(await chat()).toMatchObject({ last_message_at: new Date(now), last_seller_at: new Date(now - 4 * HOUR) });
  });

  it("asks for the customer's name once and carries on without it", async () => {
    await receive(customer("m1", "Hi"));
    await receive(customer("m2", "Hello?"));
    expect(await chat()).toMatchObject({ username: "asha.k", name: "Asha" });
    expect(profileCalls).toBe(1);
    await pg.exec("delete from instagram_chats");
    profile = () => new Response(JSON.stringify({ error: { code: 230 } }), { status: 400 });
    await receive(customer("m3", "Hi"));
    expect(await chat()).toMatchObject({ username: null, name: null });
    expect(await events()).toMatchObject([{ status: "done" }, { status: "done" }, { status: "done" }]);
    expect(await rows("select status from instagram_connections")).toEqual([{ status: "CONNECTED" }]);
  });

  it("saves photos, story mentions and button taps", async () => {
    await receive(payload({ at: 1000, message: { mid: "m1", attachments: [{ type: "image" }] } }));
    await receive(payload({ at: 2000, message: { mid: "m2", attachments: [{ type: "story_mention" }] } }));
    await receive(payload({ at: 3000, postback: { mid: "m3", title: "Where is my order?", payload: "x" } }));
    expect(await messages()).toMatchObject([
      { text: null, media: "photo" }, { text: null, media: "story_mention" }, { text: "Where is my order?", media: null },
    ]);
  });
});

describe("unsent messages", () => {
  it("removes an unsent message and does not answer it", async () => {
    await receive(customer("m1", "my secret address"));
    await receive(customer("m2", "Price?"));
    await receive(unsent("m1"));
    expect(await messages()).toMatchObject([{ ig_message_id: "m1", text: null, media: null }, { ig_message_id: "m2", text: "Price?" }]);
    expect((await chat()).reply_due_at).not.toBeNull();
    await receive(unsent("m2"));
    expect((await chat()).reply_due_at).toBeNull();
    expect(JSON.stringify(await events())).not.toMatch(/secret address|Price/);
  });

  it("does not count messages that already have an answer", async () => {
    await receive(customer("m1", "Hi", { at: Date.now() - 60_000 }));
    expect(await claimReply()).toBe(true);
    await finishSend(db(), ORG, await beginSend(db(), { organizationId: ORG, chatId: (await chat()).id, sender: "ai", text: "Hello!", cards: null }), { igMessageId: "ours" });
    await receive(customer("m2", "Price?"));
    await pg.exec("update instagram_messages set created_at = now() + interval '1 second' where ig_message_id = 'm2'");
    await receive(unsent("m2"));
    expect((await chat()).reply_due_at).toBeNull();
  });

  it("still answers a message written during a reply when an older one is unsent", async () => {
    const now = Date.now();
    await receive(customer("a", "Price?", { at: now - 20_000 }));
    expect(await claimReply()).toBe(true);
    await receive(customer("b", "And the red one?", { at: now - 10_000 }));
    await finishSend(db(), ORG, await beginSend(db(), { organizationId: ORG, chatId: (await chat()).id, sender: "ai", text: "₹499", cards: null }), { igMessageId: "ours" });
    await receive(unsent("a"));
    expect((await chat()).reply_due_at).not.toBeNull();
    await receive(unsent("b"));
    expect((await chat()).reply_due_at).toBeNull();
  });

  it("still answers an older message that arrived late", async () => {
    const now = Date.now();
    await receive(customer("second", "Red one", { at: now }));
    await receive(customer("first", "Price?", { at: now - 10_000 }));
    await receive(unsent("second"));
    expect((await chat()).reply_due_at).not.toBeNull();
  });

  it("removes a message whose unsend was handled first", async () => {
    await receive(unsent("m1"));
    await receive(customer("m1", "my secret address"));
    expect(await messages()).toMatchObject([{ ig_message_id: "m1", text: null }]);
    expect((await chat()).reply_due_at).toBeNull();
    expect(JSON.stringify(await events())).not.toContain("secret address");
  });

  it("leaves the same message id in another workspace alone", async () => {
    await connect(OTHER_ORG, OTHER_IG);
    await receive(customer("m1", "Mine"));
    await receive(customer("m1", "Theirs", { ig: OTHER_IG }));
    await receive(unsent("m1"));
    expect((await messages()).map((row) => row.text).sort()).toEqual(["Theirs", null]);
  });
});

describe("messages from the shop", () => {
  const send = async (text: string | null = "It is ₹499", sender: "ai" | "seller" = "ai") => beginSend(db(), { organizationId: ORG, chatId: (await chat()).id, sender, text, cards: text ? null : [{ title: "Saree" }] });

  it("pauses AI when the seller replies in the Instagram app", async () => {
    await receive(customer("m1", "Price?", { at: Date.now() - 1000 }));
    const at = Date.now();
    await receive(echo("theirs", "It is ₹499", { at }));
    expect(await chat()).toMatchObject({ ai_state: "paused", last_seller_at: new Date(at), last_message_at: new Date(at), reply_due_at: null });
    expect((await messages())[1]).toMatchObject({ sender: "seller", direction: "outbound", text: "It is ₹499", send_status: "sent" });
  });

  it("does not mistake another workspace's message id for its own", async () => {
    await connect(OTHER_ORG, OTHER_IG);
    await receive(echo("same", "Theirs", { ig: OTHER_IG }));
    await receive(echo("same", "Mine"));
    expect((await messages()).map((row) => row.text).sort()).toEqual(["Mine", "Theirs"]);
  });

  it("keeps a seller's photo apart from an unsent message", async () => {
    await receive(echo("theirs", null));
    expect(await messages()).toMatchObject([{ sender: "seller", text: null, media: "other" }]);
  });

  it("does not take our own echo for a seller", async () => {
    await receive(customer("m1", "Price?"));
    const id = await send();
    await receive(echo("ours", "It is ₹499"));
    const [, waiting] = await events();
    expect(waiting).toMatchObject({ kind: "echo", status: "new", attempts: 0 });
    expect(seconds(waiting.run_after)).toBeGreaterThan(17);
    expect(seconds(waiting.run_after)).toBeLessThanOrEqual(20);
    await finishSend(db(), ORG, id, { igMessageId: "ours" });
    await makeDue();
    await processEvent(db(), waiting.id);
    expect(await chat()).toMatchObject({ ai_state: "on", last_seller_at: null });
    expect((await messages())[1]).toMatchObject({ sender: "ai", ig_message_id: "ours", send_status: "sent" });
    expect(await messages()).toHaveLength(2);
  });

  it("takes an unknown echo for the seller once our send is over 2 minutes old", async () => {
    await receive(customer("m1", "Price?"));
    await send();
    await pg.exec("update instagram_messages set created_at = now() - interval '121 seconds' where sender = 'ai'");
    await receive(echo("theirs", "Let me check"));
    expect(await chat()).toMatchObject({ ai_state: "paused" });
  });

  it("learns from the echo that an unclear send did arrive", async () => {
    await receive(customer("m1", "Price?"));
    const id = await send();
    await finishSend(db(), ORG, id, { failed: new InstagramError("No answer.", "unknown") });
    await receive(echo("ours", "It is ₹499"));
    expect((await messages())[1]).toMatchObject({ sender: "ai", ig_message_id: "ours", send_status: "sent" });
    expect(await chat()).toMatchObject({ ai_state: "on" });
  });

  it("refuses to send in another workspace's chat", async () => {
    await receive(customer("m1", "Price?"));
    const before = await chat();
    await expect(beginSend(db(), { organizationId: OTHER_ORG, chatId: before.id, sender: "seller", text: "Hi", cards: null })).rejects.toThrow(/could not save a message/);
    expect(await chat()).toEqual(before);
    expect(await messages()).toHaveLength(1);
  });

  it("does not finish another workspace's send", async () => {
    await receive(customer("m1", "Price?"));
    await finishSend(db(), OTHER_ORG, await send(), { igMessageId: "ours" });
    expect((await messages())[1]).toMatchObject({ send_status: "sending", ig_message_id: null });
  });

  it("does not change who answers another workspace's chat", async () => {
    await receive(customer("m1", "Price?"));
    const before = await chat();
    await setAiState(db(), OTHER_ORG, before.id, "paused");
    expect(await chat()).toEqual(before);
  });

  it("saves how a send ended, and only once", async () => {
    await receive(customer("m1", "Price?"));
    const failed = await send("one");
    await finishSend(db(), ORG, failed, { failed: new InstagramError("Refused.", "rejected") });
    await finishSend(db(), ORG, failed, { igMessageId: "late" });
    await finishSend(db(), ORG, await send(null), { igMessageId: "cards" });
    expect(await rows("select send_status, cards from instagram_messages where sender = 'ai' order by created_at")).toEqual([
      { send_status: "failed", cards: null }, { send_status: "sent", cards: [{ title: "Saree" }] },
    ]);
  });

  it("pauses AI when the seller replies from PostBus", async () => {
    await receive(customer("m1", "Price?"));
    await send("I am here", "seller");
    const row = await chat();
    expect(row).toMatchObject({ ai_state: "paused", reply_due_at: null });
    expect(Math.abs(seconds(row.last_seller_at))).toBeLessThan(5);
  });

  it("does not undo turning AI on when an older seller message comes late", async () => {
    await receive(echo("theirs", "Hello", { at: Date.now() - 60_000 }));
    await setAiState(db(), ORG, (await chat()).id, "on");
    await receive(echo("late", "One moment", { at: Date.now() - 30_000 }));
    expect(await chat()).toMatchObject({ ai_state: "on" });
    await pg.exec("update instagram_chats set ai_state_at = now() - interval '1 minute'");
    await receive(echo("newer", "Back again"));
    expect(await chat()).toMatchObject({ ai_state: "paused" });
  });
});

describe("seller messages that come late", () => {
  it("keeps the reply to a newer customer message", async () => {
    const now = Date.now();
    // Someone turned AI back on after the late message was written, so AI still answers this chat.
    await receive(echo("theirs", "Hello", { at: now - 60_000 }));
    await setAiState(db(), ORG, (await chat()).id, "on");
    await receive(customer("m1", "Price?", { at: now }));
    await receive(echo("late", "One moment", { at: now - 30_000 }));
    expect(await chat()).toMatchObject({ ai_state: "on", reply_due_at: expect.any(Date) });
  });

  it("keeps that reply time when it pauses the chat too", async () => {
    const now = Date.now();
    await receive(customer("m1", "Price?", { at: now }));
    await receive(echo("late", "One moment", { at: now - 30_000 }));
    expect(await chat()).toMatchObject({ ai_state: "paused", reply_due_at: expect.any(Date) });
  });

  it("does not undo a pause that was pressed and ended by hand", async () => {
    await receive(customer("m1", "Price?"));
    const { id } = await chat();
    await setAiState(db(), ORG, id, "paused");
    await setAiState(db(), ORG, id, "on");
    await receive(echo("late", "One moment", { at: Date.now() - 30_000 }));
    expect(await chat()).toMatchObject({ ai_state: "on" });
  });

  it("pauses a chat nobody has touched, even when the seller wrote first", async () => {
    await receive(customer("m1", "Price?"));
    await receive(echo("late", "One moment", { at: Date.now() - 30_000 }));
    expect(await chat()).toMatchObject({ ai_state: "paused" });
  });
});

describe("AI state", () => {
  it("wakes a paused chat after 24 hours but not a needs_you chat", async () => {
    const at = Date.now();
    await receive(echo("theirs", "Hello", { at }));
    const paused = await chat();
    expect(effectiveAiState(paused, new Date(at + 24 * HOUR - 1))).toBe("paused");
    expect(effectiveAiState(paused, new Date(at + 24 * HOUR))).toBe("on");

    await setAiState(db(), ORG, paused.id, "needs_you");
    await receive(echo("theirs-2", "On it", { at: at + 1 }));
    const waiting = await chat();
    expect(waiting.ai_state).toBe("needs_you");
    expect(effectiveAiState(waiting, new Date(at + 1000 * HOUR))).toBe("needs_you");
    await setAiState(db(), ORG, paused.id, "on");
    expect(effectiveAiState(await chat(), new Date())).toBe("on");
  });

  it("holds a pause pressed long after the seller's last message", async () => {
    await receive(echo("theirs", "Hello", { at: Date.now() - 72 * HOUR }));
    await setAiState(db(), ORG, (await chat()).id, "paused");
    expect(effectiveAiState(await chat(), new Date())).toBe("paused");
  });
});
