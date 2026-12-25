import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://www.postbus.in";
});
const mocks = vi.hoisted(() => ({ listOrders: vi.fn(), resolveOrder: vi.fn(), rpc: vi.fn() }));
vi.mock("@/modules/orders/service", () => ({ listOrders: mocks.listOrders }));
vi.mock("@/modules/sidekick/tools/order-resolver", () => ({ resolveOrder: mocks.resolveOrder }));

import { AI_TOOLS } from "@/modules/ai-connect/tools";

const ORG = "40000000-0000-4000-8000-00000000000a";
const tenant = { organizationId: ORG, organizationName: "Demo Shop", permissions: ["orders.read"] } as unknown as TenantContext;
const address = { name: "Asha", phone: "9876543210", line1: "12 Beach Road", line2: null, city: "Kochi", state: "Kerala", pincode: "682001" };
const lastError = "Bad address 12 Beach Road, asha@example.com, 9876543210";
const order = {
  id: "o1", order_number: "SHOP-1099", status: "FAILED", payment_status: "COD", total_amount: "500.00", cod_amount: "500.00",
  created_at: "2026-12-24T19:00:00+00:00", source: "SHOPIFY", sourceLabel: "SHOPIFY",
  customers: { name: "Asha", phone: "9876543210", email: "asha@example.com" },
  shipping_address: address, billing_address: address, shippingAddress: address, billingAddress: address,
  lineItems: [{ title: "Mug", quantity: 2, unit_price: 250 }],
  shipment: { id: "s1", status: "FAILED", tracking_number: null, barcode: null, booked_at: null, last_error: lastError, metadata: { phone: "9876543210" } },
  metadata: { note: "asha@example.com" },
};
let filters: unknown[][];
let shipments: { data: unknown; count: number | null; error: { message: string; code?: string } | null };
const query: Record<string, unknown> = { then: (resolve: (value: unknown) => unknown) => Promise.resolve(shipments).then(resolve) };
for (const method of ["select", "eq", "is", "not", "gte", "lte", "order", "range"]) {
  query[method] = (...args: unknown[]) => (filters.push([method, ...args]), query);
}
const db = { from: (table: string) => (filters.push(["from", table]), query), rpc: mocks.rpc } as unknown as SupabaseClient;

async function run(name: string, args: Record<string, unknown> = {}) {
  const tool = AI_TOOLS.find((item) => item.name === name)!;
  return { workspace: "Demo Shop", ...(await tool.run({ db, tenant, connectionId: "c1" }, tool.input.parse(args))) } as Record<string, unknown>;
}
const ORDER_TOOL_CALLS: [string, Record<string, unknown>][] = [
  ["list_orders", {}], ["get_order", { order: "1099" }], ["list_failed_bookings", {}], ["get_totals", {}],
];

beforeEach(() => {
  filters = [];
  mocks.listOrders.mockReset().mockResolvedValue({ items: [order], total: 11 });
  mocks.resolveOrder.mockReset().mockResolvedValue({ order });
  mocks.rpc.mockReset().mockResolvedValue({ data: [{ orders: 9, ready: 1, booked: 2, in_transit: "3", delivered: 1, failed: 2 }], error: null });
  shipments = {
    data: [{ id: "s1", last_error: lastError, last_error_code: "ADDRESS", updated_at: "2026-12-24T19:00:00+00:00", orders: { id: "o1", order_number: "SHOP-1099", shipping_address: address } }],
    count: 14, error: null,
  };
});

it("returns no phone, email or street from any order tool", async () => {
  for (const [name, args] of ORDER_TOOL_CALLS) {
    const text = JSON.stringify(await run(name, args));
    for (const secret of ["9876543210", "asha@example.com", "12 Beach Road"]) expect(text).not.toContain(secret);
  }
});

it("lists orders with a next page", async () => {
  expect(await run("list_orders", { status: "FAILED", from: "2026-12-25", to: "2026-12-25", order_number: "#1099" })).toEqual({
    workspace: "Demo Shop", page: 1, total: 11, has_more: true,
    orders: [{
      order_number: "SHOP-1099", status: "FAILED", payment_status: "COD", total_amount: 500, created_at: "2026-12-25T00:30:00+05:30", source: "SHOPIFY",
      customer: { name: "Asha", city: "Kochi", state: "Kerala", pincode: "682001" },
      parcel: { status: "FAILED", tracking_number: null, last_error: "Bad address [hidden], [hidden], [hidden]" },
      link: "https://www.postbus.in/dashboard/orders/o1",
    }],
  });
  expect(mocks.listOrders).toHaveBeenCalledWith(
    db, tenant,
    { page: 1, pageSize: 10, status: "FAILED", from: "2026-12-24T18:30:00.000Z", to: "2026-12-25T18:29:59.999Z", q: "1099" },
    { fillImages: false }
  );
  expect(await run("list_orders", { page: 2 })).toMatchObject({ page: 2, has_more: false });
});

it("does not list every order when the number asked for is unusable", async () => {
  expect(await run("list_orders", { order_number: "#%" })).toMatchObject({ error: "Enter an order number." });
  expect(await run("list_orders", { from: "2026-12-25", to: "2026-12-01" })).toMatchObject({ error: "The start date is after the end date." });
  expect(mocks.listOrders).not.toHaveBeenCalled();
});

it("shows one order in full", async () => {
  const { order: shown } = (await run("get_order", { order: "1099" })) as { order: Record<string, unknown> };
  expect(shown).toMatchObject({ order_number: "SHOP-1099", cod_amount: 500, items: [{ title: "Mug", quantity: 2 }], parcel: { booked_at: null } });
  expect(mocks.resolveOrder).toHaveBeenCalledWith({ supabase: db, tenant, fillImages: false }, "1099");
});

it("does not call a booked parcel failed because a tracking lookup failed", async () => {
  const shipment = { ...order.shipment, booked_at: "2026-12-24T19:00:00+00:00", last_error: "Tracking lookup failed" };
  mocks.listOrders.mockResolvedValue({ items: [{ ...order, shipment }], total: 1 });
  const { orders } = (await run("list_orders")) as { orders: unknown[] };
  expect(orders[0]).toMatchObject({ parcel: { status: "BOOKED", last_error: null } });
});

it("lists the matches instead of guessing", async () => {
  mocks.resolveOrder.mockResolvedValue({ error: "More than one order matches", matches: ["SHOP-1099", "ALT-1099"] });
  expect(await run("get_order", { order: "1099" })).toEqual({ workspace: "Demo Shop", found: false, reason: "More than one order matches", matches: ["SHOP-1099", "ALT-1099"] });
  mocks.resolveOrder.mockResolvedValue({ error: "Order not found" });
  expect(await run("get_order", { order: "9" })).toEqual({ workspace: "Demo Shop", found: false, reason: "Order not found" });
});

it("lists failed bookings of this workspace only, newest first", async () => {
  expect(await run("list_failed_bookings", { from: "2026-12-25", to: "2026-12-25", page: 2, limit: 5 })).toEqual({
    workspace: "Demo Shop", page: 2, total: 14, has_more: true,
    failed_bookings: [{
      order_number: "SHOP-1099", reason: "Bad address [hidden], [hidden], [hidden]", last_changed_at: "2026-12-25T00:30:00+05:30",
      link: "https://www.postbus.in/dashboard/orders/o1",
    }],
  });
  expect(filters).toEqual(expect.arrayContaining([
    ["from", "shipments"], ["eq", "organization_id", ORG], ["eq", "status", "FAILED"], ["is", "booked_at", null], ["order", "updated_at", { ascending: false }], ["range", 5, 9],
    ["gte", "updated_at", "2026-12-24T18:30:00.000Z"], ["lte", "updated_at", "2026-12-25T18:29:59.999Z"],
    // Cancelled orders, and orders whose newer parcel was booked, need nothing.
    ["not", "orders.status", "in", "(CANCELLED,BOOKED,SHIPPED,IN_TRANSIT,DELIVERED)"],
  ]));
  expect(String(filters.find(([name]) => name === "select")![1])).toContain("orders!inner(");
  await expect(run("list_failed_bookings", { from: "2026-12-26", to: "2026-12-25" })).resolves.toMatchObject({ error: "The start date is after the end date." });
  shipments = { data: null, count: null, error: { message: "range", code: "PGRST103" } };
  await expect(run("list_failed_bookings", { page: 99 })).resolves.toMatchObject({ error: "There is no such page." });
  shipments = { data: null, count: null, error: { message: "down" } };
  await expect(run("list_failed_bookings")).rejects.toThrow("down");
});

it("refuses a range over 92 days or a reversed one", async () => {
  await expect(run("get_totals", { from: "2026-01-01", to: "2026-12-25" })).resolves.toMatchObject({ error: "Choose 92 days or fewer." });
  await expect(run("get_totals", { from: "2026-12-25", to: "2026-12-01" })).resolves.toMatchObject({ error: "The start date is after the end date." });
  await expect(run("get_totals", { from: "2026-10-01", to: "2026-12-31" })).resolves.toMatchObject({ orders: 9 }); // exactly 92 days
});

it("counts Indian days and never turns a fault into zeros", async () => {
  expect(await run("get_totals", { from: "2026-12-25", to: "2026-12-25" })).toEqual({
    workspace: "Demo Shop", from: "2026-12-25", to: "2026-12-25", orders: 9, ready: 1, booked: 2, in_transit: 3, delivered: 1, failed: 2,
  });
  expect(mocks.rpc).toHaveBeenCalledWith("dashboard_kpi_window", {
    p_organization_id: ORG, p_from: "2026-12-24T18:30:00.000Z", p_to: "2026-12-25T18:29:59.999Z",
  });
  mocks.rpc.mockResolvedValue({ data: null, error: { message: "timeout" } });
  await expect(run("get_totals")).rejects.toThrow("timeout");
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  await expect(run("get_totals")).rejects.toThrow();
});
