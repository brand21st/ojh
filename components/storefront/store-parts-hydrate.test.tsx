// @vitest-environment happy-dom
/** The server's page on a route with a loading screen, as React takes it over while the parts of the store are still loading. */
import { act, Suspense, type ReactNode } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { prerender } from "react-dom/static";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeSection, normalizeStoreLayout, type LayoutSection, type StoreMotion } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import type { StorePayload } from "./store-types";

vi.mock("next/dynamic", async () => ({ default: (await import("next/dist/shared/lib/app-dynamic")).default }));
const sentry = vi.hoisted(() => ({ sent: [] as Record<string, unknown>[] }));
/** The real Sentry with nothing leaving the test. `sent` is what would have gone out. */
vi.mock("@sentry/nextjs", async () => {
  const browser = await import("@sentry/browser");
  browser.init({ dsn: "https://key@example.invalid/1", defaultIntegrations: false, beforeSend: (event) => { sentry.sent.push(JSON.parse(JSON.stringify(event))); return null; } });
  return browser;
});
vi.mock("@/lib/hooks/use-api", async (original) => ({ ...(await original<typeof import("@/lib/hooks/use-api")>()), api: vi.fn(async () => ({})) }));

const FILES = { photo: "./premium-photo-sections", product: "./premium-product-sections", story: "./premium-story-sections", profile: "./profile-sections", motion: "./store-arrivals" };
type File = keyof typeof FILES;

const items = marketplaceFixture.products.items.filter((item) => !item.group).map((item) => ({ ...item, imageUrls: [`/${item.id}.jpg`] }));
const strip = makeSection("photo_strip", "strip", { photos: ["/a.jpg", "/b.jpg", "/c.jpg"].map((url) => ({ url, alt: "", href: "" })) });
const spotlight = makeSection("product_spotlight", "spot", { title: "Look at this" });
const store = (sections: LayoutSection[], motion: StoreMotion = "off"): StorePayload => ({
  ...marketplaceFixture, workspace: "demo", products: { ...marketplaceFixture.products, items, featured: items.slice(0, 4) },
  layout: { ...normalizeStoreLayout({})!, motion, sections: [makeSection("hero", "hero", { style: "split", title: "Hi" }), ...sections, makeSection("catalog", "catalog")] },
});

let host: HTMLDivElement;
let root: Root;
/** Every time the loading screen came up or the products went away. */
let lost: string[];
let answer: Partial<Record<File, { come: () => void; fail: () => void }>>;
function stubBrowser() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The visit counter calls fetch itself.
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
}
beforeEach(() => {
  stubBrowser();
  vi.spyOn(console, "error").mockImplementation(() => {});
  window.localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  lost = [];
  answer = {};
  sentry.sent.length = 0;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  for (const file of Object.values(FILES)) vi.doUnmock(file);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function route(payload: StorePayload): Promise<ReactNode> {
  vi.resetModules();
  const { StoreApp } = await import("./store-app");
  return <Suspense fallback={<p id="loading">Loading</p>}><QueryClientProvider client={new QueryClient()}><StoreApp workspace="demo" basePath="/store/demo" initialStore={payload} /></QueryClientProvider></Suspense>;
}

/** Shows the server's page, then lets React take it over while `slow` is still on its way. */
async function open(payload: StorePayload, slow: File[], broken: Partial<Record<File, object>> = {}, beforeBrowser = () => {}) {
  const onServer = await route(payload);
  vi.stubGlobal("window", undefined);
  // One piece, however long it is.
  const { prelude } = await prerender(onServer, { progressiveChunkSize: 1e9 });
  host.innerHTML = await new Response(prelude).text();
  vi.unstubAllGlobals();
  stubBrowser();
  beforeBrowser();
  for (const file of slow) {
    const real = await vi.importActual<object>(FILES[file]);
    let settle!: { come: () => void; fail: () => void };
    const arrival = new Promise<object>((resolve, reject) => { settle = { come: () => resolve({ ...real, ...broken[file] }), fail: () => reject(new Error(`${file} is lost`)) }; });
    arrival.catch(() => {});
    answer[file] = settle;
    vi.doMock(FILES[file], () => arrival);
  }
  const inBrowser = await route(payload);
  const watch = () => {
    if (host.querySelector("#loading")) lost.push("loading screen");
    const products = host.querySelector<HTMLElement>("#all-products article");
    if (!products || products.closest('[style*="display: none"]')) lost.push("no products");
  };
  new MutationObserver(watch).observe(host, { childList: true, subtree: true, attributes: true });
  watch();
  await act(async () => { root = hydrateRoot(host, inBrowser); });
}
const settled = async (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check(); });
const section = (id: string) => host.querySelector(`#section-${id}`);
const add = () => [...host.querySelectorAll<HTMLButtonElement>("#all-products button")].find((one) => one.textContent === "Add to cart" && !one.disabled)!;
/** Fails while React is still waiting for something before it takes the page over. */
async function buys() {
  await settled(() => expect(Object.keys(add()).some((key) => key.startsWith("__reactProps"))).toBe(true));
  await act(async () => add().click());
  expect(host.textContent).toContain("1 item");
}

it("a part that fails does not take the store away while another is still on its way, and that one still appears", async () => {
  await open(store([strip, spotlight]), ["photo", "product"]);
  expect(section("strip")).not.toBeNull();
  await act(async () => answer.photo!.fail());
  await settled(() => expect(section("strip")).toBeNull());
  expect(lost).toEqual([]);
  await buys();
  await act(async () => answer.product!.come());
  await settled(() => expect(section("spot")).not.toBeNull());
  expect(lost).toEqual([]);
});

it("a part that breaks when it is shown does not take the store away while another is still on its way", async () => {
  await open(store([strip, spotlight]), ["photo", "product"], { photo: { PhotoStrip: () => { throw new Error("a bug"); } } });
  await act(async () => answer.photo!.come());
  await settled(() => expect(section("strip")).toBeNull());
  expect(lost).toEqual([]);
  await buys();
  await act(async () => answer.product!.come());
  await settled(() => expect(section("spot")).not.toBeNull());
  expect(lost).toEqual([]);
  expect(sentry.sent.map((event) => event.tags)).toEqual([{ store_part: "photo" }]);
});

it("the store opens without the parts when none of them come, and says so once for each", async () => {
  await open(store([strip, { ...strip, id: "strip2" }, spotlight], "gentle"), ["photo", "product", "motion"]);
  for (const one of Object.values(answer)) await act(async () => one.fail());
  await settled(() => expect([section("strip"), section("strip2"), section("spot")]).toEqual([null, null, null]));
  await buys();
  expect(lost).toEqual([]);
  await settled(() => expect(sentry.sent.map((event) => (event.tags as { store_part: string }).store_part).sort()).toEqual(["motion", "photo", "product"]));
});

it("a report has the error and the part, and nothing about the shopper", async () => {
  const Sentry = await import("@sentry/nextjs");
  Sentry.setUser({ id: "someone" });
  Sentry.setTag("replayId", "recording");
  Sentry.setExtra("cart", "secret");
  Sentry.setContext("order", { phone: "secret" });
  Sentry.addBreadcrumb({ message: "secret" });
  Sentry.addEventProcessor((event) => ({ ...event, request: { url: "https://shop.example/secret" } }));
  await open(store([strip]), ["photo"]);
  await act(async () => answer.photo!.fail());
  await settled(() => expect(sentry.sent).toHaveLength(1));
  const [event] = sentry.sent;
  expect(event).toMatchObject({ tags: { store_part: "photo" }, exception: { values: [{ value: expect.any(String) }] } });
  // Sentry adds the trace itself: two random numbers.
  expect(Object.keys(event.contexts as object)).toEqual(["trace"]);
  for (const key of ["user", "extra", "breadcrumbs", "request"]) expect(event).not.toHaveProperty(key);
  expect(JSON.stringify(event)).not.toMatch(/secret|someone|recording/);
});

it.each(["the cart changes", "a product is opened and closed"])("nothing waits for the motion, and when it comes late it leaves alone what was on the screen already, also after %s", async (next) => {
  const top: Record<string, number> = { "section-near": 1000, "section-spot": 3000 };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, (top[this.closest("section")?.id ?? ""] ?? 0) - window.scrollY, 300, 100);
  });
  const waits = () => [...host.querySelectorAll("[data-wait]")].map((item) => item.closest("section")?.id);
  await open(store([{ ...spotlight, id: "near" }, spotlight], "gentle"), ["motion"], undefined, () => vi.stubGlobal("innerHeight", 800));
  await buys();
  for (const y of [500, 0]) {
    vi.stubGlobal("scrollY", y);
    await act(async () => window.dispatchEvent(new Event("scroll")));
  }
  expect(waits()).toEqual([]);
  await act(async () => answer.motion!.come());
  await settled(() => expect(waits()).toContain("section-spot"));
  expect(waits()).not.toContain("section-near");
  expect(lost).toEqual([]);
  // The first time the store is drawn again with the code there.
  if (next === "the cart changes") await act(async () => add().click());
  else {
    await act(async () => host.querySelector<HTMLElement>("#all-products article a")!.click());
    await settled(() => expect(section("near")).toBeNull());
    await act(async () => [...host.querySelectorAll<HTMLElement>("ol a, ul a")].find((one) => one.textContent === "Shop")!.click());
    await settled(() => expect(section("near")).not.toBeNull());
  }
  expect(waits()).not.toContain("section-near");
});
