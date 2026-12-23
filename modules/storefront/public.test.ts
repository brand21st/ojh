import { expect, it, vi } from "vitest";
import { loadPublicStorefront } from "@/modules/storefront/public";

const delivery = { version: 1, charge: 60, freeAbove: 999, codFee: 40 };

vi.mock("@/modules/customer-order-links/public", () => ({
  findPublicCollectionLink: async () => ({ organization_id: "org-1", status: "ACTIVE" }),
}));
vi.mock("@/modules/storefront/service", () => ({
  getStorefrontSettings: async () => ({ published: false, storeName: "Demo", slides: [], featuredProductIds: [], workspace: "demo", delivery }),
}));

it("tells the storefront what the store charges for delivery", async () => {
  const query: Record<string, unknown> = { then: (ok: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok) };
  for (const method of ["select", "eq", "in", "order", "limit"]) query[method] = () => query;
  const store = await loadPublicStorefront({ from: () => query } as never, { kind: "path", workspace: "demo" });
  expect(store.delivery).toEqual(delivery);
});
