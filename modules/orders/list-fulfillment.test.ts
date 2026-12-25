import { describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { orderListQuery } from "@/modules/orders/schema";
import { listOrders } from "@/modules/orders/service";

vi.mock("@/modules/shopify/orders", () => ({
  enrichShopifyLineItemImagesFromCache: () => undefined,
  enrichShopifyLineItemImagesInOrders: async () => undefined,
}));

const ctx: TenantContext = {
  userId: "user-1",
  email: "ops@example.com",
  fullName: "Ops",
  organizationId: "org-1",
  organizationName: "PostBus",
  role: "OPERATOR",
  permissions: ["orders.read"],
};

/** Records every .in() filter so the test can see what the list and count queries asked for. */
function recordingClient() {
  const inFilters: Array<{ column: string; values: unknown[] }> = [];
  return {
    inFilters,
    from() {
      const self: Record<string, unknown> = {};
      const chain = () => self;
      for (const name of ["select", "eq", "gte", "lte", "or", "order", "range"]) self[name] = chain;
      self.in = (column: string, values: unknown[]) => {
        inFilters.push({ column, values });
        return self;
      };
      self.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null, count: 0 }).then(resolve, reject);
      return self;
    },
  };
}

describe("order list fulfillment and status filters", () => {
  it("lists orders Shopify shows as unfulfilled or partly fulfilled", async () => {
    const client = recordingClient();
    await listOrders(client as never, ctx, orderListQuery.parse({ fulfillment: "unfulfilled" }));
    expect(client.inFilters.length).toBeGreaterThan(0);
    expect(client.inFilters.every((f) => f.column === "fulfillment_status")).toBe(true);
    expect(client.inFilters[0].values).toEqual(["UNFULFILLED", "PARTIAL"]);
  });

  it("adds no fulfillment filter by default", async () => {
    const client = recordingClient();
    await listOrders(client as never, ctx, orderListQuery.parse({}));
    expect(client.inFilters).toEqual([]);
  });

  it("rejects unknown fulfillment values", () => {
    expect(() => orderListQuery.parse({ fulfillment: "shipped" })).toThrow();
  });

  it("lists every status given in statuses", async () => {
    const client = recordingClient();
    await listOrders(client as never, ctx, orderListQuery.parse({ statuses: "BOOKED, IN_TRANSIT,DELIVERED" }));
    expect(client.inFilters[0]).toEqual({ column: "status", values: ["BOOKED", "IN_TRANSIT", "DELIVERED"] });
  });

  it("rejects an unknown status in statuses", () => {
    expect(() => orderListQuery.parse({ statuses: "BOOKED,LOST" })).toThrow();
  });
});
