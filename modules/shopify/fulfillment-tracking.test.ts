import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "@/lib/security/crypto";
import { fulfillShopifyShipment } from "@/modules/shopify/orders";

const OURS = "EM123456789IN";
const POSTBUS = "PostBus";
const QUANTITY_ERROR = "Invalid fulfillment order line item quantity requested.";

type Tracking = { company?: string; number: string };
type Remote = { id: string; createdAt: string; status?: string; trackingInfo: Tracking[] };
type Scenario = {
  /** Shopify's order status on each read; the last value repeats. */
  display: string[];
  fulfillments: Remote[] | "unreadable";
  createError?: string;
  siblings?: Array<{ id: string; barcode: string; status: string }>;
};

let creates = 0;
let updates: Array<{ fulfillmentId: string; notifyCustomer: boolean }> = [];
let orderUpdates: unknown[] = [];

function remote(id: number, trackingInfo: Tracking[], status = "SUCCESS"): Remote {
  return { id: `gid://shopify/Fulfillment/${id}`, createdAt: `2026-12-2${id}T00:00:00Z`, status, trackingInfo };
}

function db(scenario: Scenario) {
  return {
    from(table: string) {
      let single = false;
      const self: Record<string, unknown> = {};
      const data = () => {
        if (table === "shopify_shipment_allocations") {
          return [
            {
              shopify_fulfillment_order_id: "gid://shopify/FulfillmentOrder/11",
              shopify_fulfillment_order_line_item_id: "gid://shopify/FulfillmentOrderLineItem/101",
              quantity: 1,
              status: "BOOKED",
            },
          ];
        }
        if (table === "shipments") {
          if (!single) return scenario.siblings ?? [];
          return {
            id: "shp-1",
            barcode: OURS,
            tracking_number: null,
            order_id: "ord-1",
            orders: { id: "ord-1", source: "SHOPIFY", source_order_id: "1042", fulfillment_status: "UNFULFILLED" },
          };
        }
        if (table === "shopify_connections") {
          return { shop_domain: "demo.myshopify.com", encrypted_access_token: encryptSecret("shpat_test") };
        }
        return null;
      };
      for (const method of ["select", "eq", "in", "is", "neq", "order", "limit"]) self[method] = () => self;
      self.update = (value: unknown) => {
        if (table === "orders") orderUpdates.push(value);
        return self;
      };
      self.maybeSingle = async () => {
        single = true;
        return { data: data(), error: null };
      };
      self.single = self.maybeSingle;
      self.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: data(), error: null }).then(resolve);
      return self;
    },
  };
}

function run(scenario: Scenario) {
  let reads = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const reply = (json: unknown, status = 200) =>
      new Response(JSON.stringify(json), { status, headers: { "Content-Type": "application/json" } });
    if (!String(url).includes("graphql")) {
      // REST fallbacks: creating repeats Shopify's error, listing fails like GraphQL did.
      return reply({ errors: scenario.createError ?? "unavailable" }, 422);
    }
    const { query = "", variables = {} } = JSON.parse(String(init?.body ?? "{}"));
    if (query.includes("ShopifyOrderFulfillmentOrders")) {
      const display = scenario.display[Math.min(reads, scenario.display.length - 1)];
      reads += 1;
      return reply({
        data: {
          order: {
            tags: [],
            displayFulfillmentStatus: display,
            fulfillmentOrders: { nodes: [{ id: "gid://shopify/FulfillmentOrder/11", status: "OPEN" }] },
          },
        },
      });
    }
    if (query.includes("fulfillmentCreate")) {
      creates += 1;
      return reply({
        data: {
          fulfillmentCreate: scenario.createError
            ? { fulfillment: null, userErrors: [{ message: scenario.createError }] }
            : { fulfillment: { id: "gid://shopify/Fulfillment/9" }, userErrors: [] },
        },
      });
    }
    if (query.includes("ShopifyOrderFulfillments")) {
      if (scenario.fulfillments === "unreadable") return reply({ errors: [{ message: "Throttled" }] });
      return reply({ data: { order: { id: "gid://shopify/Order/1042", fulfillments: scenario.fulfillments } } });
    }
    if (query.includes("fulfillmentTrackingInfoUpdate")) {
      updates.push({ fulfillmentId: variables.fulfillmentId, notifyCustomer: variables.notifyCustomer });
      return reply({
        data: { fulfillmentTrackingInfoUpdate: { fulfillment: { id: variables.fulfillmentId }, userErrors: [] } },
      });
    }
    return reply({ data: { orderUpdate: { order: { id: "gid://shopify/Order/1042", tags: [] }, userErrors: [] } } });
  });
  return fulfillShopifyShipment(db(scenario) as never, { organizationId: "org-1", shipmentId: "shp-1" });
}

describe("fulfillShopifyShipment on an order Shopify already fulfilled", () => {
  beforeEach(() => {
    creates = 0;
    updates = [];
    orderUpdates = [];
  });
  afterEach(() => vi.restoreAllMocks());

  it("does nothing when Shopify already has this tracking number", async () => {
    const result = await run({
      display: ["FULFILLED"],
      fulfillments: [remote(1, [{ company: POSTBUS, number: ` ${OURS.toLowerCase()} ` }])],
    });
    expect(result).toEqual({ skipped: true, reason: "tracking_already_on_shopify", fulfilled: true });
    expect(creates).toBe(0);
    expect(updates).toEqual([]);
    expect(orderUpdates).toEqual([{ fulfillment_status: "FULFILLED" }]);
  });

  it("does not create a second fulfillment for a partly fulfilled order", async () => {
    const result = await run({
      display: ["PARTIALLY_FULFILLED"],
      fulfillments: [remote(1, [{ company: POSTBUS, number: OURS }])],
    });
    expect(result.reason).toBe("tracking_already_on_shopify");
    expect(creates).toBe(0);
  });

  it("treats the quantity error as done when a parallel job already sent this tracking number", async () => {
    const result = await run({
      display: ["UNFULFILLED", "FULFILLED"],
      createError: QUANTITY_ERROR,
      fulfillments: [remote(1, [{ company: POSTBUS, number: OURS }])],
    });
    expect(result).toMatchObject({ fulfilled: true, reason: "tracking_already_on_shopify" });
    expect(updates).toEqual([]);
  });

  it("adds the tracking number when the merchant fulfilled without one", async () => {
    const result = await run({
      display: ["FULFILLED"],
      createError: QUANTITY_ERROR,
      fulfillments: [remote(1, [])],
    });
    expect(result).toEqual({ skipped: false, fulfilled: true });
    expect(updates).toEqual([{ fulfillmentId: "gid://shopify/Fulfillment/1", notifyCustomer: true }]);
  });

  it("leaves a different courier's tracking number alone and reports it", async () => {
    const result = await run({
      display: ["FULFILLED"],
      createError: QUANTITY_ERROR,
      fulfillments: [remote(1, [{ company: "Delhivery", number: "DL999" }])],
    });
    expect(result).toEqual({ skipped: true, reason: "shopify_has_other_tracking", fulfilled: true });
    expect(updates).toEqual([]);
  });

  it("leaves another parcel of the same order alone", async () => {
    const result = await run({
      display: ["FULFILLED"],
      createError: QUANTITY_ERROR,
      fulfillments: [remote(1, [{ company: POSTBUS, number: "EM000000001IN" }])],
      siblings: [{ id: "shp-2", barcode: "EM000000001IN", status: "BOOKED" }],
    });
    expect(result.reason).toBe("shopify_has_other_tracking");
    expect(updates).toEqual([]);
  });

  it("replaces an old PostBus barcode after a rebooking", async () => {
    const result = await run({
      display: ["FULFILLED"],
      createError: QUANTITY_ERROR,
      fulfillments: [remote(1, [{ company: POSTBUS, number: "EM000000002IN" }])],
      siblings: [{ id: "shp-2", barcode: "EM000000002IN", status: "CANCELLED" }],
    });
    expect(result).toEqual({ skipped: false, fulfilled: true });
    expect(updates).toHaveLength(1);
  });

  it("ignores a cancelled Shopify fulfillment", async () => {
    const result = await run({
      display: ["FULFILLED"],
      createError: QUANTITY_ERROR,
      fulfillments: [remote(1, [{ company: POSTBUS, number: OURS }], "CANCELLED"), remote(2, [])],
    });
    expect(result.skipped).toBe(false);
    expect(updates[0]?.fulfillmentId).toBe("gid://shopify/Fulfillment/2");
  });

  it("still fails on a quantity error when the order is not fulfilled", async () => {
    await expect(
      run({ display: ["UNFULFILLED"], createError: QUANTITY_ERROR, fulfillments: [] })
    ).rejects.toThrow(QUANTITY_ERROR);
    expect(updates).toEqual([]);
    expect(orderUpdates).toEqual([]);
  });

  it("does not put tracking on someone else's part of a partly fulfilled order", async () => {
    await expect(
      run({ display: ["PARTIALLY_FULFILLED"], createError: QUANTITY_ERROR, fulfillments: [remote(1, [])] })
    ).rejects.toThrow(QUANTITY_ERROR);
    expect(updates).toEqual([]);
  });

  it("still fails when Shopify's fulfillments cannot be read, and never emails the customer blindly", async () => {
    await expect(
      run({ display: ["FULFILLED"], createError: QUANTITY_ERROR, fulfillments: "unreadable" })
    ).rejects.toThrow(QUANTITY_ERROR);
    expect(updates).toEqual([]);
  });

  it("creates the fulfillment normally for a new order", async () => {
    const result = await run({ display: ["UNFULFILLED"], fulfillments: [] });
    expect(result).toEqual({ skipped: false, fulfilled: true });
    expect(creates).toBe(1);
  });
});
