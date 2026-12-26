import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { newOrderShipmentPayload } from "@/app/(site)/dashboard/orders/new/page";
import type { TenantContext } from "@/lib/api/context";
import { handleCommerceRoutes } from "@/lib/api/v1/commerce";

/** Runs the real route, order and shipment modules on in-memory tables; only the outside world is mocked. */
const checkQuota = vi.hoisted(() => vi.fn());
vi.mock("@/modules/billing/usage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/billing/usage")>()),
  checkQuota,
}));
vi.mock("@/modules/webhooks/publish", () => ({ publishOrderCreated: vi.fn(), publishBookingRequested: vi.fn() }));
vi.mock("@/modules/vachat/knowledge", () => ({ scheduleMerchantKnowledgeSync: vi.fn() }));
vi.mock("@/lib/jobs/drain", () => ({ claimedJobFromRow: (row: unknown) => row, startQueuedBookingJobs: vi.fn() }));

type Row = Record<string, unknown>;

const ctx: TenantContext = {
  userId: "7b0c1f0e-6f0f-4a53-9a55-0d4f6f1c1a11",
  email: "merchant@example.com",
  fullName: "Merchant",
  organizationId: "org-1",
  organizationName: "Shop",
  role: "OWNER",
  permissions: ["orders.write"],
};

function memoryDb() {
  const tables: Record<string, Row[]> = {
    india_post_connections: [
      {
        organization_id: "org-1",
        booking_service_override: "SP_INLAND_PARCEL",
        default_length_cm: 50,
        default_width_cm: 40,
        default_height_cm: 30,
      },
    ],
    india_post_contracts: [
      { organization_id: "org-1", service_code: "SP_INLAND_PARCEL", contract_id: "40000001", is_active: true },
      { organization_id: "org-1", service_code: "BUSINESS_PARCEL", contract_id: "40000002", is_active: true },
    ],
  };
  const rows = (name: string) => (tables[name] ??= []);
  let nextId = 0;
  const add = (name: string, value: Row) => {
    nextId += 1;
    const row = { id: `00000000-0000-4000-8000-${String(nextId).padStart(12, "0")}`, created_at: new Date(nextId * 1000).toISOString(), ...value };
    rows(name).push(row);
    return row;
  };
  const read = (name: string, row: Row): Row =>
    name === "orders"
      ? {
          ...row,
          order_line_items: rows("order_line_items").filter((item) => item.order_id === row.id),
          shipments: rows("shipments").filter((item) => item.order_id === row.id),
        }
      : { ...row };

  const from = (name: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let run = () => rows(name).filter((row) => filters.every((keep) => keep(row)));
    const query: Record<string, unknown> = {};
    const where = (keep: (row: Row) => boolean) => {
      filters.push(keep);
      return query;
    };
    for (const method of ["select", "order", "limit", "range", "filter", "gte", "lte", "or"]) query[method] = () => query;
    query.eq = (column: string, value: unknown) => where((row) => row[column] === value);
    query.in = (column: string, values: unknown[]) => where((row) => values.includes(row[column]));
    query.is = (column: string, value: unknown) => where((row) => (row[column] ?? null) === value);
    query.not = (column: string, _operator: string, value: unknown) => where((row) => row[column] !== value);
    query.insert = (value: Row | Row[]) => {
      const inserted = (Array.isArray(value) ? value : [value]).map((row) => add(name, row));
      run = () => inserted;
      return query;
    };
    query.update = (patch: Row) => {
      const match = run;
      run = () => match().map((row) => Object.assign(row, patch));
      return query;
    };
    const one = async () => {
      const row = run()[0];
      return { data: row ? read(name, row) : null, error: null };
    };
    query.single = one;
    query.maybeSingle = one;
    query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve()
        .then(() => {
          const found = run().map((row) => read(name, row));
          return { data: found, error: null, count: found.length };
        })
        .then(resolve, reject);
    return query;
  };

  return {
    rows,
    from,
    rpc: async (name: string, args: { p_shipment: Row }) => {
      if (name === "next_pb_order_number") return { data: "PB-10001", error: null };
      if (name === "create_order_shipment_once") {
        return { data: { created: true, shipment: add("shipments", args.p_shipment) }, error: null };
      }
      return { data: null, error: { code: "PGRST202", message: `could not find the function ${name}` } };
    },
  };
}

type Db = ReturnType<typeof memoryDb>;

const chosen = { weightGrams: 800, lengthCm: 22, widthCm: 18, heightCm: 7, serviceCode: "BUSINESS_PARCEL" };
const chosenColumns = {
  weight_grams: 800,
  length_cm: 22,
  width_cm: 18,
  height_cm: 7,
  service_code: "BUSINESS_PARCEL",
};

/** The product weighs 200 g; the seller typed an 800 g box. */
const orderBody = {
  customer: { name: "Rahul Kumar", phone: "9876543210" },
  shippingAddress: {
    name: "Rahul Kumar",
    phone: "9876543210",
    line1: "12 MG Road",
    line2: "Ravipuram",
    line3: "Near the old lighthouse",
    city: "Kochi",
    state: "Kerala",
    pincode: "682311",
    country: "IN",
  },
  billingSameAsShipping: true,
  paymentStatus: "PAID",
  lineItems: [{ title: "Premium T-Shirt", quantity: 1, unitPrice: 999, weightGrams: 200 }],
  createShipment: true,
};

function send(db: Db, path: string, body: unknown, method = "POST") {
  const request = new NextRequest(`http://localhost:3000/api/v1/${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return handleCommerceRoutes(request, db as never, ctx, `${method} ${path}`, method, path.split("/"));
}

const create = (db: Db, shipment: unknown, extra: Row = {}) => send(db, "orders", { ...orderBody, shipment, ...extra });
const bookLater = (db: Db) => send(db, "shipments", { orderIds: [db.rows("orders")[0].id], action: "fulfill" });

describe("POST /api/v1/orders keeps what the seller chose", () => {
  beforeEach(() => {
    checkQuota.mockReset();
  });

  it.each(Object.entries(chosenColumns))("books the chosen %s with Book now", async (column, value) => {
    const db = memoryDb();
    await create(db, newOrderShipmentPayload(chosen, "book"));
    expect(db.rows("shipments")).toHaveLength(1);
    expect(db.rows("shipments")[0]).toMatchObject({ status: "QUEUED", [column]: value });
  });

  it.each(Object.entries(chosenColumns))("books the chosen %s after Processing", async (column, value) => {
    const db = memoryDb();
    await create(db, newOrderShipmentPayload(chosen, "processing"));
    expect(db.rows("shipments")[0]).toMatchObject({ status: "DRAFT", [column]: value });
    await bookLater(db);
    expect(db.rows("shipments")).toHaveLength(1);
    expect(db.rows("shipments")[0]).toMatchObject({ status: "QUEUED", [column]: value });
  });

  it.each(Object.entries(chosenColumns))("keeps the chosen %s when a failed booking is tried again", async (column, value) => {
    const db = memoryDb();
    await create(db, newOrderShipmentPayload(chosen, "book"));
    Object.assign(db.rows("shipments")[0], { status: "FAILED", last_error: "India Post is down." });
    db.rows("background_jobs").length = 0;
    await bookLater(db);
    expect(db.rows("shipments")[0]).toMatchObject({ status: "QUEUED", [column]: value });
  });

  it.each(Object.entries(chosenColumns))("keeps the chosen %s when booking could not start", async (column, value) => {
    const db = memoryDb();
    checkQuota.mockRejectedValueOnce(new Error("Monthly order limit reached."));
    const created = await create(db, newOrderShipmentPayload(chosen, "book"));
    expect(created).toMatchObject({ shipment: null });
    await bookLater(db);
    expect(db.rows("shipments")).toHaveLength(1);
    expect(db.rows("shipments")[0]).toMatchObject({ status: "QUEUED", [column]: value });
  });

  it.each(Object.entries(chosenColumns))("keeps the chosen %s when no shipment is asked for yet", async (column, value) => {
    const db = memoryDb();
    await create(db, chosen, { createShipment: false });
    expect(checkQuota).not.toHaveBeenCalled();
    await bookLater(db);
    expect(db.rows("shipments")).toHaveLength(1);
    expect(db.rows("shipments")[0]).toMatchObject({ status: "QUEUED", [column]: value });
  });

  it("stores the weight and service on the order", async () => {
    const db = memoryDb();
    await create(db, chosen);
    expect(db.rows("orders")[0]).toMatchObject({
      parcel_weight_mode: "manual",
      parcel_weight_grams: 800,
      india_post_service: "BUSINESS_PARCEL",
    });
  });

  it("stores address line 3 on the address the shipment uses", async () => {
    const db = memoryDb();
    await create(db, chosen);
    expect(db.rows("addresses")[0]).toMatchObject({ line2: "Ravipuram", line3: "Near the old lighthouse" });
    expect(db.rows("shipments")[0].shipping_address_id).toBe(db.rows("addresses")[0].id);
  });

  it("still uses the product weight, workspace service and workspace box when nothing was chosen", async () => {
    const db = memoryDb();
    await create(db, { weightGrams: "", lengthCm: "", widthCm: "", heightCm: "" });
    expect(db.rows("orders")[0]).not.toHaveProperty("parcel_weight_mode");
    expect(db.rows("orders")[0]).not.toHaveProperty("india_post_service");
    expect(db.rows("shipments")[0]).toMatchObject({
      weight_grams: 200,
      service_code: "SP_INLAND_PARCEL",
      length_cm: 50,
      width_cm: 40,
      height_cm: 30,
    });
  });

  it.each([
    ["to book", { createShipment: false }],
    ["for later", { shipment: { serviceCode: "SP_INLAND_PARCEL", action: "processing" } }],
  ])("lets the mobile app set the service and box after saving an order %s", async (_name, extra) => {
    const db = memoryDb();
    await create(db, undefined, extra);
    const path = `orders/${db.rows("orders")[0].id}`;
    await send(db, `${path}/service`, { service: "BUSINESS_PARCEL" }, "PATCH");
    await send(db, `${path}/dimensions`, { lengthCm: 22, widthCm: 18, heightCm: 7, boxWeightGrams: 800 }, "PATCH");
    await bookLater(db);
    expect(db.rows("shipments")).toHaveLength(1);
    expect(db.rows("shipments")[0]).toMatchObject({ status: "QUEUED", ...chosenColumns });
  });

  it("creates no shipment when none is asked for and no box was given", async () => {
    const db = memoryDb();
    await create(db, undefined, { createShipment: false });
    expect(db.rows("shipments")).toHaveLength(0);
  });
});
