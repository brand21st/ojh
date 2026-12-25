/**
 * What every layout except Profile sends to the browser, as a fingerprint taken before Profile got its stories, tabs
 * and photo grid. A different one means a change meant for Profile reaches stores that use another layout.
 */
import { createHash } from "node:crypto";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyLayoutPreset, STORE_LAYOUTS } from "@/modules/storefront/layout/layouts";
import { makeSection, normalizeStoreLayout, type StoreLayout } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import premium from "./premium.module.css";
import { StoreApp } from "./store-app";
import type { StorePayload } from "./store-types";

// The one that Next puts in the store. The one tests get otherwise leaves out what is not loaded yet.
vi.mock("next/dynamic", async () => ({ default: (await import("next/dist/shared/lib/app-dynamic")).default }));

const NOW = new Date("2026-12-24T06:00:00.000Z");
let ids = 0;
beforeEach(() => {
  ids = 0;
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  // A section that a layout adds gets a random id.
  vi.spyOn(Math, "random").mockImplementation(() => ++ids / 1e6);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const items = marketplaceFixture.products.items.map((item) => ({ ...item, imageUrls: [`/${item.id}.jpg`] }));
const store = (layout: StoreLayout): StorePayload => ({ ...marketplaceFixture, layout, products: { ...marketplaceFixture.products, items, featured: items.slice(0, 5), bestSellers: items.slice(2, 8) } });

async function fingerprint(layout: StoreLayout) {
  const page = (categoryId: string): ReactNode => (
    <QueryClientProvider client={new QueryClient()}>
      <StoreApp workspace="demo" basePath="/store/demo" initialStore={store(layout)} initialCategoryId={categoryId} />
    </QueryClientProvider>
  );
  // Waits for the parts that a store loads only when it uses them.
  await prerender(page("all"));
  const html = ["all", marketplaceFixture.categories[0].id].map((categoryId) => renderToStaticMarkup(page(categoryId))).join("\n")
    // Only the builder's preview reads this mark.
    .replaceAll(' data-opens-here=""', "")
    // A store with motion had this class beside the mark. Its styles now go by the mark alone.
    .replaceAll('" data-motion=', ` ${premium.motion}" data-motion=`);
  expect(html).toContain("all-products");
  return createHash("sha256").update(html).digest("hex").slice(0, 16);
}

it("every other layout is unchanged", async () => {
  const others = STORE_LAYOUTS.filter((layout) => layout.id !== "profile");
  expect(others).toHaveLength(16);
  const seen: Record<string, string> = {};
  for (const layout of others) seen[layout.id] = await fingerprint(applyLayoutPreset(null, layout, { look: true }));
  expect(seen).toMatchInlineSnapshot(`
    {
      "brand-story": "1059e7c07e57d583",
      "catalog-first": "cac6fe443d8a7449",
      "category-explorer": "9a4aff0dca1a0f22",
      "cinema": "ba96ad16f713eb1b",
      "gallery": "96d9dd9606ce8de7",
      "hero-product": "765603548865e7c8",
      "living": "9f987bf2ba0e0dd5",
      "lookbook": "e056e4fa27f0075d",
      "maison": "f5e0dcc81303faa7",
      "minimal": "4d72d0bd5ce85a6c",
      "offer-led": "9a5fd791be225c34",
      "quick-reorder": "c382259de3f0c5b1",
      "runway": "79bb64fa7a21789e",
      "spotlight": "ecc807149cb9667c",
      "utsav": "0ee69eaa4aa97020",
      "video-first": "53d3cccbf28db1dd",
    }
  `);
}, 20_000);

it("the tab row without a profile header is unchanged", async () => {
  const sections = [makeSection("hero", "hero", { style: "split" }), makeSection("category_grid", "round", { style: "round" }), makeSection("profile_tabs", "tabs"), makeSection("featured_products", "featured", { display: "grid" }), makeSection("best_sellers", "best", { display: "grid" }), makeSection("catalog", "catalog")];
  expect(await fingerprint({ ...normalizeStoreLayout({})!, sections })).toMatchInlineSnapshot(`"9f84a53d1aeb3fc9"`);
});
