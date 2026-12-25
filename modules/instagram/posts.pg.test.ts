import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Real tables, sweep and Instagram client. Meta is a stand-in behind fetch. */
vi.hoisted(() => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-key-test-key-test-key-test-key";
});

import { encryptSecret } from "@/lib/security/crypto";
import { loadConnection } from "@/modules/instagram/connection";
import { productsForPost } from "@/modules/instagram/post-products";
import { refreshPostNumbers, savePosts } from "@/modules/instagram/posts";
import { deleteAccountData, deletionState } from "@/modules/instagram/privacy";
import { ORG, OTHER_ORG, createShopDb, resetShops } from "@/modules/instagram/reply.testkit";
import { runInstagramSweep } from "@/modules/instagram/sweep";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** 25 December, 5:30 pm in India. */
const NOW = new Date("2026-12-25T12:00:00Z");
const ALL = { views: 900, reach: 700, likes: 50, comments: 9, saved: 4, shares: 0 };
const MISSING = { code: 100, error_subcode: 33 };
type Refusal = { code: number; error_subcode?: number };

let pg: PGlite;
let admin: SupabaseClient;
let logs: string[];
/** In order: "token post" for details, "token post/insights" for numbers. */
let asked: string[];
let details: (id: string, token: string) => Record<string, unknown> | Refusal;
let numbers: (id: string, token: string) => Record<string, unknown> | Refusal;
let onAsk: () => Promise<unknown> | void;

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const one = async <T>(sql: string, params: unknown[] = []) => (await rows<{ v: T }>(sql, params))[0]?.v;
const connectionId = (org = ORG) => one<string>("select id as v from instagram_connections where organization_id = $1 and status <> 'DISCONNECTED'", [org]);
const count = (table: string, where = "true") => one<number>(`select count(*)::int as v from ${table} where ${where}`);
const saved = (columns = "*") => rows(`select ${columns} from instagram_posts order by media_id`);
const savedNumbers = () => rows("select media_id, day::text, views::int, reach::int, likes::int, comments::int, saves::int, shares::int from instagram_post_numbers order by media_id, day");
const askedPosts = () => asked.filter((call) => !call.includes("/")).map((call) => call.split(" ")[1]);
const refresh = (ago = 0, hasTime?: () => boolean) => refreshPostNumbers(admin, new Date(NOW.getTime() + ago), hasTime);
const time = (offset: number) => new Date(NOW.getTime() + offset).toISOString();

async function campaign({ org = ORG, connection, ...over }: { org?: string; connection?: string } & Record<string, unknown> = {}) {
  const values: Record<string, unknown> = { organization_id: org, connection_id: connection ?? (await connectionId(org)), name: "c", message: "m", post_ids: ["p1"], launched_at: time(-60 * DAY), ...over };
  const keys = Object.keys(values);
  return (await one<string>(`insert into instagram_campaigns (${keys.join(", ")}) values (${keys.map((_, n) => `$${n + 1}`).join(", ")}) returning id as v`, keys.map((key) => values[key])))!;
}
let comments = 0;
async function send(campaignId: string, over: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = { campaign_id: campaignId, media_id: "p1", comment_id: `c${(comments += 1)}`, person_id: "555", state: "sent", created_at: time(-HOUR), ...over };
  const keys = Object.keys(values);
  return (await one<string>(
    `insert into instagram_campaign_sends (organization_id, connection_id, ${keys.join(", ")})
     select organization_id, connection_id, ${keys.map((_, n) => `$${n + 1}`).join(", ")} from instagram_campaigns where id = $1 returning id as v`,
    keys.map((key) => values[key])
  ))!;
}
async function newShop(ig: string) {
  const org = (await one<string>("insert into organizations (id, name) values (gen_random_uuid(), 'Shop') returning id as v"))!;
  await rows("insert into instagram_connections (organization_id, ig_user_id, encrypted_token, insights_allowed) values ($1, $2, $3, true)", [org, ig, encryptSecret(`token-${ig}`)]);
  return org;
}

beforeAll(async () => {
  ({ pg, admin } = await createShopDb());
}, 90_000);
afterAll(() => pg.close());
beforeEach(async () => {
  await resetShops(pg);
  await pg.exec("delete from instagram_jobs; delete from instagram_deletions; update instagram_connections set insights_allowed = true;");
  asked = [];
  onAsk = () => undefined;
  details = (id) => ({ id, permalink: `https://www.instagram.com/reel/${id}/`, media_type: "VIDEO", thumbnail_url: `https://cdn.test/${id}.jpg`, caption: `About ${id}`, timestamp: "2026-12-20T10:00:00+0000" });
  numbers = () => ALL;
  vi.stubGlobal("fetch", async (input: unknown, init: { headers: Record<string, string> }) => {
    const url = new URL(String(input));
    const [, id, insights] = /^\/v27\.0\/([^/]+)(\/insights)?$/.exec(url.pathname) ?? [];
    if (url.pathname.endsWith("/subscribed_apps")) return new Response(JSON.stringify({ success: true }));
    if (!id) throw new Error("Unexpected request in a test.");
    const token = init.headers.Authorization.replace("Bearer ", "");
    asked.push(`${token} ${id}${insights ?? ""}`);
    await onAsk();
    const answer = (insights ? numbers : details)(id, token);
    if ("code" in answer) return new Response(JSON.stringify({ error: answer }), { status: 400 });
    if (!insights) return new Response(JSON.stringify(answer));
    const metrics = url.searchParams.get("metric")!.split(",").filter((name) => name in answer);
    return new Response(JSON.stringify({ data: metrics.map((name) => ({ name, values: [{ value: answer[name] }] })) }));
  });
  vi.stubEnv("INSTAGRAM_ENABLED", "true");
  vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", "*");
  logs = [];
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void logs.push(JSON.stringify(args)));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("numbers", () => {
  const FULL = { media_id: "p1", views: 900, reach: 700, likes: 50, comments: 9, saves: 4, shares: 0 };

  it("keeps one row per post per India day, updated in place", async () => {
    await campaign();
    expect(await refresh()).toBe(1);
    expect(await savedNumbers()).toEqual([{ ...FULL, day: "2026-12-25" }]);
    numbers = () => ({ ...ALL, views: 950 });
    // 11:59 pm in India, then half past midnight.
    await refresh(6 * HOUR + 29 * 60_000);
    expect(await savedNumbers()).toEqual([{ ...FULL, day: "2026-12-25", views: 950 }]);
    await pg.exec("update instagram_posts set checked_at = null");
    await refresh(7 * HOUR);
    expect((await savedNumbers()).map(({ day }) => day)).toEqual(["2026-12-25", "2026-12-26"]);
  });

  it("does not replace a known number with null", async () => {
    await campaign();
    await refresh();
    numbers = () => ({ reach: 800 });
    await refresh(6 * HOUR);
    expect(await savedNumbers()).toEqual([{ ...FULL, day: "2026-12-25", reach: 800 }]);
    numbers = () => ({});
    await pg.exec("update instagram_posts set checked_at = null");
    await refresh(6 * HOUR + 60_000);
    expect(await savedNumbers()).toEqual([{ ...FULL, day: "2026-12-25", reach: 800 }]);
    // The next day starts without yesterday's numbers.
    numbers = () => ({ views: 1000 });
    await refresh(DAY);
    expect((await savedNumbers())[1]).toEqual({ media_id: "p1", day: "2026-12-26", views: 1000, reach: null, likes: null, comments: null, saves: null, shares: null });
  });

  it("saves no row when Instagram gives nothing, and says so once a day without naming the post", async () => {
    numbers = () => ({});
    await campaign({ post_ids: ["17900001"] });
    const empty = () => logs.filter((line) => line.includes("instagram.post_numbers_empty"));
    expect(await refresh()).toBe(1);
    await refresh(6 * HOUR);
    expect([await savedNumbers(), empty().length]).toEqual([[], 1]);
    await refresh(DAY);
    expect(empty()).toHaveLength(2);
    expect(logs.join()).not.toMatch(/17900001|token-1784|About/);
  });

  it("still says that the numbers are empty when an earlier try of that day failed", async () => {
    const empty = () => logs.filter((line) => line.includes("instagram.post_numbers_empty")).length;
    await campaign();
    numbers = () => ({ code: 2 });
    await refresh(-6 * HOUR);
    expect(empty()).toBe(0);
    numbers = () => ({});
    await refresh();
    await refresh(6 * HOUR);
    expect(empty()).toBe(1);
  });

  it("skips accounts without the insights permission or needing reconnect", async () => {
    await campaign();
    await campaign({ org: OTHER_ORG, post_ids: ["p2"] });
    await rows("update instagram_connections set insights_allowed = false where organization_id = $1", [ORG]);
    await rows("update instagram_connections set status = 'RECONNECT_NEEDED' where organization_id = $1", [OTHER_ORG]);
    expect(await refresh()).toBe(1);
    // The details need only the basic permission.
    expect(asked).toEqual(["token-1784 p1"]);
    expect(await saved("media_id, caption")).toEqual([{ media_id: "p1", caption: "About p1" }]);
    expect(await savedNumbers()).toEqual([]);
  });

  it("keeps the details and the connection when only the numbers are refused", async () => {
    numbers = () => ({ code: 10 });
    await campaign({ post_ids: ["p1", "p2"] });
    expect(await refresh()).toBe(2);
    expect(await saved("caption")).toEqual([{ caption: "About p1" }, { caption: "About p2" }]);
    expect(await one("select status as v from instagram_connections where organization_id = $1", [ORG])).toBe("CONNECTED");
  });
});

describe("details", () => {
  it("saves them for a campaign without comments, and renews them", async () => {
    await campaign();
    await refresh();
    expect(await saved("permalink, thumbnail_url, caption, is_reel, posted_at, missing_at")).toEqual([
      { permalink: "https://www.instagram.com/reel/p1/", thumbnail_url: "https://cdn.test/p1.jpg", caption: "About p1", is_reel: true, posted_at: new Date("2026-12-20T10:00:00Z"), missing_at: null },
    ]);
    details = (id) => ({ id, permalink: "https://www.instagram.com/p/new/", media_url: "https://cdn.test/new.jpg" });
    await refresh(6 * HOUR);
    expect(await saved("thumbnail_url, caption, is_reel")).toEqual([{ thumbnail_url: "https://cdn.test/new.jpg", caption: null, is_reel: false }]);
  });

  it("keeps a known caption when Instagram refuses to give captions", async () => {
    await campaign();
    await refresh();
    const real = details;
    details = (id, token) => (asked.length % 2 ? { code: 100 } : { ...real(id, token), caption: undefined, thumbnail_url: "https://cdn.test/new.jpg" });
    numbers = () => ({ code: 10 });
    asked = [];
    await refresh(6 * HOUR);
    expect(asked).toEqual(["token-1784 p1", "token-1784 p1", "token-1784 p1/insights"]);
    expect(await saved("caption, thumbnail_url")).toEqual([{ caption: "About p1", thumbnail_url: "https://cdn.test/new.jpg" }]);
    const conn = (await loadConnection(admin, ORG))!;
    const post = { id: "p1", permalink: null, thumbnailUrl: null, caption: null, isReel: false, postedAt: null };
    await savePosts(admin, conn, [{ ...post, captionRefused: true }, { ...post, id: "p2", caption: "Two" }, { ...post, id: "p3", captionRefused: true }]);
    expect(await saved("caption")).toEqual([{ caption: "About p1" }, { caption: "Two" }, { caption: null }]);
  });

  it("marks a deleted post missing, keeps its numbers and carries on with the rest", async () => {
    await campaign({ post_ids: ["p1", "p2"] });
    await refresh();
    const real = details;
    details = (id, token) => (id === "p1" ? MISSING : real(id, token));
    numbers = () => ({ ...ALL, views: 1000 });
    expect(await refresh(6 * HOUR)).toBe(2);
    const [gone, kept] = await saved("caption, missing_at");
    expect(gone).toEqual({ caption: "About p1", missing_at: expect.any(Date) });
    expect(kept).toEqual({ caption: "About p2", missing_at: null });
    expect((await savedNumbers()).map(({ views }) => views)).toEqual([900, 1000]);

    // Asked again after a day, not after 6 hours. The first time stays.
    asked = [];
    await refresh(12 * HOUR);
    expect(askedPosts()).toEqual(["p2"]);
    await refresh(30 * HOUR);
    expect(askedPosts().sort()).toEqual(["p1", "p2", "p2"]);
    expect((await saved("missing_at"))[0]).toEqual({ missing_at: gone.missing_at });
    details = real;
    await refresh(54 * HOUR);
    expect((await saved("missing_at"))[0]).toEqual({ missing_at: null });
  });

  it("does not mark a post missing for a failure that passes", async () => {
    details = () => ({ ...MISSING, is_transient: true });
    await campaign();
    expect(await refresh()).toBe(0);
    expect(await saved("missing_at, details_at")).toEqual([{ missing_at: null, details_at: null }]);
  });

  it("asks for a reconnect when the login is lost, but not for a refusal of one post", async () => {
    const status = () => one("select status as v from instagram_connections where organization_id = $1", [ORG]);
    await campaign({ post_ids: ["p1", "p2"] });
    details = () => ({ code: 10 });
    await refresh();
    expect([await status(), askedPosts()]).toEqual(["CONNECTED", ["p1", "p2"]]);
    details = () => ({ code: 190 });
    asked = [];
    await refresh(6 * HOUR);
    expect([await status(), asked]).toEqual(["RECONNECT_NEEDED", ["token-1784 p1"]]);
    // The other post did not lose its turn.
    await rows("update instagram_connections set status = 'CONNECTED' where organization_id = $1", [ORG]);
    asked = [];
    await refresh(6 * HOUR + 60_000);
    expect(askedPosts()).toEqual(["p2"]);
  });

  it("saves a list of posts without touching what we worked out about them", async () => {
    const conn = (await loadConnection(admin, ORG))!;
    const post = { id: "p1", permalink: "https://x.test/p1", thumbnailUrl: null, caption: "Old", isReel: false, postedAt: null };
    await savePosts(admin, conn, []);
    await savePosts(admin, conn, [post, { ...post, id: "p2" }]);
    const pick = "40000000-0000-4000-8000-0000000000aa";
    await rows("update instagram_posts set picked_product_ids = $1, picked_at = $2, checked_at = $2, missing_at = $2", [[pick], NOW]);
    await savePosts(admin, conn, [{ ...post, caption: "New" }]);
    expect(await saved("caption, picked_product_ids, picked_at, checked_at, missing_at")).toEqual([
      { caption: "New", picked_product_ids: [pick], picked_at: NOW, checked_at: NOW, missing_at: null },
      { caption: "Old", picked_product_ids: [pick], picked_at: NOW, checked_at: NOW, missing_at: NOW },
    ]);
  });

  it("does not let a post that was never read look like one without a caption", async () => {
    await campaign();
    const real = details;
    details = () => ({ code: 2 });
    await refresh();
    expect(await saved("caption, details_at")).toEqual([{ caption: null, details_at: null }]);
    details = real;
    asked = [];
    await productsForPost(admin, (await loadConnection(admin, ORG))!, "token-1784", "p1");
    expect(askedPosts()).toEqual(["p1"]);
    expect(await saved("caption")).toEqual([{ caption: "About p1" }]);
  });
});

describe("which posts", () => {
  it("takes active campaigns, those ended in the last 7 days and posts with a send in the last 30 days", async () => {
    await campaign({ post_ids: ["active", "shared"] });
    await campaign({ post_ids: ["active-with-end", "shared"], ends_at: time(HOUR) });
    await campaign({ post_ids: ["just-ended"], ends_at: time(-7 * DAY + HOUR), paused_at: time(-8 * DAY) });
    await campaign({ post_ids: ["long-ended"], ends_at: time(-7 * DAY - HOUR) });
    await campaign({ post_ids: ["draft"], launched_at: null });
    await campaign({ post_ids: ["later"], starts_at: time(HOUR) });
    await campaign({ post_ids: ["paused"], paused_at: time(-HOUR) });
    const everywhere = await campaign({ post_ids: [], all_posts: true, archived_at: time(-HOUR) });
    for (let n = 0; n < 3; n += 1) await send(everywhere, { media_id: "sent" });
    await send(everywhere, { media_id: "sent-old", created_at: time(-31 * DAY) });
    await send(everywhere, { media_id: "also-sent", created_at: time(-29 * DAY) });
    await refresh();
    expect(askedPosts().sort()).toEqual(["active", "active-with-end", "also-sent", "just-ended", "sent", "shared"]);
  });

  it("asks only about posts of the account that is connected now", async () => {
    await send(await campaign({ post_ids: ["old"] }), { media_id: "old" });
    await rows("update instagram_connections set status = 'DISCONNECTED', encrypted_token = null where organization_id = $1", [ORG]);
    await rows("insert into instagram_connections (organization_id, ig_user_id, encrypted_token) values ($1, '1799', $2)", [ORG, encryptSecret("token-1799")]);
    await campaign({ post_ids: ["new"] });
    await refresh();
    expect(asked).toEqual(["token-1799 new"]);
  });

  it("leaves a workspace alone that is not opened, or whose data is being deleted", async () => {
    vi.stubEnv("INSTAGRAM_ORG_ALLOWLIST", OTHER_ORG);
    await campaign();
    await campaign({ org: OTHER_ORG, post_ids: ["p2"] });
    await rows("update instagram_connections set deletion_code = 'code' where organization_id = $1", [OTHER_ORG]);
    expect(await refresh()).toBe(0);
    expect(asked).toEqual([]);
  });

  it("asks about a post once in 6 hours, also when it failed", async () => {
    await campaign();
    details = () => ({ code: 2 });
    expect([await refresh(), await refresh(HOUR), await refresh(6 * HOUR - 1), await refresh(6 * HOUR)]).toEqual([0, 0, 0, 0]);
    expect(askedPosts()).toEqual(["p1", "p1"]);
  });

  it("takes 20 a run, the longest unasked first, and gives every account its turn", async () => {
    await campaign({ post_ids: Array.from({ length: 50 }, (_, n) => `big-${n}`) });
    await campaign({ org: OTHER_ORG, post_ids: ["small-new", "small-old", "small-older"] });
    const small = await connectionId(OTHER_ORG);
    for (const [id, hours] of [["small-old", 7], ["small-older", 8]]) await rows("insert into instagram_posts (organization_id, connection_id, media_id, checked_at) values ($1, $2, $3, $4)", [OTHER_ORG, small, id, time(-Number(hours) * HOUR)]);
    expect(await refresh()).toBe(20);
    expect(askedPosts().filter((id) => id.startsWith("small"))).toEqual(["small-new", "small-older", "small-old"]);
    expect([await refresh(60_000), await refresh(120_000), await refresh(180_000)]).toEqual([20, 13, 0]);
    expect(new Set(askedPosts()).size).toBe(53);
  });

  it("rotates between more accounts than fit in a run", async () => {
    for (let n = 0; n < 23; n += 1) await campaign({ org: await newShop(`9${n}`), post_ids: [`a${n}`, `b${n}`] });
    await refresh();
    await refresh(60_000);
    // Every account had its turn, before any had a third.
    expect(new Set(asked.map((call) => call.split(" ")[0])).size).toBe(23);
  }, 20_000);
});

describe("limits and time", () => {
  it("stops for one account after a rate limit and continues with others", async () => {
    await campaign({ post_ids: ["p1", "p2", "p3"] });
    await campaign({ org: OTHER_ORG, post_ids: ["q1", "q2"] });
    const real = details;
    details = (id, token) => (id === "p2" ? { code: 4 } : real(id, token));
    expect(await refresh()).toBe(3);
    expect(askedPosts().sort()).toEqual(["p1", "p2", "q1", "q2"]);
    // It was only reading: messages and answers to comments go on.
    expect(await rows("select send_after, comments_after, slow_downs, comment_slow_downs from instagram_connections where organization_id = $1", [ORG])).toEqual([{ send_after: null, comments_after: null, slow_downs: 0, comment_slow_downs: 0 }]);
    // The post that was not reached is still due.
    asked = [];
    await refresh(60_000);
    expect(askedPosts()).toEqual(["p3"]);
  });

  it("stops at a limit on the numbers too", async () => {
    await campaign({ post_ids: ["p1", "p2"] });
    numbers = () => ({ code: 613 });
    expect(await refresh()).toBe(1);
    expect(askedPosts()).toEqual(["p1"]);
  });

  it("begins no post without time, and leaves those for the next run", async () => {
    await campaign({ post_ids: ["p1", "p2", "p3"] });
    let left = 2;
    expect(await refresh(0, () => left-- > 0)).toBe(2);
    expect(await refresh(60_000)).toBe(1);
    expect(askedPosts()).toEqual(["p1", "p2", "p3"]);
  });

  it("asks once when two runs overlap", async () => {
    await campaign({ post_ids: ["p1", "p2", "p3"] });
    const both = await Promise.all([refresh(), refresh()]);
    expect(both[0] + both[1]).toBe(3);
    expect(askedPosts().sort()).toEqual(["p1", "p2", "p3"]);
  });

  it("goes on with the next post when the database fails", async () => {
    await campaign({ post_ids: ["p1", "p2"] });
    let failing = true;
    const broken = {
      from: (table: string) => {
        if (table === "instagram_post_numbers" && failing) {
          failing = false;
          throw new Error("broken");
        }
        return admin.from(table);
      },
      rpc: admin.rpc,
    } as unknown as SupabaseClient;
    await refreshPostNumbers(broken, NOW);
    expect((await savedNumbers()).map(({ media_id }) => media_id)).toEqual(["p2"]);
  });
});

describe("in the minute job", () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

  it("reads the numbers, and nothing while Instagram is switched off", async () => {
    await campaign({ launched_at: ago(DAY) });
    vi.stubEnv("INSTAGRAM_ENABLED", "false");
    await runInstagramSweep(admin);
    expect(asked).toEqual([]);
    vi.stubEnv("INSTAGRAM_ENABLED", "true");
    await runInstagramSweep(admin);
    expect(asked).toEqual(["token-1784 p1", "token-1784 p1/insights"]);
    expect(await count("instagram_post_numbers")).toBe(1);
  });

  it("begins no post after its time and does not wait past the total", async () => {
    await campaign({ launched_at: ago(DAY) });
    await runInstagramSweep(admin, { tidyMs: 0 });
    expect(asked).toEqual([]);
    let answer: () => void = () => undefined;
    onAsk = () => new Promise<void>((resolve) => { answer = resolve; });
    const startedAt = Date.now();
    await runInstagramSweep(admin, { totalMs: 1500 });
    expect([asked.length, Date.now() - startedAt < 5000]).toEqual([1, true]);
    onAsk = () => undefined;
    answer();
    // It goes on by itself.
    await vi.waitFor(async () => expect(await count("instagram_post_numbers")).toBe(1));
  }, 10_000);

  it("closes sends of dead workers as unclear, with the chat, and counts them", async () => {
    const id = await campaign({ launched_at: ago(DAY) });
    const chat = await one<string>("insert into instagram_chats (organization_id, connection_id, customer_igsid) select organization_id, connection_id, '555' from instagram_campaigns where id = $1 returning id as v", [id]);
    await rows("insert into instagram_messages (organization_id, chat_id, direction, sender, text, send_status, created_at) values ($1, $2, 'inbound', 'customer', 'Yes', 'received', $3)", [ORG, chat, ago(5 * 60_000)]);
    await send(id, { comment_id: "dead", state: "sending", created_at: ago(11 * 60_000) });
    await send(id, { comment_id: "dead-no-chat", person_id: "556", state: "sending", created_at: ago(11 * 60_000) });
    await send(id, { comment_id: "running", state: "sending", created_at: ago(9 * 60_000) });
    await runInstagramSweep(admin);
    expect(await rows("select comment_id, state, chat_id, answered_at is not null as answered from instagram_campaign_sends order by comment_id")).toEqual([
      { comment_id: "dead", state: "unknown", chat_id: chat, answered: true },
      { comment_id: "dead-no-chat", state: "unknown", chat_id: null, answered: false },
      { comment_id: "running", state: "sending", chat_id: null, answered: false },
    ]);
    expect(logs.filter((line) => line.includes("instagram.campaign_sends_unclear") && line.includes("2"))).toHaveLength(1);
  });

  it.each(["true", "false"])("removes person_id and the comment's number from sends after 180 days and keeps the counts (enabled: %s)", async (enabled) => {
    vi.stubEnv("INSTAGRAM_ENABLED", enabled);
    const id = await campaign({ launched_at: ago(200 * DAY), archived_at: ago(DAY) });
    await send(id, { comment_id: "old", created_at: ago(180 * DAY + HOUR) });
    await send(id, { comment_id: "new", created_at: ago(180 * DAY - HOUR) });
    await rows("insert into instagram_rule_sends (organization_id, connection_id, kind, person_id, target_id, sent_at) select $1, id, 'comment', p, 't', now() - make_interval(hours => h) from instagram_connections, (values ('gone', 49), ('kept', 47)) x(p, h) where organization_id = $1", [ORG]);
    await runInstagramSweep(admin);
    expect(await rows("select case comment_id when 'gone:' || id then 'gone' else comment_id end as comment_id, person_id, state from instagram_campaign_sends order by created_at")).toEqual([{ comment_id: "gone", person_id: null, state: "sent" }, { comment_id: "new", person_id: "555", state: "sent" }]);
    expect(await rows("select person_id from instagram_rule_sends")).toEqual([{ person_id: "kept" }]);
  });

  it("cleans up more than one batch in a run", async () => {
    const id = await campaign({ launched_at: ago(200 * DAY), archived_at: ago(DAY) });
    await rows("insert into instagram_campaign_sends (organization_id, connection_id, campaign_id, media_id, comment_id, person_id, state, created_at) select organization_id, connection_id, id, 'p', 'many-' || n, n, 'sent', now() - interval '190 days' from instagram_campaigns, generate_series(1, 2300) n where id = $1", [id]);
    await rows("insert into instagram_rule_sends (organization_id, connection_id, kind, person_id, target_id, sent_at) select organization_id, connection_id, 'comment', n, 't', now() - interval '3 days' from instagram_campaigns, generate_series(1, 1100) n where id = $1", [id]);
    await runInstagramSweep(admin);
    expect([await count("instagram_campaign_sends", "person_id is null"), await count("instagram_rule_sends")]).toEqual([2300, 0]);
  }, 20_000);
});

it("removes campaigns, sends, posts and numbers on a Meta deletion request", async () => {
  await rows("update instagram_connections set app_scoped_id = 'account-' || ig_user_id");
  for (const org of [ORG, OTHER_ORG]) {
    const id = await campaign({ org });
    await send(id);
    await rows("insert into instagram_rule_sends (organization_id, connection_id, kind, person_id, target_id) select organization_id, connection_id, 'comment', '555', 'p1' from instagram_campaigns where id = $1", [id]);
  }
  await rows("insert into instagram_campaign_sends (organization_id, connection_id, campaign_id, media_id, comment_id, state) select organization_id, connection_id, id, 'p1', 'many-' || n, 'sent' from instagram_campaigns, generate_series(1, 2100) n where organization_id = $1", [ORG]);
  await refresh();
  expect(await count("instagram_post_numbers")).toBe(2);

  await deleteAccountData(admin, { userId: "account-1784", issuedAt: new Date() });
  for (const table of ["instagram_connections", "instagram_campaigns", "instagram_campaign_sends", "instagram_posts", "instagram_post_numbers", "instagram_rule_sends"]) {
    expect(await rows(`select organization_id from ${table}`), table).toEqual([{ organization_id: OTHER_ORG }]);
  }
}, 20_000);

it("finishes a deletion that broke off in the middle of the sends, before the rest of the clean-up", async () => {
  await rows("update instagram_connections set app_scoped_id = 'account-' || ig_user_id");
  await campaign();
  await campaign({ org: OTHER_ORG });
  await rows("insert into instagram_campaign_sends (organization_id, connection_id, campaign_id, media_id, comment_id, state) select organization_id, connection_id, id, 'p1', 'many-' || n, 'sent' from instagram_campaigns, generate_series(1, 2100) n");
  let batches = 0;
  const calls: string[] = [];
  const client = {
    from: admin.from,
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push(name);
      if (name === "instagram_delete_account_batch" && (batches += 1) === 2) return { data: null, error: { code: "57014" } };
      return admin.rpc(name, args);
    },
  } as unknown as SupabaseClient;
  const code = await deleteAccountData(client, { userId: "account-1784", issuedAt: new Date() });
  const left = (org: string) => count("instagram_campaign_sends", `organization_id = '${org}'`);
  expect([await left(ORG), await left(OTHER_ORG), await deletionState(admin, code)]).toEqual([1100, 2100, "running"]);

  calls.length = 0;
  await runInstagramSweep(client);
  expect([await left(ORG), await left(OTHER_ORG), await deletionState(admin, code)]).toEqual([0, 2100, "done"]);
  expect(await rows("select organization_id from instagram_campaigns")).toEqual([{ organization_id: OTHER_ORG }]);
  expect(calls.indexOf("instagram_delete_account")).toBeGreaterThan(-1);
  expect(calls.indexOf("instagram_delete_account")).toBeLessThan(calls.indexOf("instagram_delete_old_events"));
}, 20_000);
