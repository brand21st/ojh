import { isValidElement, type ReactElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { StoreApp } from "@/components/storefront/store-app";
import type { StorePayload } from "@/components/storefront/store-types";
import { makeSection, normalizeStoreLayout } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { loadPublicStorefront } from "@/modules/storefront/public";
import StoreCategoryPage from "./category/[slug]/page";
import PublicStorePage from "./page";

vi.mock("@/modules/storefront/public", () => ({
  publicStoreClient: () => ({}),
  organizationFromLink: async () => "org",
  assertStorePublished: async () => undefined,
  loadPublicStorefront: vi.fn(),
  listPublicProducts: async () => marketplaceFixture.products,
}));
vi.mock("@/modules/storefront/host-server", () => ({ storeRequestBasePath: async () => "/store/kala", storeCanonicalUrl: () => "https://shop.example" }));
vi.mock("@/components/storefront/store-app", () => ({ StoreApp: () => null }));

const storeWith = (style: "profile" | "split"): StorePayload => ({
  ...marketplaceFixture,
  whatsappPhone: "9876543210",
  layout: { ...normalizeStoreLayout({})!, sections: [makeSection("hero", "hero", { style }), makeSection("profile_tabs", "tabs"), makeSection("catalog", "catalog")] },
});
type Search = Record<string, string | string[] | undefined>;
/** What a page gives the store. */
async function given(page: "home" | "category", search: Search) {
  const searchParams = Promise.resolve(search);
  const element = page === "home"
    ? await PublicStorePage({ params: Promise.resolve({ workspace: "demo" }), searchParams })
    : await StoreCategoryPage({ params: Promise.resolve({ workspace: "demo", slug: "kitchen" }), searchParams });
  const children = [(element.props as { children: ReactNode }).children].flat() as ReactNode[];
  return children.find((child): child is ReactElement<Record<string, unknown>> => isValidElement(child) && child.type === StoreApp)!.props;
}

it.each([
  ["home", { tab: "contact" }, "contact"], ["home", { q: "lamp" }, "shop"], ["home", { category: "home" }, "shop"], ["home", {}, "home"], ["home", { tab: "<script>" }, "home"],
  ["category", {}, "shop"], ["category", { tab: "home" }, "home"], ["category", { tab: "contact" }, "contact"],
] as const)("the %s page of a profile opened with %j starts on %s", async (page, search, tab) => {
  vi.mocked(loadPublicStorefront).mockResolvedValue(storeWith("profile") as never);
  expect((await given(page, search)).initialTab).toBe(tab);
});

it.each(["home", "category"] as const)("the %s page of any other store gets nothing new", async (page) => {
  vi.mocked(loadPublicStorefront).mockResolvedValue(storeWith("split") as never);
  expect(await given(page, { tab: "contact" })).not.toHaveProperty("initialTab");
});

it("a store that could not be loaded gets nothing new either", async () => {
  vi.mocked(loadPublicStorefront).mockRejectedValue(new Error("down"));
  expect(await given("home", { tab: "contact" })).not.toHaveProperty("initialTab");
});
