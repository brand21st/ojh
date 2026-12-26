import { expect, it, vi } from "vitest";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { listPublicProducts, loadPublicStorefront } from "@/modules/storefront/public";
import StoreCategoryPage, { generateMetadata } from "./page";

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
  loadPublicStorefront: vi.fn(async () => structuredClone(marketplaceFixture)),
  listPublicProducts: vi.fn(async () => marketplaceFixture.products),
}));
vi.mock("@/modules/storefront/host-server", () => ({
  storeRequestBasePath: async () => "/store/kala",
  storeCanonicalUrl: (workspace: string, path = "") => `https://shop.example/store/${workspace}${path}`,
}));
vi.mock("@/components/storefront/store-app", () => ({ StoreApp: () => null }));

it("loads the store and products once for the metadata and the page, and names one address however it is typed", async () => {
  const params = { params: Promise.resolve({ workspace: "Demo", slug: "Kitchen" }), searchParams: Promise.resolve({}) };
  expect(await generateMetadata(params)).toMatchObject({ title: "Kitchen · Samanga", alternates: { canonical: expect.stringMatching(/\/category\/kitchen$/) } });
  const page = JSON.stringify(await StoreCategoryPage(params));
  expect(page).toContain("/category/kitchen");
  expect(page).not.toContain("/category/Kitchen");
  expect(loadPublicStorefront).toHaveBeenCalledTimes(1);
  expect(listPublicProducts).toHaveBeenCalledExactlyOnceWith({}, "org", expect.objectContaining({ categoryId: "kitchen" }));
});
