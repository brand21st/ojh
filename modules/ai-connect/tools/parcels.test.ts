import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://www.postbus.in";
});
const mocks = vi.hoisted(() => ({ resolveOrder: vi.fn(), getShipment: vi.fn(), summary: vi.fn(), list: vi.fn() }));
vi.mock("@/modules/sidekick/tools/order-resolver", () => ({ resolveOrder: mocks.resolveOrder }));
vi.mock("@/modules/shipments/service", async (original) => ({ ...(await original<object>()), getShipment: mocks.getShipment }));
vi.mock("@/modules/ndr-rto/service", async (original) => ({
  ...(await original<object>()), getNdrSummary: mocks.summary, listNdrShipments: mocks.list,
}));

import { AI_TOOLS } from "@/modules/ai-connect/tools";

const ORG = "40000000-0000-4000-8000-00000000000a";
const tenant = { organizationId: ORG, organizationName: "Demo Shop" } as TenantContext;
const EVENTS = Array.from({ length: 12 }, (_, index) => ({
  event_code: "X", event_description: `Scan ${index}, call 9876543210`, office_name: "Kochi SO", classification: null,
  occurred_at: new Date(Date.UTC(2026, 11, 1 + index)).toISOString(),
}));
const SHIPMENT = {
  id: "s1", order_id: "o1", barcode: "CK123456789IN", status: "IN_TRANSIT", booked_at: "2026-12-01T00:00:00+00:00", delivered_at: null, last_event_at: "2026-12-12T00:00:00+00:00",
  updated_at: "2026-12-24T00:00:00+00:00", orders: { order_number: "SHOP-1099" }, customers: { name: "Asha", phone: "9876543210" }, events: EVENTS,
};
let shipmentFilters: unknown[][];
let found: { id: string } | null;
const query: Record<string, unknown> = {
  eq: (...args: unknown[]) => (shipmentFilters.push(args), query),
  maybeSingle: async () => ({ data: found, error: null }),
};
for (const method of ["select", "order", "limit"]) query[method] = () => query;
const db = { from: () => query } as unknown as SupabaseClient;

type Result = Record<string, unknown> & { events: { occurred_at: string }[]; parcels: Record<string, unknown>[] };
async function run(name: string, args: Record<string, unknown>) {
  const tool = AI_TOOLS.find((item) => item.name === name)!;
  return (await tool.run({ db, tenant, connectionId: "c1" }, tool.input.parse(args))) as Result;
}

beforeEach(() => {
  shipmentFilters = [];
  found = { id: "s1" };
  mocks.resolveOrder.mockReset().mockResolvedValue({ order: { id: "o1", order_number: "SHOP-1099", status: "BOOKED", shipment: { id: "s1", status: "BOOKED", booked_at: "2026-12-01T00:00:00+00:00" } } });
  mocks.getShipment.mockReset().mockResolvedValue(SHIPMENT);
  mocks.summary.mockReset().mockResolvedValue({ delivered: 5, outForDelivery: 1, deliveredToday: 2, ndr: 3, rto: 1, rtoInTransit: 2, rtoDelivered: 4, unclassifiedTracked: 7 });
  mocks.list.mockReset();
});

it("says plainly when India Post has sent no updates", async () => {
  mocks.getShipment.mockResolvedValue({ ...SHIPMENT, events: [], last_event_at: null });
  expect(await run("track_parcel", { order_or_tracking_number: "CK123456789IN" })).toMatchObject({
    has_updates: false,
    last_update_at: null,
    note: "PostBus has no tracking updates from India Post for this parcel yet. This does not mean the parcel has not moved.",
  });
});

it("finds a parcel by tracking number only inside the workspace", async () => {
  await run("track_parcel", { order_or_tracking_number: " ck123456789in " });
  expect(shipmentFilters).toEqual(expect.arrayContaining([["organization_id", ORG], ["barcode", "CK123456789IN"]]));
  expect(mocks.getShipment).toHaveBeenCalledWith(db, tenant, "s1");
  found = null;
  expect(await run("track_parcel", { order_or_tracking_number: "CK123456789IN" })).toEqual({ found: false, reason: "No parcel with this tracking number." });
});

it("returns at most 10 events, newest first, scrubbed", async () => {
  const result = await run("track_parcel", { order_or_tracking_number: "1099" });
  expect(result).toMatchObject({ found: true, booked: true, order_number: "SHOP-1099", tracking_number: "CK123456789IN", status: "IN_TRANSIT", has_updates: true });
  expect(result.events).toHaveLength(10);
  expect(Date.parse(result.events[0].occurred_at)).toBeGreaterThan(Date.parse(result.events[1].occurred_at));
  expect(JSON.stringify(result)).not.toContain("9876543210");
});

it("says when an order is not booked, or not found", async () => {
  mocks.resolveOrder.mockResolvedValue({ order: { id: "o1", order_number: "SHOP-1099", status: "READY", shipment: { id: "s1", status: "FAILED", barcode: "CK123456789IN", booked_at: null } } });
  expect(await run("track_parcel", { order_or_tracking_number: "1099" })).toEqual({ found: true, booked: false, order_number: "SHOP-1099", status: "READY" });
  mocks.resolveOrder.mockResolvedValue({ order: { id: "o1", order_number: "SHOP-1099", status: "READY", shipment: null } });
  expect(await run("track_parcel", { order_or_tracking_number: "1099" })).toMatchObject({ booked: false });
  mocks.resolveOrder.mockResolvedValue({ error: "Order not found" });
  expect(await run("track_parcel", { order_or_tracking_number: "9" })).toEqual({ found: false, reason: "Order not found" });
  expect(mocks.getShipment).not.toHaveBeenCalled();
});

it("does not treat a reserved tracking number as a booking", async () => {
  mocks.getShipment.mockResolvedValue({ ...SHIPMENT, status: "FAILED", booked_at: null, events: [] });
  expect(await run("track_parcel", { order_or_tracking_number: "CK123456789IN" })).toEqual({
    found: true, booked: false, order_number: "SHOP-1099", status: "FAILED",
  });
});

const problem = (order_number: string, last_event_at: string | null, extra = {}) => ({
  id: order_number, order_id: "o1", order_number, barcode: "CK123456789IN", customer: { name: "Asha", phone: "9876543210" },
  shippingCity: "Kochi", shippingPincode: "682001", ndrReason: "Door locked, 9876543210", ndrAttemptCount: 2, rtoReason: null,
  lastEventDescription: "Not delivered", lastScanOffice: "Kochi SO", last_event_at, lastEventAt: last_event_at, ...extra,
});

it("lists failed deliveries with counts and no phone", async () => {
  mocks.list.mockResolvedValue({ items: [problem("A", "2026-12-24T19:00:00+00:00")], total: 3 });
  const result = await run("list_delivery_problems", { type: "failed_delivery" });
  expect(mocks.list).toHaveBeenCalledTimes(1);
  expect(mocks.list).toHaveBeenCalledWith(db, tenant, expect.objectContaining({ bucket: "NDR", page: 1, pageSize: 10 }));
  expect(result).toEqual({
    type: "failed_delivery", total: 3,
    counts: { failed_delivery: 3, returning: 3, returned: 4, parcels_without_updates: 7 },
    parcels: [{
      order_number: "A", tracking_number: "CK123456789IN", customer: { name: "Asha", city: "Kochi", pincode: "682001" },
      reason: "Door locked, [hidden]", attempts: 2, last_update: "Not delivered", last_office: "Kochi SO", last_update_at: "2026-12-25T00:30:00+05:30",
      link: "https://www.postbus.in/dashboard/orders/o1",
    }],
  });
});

it("merges both returning groups, newest first, within the limit", async () => {
  mocks.list.mockImplementation(async (_db: unknown, _tenant: unknown, { bucket }: { bucket: string }) =>
    bucket === "RTO"
      ? { items: [problem("A", "2026-12-24T00:00:00Z", { ndrReason: null, rtoReason: "Refused" }), problem("B", "2026-12-20T00:00:00Z")], total: 5 }
      : { items: [problem("C", "2026-12-22T00:00:00Z"), problem("D", null)], total: 2 }
  );
  const result = await run("list_delivery_problems", { type: "returning", limit: 2 });
  expect(result.total).toBe(7);
  expect(result.parcels.map((row) => row.order_number)).toEqual(["A", "C"]);
  expect(result.parcels[0].reason).toBe("Refused");
});
