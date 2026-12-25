// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeSection, normalizeStoreLayout, type LayoutSection } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { ProductRow, ProductTile } from "./marketplace-tile";
import { StoreApp } from "./store-app";
import type { StorePayload } from "./store-types";
import { loadParts } from "@/components/storefront/store-parts";

beforeAll(() => loadParts());

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const products = marketplaceFixture.products.items.filter((item) => !item.group).map((item) => ({ ...item, imageUrls: [`/${item.id}.jpg`] }));
const show = (sections: LayoutSection[], over: Partial<StorePayload> = {}) => {
  const store = { ...marketplaceFixture, layout: { ...normalizeStoreLayout({})!, sections }, ...over };
  return act(async () => root.render(<QueryClientProvider client={new QueryClient()}><StoreApp preview={store} workspace="demo" /></QueryClientProvider>));
};
const list = (over: Partial<StorePayload["products"]>) => ({ products: { ...marketplaceFixture.products, items: products, featured: [], bestSellers: [], related: [], ...over } });
const lazy = (element: Element) => [...element.querySelectorAll("img")].map((img) => img.getAttribute("loading") === "lazy");

const categories = [
  { id: "own", name: "Lamps", slug: "lamps", imageUrl: "/own.jpg", photoUrl: "/unused.jpg" },
  { id: "product", name: "Sweets", slug: "sweets", photoUrl: "/sweet.jpg" },
  { id: "none", name: "Kitchen accessories", slug: "kitchen-accessories" },
];

it.each(["tiles", "round", "photo", "mosaic", "rows"] as const)("%s: a category shows its image, else a product's photo, else its name on the brand colour", async (style) => {
  await show([makeSection("category_grid", "cats", { style })], {
    categories,
    sectionProducts: Object.fromEntries(categories.map((category) => [`cats:${category.id}`, products.slice(0, 1)])),
  });
  const grid = host.querySelector("[data-category-grid]")!;
  const tiles = categories.map(({ name }) => [...grid.querySelectorAll("button")].find((button) => button.textContent!.includes(name))!);
  const photos = tiles.map((tile) => tile.querySelector("img")?.getAttribute("src") ?? null);
  expect(photos).toEqual([expect.stringContaining("own.jpg"), expect.stringContaining("sweet.jpg"), null]);
  expect(tiles.map((tile) => Boolean(tile.matches("[data-text-tile]") || tile.querySelector("[data-text-tile]")))).toEqual([false, false, true]);
  // Everything that can be read in the tile: the name once, and never its first letter alone.
  const words = [...tiles[2].querySelectorAll("*")].filter((node) => !node.children.length && node.textContent).map((node) => node.textContent);
  expect(words.filter((text) => text === "Kitchen accessories")).toHaveLength(1);
  expect(words).not.toContain("K");
});

const row = (count: number) => {
  const card = vi.fn((product: (typeof products)[number], options?: { wide?: boolean }) => <ProductTile key={product.id} product={product} quantity={0} onOpen={() => {}} onAdd={() => {}} onDecrease={() => {}} {...options} />);
  return act(async () => root.render(<ProductRow label="Picks" items={products.slice(0, count)} card={card} />));
};

it("one product is a single wide card, with nothing to scroll", async () => {
  await row(1);
  expect(host.querySelectorAll("article")).toHaveLength(1);
  expect(host.querySelector("article")!.hasAttribute("data-wide")).toBe(true);
  expect(host.querySelector("[role=region]")).toBeNull();
});

it.each([2, 3])("%i products share the row, without arrows", async (count) => {
  await row(count);
  expect(host.querySelector(`[data-count="${count}"]`)!.querySelectorAll("article:not([data-wide])")).toHaveLength(count);
  expect(host.querySelector("[role=region]")).toBeNull();
  expect(host.querySelector('[aria-label^="Scroll"]')).toBeNull();
});

it("four products are the swipe row", async () => {
  await row(4);
  expect(host.querySelector('[role=region][aria-label="Picks"]')!.querySelectorAll("article:not([data-wide])")).toHaveLength(4);
  expect(host.querySelector("[data-count]")).toBeNull();
});

it("featured, collection, best seller and upsell rows all fill their width, and so does a grid with one or two products", async () => {
  await show(
    [
      makeSection("featured_products", "featured"),
      makeSection("collection", "collection", { title: "Gifts" }),
      makeSection("best_sellers", "best", { display: "grid" }),
      makeSection("upsell", "upsell"),
    ],
    { ...list({ featured: products.slice(0, 1), bestSellers: products.slice(1, 3), related: products.slice(3, 6) }), sectionProducts: { collection: products.slice(0, 2) } }
  );
  expect([...host.querySelectorAll("section [data-count]")].map((element) => element.getAttribute("data-count"))).toEqual(["1", "2", "2", "3"]);
});

it("loads the photos of the first section that has some at once, and the rest when they are near", async () => {
  await show([makeSection("hero", "hero", { style: "profile" }), makeSection("best_sellers", "best"), makeSection("catalog", "catalog")], list({ bestSellers: products.slice(0, 6) }));
  expect(lazy(host.querySelector("#best-sellers")!)).toEqual([false, false, false, false, true, true]);
  expect(lazy(host.querySelector("#all-products")!)).not.toContain(false);

  await show([makeSection("hero", "hero", { style: "intro" }), makeSection("best_sellers", "best")], list({ bestSellers: products.slice(0, 6) }));
  expect(lazy(host.querySelector("[aria-labelledby=store-title]")!)).toEqual([false, false, false]);
  expect(lazy(host.querySelector("#best-sellers")!)).not.toContain(false);
});

it("never shows the sample review, and no section when there is nothing else", async () => {
  const sample = { name: "Customer", quote: "Lovely quality and quick delivery!", rating: 5, location: "" };
  await show([makeSection("testimonials", "reviews", { items: [sample, { name: "Asha", quote: "Good lamps", rating: 4, location: "" }] })]);
  expect(host.textContent).toContain("Good lamps");
  expect(host.textContent).not.toContain(sample.quote);
  await show([makeSection("testimonials", "reviews", { items: [sample] })]);
  expect(host.querySelector("#section-reviews")).toBeNull();
});
