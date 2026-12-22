/**
 * Isolated PGlite proof that the dashboard count functions create and count correctly
 * against an enum order status, as on production. Does not connect to production Supabase.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const ORG = "00000000-0000-0000-0000-000000000001";
const OTHER = "00000000-0000-0000-0000-000000000002";
const WINDOW = [ORG, "2026-12-01T00:00:00Z", "2026-12-31T23:59:59Z"];
let db: PGlite;

describe("dashboard count functions", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create type order_status as enum ('IMPORTED','READY','PROCESSING','BOOKED','SHIPPED','IN_TRANSIT','DELIVERED','CANCELLED');
      create type shipment_status as enum ('DRAFT','BOOKED','LABEL_READY','MANIFEST_READY','IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED','FAILED');
      create table orders (organization_id uuid, status order_status, created_at timestamptz);
      create table shipments (organization_id uuid, status shipment_status, created_at timestamptz);
      insert into orders values
        ('${ORG}','READY','2026-12-05'), ('${ORG}','READY','2026-12-06'), ('${ORG}','BOOKED','2026-12-07'),
        ('${ORG}','CANCELLED','2026-12-07'), ('${ORG}','READY','2026-11-05'), ('${OTHER}','READY','2026-12-05');
      insert into shipments values
        ('${ORG}','BOOKED','2026-12-05'), ('${ORG}','FAILED','2026-12-05'), ('${OTHER}','FAILED','2026-12-05');
    `);
    await db.exec(readFileSync("supabase/migrations/20260930120000_dashboard_home_counts.sql", "utf8"));
  });
  afterAll(async () => { await db?.close(); });

  it("counts one window for one workspace", async () => {
    const { rows } = await db.query("select * from dashboard_kpi_window($1,$2,$3)", WINDOW);
    expect(rows[0]).toMatchObject({ orders: 4, ready: 2, booked: 1, in_transit: 0, delivered: 0, failed: 1 });
  });

  it("groups pipeline stages", async () => {
    const { rows } = await db.query("select * from dashboard_pipeline_counts($1,$2,$3) order by status", WINDOW);
    expect(rows).toEqual([{ status: "BOOKED", total: 1 }, { status: "READY", total: 2 }]);
  });
});
