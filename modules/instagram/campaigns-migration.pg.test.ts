import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const TABLES = ["instagram_campaigns", "instagram_campaign_sends", "instagram_posts", "instagram_post_numbers"];
const FUNCTIONS = [
  "instagram_claim_rule_send(uuid,uuid,text,text,text,int)",
  "instagram_delete_account(uuid,uuid)",
  "instagram_delete_old_events(int)",
  "instagram_claim_campaign_send(uuid,uuid,uuid,uuid,text,text,text,int)",
  "instagram_release_campaign_send(uuid,uuid,boolean)",
  "instagram_finish_campaign_send(uuid,uuid,text,text,text,timestamptz,text,text)",
  "instagram_mark_answers(uuid,uuid)",
  "instagram_claim_events_by_kind(int,boolean)",
  "instagram_due_posts(int,timestamptz)",
  "instagram_claim_post(uuid,uuid,text,timestamptz)",
  "instagram_close_campaign_sends(int)",
  "instagram_forget_people(int)",
  "instagram_delete_old_rule_sends(int)",
  "instagram_delete_account_batch(uuid,uuid,int)",
];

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

it("deletes one account's sends in batches, with their claims and events, and keeps the links", async () => {
  const mine = await account(ORG, "mine");
  const old = await account(ORG, "old", "DISCONNECTED");
  for (let n = 0; n < 5; n += 1) await newSend(ORG, old.connection, old.campaign, `more-${n}`);
  await rows("insert into instagram_events (dedupe_key, organization_id, connection_id, kind) select 'e' || n, $1, case when n = 7 then $2::uuid else $3::uuid end, 'comment' from generate_series(1, 7) n", [ORG, mine.connection, old.connection]);
  const batch = (org = ORG) => one<number>("select instagram_delete_account_batch($1, $2, 4) as value", [org, old.connection]);
  expect(await batch(OTHER_ORG)).toBe(0);
  // 4 sends, the claim and 4 events, then the other 2 sends and 2 events.
  expect([await batch(), await batch(), await batch()]).toEqual([9, 4, 0]);
  for (const table of ["instagram_campaign_sends", "instagram_rule_sends", "instagram_events"]) expect(await rows(`select connection_id from ${table}`)).toEqual([{ connection_id: mine.connection }]);
  expect(await rows("select code, campaign_send_id from instagram_clicks order by code")).toEqual([{ code: "mine", campaign_send_id: mine.send }, { code: "old", campaign_send_id: null }]);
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

describe("one campaign send", () => {
  let connection: string;
  let campaign: string;
  const take = (comment: string, org = ORG) =>
    one<string | null>("select instagram_claim_campaign_send($1, $2, $3, gen_random_uuid(), 'post', $4, 'person', 24) as value", [org, connection, campaign, comment]);
  const letGo = (send: string, failed = false, org = ORG) => one<boolean>("select instagram_release_campaign_send($1, $2, $3) as value", [org, send, failed]);
  const finish = (send: string, status: string, org = ORG) =>
    one<string | null>("select instagram_finish_campaign_send($1, $2, $3, 'person', 'Here it is', now(), $4) as value", [org, send, status, status === "sent" ? "mid" : null]);
  const state = () => rows("select state from instagram_campaign_sends order by created_at");
  beforeEach(async () => {
    connection = await connect(ORG, "1");
    campaign = await newCampaign(ORG, connection);
  });

  it("saves the claim and the send together, or neither", async () => {
    expect(await take("c1")).toBeTruthy();
    // The same person, and the same comment.
    expect([await take("c2"), await take("c1")]).toEqual([null, null]);
    await rows("delete from instagram_campaign_sends");
    await rows("delete from instagram_rule_sends");
    campaign = "40000000-0000-4000-8000-0000000000ff";
    await expect(take("c3")).rejects.toMatchObject({ code: "23503" });
    expect([await count("instagram_campaign_sends"), await count("instagram_rule_sends")]).toEqual([0, 0]);
  });

  it("gives one person of an account one key for all their DMs, that is not their id and outlives it", async () => {
    const key = (send: string | null | undefined) => one<string>("select person_key as value from instagram_campaign_sends where id = $1", [send]);
    const claimFor = async (org: string, conn: string, inCampaign: string, comment: string, person = "person") =>
      key(await one<string>("select instagram_claim_campaign_send($1, $2, $3, gen_random_uuid(), $4, $4, $5, 24) as value", [org, conn, inCampaign, comment, person]));
    const first = await claimFor(ORG, connection, campaign, "c1");
    // A row that no DM belongs to has a key of its own, and does not break the chain.
    await rows("update instagram_campaign_sends set created_at = created_at - interval '1 hour'");
    await rows("insert into instagram_campaign_sends (organization_id, connection_id, campaign_id, media_id, comment_id, person_id, state) values ($1, $2, $3, 'p', 'none', 'person', 'no_products')", [ORG, connection, campaign]);
    expect(await claimFor(ORG, connection, await newCampaign(ORG, connection), "c2")).toBe(first);

    const someone = await claimFor(ORG, connection, campaign, "c3", "someone else");
    const old = await connect(ORG, "old", "DISCONNECTED");
    const sameShop = await claimFor(ORG, old, await newCampaign(ORG, old), "c4");
    const theirs = await connect(OTHER_ORG, "2");
    const otherShop = await claimFor(OTHER_ORG, theirs, await newCampaign(OTHER_ORG, theirs), "c1");
    expect(new Set([first, someone, sameShop, otherShop]).size).toBe(4);

    await rows("update instagram_campaign_sends set created_at = created_at - interval '181 days'");
    await rows("select instagram_forget_people(100)");
    expect(await rows("select distinct person_id, person_key from instagram_campaign_sends where media_id in ('c1', 'c2') and organization_id = $1", [ORG])).toEqual([{ person_id: null, person_key: first }]);
    // Nothing connects the person to their old sends any more.
    expect(await claimFor(ORG, connection, campaign, "c5")).not.toBe(first);
  });

  it("adds the key to a table that was made without it, a different one for each row", async () => {
    await take("c1");
    await newSend(ORG, connection, campaign, "c2");
    await db.exec("alter table instagram_campaign_sends drop column person_key");
    const file = readFileSync("supabase/migrations/20261227100000_instagram_campaigns.sql", "utf8");
    await db.exec(file);
    const keys = await rows<{ person_key: string }>("select person_key from instagram_campaign_sends order by comment_id");
    expect(new Set(keys.map(({ person_key }) => person_key)).size).toBe(2);
    await db.exec(file);
    expect(await rows("select person_key from instagram_campaign_sends order by comment_id")).toEqual(keys);
  });

  it("lets go only while the DM is being sent, and only of its own claim", async () => {
    const first = (await take("c1"))!;
    expect(await letGo(first, false, OTHER_ORG)).toBe(false);
    await rows("insert into instagram_clicks (code, organization_id, campaign_send_id) values ('code', $1, $2)", [ORG, first]);
    expect(await letGo(first)).toBe(true);
    for (const table of ["instagram_campaign_sends", "instagram_rule_sends", "instagram_clicks"]) expect(await count(table)).toBe(0);

    const second = (await take("c1"))!;
    // Another DM claimed the person since.
    await rows("update instagram_rule_sends set sent_at = sent_at + interval '1 second'");
    expect(await letGo(second, true)).toBe(true);
    expect([await state(), await count("instagram_rule_sends")]).toEqual([[{ state: "failed" }], 1]);

    await rows("delete from instagram_rule_sends");
    const third = (await take("c3"))!;
    await finish(third, "unknown");
    expect(await letGo(third)).toBe(false);
    expect([(await state())[1], await count("instagram_rule_sends")]).toEqual([{ state: "unknown" }, 1]);
  });

  it("saves a DM that went out although its answers cannot be marked", async () => {
    const chat = await one<string>("insert into instagram_chats (organization_id, connection_id, customer_igsid) values ($1, $2, 'person') returning id as value", [ORG, connection]);
    const send = (await take("c1"))!;
    await rows("select instagram_save_message(p_org => $1, p_chat => $2, p_sender => 'customer', p_status => 'received', p_at => now() + interval '1 second', p_text => 'Yes')", [ORG, chat]);
    const works = (await one<string>("select pg_get_functiondef('instagram_mark_answers(uuid,uuid)'::regprocedure) as value"))!;
    await db.exec("create or replace function instagram_mark_answers(p_org uuid, p_chat uuid) returns void language plpgsql as $$ begin raise exception 'private words'; end $$");
    const warnings: string[] = [];
    try {
      await db.query("select instagram_finish_campaign_send($1, $2, 'sent', 'person', 'Here it is', now(), 'mid')", [ORG, send], { onNotice: ({ message }) => void warnings.push(message ?? "") });
    } finally {
      await db.exec(works);
    }
    expect(warnings).toEqual([`instagram: the answers of send ${send} were not marked (P0001)`]);
    expect(await rows("select state, chat_id, answered_at from instagram_campaign_sends")).toEqual([{ state: "sent", chat_id: chat, answered_at: null }]);
    expect(await rows("select send_status from instagram_messages where sender = 'rule'")).toEqual([{ send_status: "sent" }]);
    await rows("select instagram_mark_answers($1, $2)", [ORG, chat]);
    expect(await rows("select answered_at from instagram_campaign_sends")).toEqual([{ answered_at: expect.any(Date) }]);
  });

  it("saves the result once, in any order, and never turns a sent DM back", async () => {
    const send = (await take("c1"))!;
    expect(await finish(send, "sent", OTHER_ORG)).toBeNull();
    const chat = await finish(send, "unknown");
    expect(await finish(send, "sent")).toBe(chat);
    expect(await finish(send, "unknown")).toBe(chat);
    expect(await state()).toEqual([{ state: "sent" }]);
    expect(await rows("select chat_id, sender, send_status, ig_message_id from instagram_messages")).toEqual([{ chat_id: chat, sender: "rule", send_status: "sent", ig_message_id: "mid" }]);
    expect(await rows("select window_ends_at, reply_due_at from instagram_chats")).toEqual([{ window_ends_at: null, reply_due_at: null }]);
    await expect(finish(send, "failed")).rejects.toThrow(/wrong status/);
  });
});

describe("taking comments", () => {
  const add = (connection: string, name: string, count: number, over: { kind?: string; attempts?: number; run?: string; made?: string } = {}) =>
    rows(
      `insert into instagram_events (dedupe_key, organization_id, connection_id, kind, attempts, run_after, created_at)
       select $2 || n, c.organization_id, c.id, $4, $5, now() + $6::interval, now() + $7::interval from instagram_connections c, generate_series(1, $3::int) n where c.id = $1`,
      [connection, name, count, over.kind ?? "comment", over.attempts ?? 0, over.run ?? "-1 minute", over.made ?? "-1 minute"]
    );
  const take = async (limit: number, comments = true) =>
    (await rows<{ dedupe_key: string; attempts: number }>("select * from instagram_claim_events_by_kind($1, $2)", [limit, comments])).map((row) => [row.dedupe_key.replace(/\d+$/, ""), row.attempts]);
  const names = async (limit: number) => (await take(limit)).map(([name]) => name).sort().join("");

  it("takes turns between accounts and holds what it took for 2 minutes", async () => {
    const [a, b] = [await connect(ORG, "1"), await connect(OTHER_ORG, "2")];
    await add(a, "a", 20, { run: "-1 hour" });
    await add(b, "b", 3);
    await add(b, "later", 1, { run: "1 minute" });
    await add(a, "m", 1, { kind: "message" });
    expect(await names(4)).toBe("aabb");
    expect(await names(4)).toBe("aaab");
    expect(await names(50)).toBe("a".repeat(15));
    expect(await names(50)).toBe("");
    expect(await take(50, false)).toEqual([["m", 1]]);
    await db.exec("update instagram_events set run_after = run_after - interval '121 seconds'");
    expect(await take(50)).toHaveLength(24);
    expect(await rows("select attempts, count(*)::int as n from instagram_events group by 1 order by 1")).toEqual([{ attempts: 1, n: 2 }, { attempts: 2, n: 23 }]);
  });

  it("gives each of many busy accounts its turn", async () => {
    await db.exec("insert into organizations select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid from generate_series(1, 30) n");
    for (const [index, { id }] of (await rows<{ id: string }>("select id from organizations where id::text like '00000000%'")).entries()) await add(await connect(id, `9${index}`), `x${index}-`, 60, { run: "-1 hour" });
    await add(await connect(ORG, "1"), "small", 1);
    let rounds = 0;
    // One in three each time. Without turns all 1,800 others would go first.
    while (rounds < 80 && !(await names(10)).includes("small")) rounds += 1;
    expect(rounds).toBeLessThan(80);
  });

  it.each(["comments_after", "send_after"])("leaves out an account that has to wait, except for what is older than 7 days (%s)", async (column) => {
    const a = await connect(ORG, "1");
    await add(a, "new", 2);
    await add(a, "old", 1, { made: "-169 hours" });
    await db.exec(`update instagram_connections set ${column} = now() + interval '1 hour'`);
    expect(await names(10)).toBe("old");
    await db.exec(`update instagram_connections set ${column} = now() - interval '1 second'`);
    expect(await names(10)).toBe("newnew");
  });

  it("hands out a comment that was tried 5 times to be closed, and gives up in the end", async () => {
    const a = await connect(ORG, "1");
    await add(a, "c", 1, { attempts: 5 });
    await add(a, "m", 1, { attempts: 5, kind: "message" });
    for (const attempts of [6, 7, 8, 9, 10]) {
      expect(await take(10)).toEqual([["c", attempts]]);
      await db.exec("update instagram_events set run_after = now()");
    }
    expect(await take(10)).toEqual([]);
    expect(await take(10, false)).toEqual([]);
    expect(await rows("select status from instagram_events")).toEqual([{ status: "failed" }, { status: "failed" }]);
  });
});
