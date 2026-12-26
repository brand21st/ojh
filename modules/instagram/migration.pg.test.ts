import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const SAME_IG = "17840000000000001";
const TABLES = [
  "instagram_connections",
  "instagram_chats",
  "instagram_messages",
  "instagram_events",
  "instagram_rules",
  "instagram_rule_sends",
  "instagram_reply_usage",
  "instagram_free_replies",
  "instagram_clicks",
];
const FUNCTIONS = [
  "instagram_claim_reply(uuid,int)",
  "instagram_claim_events(int,uuid)",
  "instagram_save_message(uuid,uuid,text,text,timestamptz,text,text,jsonb,text,uuid,int,text,uuid[],boolean)",
  "instagram_count_ai_run(uuid,uuid,int)",
  "instagram_claim_rule_send(uuid,uuid,text,text,text,int)",
  "instagram_reserve_reply(uuid,uuid,text,int,int,timestamptz)",
  "instagram_ask_reply(uuid,uuid,timestamptz,timestamptz,timestamptz,int)",
];
const DEC = "2026-12-20T06:00:00Z";
let db: PGlite;
let connection: string;
let chat: string;

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await db.query<{ value: T }>(sql, params);
  return rows[0]?.value;
}
const connect = (org: string, ig: string) =>
  one<string>("insert into instagram_connections (organization_id, ig_user_id) values ($1, $2) returning id as value", [org, ig]);
const newChat = (customer: string, org = ORG, conn = connection) =>
  one<string>(
    "insert into instagram_chats (organization_id, connection_id, customer_igsid) values ($1, $2, $3) returning id as value",
    [org, conn, customer]
  );
type Reserve = { org?: string; chat?: string; dayCap?: number; chatCap?: number; now?: string };
const reserve = (key: string, input: Reserve = {}) =>
  one<string>("select instagram_reserve_reply($1, $2, $3, $4, $5, $6) as value", [
    input.org ?? ORG, input.chat ?? chat, key, input.dayCap ?? 1000, input.chatCap ?? 1000, input.now ?? DEC,
  ]);
const setState = (key: string, state: string) => db.query("update instagram_reply_usage set state = $2 where key = $1", [key, state]);
const freeAmount = (org: string, amount: number) =>
  db.query("insert into instagram_free_replies (organization_id, monthly_replies) values ($1, $2)", [org, amount]);
/** `count` sent replies, saved directly. */
const useReplies = (count: number, input: { chat: string; at: string; kind?: string }) =>
  db.query(
    `insert into instagram_reply_usage (key, organization_id, chat_id, month, day, kind, state, created_at)
     select 'used-' || gen_random_uuid(), $1, $2, to_char($3::timestamptz at time zone 'Asia/Kolkata', 'YYYY-MM'),
            ($3::timestamptz at time zone 'Asia/Kolkata')::date, $4, 'sent', $3::timestamptz
       from generate_series(1, $5::int)`,
    [ORG, input.chat, input.at, input.kind ?? "free", count]
  );
const claim = (id: string) => one<boolean>("select instagram_claim_reply($1, 60) as value", [id]);
const claims = (id: string, times: number) => Promise.all(Array.from({ length: times }, () => claim(id)));
const due = (id: string, offset: string) =>
  db.query("update instagram_chats set reply_due_at = now() + $2::interval where id = $1", [id, offset]);
const addEvent = (key: string, input: { status?: string; attempts?: number; runAfter?: string } = {}) =>
  db.query(
    `insert into instagram_events (dedupe_key, organization_id, connection_id, kind, status, attempts, run_after)
     values ($1, $2, $3, 'message', $4, $5, now() + $6::interval)`,
    [key, ORG, connection, input.status ?? "new", input.attempts ?? 0, input.runAfter ?? "-1 second"]
  );
const claimEvents = async (limit = 10) =>
  (await db.query<{ dedupe_key: string; status: string; attempts: number }>("select * from instagram_claim_events($1)", [limit])).rows;

describe("Instagram tables", () => {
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
      insert into public.organizations values ('${ORG}'), ('${OTHER_ORG}');
    `);
    for (const file of ["090000_instagram_automation", "094000_instagram_sweep", "100000_instagram_campaigns", "120000_instagram_stories"]) await db.exec(readFileSync(`supabase/migrations/20261227${file}.sql`, "utf8"));
  }, 60_000);
  afterAll(() => db.close());
  beforeEach(async () => {
    await db.exec(`
      delete from instagram_reply_usage; delete from instagram_rule_sends; delete from instagram_connections;
      delete from instagram_free_replies where organization_id is not null;
    `);
    connection = await connect(ORG, SAME_IG);
    chat = await newChat("customer-1");
  });

  describe("connections", () => {
    it("refuses the same Instagram account in two workspaces", async () => {
      await expect(connect(OTHER_ORG, SAME_IG)).rejects.toThrow(/duplicate/);
      await db.query("update instagram_connections set status = 'RECONNECT_NEEDED' where id = $1", [connection]);
      await expect(connect(OTHER_ORG, SAME_IG)).rejects.toThrow(/duplicate/);
    });

    it("lets another workspace connect the account after a disconnect", async () => {
      await db.query("update instagram_connections set status = 'DISCONNECTED', encrypted_token = null where id = $1", [connection]);
      await expect(connect(OTHER_ORG, SAME_IG)).resolves.toBeTruthy();
    });

    it("allows one live account per workspace", async () => {
      await expect(connect(ORG, "another-account")).rejects.toThrow(/duplicate/);
      await db.query("update instagram_connections set status = 'DISCONNECTED' where id = $1", [connection]);
      await expect(connect(ORG, "another-account")).resolves.toBeTruthy();
    });

    it("starts with every switch off", async () => {
      const { rows } = await db.query("select ai_on, comments_on, stories_on, tone, coupon_ids from instagram_connections");
      expect(rows).toEqual([{ ai_on: false, comments_on: false, stories_on: false, tone: "friendly", coupon_ids: [] }]);
    });
  });

  describe("claiming a reply", () => {
    it("lets one runner claim a due chat", async () => {
      await due(chat, "-1 second");
      expect(await claims(chat, 2)).toEqual([true, false]);
    });

    it("does not claim a chat before it is due", async () => {
      expect(await claim(chat)).toBe(false);
      await due(chat, "4 seconds");
      expect(await claim(chat)).toBe(false);
    });

    it("keeps a message that arrives during the reply for the next claim", async () => {
      await due(chat, "-1 second");
      await claim(chat);
      expect(await one("select reply_due_at as value from instagram_chats where id = $1", [chat])).toBeNull();
      await due(chat, "-1 second");
      expect(await claim(chat)).toBe(false);
      await db.query("update instagram_chats set reply_lock_until = now() - interval '1 second' where id = $1", [chat]);
      expect(await claim(chat)).toBe(true);
    });
  });

  describe("counting AI runs", () => {
    const count = (max: number, org = ORG) => one<boolean>("select instagram_count_ai_run($1, $2, $3) as value", [org, chat, max]);

    it("stops at the limit and starts again after 24 hours", async () => {
      expect([await count(2), await count(2), await count(2), await count(2)]).toEqual([true, true, false, false]);
      await db.exec("update instagram_chats set ai_runs_since = now() - interval '23 hours'");
      expect(await count(2)).toBe(false);
      await db.exec("update instagram_chats set ai_runs_since = now() - interval '24 hours 1 second'");
      expect([await count(2), await count(2), await count(2)]).toEqual([true, true, false]);
    });

    it("counts nothing for another workspace", async () => {
      expect(await count(2, OTHER_ORG)).toBe(false);
      expect(await one("select ai_runs as value from instagram_chats")).toBe(0);
    });
  });

  describe("claiming events", () => {
    it("hands each due event out once, up to the limit", async () => {
      await addEvent("a", { runAfter: "-3 seconds" });
      await addEvent("b", { runAfter: "-2 seconds" });
      await addEvent("later", { runAfter: "20 seconds" });
      await addEvent("done", { status: "done" });
      expect(await claimEvents(1)).toMatchObject([{ dedupe_key: "a", status: "working", attempts: 1 }]);
      expect(await claimEvents()).toMatchObject([{ dedupe_key: "b" }]);
      expect(await claimEvents()).toEqual([]);
    });

    it("retakes an event stuck for 2 minutes", async () => {
      await addEvent("a");
      await claimEvents();
      const age = (time: string) => db.query("update instagram_events set run_after = run_after - $1::interval", [time]);
      await age("110 seconds");
      expect(await claimEvents()).toEqual([]);
      await age("11 seconds");
      expect(await claimEvents()).toMatchObject([{ dedupe_key: "a", attempts: 2 }]);
    });

    it("stops after 5 attempts and marks the event failed", async () => {
      await addEvent("fifth", { attempts: 4 });
      await addEvent("over", { status: "working", attempts: 5 });
      expect(await claimEvents()).toMatchObject([{ dedupe_key: "fifth", attempts: 5 }]);
      expect(await one("select status as value from instagram_events where dedupe_key = 'over'")).toBe("failed");
    });

    it("saves a repeated event once", async () => {
      await addEvent("a");
      await expect(addEvent("a")).rejects.toThrow(/duplicate/);
    });
  });

  describe("claiming a rule send", () => {
    const send = (target = "post", org = ORG, hours: number | null = 24, conn = connection) =>
      one<boolean>("select instagram_claim_rule_send($1, $2, 'comment', 'person', $3, $4) as value", [org, conn, target, hours]);

    it("sends once per person and target in the given hours", async () => {
      const theirs = await connect(OTHER_ORG, "their-account");
      expect([await send(), await send(), await send("post-2"), await send("post", OTHER_ORG, 24, theirs)]).toEqual([true, false, true, true]);
      await db.query("update instagram_rule_sends set sent_at = sent_at - interval '25 hours'");
      expect([await send(), await send()]).toEqual([true, false]);
    });

    it("sends once ever when no hours are given", async () => {
      expect(await send()).toBe(true);
      await db.query("update instagram_rule_sends set sent_at = sent_at - interval '10 years'");
      expect(await send("post", ORG, null)).toBe(false);
    });
  });

  describe("reserving a reply", () => {
    it("gives 100 free replies, then asks for credits", async () => {
      for (let i = 0; i < 100; i++) expect(await reserve(`k${i}`)).toBe("FREE");
      expect(await reserve("k100")).toBe("CREDIT");
      expect(await reserve("k100")).toBe("DUPLICATE");
      const { rows } = await db.query("select kind, state, count(*)::int as n from instagram_reply_usage group by 1, 2 order by 1");
      expect(rows).toEqual([
        { kind: "credit", state: "reserved", n: 1 },
        { kind: "free", state: "reserved", n: 100 },
      ]);
    });

    it("resets on the 1st in India", async () => {
      await useReplies(100, { chat, at: "2026-12-20T06:00:00Z" });
      expect(await reserve("dec", { now: "2026-12-31T18:29:59Z" })).toBe("CREDIT");
      expect(await reserve("jan", { now: "2026-12-31T18:30:00Z" })).toBe("FREE");
      const { rows } = await db.query("select month, day::text from instagram_reply_usage where key = 'jan'");
      expect(rows).toEqual([{ month: "2027-01", day: "2027-01-01" }]);
    });

    it("prefers the workspace's own free amount", async () => {
      await freeAmount(ORG, 1);
      expect(await reserve("a")).toBe("FREE");
      expect(await reserve("b")).toBe("CREDIT");
    });

    it("does not count another workspace's replies", async () => {
      await db.query("update instagram_free_replies set monthly_replies = 1 where organization_id is null");
      try {
        const otherConnection = await connect(OTHER_ORG, "other-account");
        const otherChat = await newChat("customer-1", OTHER_ORG, otherConnection);
        expect(await reserve("a")).toBe("FREE");
        expect(await reserve("b", { org: OTHER_ORG, chat: otherChat })).toBe("FREE");
        await expect(reserve("c", { org: OTHER_ORG })).rejects.toThrow(/chat not found/);
      } finally {
        await db.query("update instagram_free_replies set monthly_replies = 100 where organization_id is null");
      }
    });

    it("counts credit replies toward the caps but not the free amount", async () => {
      await freeAmount(ORG, 1);
      await useReplies(5, { chat, at: DEC, kind: "credit" });
      expect(await reserve("a")).toBe("FREE");
      expect(await reserve("b", { chatCap: 6 })).toBe("CHAT_CAP");
    });

    it("gives a released reply back and lets its key be used again", async () => {
      await freeAmount(ORG, 1);
      expect(await reserve("a")).toBe("FREE");
      await setState("a", "released");
      expect(await reserve("b")).toBe("FREE");
      expect(await reserve("a")).toBe("CREDIT");
      expect(await reserve("a")).toBe("DUPLICATE");
      await setState("a", "sent");
      expect(await reserve("a")).toBe("DUPLICATE");
    });

    it("refuses a key released by another workspace and leaves its row alone", async () => {
      const otherConnection = await connect(OTHER_ORG, "other-account");
      const otherChat = await newChat("customer-1", OTHER_ORG, otherConnection);
      expect(await reserve("a")).toBe("FREE");
      await setState("a", "released");
      expect(await reserve("a", { org: OTHER_ORG, chat: otherChat })).toBe("DUPLICATE");
      const { rows } = await db.query("select organization_id, chat_id, state from instagram_reply_usage");
      expect(rows).toEqual([{ organization_id: ORG, chat_id: chat, state: "released" }]);
    });

    it("ignores a reservation older than 10 minutes unless it was sent", async () => {
      await freeAmount(ORG, 1);
      expect(await reserve("a")).toBe("FREE");
      expect(await reserve("b", { now: "2026-12-20T06:09:59Z" })).toBe("CREDIT");
      expect(await reserve("a", { now: "2026-12-20T06:11:00Z" })).toBe("DUPLICATE");
      expect(await reserve("c", { now: "2026-12-20T06:11:00Z" })).toBe("FREE");
      await setState("c", "sent");
      expect(await reserve("d", { now: "2026-12-20T08:00:00Z" })).toBe("CREDIT");
    });

    it("stops at the chat cap and the day cap", async () => {
      const other = await newChat("customer-2");
      await useReplies(30, { chat, at: DEC });
      const reserve31stInChat = () => reserve("31st", { chatCap: 30 });
      expect(await reserve31stInChat()).toBe("CHAT_CAP");
      expect(await reserve("elsewhere", { chat: other, chatCap: 30 })).toBe("FREE");
      await useReplies(969, { chat: other, at: DEC });
      const reserve1001stToday = () => reserve("1001st", { chatCap: 5000 });
      expect(await reserve1001stToday()).toBe("DAILY_CAP");
      // A refused reply saves nothing, so the same key works later.
      expect(await one("select count(*)::int as value from instagram_reply_usage where key in ('31st', '1001st')")).toBe(0);
    });

    it("counts the chat cap over 24 hours and the day cap over the India day", async () => {
      // 23:00 in India on the 20th.
      await useReplies(2, { chat, at: "2026-12-20T17:30:00Z" });
      expect(await reserve("before", { dayCap: 2, now: "2026-12-20T18:29:00Z" })).toBe("DAILY_CAP");
      expect(await reserve("chat", { dayCap: 2, chatCap: 2, now: "2026-12-20T18:31:00Z" })).toBe("CHAT_CAP");
      expect(await reserve("chat", { dayCap: 2, chatCap: 2, now: "2026-12-21T17:31:00Z" })).toBe("FREE");
    });
  });

  describe("clicks", () => {
    it("keeps the click when its chat and product are deleted, and counts an order once", async () => {
      const id = "40000000-0000-4000-8000-0000000000cc";
      await db.exec(`insert into products values ('${id}'); insert into orders values ('${id}');`);
      const add = (code: string) =>
        db.query("insert into instagram_clicks (code, organization_id, chat_id, product_id, order_id) values ($1, $2, $3, $4, $4)", [code, ORG, chat, id]);
      await add("one");
      await expect(add("two")).rejects.toThrow(/duplicate/);
      await db.exec(`delete from products; delete from instagram_connections;`);
      const { rows } = await db.query("select code, chat_id, product_id, order_id from instagram_clicks");
      expect(rows).toEqual([{ code: "one", chat_id: null, product_id: null, order_id: id }]);
    });
  });

  it("keeps one free amount for everyone", async () => {
    expect(await one("select monthly_replies as value from instagram_free_replies where organization_id is null")).toBe(100);
    await expect(db.exec("insert into instagram_free_replies (monthly_replies) values (5)")).rejects.toThrow(/duplicate/);
  });

  describe("access", () => {
    const can = (role: string, table: string, action: string) =>
      one<boolean>("select has_table_privilege($1, $2, $3) as value", [role, `public.${table}`, action]);
    const canSelect = (role: string, table: string) => can(role, table, "select");

    it("hides every table from signed-in users", async () => {
      for (const t of TABLES) {
        for (const role of ["authenticated", "anon"]) {
          expect(await canSelect(role, t)).toBe(false);
          expect(await can(role, t, "insert,update,delete")).toBe(false);
        }
        expect(await canSelect("service_role", t)).toBe(true);
        expect(await one("select relrowsecurity as value from pg_class where oid = $1::regclass", [`public.${t}`])).toBe(true);
      }
    });

    it("lets only the server run the functions", async () => {
      const canRun = (role: string, fn: string) =>
        one<boolean>("select has_function_privilege($1, $2, 'execute') as value", [role, `public.${fn}`]);
      for (const fn of FUNCTIONS) {
        expect([await canRun("anon", fn), await canRun("authenticated", fn), await canRun("service_role", fn)]).toEqual([false, false, true]);
      }
    });

    it("works end to end as the server role", async () => {
      await due(chat, "-1 second");
      await addEvent("a");
      await db.exec("set role service_role");
      try {
        expect(await claim(chat)).toBe(true);
        expect(await claimEvents()).toHaveLength(1);
        expect(await reserve("a")).toBe("FREE");
      } finally {
        await db.exec("reset role");
      }
    });
  });
});
