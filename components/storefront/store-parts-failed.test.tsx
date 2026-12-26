// @vitest-environment happy-dom
/** A store whose shopper gets the page but not the parts that load on their own, as when the connection drops. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyLayoutPreset, STORE_LAYOUTS } from "@/modules/storefront/layout/layouts";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { StoreApp } from "./store-app";
import { partsOf } from "./store-parts";

const lost = vi.hoisted(() => () => { throw new Error("not loaded"); });
vi.mock("./premium-photo-sections", lost);
vi.mock("./premium-product-sections", lost);
vi.mock("./premium-story-sections", lost);
vi.mock("./profile-sections", lost);
vi.mock("./store-arrivals", lost);
vi.mock("next/dynamic", async () => ({ default: (await import("next/dist/shared/lib/app-dynamic")).default }));
vi.mock("@/lib/hooks/use-api", async (original) => ({ ...(await original<typeof import("@/lib/hooks/use-api")>()), api: vi.fn(async () => ({})) }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The visit counter calls fetch itself.
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  vi.spyOn(console, "error").mockImplementation(() => {});
  window.localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const items = marketplaceFixture.products.items.filter((item) => !item.group).map((item) => ({ ...item, imageUrls: [`/${item.id}.jpg`] }));
const button = (text: string) => [...host.querySelectorAll("button")].find((one) => one.textContent === text && !one.disabled && !one.closest("[hidden]"));

it.each(["cinema", "runway", "maison", "spotlight", "living", "utsav", "profile"])("%s still has its name, products and cart", async (id) => {
  const store = { ...marketplaceFixture, products: { ...marketplaceFixture.products, items, featured: items.slice(0, 4) }, layout: applyLayoutPreset(null, STORE_LAYOUTS.find((layout) => layout.id === id)!, { look: true }) };
  expect(partsOf(store).size > 0 || store.layout?.motion !== "off").toBe(true);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><StoreApp workspace="demo" basePath="/store/demo" initialStore={store} /></QueryClientProvider>));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelectorAll("h1")).toHaveLength(1);
  });
  if (id === "profile") await act(async () => button("Shop")!.click());
  expect(host.querySelectorAll("#all-products article").length).toBeGreaterThan(0);
  await act(async () => button("Add to cart")!.click());
  expect(host.textContent).toContain("1 item");
});
