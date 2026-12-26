import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const org = "30000000-0000-4000-8000-000000000001";
const sub = "60000000-0000-4000-8000-000000000001";
const migration = "supabase/migrations/20261227150000_yearly_monthly_order_limit.sql";
let db: PGlite;

type Usage = { id: string; orders_used: number; order_limit: number; period_start: string; period_end: string };

async function row<T>(sql: string, args: unknown[] = []) {
  return (await db.query<T>(sql, args)).rows[0];
}
/** Start and end are SQL date expressions, so the tests hold on any day they run. */
async function plan(cycle: string, start: string, end: string, limit = 100) {
  await db.exec(`delete from billing_usage; delete from subscriptions;
    insert into subscriptions(id, organization_id, status, billing_cycle, order_limit, current_period_start, current_period_end)
    values ('${sub}', '${org}', 'ACTIVE', '${cycle}', ${limit}, ${start}, ${end});`);
}
const ensure = () =>
  row<Usage>("select id, orders_used, order_limit, period_start::text, period_end::text from ensure_billing_period($1)", [org]);
const consume = (quantity: number) => row<Usage>("select * from consume_order_quota($1, $2)", [org, quantity]);
const day = async (sql: string) => (await row<{ d: string }>(`select (${sql})::date::text as d`)).d;

describe("order limit on a yearly plan", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table organizations(id uuid primary key);
      create table plans(id uuid primary key, monthly_order_limit integer);
      create table subscriptions(id uuid primary key, organization_id uuid, plan_id uuid, status text, billing_cycle text,
        order_limit integer, current_period_start timestamptz, current_period_end timestamptz, created_at timestamptz default now());
      insert into organizations values ('${org}');`);
    const billing = readFileSync("supabase/migrations/20260924120000_billing_razorpay.sql", "utf8");
    await db.exec(billing.match(/create table if not exists public\.billing_usage \([\s\S]*?\n\);/)![0]);
    await db.exec(billing.match(/create or replace function public\.ensure_billing_period[\s\S]*?\n\$\$;/)![0]);
    await db.exec(readFileSync("supabase/migrations/20261006140001_consume_order_quota_quantity.sql", "utf8"));
    await db.exec(readFileSync(migration, "utf8"));
  }, 30000);
  afterAll(async () => { await db?.close(); });

  it("gives the full limit again when the next month starts", async () => {
    await plan("yearly", "now() - interval '10 days'", "now() - interval '10 days' + interval '1 year'");
    await consume(100);
    expect(await consume(1)).toBeUndefined();
    // The same plan, one month later.
    await db.exec(`update subscriptions set current_period_start = current_period_start - interval '1 month', current_period_end = current_period_end - interval '1 month';
      update billing_usage set period_start = (select current_period_start::date from subscriptions)`);
    expect(await ensure()).toMatchObject({ orders_used: 0, order_limit: 100 });
    expect(await consume(100)).toMatchObject({ orders_used: 100 });
    expect(await consume(1)).toBeUndefined();
  });

  it("never gives more than one limit inside the same month", async () => {
    await plan("yearly", "now() - interval '3 months 5 days'", "now() + interval '8 months'");
    await consume(60);
    expect(await consume(41)).toBeUndefined();
    expect((await ensure()).orders_used).toBe(60);
    expect(await row("select count(*)::int as n from billing_usage")).toEqual({ n: 1 });
  });

  it("stops at the plan's end date and opens nothing after it", async () => {
    await plan("yearly", "now() - interval '1 year'", "now()");
    expect((await ensure()).period_end).toBe(await day("now()"));
    await plan("yearly", "now() - interval '14 months'", "now() - interval '2 months'");
    expect((await ensure()).period_end).toBe(await day("now() - interval '2 months'"));
  });

  it("follows a plan change in the middle of the year", async () => {
    await plan("yearly", "now() - interval '4 months'", "now() + interval '8 months'");
    await consume(100);
    await db.exec("update subscriptions set order_limit = 300");
    expect(await ensure()).toMatchObject({ orders_used: 100, order_limit: 300 });
  });

  it("leaves monthly plans on one limit for the whole period, also with kept days", async () => {
    await plan("monthly", "now() - interval '35 days'", "now() + interval '6 days'");
    await consume(100);
    expect(await consume(1)).toBeUndefined();
    expect(await ensure()).toMatchObject({
      period_start: await day("now() - interval '35 days'"),
      period_end: await day("now() + interval '6 days'"),
    });
  });

  it.each([
    ["first day", "2027-01-31", "2028-01-31", "2027-01-31", "2027-01-31", "2027-02-28"],
    ["day before a short month's turn", "2027-01-31", "2028-01-31", "2027-02-27", "2027-01-31", "2027-02-28"],
    ["short month", "2027-01-31", "2028-01-31", "2027-02-28", "2027-02-28", "2027-03-31"],
    ["back to the 31st", "2027-01-31", "2028-01-31", "2027-03-31", "2027-03-31", "2027-04-30"],
    ["across new year", "2027-06-15", "2028-06-15", "2028-01-14", "2027-12-15", "2028-01-15"],
    ["leap day start", "2028-02-29", "2029-02-28", "2029-02-27", "2029-01-29", "2029-02-28"],
    ["kept days after the twelfth month", "2027-01-04", "2028-01-14", "2028-01-10", "2028-01-04", "2028-01-14"],
    ["before the start", "2027-01-04", "2028-01-04", "2027-01-01", "2027-01-04", "2027-02-04"],
  ])("month dates: %s", async (_name, start, end, today, from, to) => {
    expect(
      await row("select window_start::text as a, window_end::text as b from billing_usage_month($1::date, $2::date, $3::date)", [start, end, today])
    ).toEqual({ a: from, b: to });
  });
});
