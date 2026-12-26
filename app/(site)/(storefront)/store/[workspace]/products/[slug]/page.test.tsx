import { expect, it, vi } from "vitest";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { getPublicProductBySlug, loadPublicStorefront } from "@/modules/storefront/public";
import StoreProductPage, { generateMetadata } from "./page";

// Outside a server render React's cache() keeps nothing, so this stands in for it, comparing arguments the same way.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  cache: <A extends unknown[], R>(load: (...args: A) => R) => {
    const calls: Array<{ args: A; result: R }> = [];
    return (...args: A) => {
      const hit = calls.find((call) => call.args.every((arg, i) => Object.is(arg, args[i])));
      if (hit) return hit.result;
      const result = load(...args);
      calls.push({ args, result });
      return result;
    };
  },
}));
vi.mock("@/modules/storefront/public", () => ({
  publicStoreClient: () => ({}),
  organizationFromLink: async () => "org",
  assertStorePublished: async () => undefined,
  loadPublicProductCards: async () => [],
  loadPublicStorefront: vi.fn(async () => structuredClone(marketplaceFixture)),
  getPublicProductBySlug: vi.fn(async () => ({ ...marketplaceFixture.products.items[0], upsellIds: [], crossSellIds: [] })),
}));
vi.mock("@/modules/storefront/host-server", () => ({
  storeRequestBasePath: async () => "/store/kala",
  storeCanonicalUrl: (workspace: string, path = "") => `https://shop.example/store/${workspace}${path}`,
}));
vi.mock("@/components/storefront/store-app", () => ({ StoreApp: () => null }));

it("loads the store and product once for the metadata and the page, however the address is typed", async () => {
  const params = { params: Promise.resolve({ workspace: "Kala", slug: "Brass-Lamp" }) };
  expect(await generateMetadata(params)).toMatchObject({
    title: expect.stringContaining(marketplaceFixture.products.items[0].name),
    alternates: { canonical: expect.stringMatching(/\/products\/brass-lamp$/) },
  });
  const page = await StoreProductPage(params);
  expect(JSON.stringify(page)).toContain("/products/brass-lamp");
  expect(JSON.stringify(page)).not.toContain("Brass-Lamp");
  expect(loadPublicStorefront).toHaveBeenCalledTimes(1);
  expect(getPublicProductBySlug).toHaveBeenCalledExactlyOnceWith({}, "org", "brass-lamp");
});
