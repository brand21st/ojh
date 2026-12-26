import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { bookMerchantOrder } from "@/modules/merchant-api/shipments";
import { createShipmentsForOrders, retryShipment } from "@/modules/shipments/service";

/** Runs the real merchant API, shipment and retry modules on in-memory tables; only the outside world is mocked. */
vi.mock("@/modules/billing/usage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/billing/usage")>()),
  checkQuota: vi.fn(),
}));
vi.mock("@/modules/webhooks/publish", () => ({ publishOrderCreated: vi.fn(), publishBookingRequested: vi.fn() }));
vi.mock("@/lib/jobs/drain", () => ({
  claimedJobFromRow: (row: unknown) => row,
  startQueuedBookingJobs: vi.fn(),
  runQueuedJobsNow: vi.fn(),
}));

type Row = Record<string, unknown>;

const ORG = "org-1";
const ORDER = "10000000-0000-4000-8000-000000000001";
const merchant = { organizationId: ORG, organizationName: "Shop", createdBy: null } as never;
const seller: TenantContext = {
  userId: "7b0c1f0e-6f0f-4a53-9a55-0d4f6f1c1a11",
  email: "merchant@example.com",
  fullName: "Merchant",
  organizationId: ORG,
  organizationName: "Shop",
  role: "OWNER",
  permissions: ["orders.write"],
};

/** The products weigh 200 g, and the workspace has its own service and box. */
function memoryDb(order: Row = {}) {
  const tables: Record<string, Row[]> = {
    india_post_connections: [
      {
        organization_id: ORG,
        booking_service_override: "SP_INLAND_PARCEL",
        default_length_cm: 50,
        default_width_cm: 40,
        default_height_cm: 30,
      },
    ],
    india_post_contracts: [
      { organization_id: ORG, service_code: "SP_INLAND_PARCEL", contract_id: "40000001", is_active: true },
      { organization_id: ORG, service_code: "BUSINESS_PARCEL", contract_id: "40000002", is_active: true },
    ],
    orders: [
      {
        id: ORDER,
        organization_id: ORG,
        order_number: "PB-10001",
        source: "API",
        status: "READY",
        payment_status: "PAID",
        total_amount: 999,
        ...order,
      },
    ],
    order_line_items: [
      { order_id: ORDER, title: "Premium T-Shirt", quantity: 1, unfulfilled_quantity: 1, unit_price: 999, weight_grams: 200 },
    ],
  };
  const failWrites = new Set<string>();
  const rows = (name: string) => (tables[name] ??= []);
  let nextId = 0;
  const add = (name: string, value: Row) => {
    nextId += 1;
    const row = {
      id: `00000000-0000-4000-8000-${String(nextId).padStart(12, "0")}`,
      created_at: new Date(nextId * 1000).toISOString(),
      ...value,
    };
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
    let failed = false;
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
      failed = failWrites.has(name);
      const match = run;
      run = () => (failed ? [] : match().map((row) => Object.assign(row, patch)));
      return query;
    };
    const error = () => (failed ? { message: `${name} could not be saved` } : null);
    const one = async () => {
      const row = run()[0];
      return { data: row ? read(name, row) : null, error: error() };
    };
    query.single = one;
    query.maybeSingle = one;
    query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve()
        .then(() => {
          const found = run().map((row) => read(name, row));
          return { data: found, error: error(), count: found.length };
        })
        .then(resolve, reject);
    return query;
  };

  return {
    rows,
    failWrites,
    from,
    rpc: async (name: string, args: { p_shipment: Row }) =>
      name === "create_order_shipment_once"
        ? { data: { created: true, shipment: add("shipments", args.p_shipment) }, error: null }
        : { data: null, error: { code: "PGRST202", message: `could not find the function ${name}` } },
  };
}

type Db = ReturnType<typeof memoryDb>;

const sent = { weight_grams: 800, length_cm: 22, width_cm: 18, height_cm: 7, service_code: "BUSINESS_PARCEL" };
const sentValues = Object.entries(sent);
const other = { weight_grams: 650, length_cm: 30, width_cm: 20, height_cm: 10, service_code: "SP_INLAND_PARCEL" };

const book = (db: Db, body: unknown = sent) => bookMerchantOrder(db as never, merchant, ORDER, body);
const shipment = (db: Db) => {
  expect(db.rows("shipments")).toHaveLength(1);
  return db.rows("shipments")[0];
};
const fail = (db: Db) => {
  Object.assign(shipment(db), { status: "FAILED", last_error: "India Post is down." });
  db.rows("background_jobs").length = 0;
};

describe("POST /api/merchant/v1/orders/{id}/book keeps what the caller sent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("BOOKING_FORCE_RETRY_ENABLED", "true");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(sentValues)("books the sent %s", async (column, value) => {
    const db = memoryDb();
    await book(db);
    expect(shipment(db)).toMatchObject({ status: "QUEUED", [column]: value });
  });

  it.each(sentValues)("keeps the sent %s when the API books again after a failure", async (column, value) => {
    const db = memoryDb();
    await book(db);
    fail(db);
    await book(db, {});
    expect(shipment(db)).toMatchObject({ status: "QUEUED", [column]: value });
  });

  it.each(sentValues)("keeps the sent %s when the seller books again from the dashboard", async (column, value) => {
    const db = memoryDb();
    await book(db);
    fail(db);
    await createShipmentsForOrders(db as never, seller, [ORDER], { action: "fulfill" });
    expect(shipment(db)).toMatchObject({ status: "QUEUED", [column]: value });
  });

  it.each(sentValues)("keeps the sent %s when the seller presses Retry", async (column, value) => {
    const db = memoryDb();
    await book(db);
    fail(db);
    await retryShipment(db as never, seller, String(shipment(db).id));
    expect(shipment(db)).toMatchObject({ status: "QUEUED", [column]: value });
  });

  it.each(Object.entries(other))("uses a new %s sent with the retry", async (column, value) => {
    const db = memoryDb();
    await book(db);
    fail(db);
    await book(db, other);
    expect(shipment(db)).toMatchObject({ status: "QUEUED", [column]: value });
    fail(db);
    await book(db, {});
    expect(shipment(db)).toMatchObject({ status: "QUEUED", [column]: value });
  });

  it("puts the sent weight and service above the ones saved on the order, and saves them there", async () => {
    const db = memoryDb({
      parcel_weight_mode: "manual",
      parcel_weight_grams: 500,
      india_post_service: "SP_INLAND_PARCEL",
    });
    await book(db);
    expect(shipment(db)).toMatchObject(sent);
    expect(db.rows("orders")[0]).toMatchObject({
      parcel_weight_mode: "manual",
      parcel_weight_grams: 800,
      india_post_service: "BUSINESS_PARCEL",
    });
  });

  it("uses the sent values on a draft shipment", async () => {
    const db = memoryDb();
    await createShipmentsForOrders(db as never, seller, [ORDER], { enqueueBooking: false });
    await book(db);
    expect(shipment(db)).toMatchObject({ status: "QUEUED", ...sent });
  });

  it("keeps one sent side and fills in the others", async () => {
    const db = memoryDb();
    await book(db, { height_cm: 7 });
    const box = { length_cm: 50, width_cm: 40, height_cm: 7 };
    expect(shipment(db)).toMatchObject(box);
    fail(db);
    await book(db, {});
    expect(shipment(db)).toMatchObject(box);
    fail(db);
    await book(db, { length_cm: 22 });
    expect(shipment(db)).toMatchObject({ ...box, length_cm: 22 });
  });

  it("treats a side of 0 as not sent", async () => {
    const db = memoryDb();
    await book(db, { length_cm: 0, width_cm: 0, height_cm: 0 });
    expect(shipment(db)).toMatchObject({ length_cm: 50, width_cm: 40, height_cm: 30 });
  });

  it("uses the product weight, workspace service and workspace box when nothing is sent", async () => {
    const db = memoryDb();
    await book(db, {});
    expect(shipment(db)).toMatchObject({
      weight_grams: 200,
      service_code: "SP_INLAND_PARCEL",
      length_cm: 50,
      width_cm: 40,
      height_cm: 30,
    });
    expect(db.rows("orders")[0]).not.toHaveProperty("parcel_weight_mode");
    expect(db.rows("orders")[0]).not.toHaveProperty("india_post_service");
  });

  it("changes nothing when the shipment is already booked", async () => {
    const db = memoryDb();
    await book(db);
    Object.assign(shipment(db), { status: "BOOKED", booked_at: "2026-12-26T00:00:00Z", barcode: "CL000000001IN" });
    await book(db, other);
    expect(shipment(db)).toMatchObject({ status: "BOOKED", ...sent });
    expect(db.rows("orders")[0]).toMatchObject({ parcel_weight_grams: 800, india_post_service: "BUSINESS_PARCEL" });
  });

  it("does not book when the sent weight could not be saved for a retry", async () => {
    const db = memoryDb();
    db.failWrites.add("orders");
    await expect(book(db)).rejects.toThrow("could not be saved");
    expect(db.rows("shipments")).toHaveLength(0);
    expect(db.rows("background_jobs")).toHaveLength(0);
  });
});

describe("store imports", () => {
  it("still book the product weight and leave the order alone", async () => {
    const db = memoryDb({ source: "SHOPIFY" });
    await createShipmentsForOrders(db as never, seller, [ORDER], { weightGrams: 800, runBookingNow: false });
    expect(shipment(db)).toMatchObject({ weight_grams: 200 });
    expect(db.rows("orders")[0]).not.toHaveProperty("parcel_weight_mode");
  });
});
