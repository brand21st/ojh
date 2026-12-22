/**
 * One order, one shipment. Runs the shipped SQL in an in-process PGlite. Never production.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { TenantContext } from "@/lib/api/context";
import { createShipmentsForOrders } from "@/modules/shipments/service";

vi.mock("@/modules/billing/usage", () => ({ checkQuota: vi.fn(async () => undefined) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const ORDER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MIGRATION = path.join(process.cwd(), "supabase/migrations/20261222180000_one_shipment_per_order.sql");

const ctx: TenantContext = {
  userId: "",
  email: null,
  fullName: null,
  organizationId: ORG,
  organizationName: "",
  role: "OWNER",
  permissions: [],
};

let db: PGlite;
let hasFunctions = true;
/** Holds the first `count` shipment reads until all of them ran, so every caller sees no shipment. */
let readsToAlign = 0;
let release: () => void = () => {};
let gate: Promise<void> = Promise.resolve();
let processingUpdates = 0;

function alignReads(count: number) {
  readsToAlign = count;
  gate = new Promise((resolve) => (release = resolve));
}

function from(table: string) {
  const state: { op: string; body?: Record<string, unknown> } = { op: "select" };
  const run = async () => {
    if (table === "shipments" && state.op === "select") {
      const { rows } = await db.query("select * from public.shipments where order_id = $1 and status <> 'CANCELLED'", [ORDER]);
      if (readsToAlign > 0) {
        readsToAlign -= 1;
        if (!readsToAlign) release();
        await gate;
      }
      return { data: rows, error: null };
    }
    if (table === "shipments" && state.op === "insert") {
      const { rows } = await db.query(
        "insert into public.shipments (organization_id, order_id, status, weight_grams) values ($1, $2, $3, $4) returning *",
        [ORG, ORDER, state.body?.status, state.body?.weight_grams]
      );
      return { data: rows[0], error: null };
    }
    if (table === "orders" && state.op === "select") {
      return {
        data: [
          {
            id: ORDER,
            order_number: "#47176",
            source: "SHOPIFY",
            status: "READY",
            payment_status: "PAID",
            total_amount: 100,
            order_line_items: [{ quantity: 1, unfulfilled_quantity: 1, weight_grams: 400 }],
          },
        ],
        error: null,
      };
    }
    if (table === "orders" && state.op === "update") processingUpdates += 1;
    return { data: null, error: null };
  };
  const query: Record<string, unknown> = {};
  for (const name of ["select", "eq", "in", "not", "is", "order", "limit", "filter"]) query[name] = () => query;
  for (const op of ["insert", "update"]) {
    query[op] = (body: Record<string, unknown>) => {
      state.op = op;
      state.body = body;
      return query;
    };
  }
  query.single = run;
  query.maybeSingle = run;
  query.then = (ok: (value: unknown) => unknown, fail?: (reason: unknown) => unknown) => run().then(ok, fail);
  return query;
}

const supabase = {
  from,
  rpc: async (name: string, args: Record<string, unknown>) => {
    if (!hasFunctions) return { data: null, error: { code: "PGRST202", message: `Could not find the function ${name}` } };
    if (name !== "create_order_shipment_once") return { data: null, error: null };
    const { rows } = await db.query<{ result: unknown }>(
      "select public.create_order_shipment_once($1::uuid, $2::uuid, $3::jsonb) as result",
      [args.p_organization_id, args.p_order_id, JSON.stringify(args.p_shipment)]
    );
    return { data: rows[0]?.result, error: null };
  },
} as never;

const webhook = () =>
  createShipmentsForOrders(supabase, ctx, [ORDER], {
    enqueueBooking: false,
    runBookingNow: false,
    lengthCm: 20,
    widthCm: 15,
    heightCm: 10,
  });

async function shipments() {
  return (await db.query<Record<string, unknown>>("select * from public.shipments order by created_at, id")).rows;
}
async function addShipment(patch: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = { organization_id: ORG, order_id: ORDER, status: "DRAFT", weight_grams: 500, ...patch };
  const keys = Object.keys(row);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.shipments (${keys.join(",")}) values (${keys.map((_, i) => `$${i + 1}`).join(",")}) returning id`,
    Object.values(row)
  );
  return rows[0]!.id;
}
async function createOnce(patch: Record<string, unknown> = {}, organizationId = ORG) {
  const { rows } = await db.query<{ r: { created: boolean; shipment: Record<string, unknown> } }>(
    "select public.create_order_shipment_once($1::uuid, $2::uuid, $3::jsonb) as r",
    [organizationId, ORDER, JSON.stringify({ status: "DRAFT", weight_grams: 500, service_code: "SP_INLAND_PARCEL", ...patch })]
  );
  return rows[0]!.r;
}
async function claim(id: string, barcode: string | null = null, organizationId = ORG) {
  const { rows } = await db.query<{ r: Record<string, unknown> }>(
    "select public.claim_order_shipment_booking($1::uuid, $2::uuid, $3::text) as r",
    [organizationId, id, barcode]
  );
  return rows[0]!.r;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create type public.shipment_status as enum
      ('DRAFT','VALIDATING','QUEUED','BOOKING','BOOKED','FAILED','RECOVERY_REQUIRED','CANCELLED','DELIVERED');
    create table public.orders (id uuid primary key, organization_id uuid not null);
    create table public.shipments (
      id uuid primary key default gen_random_uuid(),
      organization_id uuid not null,
      order_id uuid not null references public.orders(id),
      customer_id uuid, shipping_address_id uuid,
      service_code text not null default 'SP_INLAND_PARCEL',
      payment_mode text not null default 'PREPAID',
      cod_amount numeric not null default 0,
      weight_grams int not null,
      length_cm numeric, width_cm numeric, height_cm numeric,
      metadata jsonb not null default '{}'::jsonb,
      status public.shipment_status not null default 'DRAFT',
      barcode text, tracking_number text, provider_ref text, booked_at timestamptz,
      created_at timestamptz not null default clock_timestamp()
    );
    insert into public.orders values ('${ORDER}', '${ORG}');
  `);
  if (existsSync(MIGRATION)) await db.exec(readFileSync(MIGRATION, "utf8"));
}, 60_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  hasFunctions = true;
  readsToAlign = 0;
  processingUpdates = 0;
  await db.exec("delete from public.shipments");
});

describe("createShipmentsForOrders with several webhooks at once", () => {
  it("creates one shipment when three webhooks read the order before any of them wrote", async () => {
    alignReads(3);
    const results = await Promise.allSettled([webhook(), webhook(), webhook()]);
    expect(await shipments()).toHaveLength(1);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    // The losers stop like any later webhook would, without repeating the order updates.
    expect(processingUpdates).toBe(1);
  });

  it("saves the size and weight on the created shipment", async () => {
    await webhook();
    expect((await shipments())[0]).toMatchObject({ length_cm: "20", width_cm: "15", height_cm: "10", status: "DRAFT" });
  });

  it("still creates a shipment before the migration is applied", async () => {
    hasFunctions = false;
    await webhook();
    expect(await shipments()).toHaveLength(1);
  });
});

describe("create_order_shipment_once", () => {
  it.each(["DRAFT", "QUEUED", "BOOKED", "DELIVERED"])("returns the existing %s shipment", async (status) => {
    const id = await addShipment({ status });
    expect(await createOnce()).toMatchObject({ created: false, shipment: { id } });
    expect(await shipments()).toHaveLength(1);
  });

  it("allows a new shipment after a cancelled or cleanly failed one", async () => {
    await addShipment({ status: "CANCELLED", barcode: "ET214330016IN" });
    await addShipment({ status: "FAILED" });
    expect(await createOnce()).toMatchObject({ created: true });
  });

  it("does not replace a failed shipment that may be with India Post", async () => {
    const id = await addShipment({ status: "FAILED", metadata: { ceptSubmitIntentAt: "2026-12-01T00:00:00Z" } });
    expect(await createOnce()).toMatchObject({ created: false, shipment: { id } });
  });

  it("rejects an order of another workspace", async () => {
    await expect(createOnce({}, OTHER_ORG)).rejects.toThrow(/order not found/i);
  });
});

describe("claim_order_shipment_booking", () => {
  it("claims the only shipment and stores its barcode", async () => {
    const id = await addShipment({ status: "QUEUED" });
    expect(await claim(id, "ET214330016IN")).toMatchObject({
      claimed: true,
      shipment: { id, status: "BOOKING", barcode: "ET214330016IN" },
    });
  });

  it("lets only one of two shipments of an order through", async () => {
    const first = await addShipment({ status: "QUEUED" });
    const second = await addShipment({ status: "QUEUED" });
    expect(await claim(first, "ET214330016IN")).toMatchObject({ claimed: true });
    expect(await claim(second)).toMatchObject({ claimed: false, sibling: { id: first, barcode: "ET214330016IN" } });
    expect((await shipments()).map((row) => row.status)).toEqual(["BOOKING", "QUEUED"]);
  });

  it.each([
    ["booked", { status: "BOOKED", booked_at: "2026-12-01T00:00:00Z" }],
    ["awaiting recovery", { status: "RECOVERY_REQUIRED" }],
    ["sent with an unknown result", { status: "FAILED", metadata: { ceptSubmitIntentAt: "2026-12-01T00:00:00Z" } }],
  ])("blocks when another shipment is %s", async (_label, patch) => {
    await addShipment(patch);
    expect(await claim(await addShipment({ status: "QUEUED" }))).toMatchObject({ claimed: false });
  });

  it("ignores cancelled and untouched shipments", async () => {
    await addShipment({ status: "CANCELLED", booked_at: "2026-12-01T00:00:00Z" });
    await addShipment({ status: "DRAFT" });
    expect(await claim(await addShipment({ status: "QUEUED" }))).toMatchObject({ claimed: true });
  });

  it("does not claim a shipment another job already holds", async () => {
    const result = await claim(await addShipment({ status: "BOOKING" }));
    expect(result).toEqual({ claimed: false });
  });

  it("does not claim for another workspace", async () => {
    expect(await claim(await addShipment({ status: "QUEUED" }), null, OTHER_ORG)).toEqual({ claimed: false });
  });
});
