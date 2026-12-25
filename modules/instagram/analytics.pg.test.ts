import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-key-test-key-test-key-test-key";
});

import { parseCsv } from "@/lib/csv";
import { accountReport, campaignList, campaignReport, reportCsv, type AccountReport, type Totals } from "@/modules/instagram/analytics";
import { ORG, OTHER_ORG, addProduct, createShopDb, resetShops } from "@/modules/instagram/reply.testkit";
import { instagramStats } from "@/modules/instagram/stats";

/** 17:30 in India. The last 7 days are 19 to 25 December, the 7 before them 12 to 18 December, 17:30. */
const NOW = "2026-12-25T12:00:00Z";
const DAY = 24 * 60 * 60_000;

let pg: PGlite;
let admin: SupabaseClient;
let saree: string;
let kurta: string;
let count = 0;
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
/** India time, "20 23:50" is 20 December 2026. */
const india = (text: string) => {
  const [date, time] = text.split(" ");
  return new Date(`2026-12-${date.padStart(2, "0")}T${time}:00+05:30`);
};
const at = (when: string | Date) => (typeof when === "string" ? india(when) : when).toISOString();

async function insert(table: string, values: Record<string, unknown>) {
  const keys = Object.keys(values);
  const [row] = await rows(`insert into ${table} (${keys.join(", ")}) values (${keys.map((_, index) => `$${index + 1}`).join(", ")}) returning *`, Object.values(values));
  return row as { id: string; code: string };
}
const connection = async (org = ORG) => (await rows<{ id: string }>("select id from instagram_connections where organization_id = $1", [org]))[0].id;
const campaign = async (name: string, over: Record<string, unknown> = {}, org = ORG) =>
  (await insert("instagram_campaigns", {
    organization_id: org, connection_id: await connection(org), name, message: "Hi", post_ids: ["reel"], launched_at: at("10 10:00"), created_at: at("10 09:00"), ...over,
  })).id;

/** One key per person for DMs, as instagram_claim_campaign_send gives it. */
const keyOf = (person: string) => `50000000-0000-4000-8000-${Buffer.from(person).toString("hex").slice(0, 12).padEnd(12, "0")}`;
async function dm(campaignId: string, person: string, media: string, when: string | Date, over: Record<string, unknown> = {}, org = ORG) {
  const [chat] = await rows<{ id: string }>("select id from instagram_chats where organization_id = $1 and customer_igsid = $2", [org, person]);
  count += 1;
  return (await insert("instagram_campaign_sends", {
    organization_id: org, connection_id: await connection(org), campaign_id: campaignId, media_id: media, comment_id: `c${count}`, person_id: person,
    person_key: keyOf(person), chat_id: chat?.id ?? null, state: "sent", created_at: at(when), ...over,
  })).id;
}
const chat = async (person: string, org = ORG) => (await insert("instagram_chats", { organization_id: org, connection_id: await connection(org), customer_igsid: person })).id;
async function writes(chatId: string, when: string | Date, org = ORG) {
  await rows("select instagram_save_message($1, $2, 'customer', 'received', $3, 'hi')", [org, chatId, at(when)]);
  await rows("select instagram_mark_answers($1, $2)", [org, chatId]);
}
async function link(send: string | null, product: string | null, tapped: string | Date | null = null, org = ORG) {
  count += 1;
  const time = tapped && at(tapped);
  return (await insert("instagram_clicks", { code: `code-${count}`, organization_id: org, product_id: product, campaign_send_id: send, tapped_at: time, last_opened_at: time })).code;
}
async function order(code: string, total: number, when: string | Date, over: Record<string, unknown> = {}, org = ORG) {
  const { id } = await insert("orders", { organization_id: org, status: "IMPORTED", payment_status: "COD", total_amount: total, created_at: at(when), ...over });
  await rows("update instagram_clicks set order_id = $2 where code = $1", [code, id]);
  return id;
}
const funnel = (dmed: number, notConfirmed: number, answered: number, tapped: number, ordered: number, orders: number, sales: number) =>
  ({ dmed, notConfirmed, answered, tapped, ordered, orders, sales });
const NOBODY = funnel(0, 0, 0, 0, 0, 0, 0);
const totals = (chats: number, taps: number, orders: number, sales: number) => ({ chats, taps, orders, sales });
const report = async (id: string, from?: number, to?: number) =>
  (await campaignReport(admin, ORG, id, from ? { from: `2026-12-${from}`, to: `2026-12-${to}` } : null))!;
/** Days with something, such as { "16": [1, 0, 0] } for DMs, taps and orders. */
const busyDays = (days: Awaited<ReturnType<typeof report>>["days"]) =>
  Object.fromEntries(days.filter((d) => d.dms || d.taps || d.orders).map((d) => [d.day.slice(8), [d.dms, d.taps, d.orders]]));

beforeAll(async () => {
  ({ pg, admin } = await createShopDb());
  await pg.exec(`
    create type public.payment_status as enum ('PENDING', 'PAID', 'PARTIAL', 'COD', 'REFUNDED', 'FAILED');
    create type public.order_status as enum ('IMPORTED', 'READY', 'PROCESSING', 'BOOKED', 'SHIPPED', 'DELIVERED', 'FAILED', 'CANCELLED');
    alter table orders alter column status type public.order_status using status::public.order_status, alter column created_at set default now(),
      add column payment_status public.payment_status not null default 'PENDING', add column total_amount numeric(12,2) not null default 0,
      add column amount_paid numeric, add column cod_amount numeric, add column order_number text, add column metadata jsonb not null default '{}';
    create table audit_logs (id bigserial primary key, organization_id uuid, actor_id uuid, action text, entity_type text, entity_id text, after jsonb);
    create table idempotency_keys (organization_id uuid, key text, request_hash text, response jsonb, primary key (organization_id, key));
  `);
  for (const file of ["20261120090000_merchant_razorpay_payments.sql", "20261120100000_merchant_cashfree_payments.sql"]) {
    await pg.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
  }
}, 90_000);
afterAll(() => pg?.close());
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
  await resetShops(pg);
  saree = await addProduct(pg, "Green Saree");
  kurta = await addProduct(pg, "Cotton Kurta");
});
afterEach(() => {
  vi.useRealTimers();
});

describe("people steps", () => {
  it("counts people, not messages, in each step", async () => {
    const id = await campaign("Onam");
    const asha = await chat("asha");
    const first = await dm(id, "asha", "reel", "20 10:00");
    await writes(asha, "20 11:00");
    const again = await dm(id, "asha", "reel", "22 10:00");
    await writes(asha, "22 11:00");
    const other = await dm(id, "asha", "photo", "23 10:00");
    await dm(id, "binu", "reel", "20 10:00");
    await order(await link(first, saree, "20 12:00"), 100, "20 12:10");
    await order(await link(first, kurta, "20 12:00"), 200, "20 12:20");
    await order(await link(again, saree, "22 12:00"), 400, "22 12:10");
    await link(other, saree, "23 12:00");
    const { funnel: people, posts } = await report(id);
    expect(people).toEqual(funnel(2, 0, 1, 1, 1, 3, 700));
    expect(posts.map((post) => [post.id, post.dmed, post.answered, post.tapped, post.ordered, post.orders, post.sales])).toEqual([
      ["reel", 2, 1, 1, 1, 3, 700],
      ["photo", 1, 0, 1, 0, 0, 0],
    ]);
  });

  it("keeps counting people once after their ids are taken away", async () => {
    const id = await campaign("Onam");
    for (const [comment, media] of [["x", "reel"], ["y", "photo"]]) {
      await rows("select instagram_claim_campaign_send($1, $2, $3, gen_random_uuid(), $4, $5, 'asha', 24)", [ORG, await connection(), id, media, comment]);
    }
    await rows("update instagram_campaign_sends set state = 'sent', person_id = null");
    expect((await campaignList(admin, ORG))[0]).toMatchObject({ dmed: 1, notConfirmed: 0 });
  });

  it("counts a tap without an answer, and never shows more ordered than tapped", async () => {
    const id = await campaign("Onam");
    await order(await link(await dm(id, "asha", "reel", "20 10:00"), saree, "20 12:00"), 100, "20 12:10");
    await link(await dm(id, "binu", "reel", "20 10:00"), saree, "20 12:00");
    await link(await dm(id, "chitra", "reel", "20 10:00"), saree);
    expect((await report(id)).funnel).toEqual(funnel(3, 0, 0, 2, 1, 1, 100));
  });

  it("keeps an unclear DM apart until the person reacts, and leaves out what surely did not arrive", async () => {
    const id = await campaign("Onam");
    const chatId = await chat("answers");
    await dm(id, "silent", "reel", "20 10:00", { state: "unknown" });
    await dm(id, "answers", "reel", "20 10:00", { state: "unknown" });
    await writes(chatId, "20 11:00");
    await link(await dm(id, "taps", "reel", "20 10:00", { state: "unknown" }), saree, "20 11:00");
    // Sent for one post, unclear for another.
    await dm(id, "both", "reel", "20 10:00", { state: "unknown" });
    await dm(id, "both", "photo", "20 10:00");
    // These have a key of their own, also for someone who is counted already.
    for (const [index, state] of ["failed", "no_products", "sending"].entries()) {
      await dm(id, "both", "reel", "20 10:00", { state, person_key: `60000000-0000-4000-8000-00000000000${index}` });
    }
    const result = await report(id);
    expect(result.funnel).toEqual(funnel(3, 1, 1, 1, 0, 0, 0));
    expect(result.posts).toMatchObject([funnel(2, 2, 1, 1, 0, 0, 0), funnel(1, 0, 0, 0, 0, 0, 0)]);
    expect(busyDays(result.days)).toEqual({ "20": [3, 1, 0] });
    expect((await accountReport(admin, ORG, 7)).campaigns).toMatchObject([{ dms: 3 }]);
  });

  it("drops a cancelled order from ordered, orders and sales", async () => {
    const id = await campaign("Onam");
    const orderId = await order(await link(await dm(id, "asha", "reel", "20 10:00"), saree, "20 12:00"), 100, "20 12:10");
    expect((await report(id)).funnel).toEqual(funnel(1, 0, 0, 1, 1, 1, 100));
    await rows("update orders set status = 'CANCELLED' where id = $1", [orderId]);
    const result = await report(id);
    expect(result.funnel).toEqual(funnel(1, 0, 0, 1, 0, 0, 0));
    expect(result.products).toEqual([{ id: saree, name: "Green Saree", taps: 1, orders: 0, sales: 0 }]);
    expect(busyDays(result.days)).toEqual({ "20": [1, 1, 0] });
    expect(await accountReport(admin, ORG, 7)).toMatchObject({ now: totals(0, 1, 0, 0), bySource: { campaigns: totals(0, 1, 0, 0) } });
  });

  it("counts an order once when several links were tapped", async () => {
    const id = await campaign("Onam");
    const send = await dm(id, "asha", "reel", "20 10:00");
    await order(await link(send, saree, "20 12:00"), 99.95, "20 12:10");
    await link(send, kurta, "20 12:01");
    await link(send, saree, "20 12:02");
    const result = await report(id);
    expect(result.funnel).toEqual(funnel(1, 0, 0, 1, 1, 1, 99.95));
    expect(result.products.map(({ name, taps, orders, sales }) => [name, taps, orders, sales])).toEqual([["Green Saree", 2, 1, 99.95], ["Cotton Kurta", 1, 0, 0]]);
    expect((await accountReport(admin, ORG, 7)).now).toEqual(totals(0, 3, 1, 99.95));
  });
});

describe("days", () => {
  it("puts 18:20 UTC and 18:40 UTC on different India days", async () => {
    const id = await campaign("Onam");
    for (const [person, minute] of [["asha", 20], ["binu", 40]] as const) {
      const time = new Date(`2026-12-20T18:${minute}:00Z`);
      await order(await link(await dm(id, person, "reel", time), saree, time), 100, time);
    }
    expect(busyDays((await report(id)).days)).toEqual({ "20": [1, 1, 1], "21": [1, 1, 1] });
    expect((await report(id, 20, 20)).funnel).toMatchObject({ dmed: 1, orders: 1 });
    expect((await report(id, 21, 21)).funnel).toMatchObject({ dmed: 1, orders: 1 });
    expect((await report(id, 20, 21)).funnel).toMatchObject({ dmed: 2, orders: 2 });
    expect((await report(id, 22, 25)).funnel).toEqual(NOBODY);
  });

  it("fills days with nothing with zeros", async () => {
    const id = await campaign("Onam");
    const send = await dm(id, "asha", "reel", "20 10:00");
    const zero = (day: number) => ({ day: `2026-12-${day}`, dms: 0, taps: 0, orders: 0 });
    expect((await report(id, 19, 21)).days).toEqual([zero(19), { ...zero(20), dms: 1 }, zero(21)]);
    // The whole campaign: from the launch until today, or until it ended.
    expect((await report(id)).days.map(({ day }) => Number(day.slice(8)))).toEqual(Array.from({ length: 16 }, (_, index) => index + 10));
    await rows("update instagram_campaigns set ends_at = $1", [at("22 23:30")]);
    expect((await report(id)).days.at(-1)).toEqual(zero(22));
    await link(send, saree, "24 10:00");
    expect((await report(id)).days.at(-1)).toEqual({ ...zero(24), taps: 1 });
  });

  it("shows no days that are still to come", async () => {
    const id = await campaign("Onam");
    const days = async (from: string, to: string) => (await campaignReport(admin, ORG, id, { from, to }))!.days.map(({ day }) => day);
    expect(await days("2026-12-24", "2027-01-10")).toEqual(["2026-12-24", "2026-12-25"]);
    expect(await days("2027-01-01", "2027-01-10")).toEqual([]);
  });

  it("gives nothing for a draft, a scheduled campaign and a time before the data", async () => {
    const draft = await campaign("Draft", { launched_at: null });
    const scheduled = await campaign("Later", { starts_at: at("28 10:00") });
    for (const id of [draft, scheduled]) {
      expect(await report(id)).toMatchObject({ funnel: NOBODY, days: [], products: [], posts: [{ id: "reel", ...NOBODY }] });
    }
    const old = await campaignReport(admin, ORG, draft, { from: "0001-01-01", to: "0001-01-02" });
    expect(old).toMatchObject({ funnel: NOBODY, days: [{ day: "0001-01-01", dms: 0 }, { day: "0001-01-02", dms: 0 }] });
  });

  it("refuses dates that cannot be", async () => {
    const id = await campaign("Onam");
    const ask = (from: string, to: string) => campaignReport(admin, ORG, id, { from, to });
    await expect(ask("2026-12-21", "2026-12-20")).rejects.toThrow("The first day must not be after the last day.");
    await expect(ask("2026-02-30", "2026-12-20")).rejects.toThrow("Choose the dates again.");
    await expect(ask("", "")).rejects.toThrow("Choose the dates again.");
    await expect(ask("2025-12-25", "2026-12-26")).rejects.toThrow("Choose at most 366 days.");
    expect(await ask("2025-12-26", "2026-12-26")).not.toBeNull();
  });
});

/** Worked out by hand from the spec's definitions. The comments say what each person adds. */
async function scenario() {
  const a = await campaign("Onam sarees", { post_ids: ["reel", "photo"], created_at: at("1 10:00") });
  const b = await campaign("Every post", { post_ids: [], all_posts: true, launched_at: at("1 11:00"), created_at: at("1 11:00") });
  const c = await campaign("Draft", { launched_at: null, created_at: at("2 10:00") });
  const d = await campaign("Old", { post_ids: ["old"], archived_at: at("24 10:00") });
  // Asha: a DM just before midnight, a tap and an order just after it. A second DM for the photo, with a cancelled order.
  const asha = await chat("asha");
  const ashaReel = await dm(a, "asha", "reel", "20 23:50");
  await writes(asha, "21 09:00");
  await order(await link(ashaReel, saree, "21 00:05"), 500.5, "21 00:10");
  await link(ashaReel, kurta);
  await order(await link(await dm(a, "asha", "photo", "22 10:00"), kurta, "22 11:00"), 650, "22 11:10", { status: "CANCELLED" });
  // Binu: unclear, and never heard of again.
  await link(await dm(a, "binu", "reel", "21 00:10", { state: "unknown" }), saree);
  // Chitra: unclear, but opened both links and one that the AI sent, and paid online.
  const chitra = await dm(a, "chitra", "reel", "16 12:00", { state: "unknown" });
  await link(chitra, saree, "17 12:00");
  await link(chitra, kurta, "17 12:01");
  await order(await link(chitra, saree, "18 12:00"), 1499, "19 10:00", { payment_status: "PAID" });
  // Deepa: unclear for the reel, sent for the photo.
  await dm(a, "deepa", "reel", "22 10:00", { state: "unknown" });
  await dm(a, "deepa", "photo", "23 10:00");
  // Esha: twice the reel. Her online order was never paid.
  await order(await link(await dm(a, "esha", "reel", "23 10:00"), saree, "23 11:00"), 700, "23 11:10", { payment_status: "PENDING" });
  await dm(a, "esha", "reel", "25 08:00");
  await dm(a, "faisal", "reel", "22 10:00", { state: "failed" });
  await dm(a, "gita", "reel", "22 10:00", { state: "no_products" });
  // Hari: a DM before the 7 days, and he still writes, taps and orders inside them.
  const hari = await chat("hari");
  const hariSend = await dm(b, "hari", "other", "15 10:00");
  await writes(hari, "15 11:00");
  await writes(hari, "20 10:00");
  await order(await link(hariSend, saree, "20 11:00"), 1000, "20 11:10");
  // Indu: no campaign. Writes, taps and orders before and in the 7 days. One product was deleted since.
  const indu = await chat("indu");
  await writes(indu, "14 10:00");
  await writes(indu, "24 10:00");
  await order(await link(null, saree, "14 11:00"), 100, "18 23:50");
  await order(await link(null, saree, "24 11:00"), 300.25, "24 11:10");
  await link(null, null, "25 10:00");
  await writes(await chat("jaya"), "13 10:00");
  // Kiran: just after midnight on the first of the 7 days, from an archived campaign.
  const kiran = await chat("kiran");
  await dm(d, "kiran", "old", "19 00:10");
  await writes(kiran, "19 00:20");
  return { a, b, c, d, asha, kiran };
}

describe("a shop worked out by hand", () => {
  it("shows the whole campaign", async () => {
    const { a, b, c } = await scenario();
    const result = await report(a);
    expect(result.funnel).toEqual(funnel(4, 1, 1, 3, 2, 2, 1999.5));
    expect(result.posts).toHaveLength(2);
    expect(result.posts[0]).toMatchObject({ id: "reel", ...funnel(3, 2, 1, 3, 2, 2, 1999.5) });
    expect(result.posts[1]).toMatchObject({ id: "photo", ...funnel(2, 0, 0, 1, 0, 0, 0) });
    expect(result.products).toEqual([
      { id: saree, name: "Green Saree", taps: 4, orders: 2, sales: 1999.5 },
      { id: kurta, name: "Cotton Kurta", taps: 2, orders: 0, sales: 0 },
    ]);
    expect(result.days).toHaveLength(16);
    expect(busyDays(result.days)).toEqual({
      "16": [1, 0, 0], "17": [0, 2, 0], "18": [0, 1, 0], "19": [0, 0, 1], "20": [1, 0, 0], "21": [0, 1, 1], "22": [1, 1, 0], "23": [2, 1, 0], "25": [1, 0, 0],
    });
    const list = await campaignList(admin, ORG);
    expect(list.map(({ id, status, posts }) => ({ id, status, posts }))).toEqual([
      { id: c, status: "draft", posts: ["reel"] }, { id: b, status: "active", posts: "all" }, { id: a, status: "active", posts: ["reel", "photo"] },
    ]);
    expect(list).toMatchObject([NOBODY, funnel(1, 0, 1, 1, 1, 1, 1000), funnel(4, 1, 1, 3, 2, 2, 1999.5)]);
  });

  it("shows a week of it", async () => {
    const { a } = await scenario();
    const result = await report(a, 19, 25);
    // Without Chitra, whose DM went out before. Her order is on its day all the same.
    expect(result.funnel).toEqual(funnel(3, 1, 1, 2, 1, 1, 500.5));
    expect(result.products).toEqual([
      { id: saree, name: "Green Saree", taps: 2, orders: 1, sales: 500.5 },
      { id: kurta, name: "Cotton Kurta", taps: 1, orders: 0, sales: 0 },
    ]);
    expect(result.days.map(({ day }) => day)).toEqual([19, 20, 21, 22, 23, 24, 25].map((day) => `2026-12-${day}`));
    expect(busyDays(result.days)["19"]).toEqual([0, 0, 1]);
  });

  it("shows the account's 7 days", async () => {
    const { a, b, d, asha, kiran } = await scenario();
    const ai = (when: string, over: object = {}) =>
      insert("instagram_messages", { organization_id: ORG, chat_id: asha, direction: "outbound", sender: "ai", send_status: "sent", text: "Rs 1499", chargeable: true, created_at: at(when), ...over });
    await ai("19 00:00");
    await ai("20 10:00");
    await ai("20 10:00", { text: null, cards: "[]", chargeable: false });
    await ai("20 11:00", { send_status: "unknown" });
    await ai("18 23:59");
    await rows("update instagram_chats set needs_you_at = $2 where id = $1", [asha, at("19 00:00")]);
    await rows("update instagram_chats set needs_you_at = $2 where id = $1", [kiran, at("18 23:59")]);

    const result = await accountReport(admin, ORG, 7);
    expect(result.now).toEqual(totals(4, 6, 4, 3299.75));
    // Without Indu's order: at this time of the day it had not been placed.
    expect(result.before).toEqual(totals(3, 4, 0, 0));
    expect(result.bySource).toEqual({ campaigns: totals(3, 4, 3, 2999.5), chats: totals(1, 2, 1, 300.25) });
    expect(result.campaigns.map(({ id, status, dms, chats, taps, orders, sales }) => [id, status, dms, chats, taps, orders, sales])).toEqual([
      [a, "active", 5, 1, 3, 2, 1999.5],
      [b, "active", 0, 1, 1, 1, 1000],
      [d, "archived", 1, 1, 0, 0, 0],
    ]);
    expect(result.posts.map(({ id, dms, chats, taps, orders, sales }) => [id, dms, chats, taps, orders, sales])).toEqual([
      ["reel", 3, 1, 2, 2, 1999.5],
      ["other", 0, 1, 1, 1, 1000],
      ["photo", 2, 0, 1, 0, 0],
      ["old", 1, 1, 0, 0, 0],
    ]);
    expect(result.products).toEqual([
      { id: saree, name: "Green Saree", taps: 4, orders: 4, sales: 3299.75 },
      { id: kurta, name: "Cotton Kurta", taps: 1, orders: 0, sales: 0 },
      { id: null, name: null, taps: 1, orders: 0, sales: 0 },
    ]);
    expect(result.ai).toEqual({ replies: 2, handedOver: 1 });
  });
});

describe("the campaign list", () => {
  it("says how many comments of the last 7 days got no DM because no product was left", async () => {
    const id = await campaign("Onam");
    const quiet = await campaign("Quiet", { created_at: at("9 10:00") });
    const none = { count: 0, lastAt: null };
    const read = async () => (await campaignList(admin, ORG)).map((row) => [row.id, row.noProducts]);
    expect(await read()).toEqual([[id, none], [quiet, none]]);
    await dm(id, "asha", "reel", "18 17:29", { state: "no_products" });
    await dm(id, "asha", "reel", "24 10:00", { state: "failed" });
    await dm(id, "asha", "reel", "24 11:00");
    expect(await read()).toEqual([[id, none], [quiet, none]]);
    await dm(id, "asha", "reel", "18 17:31", { state: "no_products" });
    await dm(id, "binu", "photo", "22 10:00", { state: "no_products" });
    const [[, found], [, other]] = await read();
    expect(found).toEqual({ count: 2, lastAt: expect.any(String) });
    expect(new Date((found as { lastAt: string }).lastAt).toISOString()).toBe(at("22 10:00"));
    expect(other).toEqual(none);
    expect((await accountReport(admin, ORG, 7)).campaigns[0].noProducts.count).toBe(2);
  });

  it("says how many DMs were refused in the last 7 days, and when the last time was", async () => {
    const id = await campaign("Onam");
    const read = async () => (await campaignList(admin, ORG))[0].failed;
    await dm(id, "asha", "reel", "18 17:29", { state: "failed" });
    for (const state of ["sent", "unknown", "sending", "no_products"]) await dm(id, "asha", "reel", "24 11:00", { state });
    expect(await read()).toEqual({ count: 0, lastAt: null });
    await dm(id, "asha", "reel", "18 17:31", { state: "failed" });
    await dm(id, "binu", "photo", "22 10:00", { state: "failed" });
    const found = await read();
    expect(found).toEqual({ count: 2, lastAt: expect.any(String) });
    expect(new Date(found.lastAt!).toISOString()).toBe(at("22 10:00"));
    expect((await accountReport(admin, ORG, 7)).campaigns[0].failed).toEqual(found);
  });

  it("gives archived campaigns only when asked", async () => {
    const { a, b, c, d } = await scenario();
    const ids = async (options?: { archived?: boolean }) => (await campaignList(admin, ORG, options)).map((row) => row.id);
    for (const options of [undefined, {}, { archived: false }]) expect(await ids(options)).toEqual([c, b, a]);
    expect(await ids({ archived: true })).toEqual([d]);
    expect(await campaignList(admin, ORG, { archived: true })).toMatchObject([{ status: "archived", ...funnel(1, 0, 1, 0, 0, 0, 0) }]);
  });
});

const sum = (list: Totals[]) => {
  const add = (key: keyof Totals) => list.reduce((total, row) => total + Math.round(row[key] * 100), 0) / 100;
  return totals(add("chats"), add("taps"), add("orders"), add("sales"));
};
function checkSums({ now, bySource, campaigns, posts, products }: AccountReport) {
  expect(sum([bySource.campaigns, bySource.chats])).toEqual(now);
  expect(sum(campaigns)).toEqual(bySource.campaigns);
  expect(sum(posts)).toEqual(bySource.campaigns);
  expect(sum(products.map((row) => ({ ...row, chats: 0 })))).toEqual({ ...now, chats: 0 });
}

describe("the account", () => {
  it("adds campaigns and chats up to the total", async () => {
    await scenario();
    for (const days of [7, 30, 90] as const) checkSums(await accountReport(admin, ORG, days));
  });

  it("matches instagramStats for the same 30 days", async () => {
    await scenario();
    for (const days of [7, 30, 90] as const) expect((await accountReport(admin, ORG, days)).now).toEqual(await instagramStats(admin, ORG, days));
  });

  it("gives a chat to the newest campaign DM of the 7 days before the message", async () => {
    const first = await campaign("First");
    const second = await campaign("Second");
    const asha = await chat("asha");
    await dm(first, "asha", "reel", "10 10:00");
    await dm(second, "asha", "other", "12 10:00");
    await writes(asha, "19 09:59");
    const chatsOf = async () => {
      const { campaigns, bySource } = await accountReport(admin, ORG, 7);
      return [campaigns.map(({ name, chats }) => [name, chats]), bySource.chats.chats];
    };
    expect(await chatsOf()).toEqual([[["Second", 1]], 0]);
    await rows("update instagram_messages set created_at = $1", [at("19 10:01")]);
    expect(await chatsOf()).toEqual([[], 1]);
  });

  it("counts a chat that goes on in both periods", async () => {
    const asha = await chat("asha");
    await writes(asha, "18 17:29");
    await writes(asha, "19 00:01");
    await writes(asha, "11 23:59");
    const result = await accountReport(admin, ORG, 7);
    expect([result.now.chats, result.before.chats]).toEqual([1, 1]);
    // The seller's own messages are not the customer's.
    await rows("update instagram_messages set direction = 'outbound', sender = 'seller' where created_at = $1", [at("18 17:29")]);
    expect((await accountReport(admin, ORG, 7)).before.chats).toBe(0);
  });

  it("compares with the same stretch of time, not with whole days", async () => {
    for (const time of ["11 23:59", "12 00:01", "18 17:29", "18 17:31", "18 23:00"]) {
      await order(await link(null, saree, time), 100, time);
      await writes(await chat(time), time);
    }
    const result = await accountReport(admin, ORG, 7);
    expect([result.now, result.before]).toEqual([totals(0, 0, 0, 0), totals(2, 2, 2, 200)]);
    // Later that day the evening counts too.
    vi.setSystemTime(india("25 23:30"));
    expect((await accountReport(admin, ORG, 7)).before).toEqual(totals(4, 4, 4, 400));
    // Early on a day nothing of that day a week ago.
    vi.setSystemTime(india("25 00:30"));
    expect((await accountReport(admin, ORG, 7)).before).toEqual(totals(1, 1, 1, 100));
  });

  it("notes when the AI hands a chat over, and only then", async () => {
    const asha = await chat("asha");
    const noted = async () => (await rows<{ needs_you_at: Date | null }>("select needs_you_at from instagram_chats"))[0].needs_you_at;
    await rows("update instagram_chats set ai_state = 'paused'");
    expect(await noted()).toBeNull();
    await rows("update instagram_chats set ai_state = 'needs_you' where id = $1", [asha]);
    expect(await noted()).not.toBeNull();
    await rows("update instagram_chats set needs_you_at = $1", [at("20 10:00")]);
    await rows("update instagram_chats set ai_state = 'needs_you'");
    await rows("update instagram_chats set ai_state = 'on'");
    expect((await noted())?.toISOString()).toBe(at("20 10:00"));
    expect((await accountReport(admin, ORG, 7)).ai.handedOver).toBe(1);
    // Handed over again, after the seller turned AI back on.
    await rows("update instagram_chats set ai_state = 'needs_you'");
    expect((await noted())!.getTime()).toBeGreaterThan(india("20 10:00").getTime());
    await insert("instagram_chats", { organization_id: ORG, connection_id: await connection(), customer_igsid: "new", ai_state: "needs_you" });
    expect(await rows("select 1 from instagram_chats where needs_you_at is null")).toEqual([]);
  });

  it("shows zeros for a workspace with nothing", async () => {
    const zero = totals(0, 0, 0, 0);
    expect(await accountReport(admin, ORG, 90)).toEqual({
      now: zero, before: zero, bySource: { campaigns: zero, chats: zero }, campaigns: [], posts: [], products: [], ai: { replies: 0, handedOver: 0 },
    });
    expect(await campaignList(admin, ORG)).toEqual([]);
  });
});

describe("posts", () => {
  const numbers = async (day: number, values: Record<string, number>) =>
    insert("instagram_post_numbers", { organization_id: ORG, connection_id: await connection(), media_id: "reel", day: `2026-12-${day}`, ...values });

  it("takes the newest known value of each number, and says why one is missing", async () => {
    const id = await campaign("Onam", { post_ids: ["reel", "new"] });
    await insert("instagram_posts", { organization_id: ORG, connection_id: await connection(), media_id: "reel", permalink: "https://www.instagram.com/reel/x/", is_reel: true, caption: "Sarees", posted_at: at("9 10:00"), missing_at: at("24 10:00") });
    await numbers(20, { views: 100, reach: 90, saves: 5 });
    await numbers(22, { views: 300, likes: 0 });
    await numbers(23, { reach: 95 });
    const read = async () => (await report(id)).posts.sort((x, y) => y.id.localeCompare(x.id));
    expect(await read()).toEqual([
      {
        id: "reel", permalink: "https://www.instagram.com/reel/x/", thumbnailUrl: null, caption: "Sarees", isReel: true, postedAt: expect.any(String), missingAt: expect.any(String),
        views: 300, reach: 95, likes: 0, comments: null, saves: 5, shares: null, whyMissing: "not_shared", ...NOBODY,
      },
      {
        id: "new", permalink: null, thumbnailUrl: null, caption: null, isReel: false, postedAt: null, missingAt: null,
        views: null, reach: null, likes: null, comments: null, saves: null, shares: null, whyMissing: "not_shared", ...NOBODY,
      },
    ]);
    await rows("update instagram_connections set insights_allowed = true where organization_id = $1", [ORG]);
    expect((await read()).map(({ whyMissing }) => whyMissing)).toEqual(["not_available_yet", "not_available_yet"]);
  });

  it("keeps a post that was taken out of the campaign", async () => {
    const id = await campaign("Onam", { post_ids: ["photo"] });
    await dm(id, "asha", "reel", "20 10:00");
    expect((await report(id)).posts.map((post) => [post.id, post.dmed])).toEqual([["reel", 1], ["photo", 0]]);
  });
});

describe("other workspaces", () => {
  it("returns null for another workspace's campaign", async () => {
    const theirs = await campaign("Theirs", {}, OTHER_ORG);
    expect(await campaignReport(admin, ORG, theirs, null)).toBeNull();
    expect(await campaignReport(admin, OTHER_ORG, theirs, null)).not.toBeNull();
    expect(await campaignReport(admin, ORG, "not-an-id", null)).toBeNull();
    expect(await campaignReport(admin, ORG, "40000000-0000-4000-8000-000000000999", { from: "2026-12-01", to: "2026-12-02" })).toBeNull();
  });

  it("changes nothing in ours when they sell", async () => {
    const { a } = await scenario();
    const read = async () => [await accountReport(admin, ORG, 30), await campaignList(admin, ORG), await report(a)];
    const before = await read();
    const theirs = await campaign("Theirs", {}, OTHER_ORG);
    const asha = await chat("asha", OTHER_ORG);
    const send = await dm(theirs, "asha", "reel", "20 10:00", {}, OTHER_ORG);
    await writes(asha, "20 11:00", OTHER_ORG);
    await order(await link(send, await addProduct(pg, "Rival", { org: OTHER_ORG }), "20 12:00", OTHER_ORG), 9999, "20 12:10", {}, OTHER_ORG);
    expect(await read()).toEqual(before);
    expect((await accountReport(admin, OTHER_ORG, 30)).now).toEqual(totals(1, 1, 1, 9999));
  });

  it("is open to the server only", async () => {
    const { a } = await scenario();
    const names = ["instagram_note_handover", "instagram_day_start", "instagram_campaign_funnels", "instagram_funnel_json", "instagram_campaign_json", "instagram_post_json", "instagram_campaign_list", "instagram_campaign_report", "instagram_account_report"];
    const access = await rows(
      `select has_function_privilege('anon', oid, 'execute') as anon, has_function_privilege('authenticated', oid, 'execute') as member, proconfig as path from pg_proc where proname = any($1)`,
      [names]
    );
    expect(access).toEqual(names.map(() => ({ anon: false, member: false, path: ["search_path=public"] })));
    await pg.exec("set role service_role");
    try {
      expect((await report(a)).funnel.dmed).toBe(4);
      expect((await accountReport(admin, ORG, 7)).now.chats).toBe(4);
      expect(await campaignList(admin, ORG)).toHaveLength(3);
      // The trigger runs as whoever changes the chat.
      await pg.exec("update instagram_chats set ai_state = 'needs_you'");
    } finally {
      await pg.exec("reset role");
    }
  });

  it("runs twice", async () => {
    await expect(pg.exec(readFileSync("supabase/migrations/20261227110000_instagram_analytics.sql", "utf8"))).resolves.toBeDefined();
  });
});

it("finds the links of a send by one index, also when the send is deleted", async () => {
  // As the foreign key asks when a send goes, and as instagram_release_campaign_send does.
  await pg.exec(`
    prepare links_of_send(uuid, uuid) as
      update only instagram_clicks set campaign_send_id = null where $1 = organization_id and $2 = campaign_send_id;
    set plan_cache_mode = force_generic_plan;
    set enable_seqscan = off;
  `);
  try {
    const plan = (await rows<{ "QUERY PLAN": string }>(`explain execute links_of_send('${ORG}', '${ORG}')`)).map((row) => row["QUERY PLAN"]).join("\n");
    expect(plan).toMatch(/instagram_clicks_org_send_idx[\s\S]*Index Cond: .*organization_id = \$1.*campaign_send_id = \$2/);
  } finally {
    await pg.exec("reset plan_cache_mode; reset enable_seqscan; deallocate links_of_send;");
  }
  const indexes = await rows<{ indexdef: string }>("select indexdef from pg_indexes where tablename = 'instagram_clicks' and indexdef like '%campaign_send_id%'");
  expect(indexes).toHaveLength(1);
});

it("keeps the figures in order on made-up shops", async () => {
  // mulberry32, so that a failure can be repeated.
  let state = 20261225;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const one = <T,>(list: T[]) => list[Math.floor(random() * list.length)];
  const later = (from: Date, days: number) => new Date(Math.min(from.getTime() + random() * days * DAY, Date.parse(NOW)));
  const products = [saree, kurta, null];
  const orders = [
    {}, {}, {}, { payment_status: "PAID" }, { payment_status: "PENDING" }, { status: "CANCELLED" }, { payment_status: "REFUNDED" },
    { payment_status: "PENDING", metadata: JSON.stringify({ storefront: { paymentPreference: "COD" } }) },
  ];
  const campaigns: string[] = [];
  for (let index = 0; index < 4; index += 1) campaigns.push(await campaign(`C${index}`, index ? {} : { archived_at: at("20 10:00") }));
  const people = Array.from({ length: 25 }, (_, index) => `p${index}`);
  const chats = new Map<string, string>();
  for (const person of people) if (random() < 0.7) chats.set(person, await chat(person));
  const buy = async (send: string | null, from: Date) => {
    for (let left = Math.floor(random() * 4); left > 0; left -= 1) {
      const tapped = random() < 0.6 ? later(from, 6) : null;
      const code = await link(send, one(products), tapped);
      if (tapped && random() < 0.5) await order(code, Math.round(random() * 200_000) / 100, later(tapped, 6), one(orders));
    }
  };
  for (let index = 0; index < 150; index += 1) {
    const person = one(people);
    const from = new Date(Date.parse(NOW) - random() * 70 * DAY);
    if (random() < 0.75) {
      const result = one(["sent", "sent", "sent", "unknown", "unknown", "failed", "no_products"]);
      const send = await dm(one(campaigns), person, one(["reel", "photo", "other"]), from, { state: result });
      if (result === "sent" || result === "unknown") await buy(send, from);
    } else await buy(null, from);
    const chatId = chats.get(person);
    if (chatId && random() < 0.6) await writes(chatId, later(from, 9));
  }

  for (const days of [7, 30, 90] as const) {
    const result = await accountReport(admin, ORG, days);
    checkSums(result);
    expect(result.now).toEqual(await instagramStats(admin, ORG, days));
  }
  const [{ chats: wrote }] = await rows<{ chats: number }>(
    "select count(distinct chat_id)::int as chats from instagram_messages where direction = 'inbound' and created_at >= $1 and created_at < $2",
    ["2026-10-26T18:30:00Z", "2026-11-25T12:00:00Z"]
  );
  expect((await accountReport(admin, ORG, 30)).before.chats).toBe(wrote);

  const list = await campaignList(admin, ORG);
  expect(list).toHaveLength(3);
  let seen = 0;
  for (const id of campaigns) {
    const whole = await report(id);
    const inList = list.find((row) => row.id === id);
    if (inList) expect(inList).toMatchObject(whole.funnel);
    for (const result of [whole, await report(id, 10, 25), (await campaignReport(admin, ORG, id, { from: "2026-11-01", to: "2026-11-30" }))!]) {
      for (const row of [result.funnel, ...result.posts]) {
        expect(row.ordered).toBeLessThanOrEqual(row.tapped);
        expect(row.tapped).toBeLessThanOrEqual(row.dmed);
        expect(row.answered).toBeLessThanOrEqual(row.dmed);
        expect(row.orders).toBeGreaterThanOrEqual(row.ordered);
        seen += row.ordered;
      }
      const bought = totals(0, 0, result.funnel.orders, result.funnel.sales);
      expect(sum(result.posts.map((row) => totals(0, 0, row.orders, row.sales)))).toEqual(bought);
      expect(sum(result.products.map((row) => totals(0, 0, row.orders, row.sales)))).toEqual(bought);
    }
    // Over its whole life both ways of counting see the same orders and taps.
    expect(whole.days.reduce((total, row) => total + row.orders, 0)).toBe(whole.funnel.orders);
    expect(whole.days.reduce((total, row) => total + row.taps, 0)).toBe(whole.products.reduce((total, row) => total + row.taps, 0));
  }
  expect(seen).toBeGreaterThan(20);
}, 60_000);

describe("reportCsv", () => {
  it("escapes CSV cells that start with =, +, - or @", async () => {
    const names = ["=1+1", "+91", "-5", "@shop", "\tTab", "\nLine", "\rReturn"];
    for (const [index, name] of names.entries()) await dm(await campaign(name, { created_at: at(`${20 - index} 10:00`) }), "asha", "reel", "20 10:00");
    const csv = reportCsv(await accountReport(admin, ORG, 7));
    expect(parseCsv(csv).slice(1, 8).map(([name]) => name)).toEqual(names.map((name) => `'${name}`));
  });

  it("writes both tables, with words for what is missing", async () => {
    const id = await campaign('Onam "sale", ഓണം\nsarees', { starts_at: at("19 00:10"), ends_at: at("26 23:50") });
    await insert("instagram_posts", { organization_id: ORG, connection_id: await connection(), media_id: "reel", permalink: "https://www.instagram.com/reel/x/", is_reel: true, caption: "=Sarees", posted_at: at("9 00:10"), missing_at: at("24 00:10") });
    await insert("instagram_post_numbers", { organization_id: ORG, connection_id: await connection(), media_id: "reel", day: "2026-12-20", views: 48200, likes: 0 });
    await order(await link(await dm(id, "asha", "reel", "20 10:00"), saree, "20 12:00"), 1499.5, "20 12:10");
    await dm(id, "asha", "17912345678901234", "21 10:00");
    expect(reportCsv(await accountReport(admin, ORG, 7))).toBe(
      "\ufeff" +
        [
          "Campaign,Status,Started,Ends,DMs,Chats,Taps,Orders,Sales (Rs)",
          '"Onam ""sale"", ഓണം\nsarees",Active,2026-12-19,2026-12-26,2,0,1,1,1499.5',
          "",
          "Post,Type,Published,On Instagram,Caption,Views (since published),Reach (since published),Likes (since published),Comments (since published),Saves (since published),Shares (since published),DMs,Chats,Taps,Orders,Sales (Rs)",
          'https://www.instagram.com/reel/x/,Reel,2026-12-09,"Deleted, seen on 2026-12-24",\'=Sarees,48200,Not shared,0,Not shared,Not shared,Not shared,1,0,1,1,1499.5',
          "Post 17912345678901234,Post,Not available yet,Yes,Not given by Instagram,Not shared,Not shared,Not shared,Not shared,Not shared,Not shared,1,0,0,0,0",
          "",
        ].join("\r\n")
    );
  });
});
