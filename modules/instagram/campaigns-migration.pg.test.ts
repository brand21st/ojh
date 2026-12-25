import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const TABLES = ["instagram_campaigns", "instagram_campaign_sends", "instagram_posts", "instagram_post_numbers"];
const FUNCTIONS = ["instagram_claim_rule_send(uuid,uuid,text,text,text,int)", "instagram_delete_account(uuid,uuid)"];

let db: PGlite;
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const one = async <T>(sql: string, params: unknown[] = []) => (await rows<{ value: T }>(sql, params))[0]?.value;
const count = (table: string) => one<number>(`select count(*)::int as value from ${table}`);

const connect = (org: string, ig: string, status = "CONNECTED") =>
  one<string>("insert into instagram_connections (organization_id, ig_user_id, app_scoped_id, status) values ($1, $2, $2, $3) returning id as value", [org, ig, status]);
const newCampaign = (org: string, connection: string) =>
  one<string>("insert into instagram_campaigns (organization_id, connection_id, name, message) values ($1, $2, 'Onam sarees', 'Here it is') returning id as value", [org, connection]);
const newSend = (org: string, connection: string, campaign: string, comment: string, chat: string | null = null) =>
  one<string>(
    `insert into instagram_campaign_sends (organization_id, connection_id, campaign_id, media_id, comment_id, person_id, chat_id, state)
     values ($1, $2, $3, 'post', $4, 'person', $5, 'sent') returning id as value`,
    [org, connection, campaign, comment, chat]
  );
const claim = (org: string, connection: string, target = "post", hours: number | null = 24) =>
  one<boolean>("select instagram_claim_rule_send($1, $2, 'comment', 'person', $3, $4) as value", [org, connection, target, hours]);

/** One row in every table for an account. Both accounts have the same post id, which only their own rows may follow. */
async function account(org: string, ig: string, status?: string) {
  const connection = await connect(org, ig, status);
  const chat = await one<string>("insert into instagram_chats (organization_id, connection_id, customer_igsid) values ($1, $2, 'person') returning id as value", [org, connection]);
  const campaign = await newCampaign(org, connection);
  const send = await newSend(org, connection, campaign, `comment-${ig}`, chat);
  const order = await one<string>("insert into orders values (gen_random_uuid()) returning id as value");
  await rows("insert into instagram_clicks (code, organization_id, chat_id, campaign_send_id, order_id) values ($1, $2, $3, $4, $5)", [ig, org, chat, send, order]);
  await rows("insert into instagram_posts (organization_id, connection_id, media_id) values ($1, $2, 'post')", [org, connection]);
  await rows("insert into instagram_post_numbers (organization_id, connection_id, media_id, day, views) values ($1, $2, 'post', '2026-12-20', 10)", [org, connection]);
  await claim(org, connection, `post-${ig}`);
  return { connection, chat, campaign, send, order };
}

beforeAll(async () => {
  db = new PGlite();
  // Hosted Supabase gives new tables and functions to every role, so the migration must take that back.
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    create table public.organizations(id uuid primary key);
    create table public.profiles(id uuid primary key);
    create table public.products(id uuid primary key);
    create table public.orders(id uuid primary key);
    create table public.notifications(id uuid primary key default gen_random_uuid(), organization_id uuid, entity_type text, entity_id uuid);
  `);
  // The last one twice: running it again must be safe.
  for (const file of ["090000_instagram_automation", "094000_instagram_sweep", "100000_instagram_campaigns", "100000_instagram_campaigns"]) {
    await db.exec(readFileSync(`supabase/migrations/20261227${file}.sql`, "utf8"));
  }
}, 60_000);
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec(`truncate organizations cascade; insert into organizations values ('${ORG}'), ('${OTHER_ORG}');`);
});

it("gives anon and authenticated no access to the new tables", async () => {
  for (const table of TABLES) {
    for (const role of ["anon", "authenticated"]) {
      expect(await one("select has_table_privilege($1, $2, 'select,insert,update,delete') as value", [role, `public.${table}`])).toBe(false);
    }
    expect(await one("select has_table_privilege('service_role', $1, 'select') as value", [`public.${table}`])).toBe(true);
    expect(await one("select relrowsecurity as value from pg_class where oid = $1::regclass", [`public.${table}`])).toBe(true);
  }
  for (const fn of FUNCTIONS) {
    const canRun = (role: string) => one("select has_function_privilege($1, $2, 'execute') as value", [role, `public.${fn}`]);
    expect([await canRun("anon"), await canRun("authenticated"), await canRun("service_role")]).toEqual([false, false, true]);
  }
});

it("refuses a second send row for one comment", async () => {
  const connection = await connect(ORG, "1");
  const campaign = await newCampaign(ORG, connection);
  await newSend(ORG, connection, campaign, "comment");
  await expect(newSend(ORG, connection, await newCampaign(ORG, connection), "comment")).rejects.toThrow(/duplicate/);
  await expect(newSend(ORG, connection, campaign, "comment-2")).resolves.toBeTruthy();
});

it("keeps sends and their clicks when a chat is deleted", async () => {
  const { connection, send } = await account(ORG, "1");
  expect(await one("select instagram_delete_chats(10, $1) as value", [connection])).toBe(1);
  expect(await rows("select id, chat_id, state from instagram_campaign_sends")).toEqual([{ id: send, chat_id: null, state: "sent" }]);
  expect(await rows("select chat_id, campaign_send_id from instagram_clicks")).toEqual([{ chat_id: null, campaign_send_id: send }]);
});

it("deletes everything with the workspace", async () => {
  await account(ORG, "1");
  await account(OTHER_ORG, "2");
  await rows("delete from organizations where id = $1", [ORG]);
  for (const table of [...TABLES, "instagram_clicks", "instagram_rule_sends"]) {
    expect(await rows(`select organization_id from ${table}`)).toEqual([{ organization_id: OTHER_ORG }]);
  }
});

it("removes exactly one account's rows on a deletion request, also inside one workspace", async () => {
  const live = await account(ORG, "live");
  // Its rows are the newer ones, so nothing but the account tells them apart.
  const old = await account(ORG, "old", "DISCONNECTED");
  await rows("select * from instagram_start_deletion('old', now() + interval '1 second', 'code')");
  await rows("select instagram_delete_account($1, $2)", [ORG, old.connection]);

  for (const table of [...TABLES, "instagram_rule_sends"]) {
    expect(await rows(`select connection_id from ${table}`)).toEqual([{ connection_id: live.connection }]);
  }
  // Clicks and their orders stay for the numbers, without the send.
  expect(await rows("select code, organization_id, campaign_send_id, order_id from instagram_clicks order by code")).toEqual([
    { code: "live", organization_id: ORG, campaign_send_id: live.send, order_id: live.order },
    { code: "old", organization_id: ORG, campaign_send_id: null, order_id: old.order },
  ]);
});

it("refuses links to another account or another workspace", async () => {
  const mine = await account(ORG, "mine");
  const old = await account(ORG, "old", "DISCONNECTED");
  const theirs = await account(OTHER_ORG, "theirs");
  const refused = { code: "23503" };
  // Accepted, this send would block the deletion of the old account for good.
  await expect(newSend(ORG, mine.connection, old.campaign, "c1")).rejects.toMatchObject(refused);
  await expect(newSend(ORG, mine.connection, theirs.campaign, "c2")).rejects.toMatchObject(refused);
  await expect(newSend(ORG, mine.connection, mine.campaign, "c3", theirs.chat)).rejects.toMatchObject(refused);
  await expect(rows("insert into instagram_clicks (code, organization_id, campaign_send_id) values ('c4', $1, $2)", [ORG, theirs.send])).rejects.toMatchObject(refused);
  // And nothing of a workspace hangs from another workspace's account.
  await expect(newCampaign(ORG, theirs.connection)).rejects.toMatchObject(refused);
  await expect(rows("insert into instagram_posts (organization_id, connection_id, media_id) values ($1, $2, 'post-2')", [ORG, theirs.connection])).rejects.toMatchObject(refused);
  await expect(rows("insert into instagram_rule_sends (organization_id, connection_id, kind, person_id, target_id) values ($1, $2, 'comment', 'p', 't')", [ORG, theirs.connection])).rejects.toMatchObject(refused);
});

it("deletes a campaign only while it has no sends", async () => {
  const { connection, campaign } = await account(ORG, "1");
  await expect(rows("delete from instagram_campaigns where id = $1", [campaign])).rejects.toMatchObject({ code: "23503" });
  await rows("delete from instagram_campaigns where id = $1", [await newCampaign(ORG, connection)]);
  expect(await count("instagram_campaigns")).toBe(1);
});

it("keeps the limits of a campaign", async () => {
  const connection = await connect(ORG, "1");
  await newCampaign(ORG, connection);
  for (const change of [
    "name = ''", "name = repeat('x', 81)", "message = ''", "message = repeat('x', 301)", "product_mode = 'all'",
    "post_ids = array_fill('p'::text, array[51])", "words = array_fill('w'::text, array[21])",
    "product_ids = array_fill(gen_random_uuid(), array[4])", "public_replies = array_fill('r'::text, array[6])",
  ]) {
    await expect(rows(`update instagram_campaigns set ${change}`), change).rejects.toMatchObject({ code: "23514" });
  }
});

it("claims a rule send for an account of the same workspace only", async () => {
  const mine = await connect(ORG, "1");
  await expect(claim(OTHER_ORG, mine)).rejects.toThrow(/connection not found/);
  expect([await claim(ORG, mine), await claim(ORG, mine)]).toEqual([true, false]);

  // A later send belongs to the account that sends it.
  await rows("update instagram_connections set status = 'DISCONNECTED'");
  await rows("update instagram_rule_sends set sent_at = sent_at - interval '25 hours'");
  const next = await connect(ORG, "2");
  expect(await claim(ORG, next)).toBe(true);
  expect(await rows("select connection_id from instagram_rule_sends")).toEqual([{ connection_id: next }]);
});
