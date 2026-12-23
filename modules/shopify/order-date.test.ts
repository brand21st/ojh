import { describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { orderListQuery } from "@/modules/orders/schema";
import { listOrders } from "@/modules/orders/service";
import { attachShopifyOrderedAt, mergeShopifyRemoteOrder } from "@/modules/shopify/orders";

const ctx: TenantContext = {
  userId: "user-1",
  email: "ops@example.com",
  fullName: "Ops",
  organizationId: "org-1",
  organizationName: "PostBus",
  role: "OPERATOR",
  permissions: ["orders.read"],
};

function clientReturning(rows: Array<Record<string, unknown>>) {
  const selects: string[] = [];
  return {
    selects,
    from() {
      const self: Record<string, unknown> = {};
      for (const name of ["eq", "in", "gte", "lte", "or", "order", "range", "limit"]) self[name] = () => self;
      self.select = vi.fn((columns: string) => {
        selects.push(columns);
        return self;
      });
      self.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve, reject);
      return self;
    },
  };
}

describe("Shopify order date", () => {
  it("keeps when the customer ordered next to the existing metadata", () => {
    expect(attachShopifyOrderedAt({ shopify_tax: 1 }, { created_at: "2026-12-22T22:09:00+05:30" })).toEqual({
      shopify_tax: 1,
      source_created_at: "2026-12-22T16:39:00.000Z",
    });
  });

  it("leaves a stored date alone when Shopify sends none or an invalid one", () => {
    const stored = { source_created_at: "2026-12-22T16:39:00.000Z" };
    expect(attachShopifyOrderedAt(stored, {})).toEqual(stored);
    expect(attachShopifyOrderedAt(stored, { created_at: "not a date" })).toEqual(stored);
  });

  it("falls back to the webhook's date when the re-read has none", () => {
    const merged = mergeShopifyRemoteOrder({ created_at: "2026-12-22T16:39:00Z" }, { created_at: null });
    expect(merged.created_at).toBe("2026-12-22T16:39:00Z");
  });

  it("returns the order date separately from the import date", async () => {
    const client = clientReturning([
      { id: "o1", created_at: "2026-12-23T05:39:18Z", source_created_at: "2026-12-22T16:39:00.000Z" },
      { id: "o2", created_at: "2026-12-23T05:39:18Z", source_created_at: null },
    ]);
    const result = await listOrders(client as never, ctx, orderListQuery.parse({ sort: "-order_number" }));
    expect(client.selects[0]).toContain("source_created_at:metadata->>source_created_at");
    expect(result.items.map((item) => [item.createdAt, item.sourceCreatedAt])).toEqual([
      ["2026-12-23T05:39:18Z", "2026-12-22T16:39:00.000Z"],
      ["2026-12-23T05:39:18Z", null],
    ]);
  });
});
