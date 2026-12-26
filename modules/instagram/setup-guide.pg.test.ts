import { readFileSync, readdirSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { deletionState } from "@/modules/instagram/privacy";
import { ORG, OTHER_ORG, createShopDb, resetShops } from "@/modules/instagram/reply.testkit";
import { runInstagramSweep } from "@/modules/instagram/sweep";

vi.hoisted(() => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-key-test-key-test-key-test-key";
});

/** Runs the SQL of docs/instagram-setup.md, part 10, as it stands there. */
const guide = readFileSync("docs/instagram-setup.md", "utf8").replace(/\r\n/g, "\n");
const [FIND_CHAT, DELETE_CHAT, FIND_SHOP, FIND_RUNNING, DELETE_SHOP] = [...guide.slice(guide.indexOf("## 10.")).matchAll(/```sql\n([\s\S]*?)```/g)].map((match) => match[1]);
const fill = (sql: string, values: Record<string, string>) => Object.entries(values).reduce((text, [name, value]) => text.replaceAll(name, value), sql);

let pg: PGlite;
let admin: SupabaseClient;
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const list = async (sql: string) => (await rows<{ v: string }>(`${sql} order by 1`)).map((row) => row.v);

const MENTION = "https://lookaside.fbsbx.com/mention";
async function customer(org: string, igsid: string, username: string, text: string) {
  const [{ id, connection_id }] = await rows<{ id: string; connection_id: string }>(
    "insert into instagram_chats (organization_id, connection_id, customer_igsid, username) select $1, id, $2, $3 from instagram_connections where organization_id = $1 returning id, connection_id",
    [org, igsid, username]
  );
  const tag = `${org === ORG ? "ours" : "theirs"}:${username}`;
  await rows("select instagram_save_message(p_org => $1, p_chat => $2, p_sender => 'customer', p_status => 'received', p_at => now(), p_text => $3, p_mid => $4)", [org, id, text, tag]);
  await rows("update instagram_messages set mention_url = $2 where ig_message_id = $1", [tag, `${MENTION}/${tag}`]);
  await rows("insert into instagram_rule_sends (organization_id, connection_id, kind, person_id, target_id) values ($1, $2, 'comment', $3, 'post')", [org, connection_id, igsid]);
  await rows("insert into notifications (organization_id, type, title, body, entity_type, entity_id) values ($1, 'instagram.needs_you', 't', $2, 'instagram_chat', $3)", [org, tag, id]);
  await rows("insert into instagram_clicks (code, organization_id, chat_id) values ($2, $1, $3)", [org, tag, id]);
  for (const [kind, payload] of [
    ["message", { igsid, text, mentionUrl: `${MENTION}/${tag}` }],
    ["comment", { from: { id: igsid, username }, text }],
    // Meta can give a commenter another id than a writer.
    ["comment-2", { from: { id: `other-${igsid}`, username: username.toUpperCase() }, text }],
  ] as const) {
    await rows("insert into instagram_events (dedupe_key, organization_id, connection_id, kind, payload) values ($1, $2, $3, $4, $5)", [`${tag}:${kind}`, org, connection_id, kind.split("-")[0], JSON.stringify(payload)]);
  }
  return id;
}

/** The post's name says which send it is, as the comment's number goes. A DM for each way in which a person gets into the sends: the chat, their id, and a comment that names them by another id. */
async function campaignSends(org: string, igsid: string, username: string, chatId: string) {
  const tag = `${org === ORG ? "ours" : "theirs"}:${username}`;
  const [{ id: connection }] = await rows<{ id: string }>("select id from instagram_connections where organization_id = $1", [org]);
  const [{ id: campaign }] = await rows<{ id: string }>("insert into instagram_campaigns (organization_id, connection_id, name, message) values ($1, $2, 'c', 'm') returning id", [org, connection]);
  for (const [comment, person, chat] of [["by-chat", `third-${igsid}`, chatId], ["by-id", igsid, null], ["by-name", `other-${igsid}`, null], ["by-same-id", `other-${igsid}`, null]] as const) {
    await rows("insert into instagram_campaign_sends (organization_id, connection_id, campaign_id, media_id, comment_id, person_id, chat_id, state) values ($1, $2, $3, $4, $4, $5, $6, 'sent')", [org, connection, campaign, `${tag}:${comment}`, person, chat]);
    await rows("insert into instagram_rule_sends (organization_id, connection_id, kind, person_id, target_id) values ($1, $2, 'comment', $3, 'post') on conflict do nothing", [org, connection, person]);
  }
  // One from more than 180 days ago: only the key still shows whose it is.
  await rows("insert into instagram_campaign_sends (organization_id, connection_id, campaign_id, media_id, comment_id, state) values ($1, $2, $3, $4, $4, 'sent')", [org, connection, campaign, `${tag}:old`]);
  await rows("update instagram_campaign_sends set person_key = (select person_key from instagram_campaign_sends where comment_id = $2) where comment_id like $1", [`${tag}:%`, `${tag}:by-chat`]);
  await rows("update instagram_events set payload = payload || jsonb_build_object('commentId', $2::text) where dedupe_key = $1", [`${tag}:comment-2`, `${tag}:by-name`]);
}

beforeAll(async () => {
  ({ pg, admin } = await createShopDb());
  await pg.exec(`
    alter table auth.users add column if not exists email text;
    insert into auth.users (id, email) values ('60000000-0000-4000-8000-000000000001', 'owner@demo.test'), ('60000000-0000-4000-8000-000000000002', 'owner@rival.test'), ('60000000-0000-4000-8000-000000000003', 'staff@demo.test');
  `);
}, 90_000);
afterAll(() => pg.close());
beforeEach(async () => {
  await resetShops(pg);
  await pg.exec("delete from instagram_jobs; delete from instagram_deletions; delete from organization_members;");
  await rows("insert into organization_members (organization_id, user_id, role) values ($1, '60000000-0000-4000-8000-000000000001', 'OWNER'), ($1, '60000000-0000-4000-8000-000000000003', 'OPERATOR'), ($2, '60000000-0000-4000-8000-000000000002', 'OWNER')", [ORG, OTHER_ORG]);
  await rows("update instagram_connections set username = 'demoshop', app_scoped_id = 'account-1', encrypted_token = null where organization_id = $1", [ORG]);
  await rows("update instagram_connections set username = 'rivalshop', app_scoped_id = 'account-2', encrypted_token = null where organization_id = $1", [OTHER_ORG]);
  await campaignSends(ORG, "501", "asha.k", await customer(ORG, "501", "asha.k", "My address is 12 ABC House. delete-4821"));
  await campaignSends(ORG, "502", "ravi", await customer(ORG, "502", "ravi", "Is the kurta in stock?"));
  await campaignSends(OTHER_ORG, "501", "asha.k", await customer(OTHER_ORG, "501", "asha.k", "Hello rival"));
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});

/** What is left of everybody, by table. */
const left = async () => ({
  chats: await list("select conn.username || ':' || c.username as v from instagram_chats c join instagram_connections conn on conn.id = c.connection_id"),
  messages: await list("select ig_message_id as v from instagram_messages"),
  events: await list("select dedupe_key as v from instagram_events where payload <> '{}'"),
  sends: await list("select organization_id || ':' || person_id as v from instagram_rule_sends"),
  campaignSends: await list("select media_id || ' ' || coalesce(person_id, 'nobody') || case when comment_id = media_id then '' when comment_id = 'gone:' || id then ' gone' else ' ?' end as v from instagram_campaign_sends"),
  notices: await list("select body as v from notifications"),
  clicks: await list("select code as v from instagram_clicks"),
});
const people = (org: string, igsid: string) => [igsid, `other-${igsid}`, `third-${igsid}`].map((person) => `${org}:${person}`);
const sent = (tag: string, igsid: string) => [`${tag}:by-chat third-${igsid}`, `${tag}:by-id ${igsid}`, `${tag}:by-name other-${igsid}`, `${tag}:by-same-id other-${igsid}`, `${tag}:old nobody`];
const events = (tag: string) => ["comment", "comment-2", "message"].map((kind) => `${tag}:${kind}`);

it("deletes one customer of one shop and nobody else", async () => {
  const find = fill(FIND_CHAT, { "THE-WORD": "delete-4821" });
  const found = await rows<{ chat_id: string }>(find);
  expect(found).toEqual([{ chat_id: expect.any(String), customer: "asha.k", shop: "demoshop", has_the_word: true }]);
  await pg.exec(fill(DELETE_CHAT, { "CHAT-ID": found[0].chat_id }));

  expect(await left()).toEqual({
    chats: ["demoshop:ravi", "rivalshop:asha.k"],
    messages: ["ours:ravi", "theirs:asha.k"],
    events: [...events("ours:ravi"), ...events("theirs:asha.k")],
    sends: [...people(ORG, "502"), ...people(OTHER_ORG, "501")],
    campaignSends: [...["by-chat", "by-id", "by-name", "by-same-id", "old"].map((name) => `ours:asha.k:${name} nobody gone`), ...sent("ours:ravi", "502"), ...sent("theirs:asha.k", "501")],
    notices: ["ours:ravi", "theirs:asha.k"],
    clicks: ["ours:asha.k", "ours:ravi", "theirs:asha.k"],
  });
  // Their sends are not linked to each other any more. Everybody else's are.
  const keys = (tag: string) => rows("select count(*)::int as sends, count(distinct person_key)::int as keys from instagram_campaign_sends where media_id like $1", [`${tag}:%`]);
  expect([await keys("ours:asha.k"), await keys("ours:ravi"), await keys("theirs:asha.k")]).toEqual([[{ sends: 5, keys: 5 }], [{ sends: 5, keys: 1 }], [{ sends: 5, keys: 1 }]]);
  expect(await rows(find)).toEqual([]);
  // Nor the link to a story in which they mentioned the shop.
  const links = async (tag: string) => [await list(`select mention_url as v from instagram_messages where mention_url like '%${tag}'`), await list(`select dedupe_key as v from instagram_events where payload::text like '%${MENTION}/${tag}%'`)];
  expect([await links("ours:asha.k"), await links("ours:ravi")]).toEqual([[[], []], [[`${MENTION}/ours:ravi`], ["ours:ravi:message"]]]);
  // Instagram repeats the event: its key is still known, so it is not saved again, and nothing works on the empty one.
  expect(await rows("select status, payload from instagram_events where dedupe_key = 'ours:asha.k:message'")).toEqual([{ status: "done", payload: {} }]);
  expect(await rows("insert into instagram_events (dedupe_key, organization_id, connection_id, kind, payload) select 'ours:asha.k:message', organization_id, id, 'message', '{\"text\":\"again\"}' from instagram_connections where organization_id = $1 on conflict (dedupe_key) do nothing returning id", [ORG])).toEqual([]);
});

it("finds and deletes the second chat of a person whose campaign DM was not confirmed", async () => {
  // Each shop has one, under the id that the comment had.
  await rows("insert into instagram_chats (organization_id, connection_id, customer_igsid, username) select organization_id, id, 'other-501', 'Asha.K' from instagram_connections");
  await rows("update instagram_campaign_sends s set chat_id = c.id, state = 'unknown' from instagram_chats c where s.connection_id = c.connection_id and c.customer_igsid = 'other-501' and s.media_id like '%asha.k:by-name'");
  const found = await rows<{ chat_id: string }>(fill(FIND_CHAT, { "THE-WORD": "delete-4821" }));
  expect(found).toMatchObject([{ customer: "asha.k", shop: "demoshop", has_the_word: true }, { customer: "Asha.K", shop: "demoshop", has_the_word: false }]);
  for (const { chat_id } of found) await pg.exec(fill(DELETE_CHAT, { "CHAT-ID": chat_id }));
  const { chats, campaignSends: sends } = await left();
  expect(chats.sort()).toEqual(["demoshop:ravi", "rivalshop:Asha.K", "rivalshop:asha.k"]);
  expect(sends.filter((row) => row.startsWith("ours:asha.k"))).toEqual(["by-chat", "by-id", "by-name", "by-same-id", "old"].map((name) => `ours:asha.k:${name} nobody gone`));
});

it("does not list the chat of somebody who took over a username", async () => {
  await customer(ORG, "900", "Asha.K", "Hello, I am new here");
  const found = await rows(fill(FIND_CHAT, { "THE-WORD": "delete-4821" }));
  expect(found).toMatchObject([{ customer: "asha.k", has_the_word: true }]);
});

it.each([
  ["no username", null, null],
  ["another username since", "asha.new", "asha.k"],
])("finds the second chat by the id in a campaign record when the person has %s", async (_, name, before) => {
  await rows("update instagram_chats set username = $1 where customer_igsid = '501' and organization_id = $2", [name, ORG]);
  // The person's id in the comment: a DM for it arrived in the first chat. The other shop's chat has the same id.
  await rows("insert into instagram_chats (organization_id, connection_id, customer_igsid, username) select organization_id, id, 'third-501', $1 from instagram_connections", [before]);
  await rows("insert into instagram_chats (organization_id, connection_id, customer_igsid, username) select organization_id, id, 'stranger', $1 from instagram_connections where organization_id = $2", [before && "someone", ORG]);
  const found = await rows<{ chat_id: string }>(fill(FIND_CHAT, { "THE-WORD": "delete-4821" }));
  expect(found).toMatchObject([{ customer: name, shop: "demoshop", has_the_word: true }, { customer: before, shop: "demoshop", has_the_word: false }]);
  for (const { chat_id } of found) await pg.exec(fill(DELETE_CHAT, { "CHAT-ID": chat_id }));
  expect(await list("select organization_id || ':' || customer_igsid as v from instagram_chats")).toEqual([`${ORG}:502`, `${ORG}:stranger`, `${OTHER_ORG}:501`, `${OTHER_ORG}:third-501`]);
});

it.each([null, ""])("matches nobody else when the chat has no username (%j)", async (username) => {
  await rows("update instagram_chats set username = $1 where organization_id = $2", [username, ORG]);
  await rows("update instagram_events set payload = jsonb_set(payload, '{from,username}', '\"\"') where organization_id = $1 and kind = 'comment'", [ORG]);
  const found = await rows<{ chat_id: string }>(fill(FIND_CHAT, { "THE-WORD": "delete-4821" }));
  expect(found).toHaveLength(1);
  await pg.exec(fill(DELETE_CHAT, { "CHAT-ID": found[0].chat_id }));
  const { chats, events: kept, campaignSends: sends } = await left();
  expect([chats.length, kept.filter((key) => key.startsWith("ours:ravi"))]).toEqual([2, events("ours:ravi")]);
  expect(sends.filter((row) => row.startsWith("ours:ravi"))).toEqual(sent("ours:ravi", "502"));
});

it("deletes one shop as a request from Meta does, and leaves the other shop alone", async () => {
  const [found, ...more] = await rows<{ app_scoped_id: string }>(fill(FIND_SHOP, { "SHOP-USERNAME": "DemoShop" }));
  expect(found).toMatchObject({ app_scoped_id: "account-1", username: "demoshop", owner: "owner@demo.test", deletion_code: null });
  expect(more).toEqual([]);
  const [started] = await rows<{ request_code: string; found_accounts: number }>(fill(DELETE_SHOP, { "APP-SCOPED-ID": found.app_scoped_id }));
  expect(started).toEqual({ request_code: expect.stringMatching(/^[0-9a-f]{20}$/), found_accounts: 1 });
  expect(await deletionState(admin, started.request_code)).toBe("running");

  vi.stubEnv("INSTAGRAM_ENABLED", "false");
  // A run that breaks off after it has emptied the username: only the second select still finds the account.
  const broken = { from: admin.from, rpc: (name: string, args: object) => (name === "instagram_delete_chats" ? { data: null, error: { message: "broken" } } : admin.rpc(name, args)) };
  await runInstagramSweep(broken as unknown as SupabaseClient);
  expect(await rows(fill(FIND_SHOP, { "SHOP-USERNAME": "demoshop" }))).toEqual([]);
  expect(await rows(FIND_RUNNING)).toEqual([{ deletion_code: started.request_code, workspace: "Demo Shop", owner: "owner@demo.test" }]);
  await pg.exec("update instagram_jobs set started_at = started_at - interval '61 minutes'");
  await runInstagramSweep(admin);
  vi.unstubAllEnvs();
  expect(await deletionState(admin, started.request_code)).toBe("done");
  expect(await rows(FIND_RUNNING)).toEqual([]);
  expect(await list("select username as v from instagram_connections")).toEqual(["rivalshop"]);
  expect(await left()).toEqual({
    chats: ["rivalshop:asha.k"],
    messages: ["theirs:asha.k"],
    events: events("theirs:asha.k"),
    sends: people(OTHER_ORG, "501"),
    campaignSends: sent("theirs:asha.k", "501"),
    notices: ["theirs:asha.k"],
    clicks: ["ours:asha.k", "ours:ravi", "theirs:asha.k"],
  });
});

it("lists every Instagram migration, in order", () => {
  const files = readdirSync("supabase/migrations").filter((name) => /^20261227.*_instagram/.test(name)).sort();
  expect([...guide.matchAll(/^ *\| `(\d+_instagram\w*\.sql)` \|/gm)].map((match) => match[1])).toEqual(files);
});
