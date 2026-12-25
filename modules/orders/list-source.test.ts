import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { createOrderSchema, orderListQuery } from "@/modules/orders/schema";
import { exportOrdersCsv, getOrder, listOrders } from "@/modules/orders/service";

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

const STORE_KEY = "metadata->storefront->>paymentPreference";

/** The real query builder over a fake fetch, so the test reads the exact PostgREST requests. */
function recordingClient(body: unknown = []) {
  const requests: URLSearchParams[] = [];
  const client = createClient("http://db.test", "key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(new URL(String(input)).searchParams);
        return new Response(init?.method === "HEAD" ? null : JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json", "content-range": "0-0/1" },
        });
      },
    },
  });
  return { client, requests };
}

const sourceFilters = (params: URLSearchParams) => ({ source: params.get("source"), store: params.get(STORE_KEY) });

describe("order list source filter", () => {
  const cases = [
    ["STORE", { source: "eq.WHATSAPP", store: "not.is.null" }],
    ["WHATSAPP", { source: "eq.WHATSAPP", store: "is.null" }],
    ["SHOPIFY", { source: "eq.SHOPIFY", store: null }],
    [undefined, { source: null, store: null }],
  ] as const;

  it.each(cases)("filters the list, every count and the export the same way for %s", async (source, expected) => {
    const { client, requests } = recordingClient();
    const query = orderListQuery.parse({
      source,
      includeCounts: "1",
      todayFrom: "2026-12-23",
      todayTo: "2026-12-23",
      yesterdayFrom: "2026-12-22",
      yesterdayTo: "2026-12-22",
    });
    await listOrders(client, ctx, query);
    expect(requests).toHaveLength(5);
    await exportOrdersCsv(client, ctx, query);
    expect(requests).toHaveLength(6);
    for (const request of requests) expect(sourceFilters(request)).toEqual(expected);
  });

  it("accepts STORE only as a list filter, never on a new order", () => {
    expect(orderListQuery.parse({ source: "STORE" }).source).toBe("STORE");
    expect(() => orderListQuery.parse({ source: "SHOP" })).toThrow();
    expect(createOrderSchema.shape.source.safeParse("STORE").success).toBe(false);
    expect(createOrderSchema.shape.source.safeParse("WHATSAPP").success).toBe(true);
  });
});

describe("sourceLabel on orders", () => {
  it("labels listed store orders and leaves source alone", async () => {
    const { client, requests } = recordingClient([
      { id: "1", source: "WHATSAPP", storefront_payment: "COD" },
      { id: "2", source: "WHATSAPP", storefront_payment: null },
      { id: "3", source: "SHOPIFY", storefront_payment: null },
    ]);
    const { items } = await listOrders(client, ctx, orderListQuery.parse({}));
    expect(items).toMatchObject([
      { source: "WHATSAPP", sourceLabel: "STORE" },
      { source: "WHATSAPP", sourceLabel: "WHATSAPP" },
      { source: "SHOPIFY", sourceLabel: "SHOPIFY" },
    ]);
    expect(requests.some((params) => params.get("select")?.includes(`storefront_payment:${STORE_KEY}`))).toBe(true);
  });

  it("labels a single order from its metadata, including null metadata", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const store = recordingClient([{ id, source: "WHATSAPP", metadata: { storefront: { paymentPreference: "PREPAID" } } }]);
    expect(await getOrder(store.client, ctx, id)).toMatchObject({ source: "WHATSAPP", sourceLabel: "STORE" });
    const plain = recordingClient([{ id, source: "WHATSAPP", metadata: null }]);
    expect(await getOrder(plain.client, ctx, id)).toMatchObject({ source: "WHATSAPP", sourceLabel: "WHATSAPP" });
  });
});
