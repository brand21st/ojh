import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";

const mocks = vi.hoisted(() => ({ cache: vi.fn(), fill: vi.fn(async () => {}) }));
vi.mock("@/modules/shopify/orders", async (original) => ({
  ...(await original<object>()),
  enrichShopifyLineItemImagesFromCache: mocks.cache,
  enrichShopifyLineItemImagesInOrders: mocks.fill,
}));

import { listOrders } from "@/modules/orders/service";
import { resolveOrder } from "@/modules/sidekick/tools/order-resolver";

const tenant = { organizationId: "org-1" } as TenantContext;
const row = { id: "o1", order_number: "PB-1", order_line_items: [], shipments: [] };
const query: Record<string, unknown> = {
  maybeSingle: async () => ({ data: row, error: null }),
  then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [row], count: 1, error: null }).then(resolve),
};
for (const method of ["select", "eq", "order", "range"]) query[method] = () => query;
const supabase = { from: () => query } as unknown as SupabaseClient;

beforeEach(() => vi.clearAllMocks());

it("saves missing product images on normal reads", async () => {
  await listOrders(supabase, tenant, { page: 1, pageSize: 10 });
  await resolveOrder({ supabase, tenant }, "PB-1");
  expect(mocks.fill).toHaveBeenCalledTimes(2);
});

it("saves nothing on view-only reads", async () => {
  await listOrders(supabase, tenant, { page: 1, pageSize: 10 }, { fillImages: false });
  expect(await resolveOrder({ supabase, tenant, fillImages: false }, "PB-1")).toHaveProperty("order");
  expect(mocks.fill).not.toHaveBeenCalled();
  expect(mocks.cache).not.toHaveBeenCalled();
});
