import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const org = "30000000-0000-4000-8000-000000000001";
const quietOrg = "30000000-0000-4000-8000-000000000002";
const user = "10000000-0000-4000-8000-000000000001";
const stranger = "10000000-0000-4000-8000-000000000002";
let db: PGlite;

async function addOrder(source: string, extra: { org?: string; status?: string; metadata?: object } = {}) {
  const { rows } = await db.query<{ id: string }>(
    "insert into orders(organization_id, source, status, metadata) values($1,$2,$3,$4) returning id",
    [extra.org ?? org, source, extra.status ?? "IMPORTED", JSON.stringify(extra.metadata ?? {})]
  );
  return rows[0].id;
}
async function alerts() {
  return (await db.query<{ order_id: string }>("select order_id from mobile_order_alerts order by created_at")).rows.map((row) => row.order_id);
}

describe("mobile order alerts (PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public, auth to anon, authenticated, service_role;
      create table organizations(id uuid primary key);
      create table organization_members(organization_id uuid, user_id uuid, status text);
      grant select on organization_members to authenticated;
      create type order_source as enum ('SHOPIFY','MANUAL','API','WOOCOMMERCE','WHATSAPP');
      create type order_status as enum ('IMPORTED','READY','BOOKED','DELIVERED');
      create table orders(id uuid primary key default gen_random_uuid(), organization_id uuid, source order_source, status order_status, metadata jsonb not null default '{}');
      create table notifications(id uuid primary key default gen_random_uuid(), organization_id uuid, type text, entity_type text, entity_id uuid);
      create publication supabase_realtime;
    `);
    const sql = readFileSync("supabase/migrations/20261227085000_mobile_app_alerts.sql", "utf8");
    await db.exec(sql);
    await db.exec(sql); // Safe to run twice.
    await db.query("insert into auth.users values($1),($2)", [user, stranger]);
    await db.query("insert into organizations values($1),($2)", [org, quietOrg]);
    await db.query("insert into organization_members values($1,$2,'ACTIVE')", [org, user]);
    await db.query("insert into mobile_devices(device_id,user_id,organization_id,platform) values(gen_random_uuid(),$1,$2,'android')", [user, org]);
  }, 30_000);
  afterAll(async () => { await db?.close(); });
  beforeEach(async () => { await db.exec("begin"); });
  afterEach(async () => { await db.exec("rollback"); });

  it("alerts for store orders and not for ones the seller added", async () => {
    const wanted = [await addOrder("SHOPIFY"), await addOrder("WOOCOMMERCE"), await addOrder("API")];
    await addOrder("MANUAL");
    await addOrder("WHATSAPP");
    expect((await alerts()).sort()).toEqual(wanted.sort());
  });
  it("ignores old, finished and unwatched orders", async () => {
    await addOrder("SHOPIFY", { metadata: { source_created_at: "2024-01-01T00:00:00Z" } });
    await addOrder("SHOPIFY", { status: "DELIVERED" });
    await addOrder("SHOPIFY", { org: quietOrg });
    expect(await alerts()).toEqual([]);
  });
  it("still saves an order whose date cannot be read", async () => {
    const id = await addOrder("SHOPIFY", { metadata: { source_created_at: "yesterday-ish" } });
    expect(await alerts()).toEqual([id]);
  });
  it("alerts once when a WhatsApp or store order is confirmed", async () => {
    const id = await addOrder("WHATSAPP");
    for (const type of ["whatsapp.order_created", "storefront.online_payment_received", "shipment.booked"]) {
      await db.query("insert into notifications(organization_id,type,entity_type,entity_id) values($1,$2,'order',$3)", [org, type, id]);
    }
    expect(await alerts()).toEqual([id]);
  });
  it("hands an alert to one sender and drops stale ones", async () => {
    await addOrder("SHOPIFY");
    const claim = async () => (await db.query("select * from claim_mobile_order_alerts(10)")).rows.length;
    expect(await claim()).toBe(1);
    expect(await claim()).toBe(0);
    await db.exec("update mobile_order_alerts set claimed_at = now() - interval '3 minutes'");
    expect(await claim()).toBe(1);
    await db.exec("update mobile_order_alerts set claimed_at = null, created_at = now() - interval '2 hours'");
    expect(await claim()).toBe(0);
  });
  it("shows alerts to workspace members only and never shows phones", async () => {
    await addOrder("SHOPIFY");
    const seenBy = async (id: string) => {
      await db.exec(`set local role authenticated; set local request.jwt.claim.sub = '${id}'`);
      const count = (await alerts()).length;
      await db.exec("reset role");
      return count;
    };
    expect(await seenBy(user)).toBe(1);
    expect(await seenBy(stranger)).toBe(0);
    await db.exec("set local role authenticated");
    await expect(db.query("select * from mobile_devices")).rejects.toThrow(/permission denied/);
  });
});
