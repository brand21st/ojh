import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { runTool } from "@/modules/agent-core/tools";
import type { Permission } from "@/types/domain";

const mocks = vi.hoisted(() => ({ listOrders: vi.fn(), resolveOrder: vi.fn() }));
vi.mock("@/modules/orders/service", () => ({ listOrders: mocks.listOrders, getOrder: vi.fn() }));
vi.mock("@/modules/sidekick/tools/order-resolver", () => ({ resolveOrder: mocks.resolveOrder }));

import type { SidekickCtx } from "@/modules/sidekick/context";
import { NO_SCANS_NOTE, ORDER_TOOLS, OUTSIDE_POSTBUS_NOTE, UNCONFIRMED_NOTE, WAITING_NOTE } from "@/modules/sidekick/tools/orders";

const ORG = "11111111-1111-4111-8111-111111111111";
const ORDER = "22222222-2222-4222-8222-222222222222";
const PRIVATE = /Asha|9999999999|secret street|a@b\.in/;

type Call = { table: string; method: string; args: unknown[] };

function fakeSupabase(results: Record<string, { data: unknown; count?: number | null; error?: unknown }> = {}) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const result = { data: [], error: null, count: 0, ...results[table] };
    const chain: unknown = new Proxy({}, {
      get(_target, prop) {
        if (prop === "then") return (ok: (v: unknown) => unknown, bad: (r: unknown) => unknown) => Promise.resolve(result).then(ok, bad);
        return (...args: unknown[]) => (calls.push({ table, method: String(prop), args }), chain);
      },
    });
    return chain;
  };
  return { client: { from } as unknown as SupabaseClient, calls };
}

function makeCtx(client: SupabaseClient, permissions: Permission[] = ["orders.read", "shipments.read"]): SidekickCtx {
  const tenant = { userId: "u", email: null, fullName: null, organizationId: ORG, organizationName: "Acme", role: "OWNER", permissions } as TenantContext;
  return { supabase: client, admin: {} as SupabaseClient, tenant, threadId: "t", page: { path: "/dashboard" } };
}

const orderRow = {
  id: ORDER,
  orderNumber: "SHOP-1143",
  status: "PROCESSING",
  created_at: "2026-12-25T01:00:00.000Z",
  customer: { name: "Asha", phone: "9999999999", email: "a@b.in" },
  shippingAddress: { name: "Asha", phone: "9999999999", line1: "secret street", city: "Kochi", state: "Kerala", pincode: "682001" },
  shipment: { id: "s-1", status: "FAILED", last_error: "Pincode not serviceable", last_error_code: "PINCODE" },
};

const booked = (extra = {}) => ({ order: { ...orderRow, shipment: { id: "s-1", status: "BOOKED", barcode: "EK123456789IN", booked_at: "2026-12-20T00:00:00Z", ...extra } } });

async function run(name: keyof typeof ORDER_TOOLS, ctx: SidekickCtx, args: unknown) {
  const out = await runTool(ORDER_TOOLS, ctx, name, JSON.stringify(args));
  return out.ok ? JSON.parse(out.result!) : { toolError: out.error };
}

beforeEach(() => {
  mocks.listOrders.mockReset().mockResolvedValue({ items: [orderRow], total: 1 });
  mocks.resolveOrder.mockReset().mockResolvedValue(booked());
});

describe("list_orders", () => {
  it("turns Indian dates into UTC limits", async () => {
    await run("list_orders", makeCtx(fakeSupabase().client), { from: "2026-12-25", to: "2026-12-25", status: "BOOKED" });
    expect(mocks.listOrders.mock.calls[0][2]).toMatchObject({
      from: "2026-12-24T18:30:00.000Z",
      to: "2026-12-25T18:29:59.999Z",
      status: "BOOKED",
      page: 1,
      pageSize: 10,
    });
  });

  it("rejects a date that does not exist", async () => {
    expect(await run("list_orders", makeCtx(fakeSupabase().client), { from: "2026-02-31" })).toHaveProperty("toolError");
    expect(mocks.listOrders).not.toHaveBeenCalled();
  });

  it("returns only the fields it promises", async () => {
    const out = await run("list_orders", makeCtx(fakeSupabase().client), {});
    expect(out).toEqual({
      total: 1,
      orders: [{
        id: ORDER, number: "SHOP-1143", status: "PROCESSING", shipmentStatus: "FAILED",
        lastError: "Pincode not serviceable", lastErrorCode: "PINCODE",
        city: "Kochi", state: "Kerala", pincode: "682001", createdAt: "2026-12-25 06:30 IST", link: `/dashboard/orders/${ORDER}`,
      }],
    });
  });

  it("lists failed bookings from shipments even when the booking queue is off", async () => {
    const db = fakeSupabase({
      shipments: {
        count: 12,
        data: [{
          order_id: ORDER, status: "FAILED", last_error: "Pincode not serviceable", last_error_code: "PINCODE",
          orders: { order_number: "SHOP-1143", status: "PROCESSING", created_at: "2026-12-20T00:00:00Z" },
          addresses: { city: "Kochi", state: "Kerala", pincode: "682001" },
        }],
      },
    });
    const out = await run("list_orders", makeCtx(db.client), { bookingFailed: true, from: "2026-12-25", status: "BOOKED", limit: 5 });
    expect(out.total).toBe(12);
    expect(out.orders[0]).toMatchObject({ id: ORDER, number: "SHOP-1143", shipmentStatus: "FAILED", lastErrorCode: "PINCODE", city: "Kochi" });
    expect(mocks.listOrders).not.toHaveBeenCalled();
    const args = (method: string) => db.calls.filter((c) => c.method === method).map((c) => c.args);
    expect(args("in")).toEqual([["status", ["FAILED", "RECOVERY_REQUIRED"]]]);
    expect(args("eq")).toEqual([["organization_id", ORG]]);
    expect(args("gte")).toEqual([["updated_at", "2026-12-24T18:30:00.000Z"]]);
    expect(args("limit")).toEqual([[5]]);
  });

  it("gives an order added just after midnight today's Indian date", async () => {
    mocks.listOrders.mockResolvedValue({ items: [{ ...orderRow, created_at: "2026-12-24T19:30:00+00:00" }], total: 1 });
    const out = await run("list_orders", makeCtx(fakeSupabase().client), {});
    expect(out.orders[0].createdAt).toBe("2026-12-25 01:00 IST");
  });

  it("leaves out failed bookings whose order was booked later or cancelled", async () => {
    const db = fakeSupabase();
    await run("list_orders", makeCtx(db.client), { bookingFailed: true });
    const args = (method: string) => db.calls.filter((c) => c.method === method).map((c) => c.args);
    expect(args("not")).toEqual([["orders.status", "in", "(BOOKED,SHIPPED,IN_TRANSIT,DELIVERED,CANCELLED)"]]);
    expect(args("select")[0][0]).toContain("orders!inner(");
  });

  it("refuses without orders.read", async () => {
    const db = fakeSupabase();
    for (const args of [{}, { bookingFailed: true }]) {
      expect((await run("list_orders", makeCtx(db.client, ["shipments.read"]), args)).error).toContain("don't have access");
    }
    expect(mocks.listOrders).not.toHaveBeenCalled();
    expect(db.calls).toHaveLength(0);
  });
});

describe("get_waiting_orders", () => {
  afterEach(() => vi.useRealTimers());

  it("counts Ready orders for all dates and for the dashboard's last 30 days", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-24T19:00:00.000Z"), toFake: ["Date"] }); // 25 Dec, 00:30 IST
    const db = fakeSupabase({ orders: { data: null, count: 36 } });
    const out = await run("get_waiting_orders", makeCtx(db.client), {});
    expect(out).toEqual({ total: 36, last30Days: 36, note: WAITING_NOTE, link: "/dashboard/orders" });
    const args = (method: string) => db.calls.filter((c) => c.method === method).map((c) => c.args);
    expect(args("select")).toEqual([["id", { count: "exact", head: true }], ["id", { count: "exact", head: true }]]);
    expect(args("eq")).toEqual([["organization_id", ORG], ["status", "READY"], ["organization_id", ORG], ["status", "READY"]]);
    // The same window the dashboard page sends: 30 days ending today.
    expect(args("gte")).toEqual([["created_at", "2026-11-26T00:00:00.000Z"]]);
    expect(args("lte")).toEqual([["created_at", "2026-12-25T23:59:59.999Z"]]);
  });

  it("reports a failed count instead of zero", async () => {
    const db = fakeSupabase({ orders: { data: null, count: null, error: { message: "boom" } } });
    expect(await run("get_waiting_orders", makeCtx(db.client), {})).toHaveProperty("toolError");
  });

  it("refuses without orders.read", async () => {
    const db = fakeSupabase();
    expect(await run("get_waiting_orders", makeCtx(db.client, ["shipments.read"]), {})).toHaveProperty("error");
    expect(db.calls).toEqual([]);
  });
});

describe("get_tracking", () => {
  const scan = (n: number) => ({ occurred_at: `2026-12-${20 + n}T00:00:00Z`, event_code: "IT", event_description: "In transit", office_name: "Kochi HO", raw: { phone: "9999999999" } });

  it("returns at most 10 scans, newest first", async () => {
    const db = fakeSupabase({ tracking_events: { data: [scan(2), scan(1)] } });
    const out = await run("get_tracking", makeCtx(db.client), { order: "1143" });
    expect(out).toEqual({
      number: "SHOP-1143", orderStatus: "PROCESSING", barcode: "EK123456789IN", state: "scans", shipmentStatus: "BOOKED",
      scans: [
        { at: "2026-12-22 05:30 IST", event: "In transit", office: "Kochi HO" },
        { at: "2026-12-21 05:30 IST", event: "In transit", office: "Kochi HO" },
      ],
      link: `/dashboard/orders/${ORDER}`,
    });
    const args = (method: string) => db.calls.filter((c) => c.method === method).map((c) => c.args);
    expect(args("eq")).toEqual([["organization_id", ORG], ["shipment_id", "s-1"]]);
    expect(args("order")).toEqual([["occurred_at", { ascending: false }]]);
    expect(args("limit")).toEqual([[10]]);
  });

  it("returns no_scans with the exact note", async () => {
    const out = await run("get_tracking", makeCtx(fakeSupabase().client), { order: "1143" });
    expect(out).toMatchObject({ state: "no_scans", note: NO_SCANS_NOTE, scans: [] });
    expect(NO_SCANS_NOTE).toBe(
      "India Post has not sent any scans for this parcel. The parcel may not have been scanned yet, or India Post has not turned on tracking for this Customer ID. This does not mean the parcel was not shipped."
    );
  });

  it.each([
    ["no shipment", { order: { ...orderRow, shipment: null } }],
    ["no barcode", booked({ barcode: null, booked_at: null, status: "DRAFT" })],
    ["a reserved barcode on a failed booking", booked({ booked_at: null, status: "FAILED" })],
  ])("returns not_booked for an order with %s", async (_label, resolved) => {
    mocks.resolveOrder.mockResolvedValue(resolved);
    const db = fakeSupabase();
    expect(await run("get_tracking", makeCtx(db.client), { order: "1143" })).toMatchObject({ state: "not_booked", scans: [] });
    expect(db.calls).toHaveLength(0);
  });

  it.each([
    ["needs recovery", { status: "RECOVERY_REQUIRED" }],
    ["needs recovery and has no barcode", { status: "RECOVERY_REQUIRED", barcode: null }],
    ["is being sent", { status: "BOOKING" }],
  ])("never says not booked when the booking %s", async (_label, extra) => {
    mocks.resolveOrder.mockResolvedValue(booked({ booked_at: null, ...extra }));
    const out = await run("get_tracking", makeCtx(fakeSupabase().client), { order: "1143" });
    expect(out).toMatchObject({ state: "booking_unconfirmed", note: UNCONFIRMED_NOTE, scans: [] });
    expect(UNCONFIRMED_NOTE).toContain("Do not create another order");
  });

  it("returns the scans India Post sent for an unconfirmed booking", async () => {
    mocks.resolveOrder.mockResolvedValue(booked({ booked_at: null, status: "RECOVERY_REQUIRED" }));
    const db = fakeSupabase({ tracking_events: { data: [scan(1)] } });
    expect(await run("get_tracking", makeCtx(db.client), { order: "1143" })).toMatchObject({ state: "scans", scans: [{ office: "Kochi HO" }] });
  });

  it("tracks the booked parcel when the order also has a newer draft", async () => {
    const parcel = { id: "s-1", status: "BOOKED", barcode: "EK123456789IN", booked_at: "2026-12-20T00:00:00Z", created_at: "2026-12-20T00:00:00Z" };
    const draft = { id: "s-2", status: "DRAFT", created_at: "2026-12-21T00:00:00Z" };
    mocks.resolveOrder.mockResolvedValue({ order: { ...orderRow, shipment: draft, shipments: [draft, parcel] } });
    const db = fakeSupabase();
    expect(await run("get_tracking", makeCtx(db.client), { order: "1143" })).toMatchObject({ state: "no_scans", barcode: "EK123456789IN" });
    expect(db.calls.filter((c) => c.method === "eq").map((c) => c.args)).toContainEqual(["shipment_id", "s-1"]);
  });

  it("explains an order that was shipped outside PostBus", async () => {
    mocks.resolveOrder.mockResolvedValue({ order: { ...orderRow, status: "SHIPPED", shipment: null } });
    expect(await run("get_tracking", makeCtx(fakeSupabase().client), { order: "1143" })).toMatchObject({
      state: "not_booked", orderStatus: "SHIPPED", note: OUTSIDE_POSTBUS_NOTE,
    });
  });

  it("passes on an order that was not found", async () => {
    mocks.resolveOrder.mockResolvedValue({ error: "Order not found" });
    expect(await run("get_tracking", makeCtx(fakeSupabase().client), { order: "9" })).toEqual({ error: "Order not found" });
  });

  it("refuses without shipments.read", async () => {
    expect((await run("get_tracking", makeCtx(fakeSupabase().client, ["orders.read"]), { order: "1143" })).error).toContain("don't have access");
    expect(mocks.resolveOrder).not.toHaveBeenCalled();
  });
});

it("returns no name, phone, email or address line", async () => {
  const db = fakeSupabase({
    tracking_events: { data: [{ occurred_at: "2026-12-22T00:00:00Z", event_code: "IT", raw: { phone: "9999999999" } }] },
    shipments: { count: 1, data: [{ order_id: ORDER, status: "FAILED", orders: { order_number: "1" }, addresses: { city: "Kochi", line1: "secret street", phone: "9999999999" } }] },
  });
  const ctx = makeCtx(db.client);
  for (const out of [await run("list_orders", ctx, {}), await run("list_orders", ctx, { bookingFailed: true }), await run("get_tracking", ctx, { order: "1143" })]) {
    expect(JSON.stringify(out)).not.toMatch(PRIVATE);
  }
});
