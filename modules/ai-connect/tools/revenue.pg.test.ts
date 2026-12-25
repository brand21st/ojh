import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { AI_TOOLS } from "@/modules/ai-connect/tools";
import { aggregateAnalytics, type AnalyticsOrderRow } from "@/modules/dashboard/analytics";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER = "40000000-0000-4000-8000-00000000000b";
const tenant = { organizationId: ORG, permissions: ["orders.read"] } as unknown as TenantContext;
let pg: PGlite;

/** Runs the tool's database call as the role the connector uses. */
const db = {
  rpc: async (name: string, args: Record<string, unknown>) => {
    try {
      const { rows } = await pg.query<{ data: unknown }>(
        `select public.${name}(p_organization_id => $1, p_from => $2, p_to => $3) as data`,
        [args.p_organization_id, args.p_from, args.p_to]
      );
      return { data: rows[0].data, error: null };
    } catch (error) {
      return { data: null, error: { message: (error as Error).message } };
    }
  },
} as unknown as SupabaseClient;

async function revenue(args: Record<string, unknown> = {}) {
  const tool = AI_TOOLS.find((item) => item.name === "get_revenue")!;
  return tool.run({ db, tenant, connectionId: "c1" }, tool.input.parse(args));
}
const add = (organization: string, row: Partial<AnalyticsOrderRow>) =>
  pg.query("insert into orders values ($1,$2,$3,$4,$5,$6)", [
    organization, row.created_at, row.total_amount ?? null, row.source ?? null, row.payment_status ?? "PAID", row.status ?? "READY",
  ]);

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create type order_status as enum ('READY','DELIVERED','CANCELLED');
    create type payment_status as enum ('PENDING','PAID','PARTIAL','COD');
    create table orders (organization_id uuid, created_at timestamptz, total_amount numeric(12,2), source text, payment_status payment_status, status order_status);
    grant select on orders to anon, authenticated, service_role;
  `);
  await pg.exec(readFileSync("supabase/migrations/20261226130000_ai_connect_revenue.sql", "utf8"));
  await pg.exec("set role service_role");
});
beforeEach(async () => { await pg.exec("reset role; truncate orders; grant insert on orders to service_role; set role service_role"); });
afterAll(async () => { await pg?.close(); });

it("matches the Analytics page for the same month", async () => {
  const rows: AnalyticsOrderRow[] = [
    { created_at: "2026-12-02T06:00:00Z", total_amount: "499.50", source: "SHOPIFY", payment_status: "COD", status: "DELIVERED" },
    { created_at: "2026-12-02T07:00:00Z", total_amount: "1000.25", source: "SHOPIFY", payment_status: "PAID", status: "READY" },
    { created_at: "2026-12-09T07:00:00Z", total_amount: "300", source: null, payment_status: "PARTIAL", status: "READY" },
    { created_at: "2026-12-10T07:00:00Z", total_amount: null, source: "MANUAL", payment_status: "PENDING", status: "READY" },
    { created_at: "2026-12-10T08:00:00Z", total_amount: "9999", source: "MANUAL", payment_status: "PAID", status: "CANCELLED" },
  ];
  for (const row of rows) await add(ORG, row);
  await add(OTHER, { created_at: "2026-12-02T06:00:00Z", total_amount: "777" });

  const page = aggregateAnalytics(rows, [], new Date("2026-12-25T06:00:00Z"));
  const answer = await revenue({ from: "2026-12-01", to: "2026-12-31", by_day: true });
  expect(answer).toEqual({
    from: "2026-12-01", to: "2026-12-31", currency: "INR",
    total: page.month.revenue, orders: page.month.orders,
    cod: { orders: page.month.codOrders, amount: page.month.codAmount },
    prepaid: { orders: page.month.prepaidOrders, amount: page.month.prepaidAmount },
    by_source: page.sources.month.map(({ label, orders, revenue: amount }) => ({ source: label, orders, amount })),
    by_day: [
      { date: "2026-12-02", orders: 2, amount: 1499.75 },
      { date: "2026-12-09", orders: 1, amount: 300 },
      { date: "2026-12-10", orders: 1, amount: 0 },
    ],
  });
  expect(answer).toMatchObject({ total: 1799.75, orders: 4 });
  expect(await revenue({ from: "2026-12-01", to: "2026-12-31" })).not.toHaveProperty("by_day");
});

it("cuts days at midnight in India", async () => {
  await add(ORG, { created_at: "2026-12-24T18:29:59.9995Z", total_amount: 1 });
  await add(ORG, { created_at: "2026-12-24T18:30:00Z", total_amount: 10 });
  await add(ORG, { created_at: "2026-12-25T18:29:59.9995Z", total_amount: 100 });
  await add(ORG, { created_at: "2026-12-25T18:30:00Z", total_amount: 1000 });
  expect(await revenue({ from: "2026-12-25", to: "2026-12-25" })).toMatchObject({ total: 110, orders: 2 });
});

it("counts every order of a busy workspace", async () => {
  await pg.query(
    "insert into orders select $1, '2026-01-01T06:00:00Z'::timestamptz + (n % 366) * interval '1 day', 1, 'S' || (n % 7), 'PAID', 'READY' from generate_series(1, 12000) n",
    [ORG]
  );
  const answer = (await revenue({ from: "2026-01-01", to: "2027-01-01", by_day: true })) as { orders: number; by_day: unknown[] };
  expect(answer.orders).toBe(12_000);
  expect(answer.by_day).toHaveLength(366);
});

it("refuses wrong or too long periods and answers an empty one", async () => {
  expect(await revenue({ from: "2026-12-02", to: "2026-12-01" })).toHaveProperty("error");
  expect(await revenue({ from: "2026-01-01", to: "2027-01-02" })).toHaveProperty("error");
  expect(await revenue()).toMatchObject({ total: 0, orders: 0, by_source: [] });
});

it("cannot be called from a browser session", async () => {
  for (const role of ["anon", "authenticated"]) {
    await pg.exec(`set role ${role}`);
    await expect(revenue({ from: "2026-12-01", to: "2026-12-01" })).rejects.toThrow(/permission denied/);
  }
});
