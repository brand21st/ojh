// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreApp } from "@/components/storefront/store-app";
import { StorePolicyScreen } from "@/components/storefront/store-policy-screen";
import { saveStoredCoupon, setSkipAutoCoupon } from "@/components/storefront/coupon-storage";
import type { CartLine, StoreProduct, StoreProductDetail } from "@/components/storefront/store-types";
import marketStyles from "@/components/storefront/marketplace.module.css";
import { ApiError } from "@/lib/hooks/use-api";
import { storeGroup, summaryCard, withGroup } from "@/modules/storefront/variants";
import { makeSection, storeLayoutSchema } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { readCart, writeCart } from "@/modules/storefront/cart-storage";
import { loadParts } from "@/components/storefront/store-parts";

beforeAll(() => loadParts());

const KEY = "postbus-store-cart:demo";
const MARKER = "postbus-store-pending-order:demo";
const NOTICE = "Your last order may have gone through. Check your WhatsApp or contact the store before ordering again.";
const [first, second] = marketplaceFixture.products.items;
let answers: Record<string, StoreProduct | Error>;
let hold: Promise<void> | null;
let refreshed: string[];
let submitted: Array<Record<string, unknown>>;
let submitAnswer: () => Promise<unknown>;

vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<typeof import("@/lib/hooks/use-api")>()),
  api: vi.fn(async (path: string, init?: { body?: string }) => {
    if (path.endsWith("/checkout")) return { status: "ready", addresses: [{ id: "address-1", customerName: "Rahul", line1: "12 ABC House", line2: null, city: "Kochi", state: "Kerala", pincode: "682001" }] };
    if (path.endsWith("/quote")) return { subtotal: 450, discount: 0, total: 550, amountDueNow: 0, amountOnDelivery: 550, expectedAdvance: 0, quoteVersion: "v1", coupon: null, couponError: null, delivery: { charge: 60, codFee: 40, total: 100, amountToFree: 549 }, items: [], bundles: [] };
    if (path.includes("/submit?")) {
      submitted.push(JSON.parse(init!.body!));
      return submitAnswer();
    }
    if (!path.startsWith("/api/v1/public/store/product?")) return {};
    const id = new URLSearchParams(path.split("?")[1]).get("id")!;
    refreshed.push(id);
    const answer = answers[id];
    await hold;
    if (answer instanceof Error) throw answer;
    return answer;
  }),
}));

const saved = () => readCart(localStorage, sessionStorage, KEY, Date.now()).map((line) => [line.product.id, line.quantity, line.product.price]);
const wait = (ms = 20) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

describe("StoreApp cart", () => {
  let host: HTMLDivElement;
  let root: Root;

  async function open(store = marketplaceFixture, product?: StoreProduct) {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <StoreApp workspace="demo" basePath="/store/demo" initialStore={{ ...store, workspace: "demo" }} initialProduct={product as StoreProductDetail} />
        </QueryClientProvider>
      );
    });
    await wait();
  }
  async function otherTab(lines: CartLine[]) {
    // Saved a minute ago, so writing it back would change the stored time.
    writeCart(localStorage, KEY, lines, Date.now() - 60_000);
    const written = localStorage.getItem(KEY);
    await act(async () => window.dispatchEvent(new StorageEvent("storage", { key: KEY })));
    await wait();
    return written;
  }
  const press = async (name: RegExp) => {
    // Not vi.waitFor: when it gives up inside `act`, every test after this one fails too.
    const until = Date.now() + 3000;
    for (;;) {
      await wait();
      const button = [...document.querySelectorAll<HTMLElement>("button:not(:disabled), a")].find((item) => name.test(item.getAttribute("aria-label") ?? item.textContent ?? ""));
      if (button) return act(async () => button.click());
      if (Date.now() > until) throw new Error(`No button ${name}`);
    }
  };
  async function order() {
    const before = submitted.length;
    await press(/^Open cart/);
    await press(/^Proceed to checkout/);
    await press(/^Place order/);
    await vi.waitFor(() => expect(submitted).toHaveLength(before + 1));
    await wait();
  }
  async function reopen() {
    await act(async () => root.unmount());
    host.remove();
    await open();
  }
  const noticeShown = () => document.body.textContent!.includes(NOTICE);
  const cartCount = () => host.querySelector("[aria-label^='Open cart']")?.getAttribute("aria-label");

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/store/demo");
    answers = { [first.id]: first, [second.id]: second };
    hold = null;
    refreshed = [];
    submitted = [];
    submitAnswer = async () => ({ status: "SUBMITTED", orderId: "order-1", orderNumber: "WA-PB-1", total: 550, items: [] });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("opens the cart light on a dark store", async () => {
    await open({ ...marketplaceFixture, layout: storeLayoutSchema.parse({ tokens: { background: "#14110f", ink: "#f3e9dc", accent: "#d9b36c" }, sections: [makeSection("catalog", "catalog")] }) });
    await press(/^Add to cart$/);
    await press(/^Open cart/);
    const dialog = await vi.waitFor(() => {
      const found = document.querySelector("[role=dialog]");
      if (!found) throw new Error("No cart");
      return found;
    });
    expect(marketStyles.light).toBeTruthy();
    expect(dialog.closest(`.${marketStyles.light}`)?.parentElement?.dataset.surface).toBe("dark");
  });

  it("sells when the browser blocks storage", async () => {
    await open();
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
    try {
      await press(/^Add to cart$/);
      expect(cartCount()).toBe("Open cart, 1 items");
      const events = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/events")).map(([, init]) => JSON.parse(String(init!.body)));
      await press(/^Open cart/);
      expect(events().map((event) => event.eventType)).toEqual(["ADD_TO_CART", "CART_OPENED"]);
      expect(new Set(events().map((event) => event.sessionId)).size).toBe(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("restores the cart and refreshes price and stock once", async () => {
    writeCart(localStorage, KEY, [{ product: first, quantity: 5 }], Date.now());
    answers[first.id] = { ...first, price: 450, onHand: 2 };
    await open();
    expect(refreshed).toEqual([first.id]);
    expect(cartCount()).toBe("Open cart, 2 items");
    expect(saved()).toEqual([[first.id, 2, 450]]);
  });

  it("drops only products the store says are gone", async () => {
    writeCart(localStorage, KEY, [{ product: first, quantity: 1 }, { product: second, quantity: 1 }], Date.now());
    answers[first.id] = new ApiError("Product not found.", 404, [{ code: "RESOURCE_NOT_FOUND", details: { productId: first.id } }]);
    answers[second.id] = new ApiError("Store temporarily unavailable.", 404, [{ code: "RESOURCE_NOT_FOUND", details: null }]);
    await open();
    expect(saved()).toEqual([[second.id, 1, second.price]]);
  });

  describe("on a website page", () => {
    const PAGE = "/store/demo/pages/sale";
    const lamp = { ...second, slug: "lamp" };
    const store = {
      ...marketplaceFixture,
      page: { kind: "custom" as const, slug: "sale", content: { title: "Diwali sale", sections: [makeSection("collection", "lamps", { title: "Lamps" })], seoTitle: "", seoDescription: "", showInFooter: false, noindex: false } },
      sectionProducts: { lamps: [lamp] },
    };
    beforeEach(() => window.history.replaceState(null, "", PAGE));

    it("adding to cart from a page's collection updates the cart count", async () => {
      await open(store);
      expect(cartCount()).toBe("Open cart, 0 items");
      await press(/^Add to cart$/);
      expect(cartCount()).toBe("Open cart, 1 items");
      expect(saved()).toEqual([[second.id, 1, second.price]]);
    });

    it("the cart and checkout open on a page, and the order is sent", async () => {
      localStorage.setItem("postbus-buyer-phone:demo", "9876543210");
      await open(store);
      await press(/^Add to cart$/);
      await press(/^Open cart/);
      await press(/^Proceed to checkout/);
      expect(window.location.pathname).toBe(PAGE);
      await press(/^Place order/);
      await vi.waitFor(() => expect(submitted).toHaveLength(1));
      await wait();
      expect(submitted[0].items).toEqual([expect.objectContaining({ productId: second.id, quantity: 1 })]);
      expect(saved()).toEqual([]);
    });

    it("the order is sent when the browser blocks this tab's storage", async () => {
      localStorage.setItem("postbus-buyer-phone:demo", "9876543210");
      await open(store);
      const blocked = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
      try {
        await press(/^Add to cart$/);
        await press(/^Open cart/);
        await press(/^Proceed to checkout/);
        await press(/^Place order/);
        await vi.waitFor(() => expect(submitted).toHaveLength(1));
        await wait();
        expect(submitted[0].clientRequestId).toMatch(/^[\w-]{36}$/);
        expect(document.body.textContent).toContain("WA-PB-1");
      } finally {
        blocked.mockRestore();
      }
    });

    it("opens a product, and Back returns to the page", async () => {
      await open(store);
      await press(new RegExp(`^View ${second.name}`));
      expect(document.querySelector("h1")?.textContent).toBe(second.name);
      expect(window.location.pathname).toBe("/store/demo/products/lamp");
      await act(async () => window.history.back());
      await wait();
      expect(document.querySelector("h1")?.textContent).toBe("Diwali sale");
      expect(window.location.pathname).toBe(PAGE);
    });
  });

  describe("with a grouped product", () => {
    const sizes = [{ ...first, slug: "p1" }, { ...first, id: "p1-large", slug: "p1-large", name: "Large stole", price: 950 }];
    const group = storeGroup({ id: "stole", name: "Stole", options: [{ name: "Size", values: ["S", "L"] }] }, sizes.map((item, i) => ({ product: item, values: { Size: "SL"[i] } })));
    const [small, large] = sizes.map((item) => withGroup(item, group));
    const card = summaryCard(small);
    const only = (items: StoreProduct[], more: Partial<typeof marketplaceFixture> = {}) =>
      ({ ...marketplaceFixture, ...more, products: { ...marketplaceFixture.products, items, related: [], featured: [], bestSellers: [] } });
    async function eventsFrom(run: () => Promise<void>) {
      const events: Array<[string, unknown]> = [];
      const listen = (event: Event) => {
        const { name, items } = (event as CustomEvent).detail.event;
        events.push([name, items]);
      };
      window.addEventListener("postbus:commerce", listen);
      await run();
      window.removeEventListener("postbus:commerce", listen);
      return events;
    }

    const buttons = (name: RegExp) => [...document.querySelectorAll<HTMLButtonElement>("button")].filter((item) => name.test(item.getAttribute("aria-label") ?? item.textContent ?? ""));
    const choose = async (value: string) => act(async () => [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((input) => input.value === value)!.click());
    const title = () => document.querySelector("h1")?.textContent;
    const fetched = (id: string) => refreshed.filter((item) => item === id).length;

    beforeEach(() => {
      answers[small.id] = small;
      answers[large.id] = large;
    });

    it("opens a grouped card to choose, then adds exactly that variant", async () => {
      writeCart(localStorage, KEY, [{ product: sizes[1], quantity: 1 }], Date.now());
      answers[large.id] = { ...large, price: 975 };
      await open(only([card, second]));
      expect(document.body.textContent).toContain("From ₹899");
      expect(buttons(/^Choose options for Stole/)).toHaveLength(1);
      await press(/^Choose options for Stole/);
      await wait();
      expect(title()).toBe("Stole");
      expect(saved()).toEqual([[large.id, 1, 975]]);
      await press(/^Add to cart · S$/);
      await wait();
      expect(saved()).toEqual([[large.id, 1, 975], [small.id, 1, small.price]]);
      expect(localStorage.getItem(KEY)).not.toContain('"group"');
      await choose("L");
      expect(buttons(/^Increase Large stole/).length).toBeGreaterThan(0);
    });

    it("adds the size to the name of a cart line saved before", async () => {
      writeCart(localStorage, KEY, [{ product: { ...sizes[0], name: "Stole" }, quantity: 1 }], Date.now());
      await open(only([card]));
      await press(/^Open cart/);
      await vi.waitFor(async () => { await wait(); expect(document.querySelector("[role=dialog] h3")?.textContent).toBe("Stole - S"); });
      expect(readCart(localStorage, sessionStorage, KEY, Date.now())[0].product.name).toBe("Stole - S");
    });

    it("shows the card at once and waits for the options before selling it", async () => {
      let release = () => {};
      hold = new Promise((resolve) => (release = resolve));
      await open(only([card]));
      await press(/^View Stole/);
      expect(title()).toBe("Stole");
      expect(document.body.textContent).toContain("₹899");
      expect(document.body.textContent).toContain("Loading options");
      expect(document.querySelectorAll("input[type=radio]")).toHaveLength(0);
      expect(buttons(/^(Add to cart|Buy now)/).filter((item) => !item.disabled)).toEqual([]);
      release();
      await wait();
      expect(document.querySelectorAll("input[type=radio]")).toHaveLength(2);
      expect(buttons(/^(Add to cart|Buy now)/).filter((item) => item.disabled)).toEqual([]);
      expect(fetched(small.id)).toBe(1);
    });

    it("offers to try again when the options do not load", async () => {
      answers[small.id] = new TypeError("Failed to fetch");
      await open(only([card]));
      await press(/^View Stole/);
      await wait();
      expect(document.querySelector("[role=alert]")?.textContent).toContain("Couldn't load the options.");
      expect(buttons(/^(Add to cart|Buy now)/).filter((item) => !item.disabled)).toEqual([]);
      answers[small.id] = small;
      await press(/^Try again$/);
      await wait();
      expect(document.querySelector("[role=alert]")).toBeNull();
      expect(document.querySelectorAll("input[type=radio]")).toHaveLength(2);
    });

    it("ignores an answer for a product that is no longer open", async () => {
      let release = () => {};
      hold = new Promise((resolve) => (release = resolve));
      await open(only([card, second]));
      await press(/^View Stole/);
      await press(/^Shop$/);
      await press(/^View Brass diya/);
      release();
      await wait();
      expect(title()).toBe(second.name);
      expect(document.querySelectorAll("input[type=radio]")).toHaveLength(0);
    });

    it("keeps the link on the chosen variant, and Back returns to the list after several changes", async () => {
      const entries = vi.spyOn(window.history, "pushState");
      await open(only([card]));
      await press(/^View Stole/);
      await wait();
      expect(window.location.pathname).toBe("/store/demo/products/p1");
      for (const value of ["L", "S", "L"]) await choose(value);
      expect(window.location.pathname).toBe("/store/demo/products/p1-large");
      expect(document.title).toContain("Large stole");
      expect(entries).toHaveBeenCalledTimes(1);
      entries.mockRestore();
      await act(async () => window.history.back());
      await wait();
      expect(window.location.pathname).toBe("/store/demo");
      expect(title()).not.toBe("Stole");
      expect(buttons(/^Choose options for Stole/)).toHaveLength(1);
    });

    it("starts on the variant in the link and needs no request", async () => {
      window.history.replaceState(null, "", "/store/demo/products/p1-large");
      await open(only([card]), large);
      expect(document.querySelector<HTMLInputElement>("input[value=L]")?.checked).toBe(true);
      expect(document.body.textContent).toContain("₹950");
      expect(refreshed).toEqual([]);
      await press(/^Buy now/);
      await vi.waitFor(async () => { await wait(); expect(document.querySelector("[role=dialog]")?.getAttribute("aria-label")).toBe("Your cart"); });
      expect(saved()).toEqual([[large.id, 1, 950]]);
    });

    it("says when the chosen variant is sold out and sells nothing", async () => {
      const soldOut = storeGroup(group!, [{ product: sizes[0], values: { Size: "S" } }, { product: { ...sizes[1], inStock: false, onHand: 0 }, values: { Size: "L" } }]);
      await open(only([card]), withGroup(sizes[0], soldOut));
      await choose("L");
      expect(document.body.textContent).toContain("Out of stock right now");
      expect(buttons(/^Sold out · L$/).every((item) => item.disabled)).toBe(true);
      expect(buttons(/^Sold out · L$/).length).toBeGreaterThan(0);
      expect(buttons(/^Buy now/).every((item) => item.disabled)).toBe(true);
      await choose("S");
      expect(buttons(/^Add to cart · S$/).every((item) => !item.disabled)).toBe(true);
    });

    it("opens a pinned size that is sold out while another is in stock", async () => {
      const gone = { ...sizes[0], inStock: false, onHand: 0 };
      const mixed = storeGroup(group!, [{ product: gone, values: { Size: "S" } }, { product: sizes[1], values: { Size: "L" } }]);
      const pinned = summaryCard(withGroup(gone, mixed));
      answers[small.id] = withGroup(gone, mixed);
      const layout = storeLayoutSchema.parse({ sections: [makeSection("video_shopping", "videos", { layout: "reels", videos: [{ url: "https://youtube.com/shorts/dQw4w9WgXcQ", caption: "", productIds: [] }] }), makeSection("catalog", "all", {})] });
      Object.assign(layout.sections[0].settings, { videos: [{ url: "https://youtube.com/shorts/dQw4w9WgXcQ", caption: "", productIds: [pinned.id] }] });
      for (const more of [{ layout }, { marketplace: false }]) {
        await open(only([pinned], more));
        const all = buttons(/^Choose options for Stole/);
        expect(all.length).toBe("layout" in more ? 2 : 1);
        expect(all.filter((item) => item.disabled)).toEqual([]);
        expect(host.querySelector("[data-soldout]")).toBeNull();
        expect(host.textContent).not.toMatch(/Sold out|Out of stock/);
        await act(async () => all[0].click());
        await vi.waitFor(async () => { await wait(); expect(document.querySelectorAll("input[type=radio]")).toHaveLength(2); });
        expect(document.querySelector<HTMLInputElement>("input[value=S]")?.checked).toBe(true);
        await choose("L");
        await press(/^Add to cart · L$/);
        await wait();
        expect(saved()).toEqual([["p1-large", 1, 950]]);
        await act(async () => root.unmount());
        host.remove();
        localStorage.clear();
        window.history.replaceState(null, "", "/store/demo");
      }
      await open(only([card]));
    });

    it("says an opened product was removed, without offering to try again", async () => {
      answers[small.id] = new ApiError("Product not found.", 404, [{ code: "RESOURCE_NOT_FOUND", message: "Product not found.", details: { productId: small.id } }]);
      await open(only([card]));
      await press(/^View Stole/);
      await wait();
      expect(document.querySelector("[role=alert]")?.textContent).toBe("This product is no longer available.");
      expect(buttons(/^Try again$/)).toEqual([]);
      expect(document.body.textContent).not.toContain("ready to ship");
      expect(buttons(/^(Add to cart|Buy now)/).filter((item) => !item.disabled)).toEqual([]);
    });

    it("shows the saving and the low stock of the chosen size, and names it when adding more", async () => {
      const sale = { ...sizes[1], price: 600, compareAtPrice: 800, discountPercent: 25, onHand: 9, lowStockThreshold: 10 };
      const mixed = storeGroup(group!, [{ product: { ...sizes[0], onHand: 9, lowStockThreshold: 2 }, values: { Size: "S" } }, { product: sale, values: { Size: "L" } }]);
      await open(only([card, second]), withGroup(sizes[0], mixed));
      expect(document.body.textContent).toContain("In stock, ready to ship");
      await choose("L");
      expect(document.body.textContent).toContain("Only 9 left");
      expect(document.body.textContent).toContain("25% off · Save ₹200");
      expect(document.body.textContent).not.toContain("You save");
      await act(async () => document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
      expect(buttons(/^Add 2 items/)[0]?.textContent).toBe("Add 2 items, including L · ₹1,050");
    });

    it("opens a suggestion from the cart, and keeps the open page's choice", async () => {
      const events = await eventsFrom(async () => {
        await open(only([card]), large);
        await press(/^Open cart/);
        expect(document.querySelector("[role=dialog]")?.textContent).toContain("From ₹899");
        await act(async () => buttons(/^Choose options for Stole/)[0].click());
      });
      expect(document.querySelector("[role=dialog]")).toBeNull();
      expect(document.querySelector<HTMLInputElement>("input[value=L]")?.checked).toBe(true);
      expect(saved()).toEqual([]);
      expect(events.map(([name]) => name)).toEqual(["view_cart"]);
    });

    it("opens a checkout suggestion without losing the typed address", async () => {
      localStorage.setItem("postbus-buyer-phone:demo", "9876543210");
      writeCart(localStorage, KEY, [{ product: second, quantity: 1 }], Date.now());
      window.history.replaceState(null, "", "/store/demo/products/p2");
      await open(only([card, second]), second);
      await press(/^Open cart/);
      await press(/^Proceed to checkout/);
      await press(/^Change$/);
      await press(/^Deliver to a new address/);
      const address = () => document.getElementById("delivery-address") as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(address(), "7 Typed Lane");
        address().dispatchEvent(new Event("input", { bubbles: true }));
      });
      await press(/^Choose options for Stole/);
      await wait();
      expect(title()).toBe("Stole");
      expect(saved()).toEqual([[second.id, 1, second.price]]);
      await press(/^Add to cart · S$/);
      await press(/^Shop$/);
      expect(window.location.pathname).toBe("/store/demo");
      await press(/^Open cart/);
      await press(/^Proceed to checkout/);
      await vi.waitFor(async () => { await wait(); expect(address()?.value).toBe("7 Typed Lane"); });
    });

    it("opens a product pinned under a video, and leaves groups out of bought together", async () => {
      const layout = storeLayoutSchema.parse({ sections: [makeSection("video_shopping", "videos", { layout: "reels", videos: [{ url: "https://youtube.com/shorts/dQw4w9WgXcQ", caption: "", productIds: [] }] })] });
      Object.assign(layout.sections[0].settings, { videos: [{ url: "https://youtube.com/shorts/dQw4w9WgXcQ", caption: "", productIds: [card.id] }] });
      await open(only([card, second], { layout }));
      expect(host.querySelector("[id='section-videos']")?.textContent).toContain("From ₹899");
      await press(/^Choose options for Stole/);
      await wait();
      expect(title()).toBe("Stole");
      expect(saved()).toEqual([]);
      await press(/^Shop$/);
      await press(/^Brass diya|^View Brass diya/);
      expect(title()).toBe(second.name);
      expect(document.body.textContent).not.toContain("Frequently bought together");
      expect(buttons(/^Choose options for Stole/)).toHaveLength(1);
    });

    it("lets the dashboard preview choose without the API", async () => {
      host = document.body.appendChild(document.createElement("div"));
      root = createRoot(host);
      const preview = { ...only([small]), workspace: "demo" };
      await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><StoreApp workspace="demo" preview={preview} /></QueryClientProvider>));
      await press(/^Choose options for Stole/);
      await choose("L");
      await press(/^Add to cart · L$/);
      expect(document.body.textContent).toContain("1 in cart");
      expect(refreshed).toEqual([]);
      expect(window.location.pathname).toBe("/store/demo");
    });

    it("chooses in the classic store too", async () => {
      await open(only([card], { marketplace: false }));
      await press(/^Choose options for Stole/);
      await vi.waitFor(async () => { await wait(); expect(document.querySelectorAll("input[type=radio]")).toHaveLength(2); });
      expect(saved()).toEqual([]);
      const large = document.querySelector<HTMLInputElement>("input[value=L]")!;
      large.focus();
      await act(async () => large.click());
      expect(document.activeElement).toBe(large);
      await press(/^Add to cart · L$/);
      await wait();
      expect(saved()).toEqual([["p1-large", 1, 950]]);
    });

    it("counts one view per opened product, not one per choice", async () => {
      const events = await eventsFrom(async () => {
        await open(only([card]));
        await press(/^Choose options for Stole/);
        await wait();
        for (const value of ["L", "S", "L"]) await choose(value);
        await press(/^Add to cart · L$/);
      });
      expect(events.map(([name, items]) => [name, (items as Array<{ item_id: string }>)[0].item_id])).toEqual([["select_item", small.id], ["view_item", small.id], ["add_to_cart", large.id]]);
    });

    it("reports the product that was viewed or added, not what the list holds", async () => {
      const events = await eventsFrom(async () => {
        await open(only([card]), large);
        await press(/^Add to cart/);
      });
      expect(events).toEqual([["add_to_cart", [{ item_id: "p1-large", item_name: "Stole - L", price: 950, quantity: 1 }]]]);
      await act(async () => root.unmount());
      host.remove();

      const opened = await eventsFrom(async () => {
        const store = only([]);
        await open({ ...store, products: { ...store.products, bestSellers: [second] } });
        await press(/^View Brass diya/);
      });
      const line = [{ item_id: second.id, item_name: second.name, price: second.price, quantity: 1 }];
      expect(opened).toEqual([["select_item", line], ["view_item", line]]);
    });

    it("offers a recommended size under the right heading in the classic store", async () => {
      const viewed = { ...second, upsellIds: ["p1-large"], crossSellIds: [] };
      await open(only([card, viewed], { marketplace: false }), viewed);
      await vi.waitFor(async () => { await wait(); expect(document.body.textContent).toContain("Upgrade your order"); });
      expect(document.body.textContent).not.toContain("You may also like");
    });
  });

  it("does not write or refresh when the cart is empty", async () => {
    await open();
    expect(refreshed).toEqual([]);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("takes another tab's cart without writing it back", async () => {
    await open();
    const filled = await otherTab([{ product: second, quantity: 3 }]);
    expect(cartCount()).toBe("Open cart, 3 items");
    expect(localStorage.getItem(KEY)).toBe(filled);
    const emptied = await otherTab([]);
    expect(cartCount()).toBe("Open cart, 0 items");
    expect(localStorage.getItem(KEY)).toBe(emptied);
  });

  it("keeps the cart another tab emptied empty when a refresh lands late", async () => {
    let release = () => {};
    hold = new Promise((resolve) => (release = resolve));
    writeCart(localStorage, KEY, [{ product: first, quantity: 1 }], Date.now());
    await open();
    await otherTab([]);
    release();
    await wait();
    expect(cartCount()).toBe("Open cart, 0 items");
    expect(saved()).toEqual([]);
  });

  it("empties the saved cart when the last item is removed", async () => {
    writeCart(localStorage, KEY, [{ product: second, quantity: 1 }], Date.now());
    await open();
    const decrease = host.querySelector<HTMLButtonElement>(`[aria-label="Decrease ${second.name}"]`)!;
    await act(async () => decrease.click());
    expect(cartCount()).toBe("Open cart, 0 items");
    expect(saved()).toEqual([]);
  });

  it("takes the saved cart when the browser brings the page back", async () => {
    await open();
    writeCart(localStorage, KEY, [{ product: second, quantity: 3 }], Date.now());
    const show = (persisted: boolean) => act(async () => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted })));
    await show(false);
    expect(cartCount()).toBe("Open cart, 0 items");
    await show(true);
    expect(cartCount()).toBe("Open cart, 3 items");
  });

  it("empties the saved cart and the submit id after an order", async () => {
    localStorage.setItem("postbus-buyer-phone:demo", "9876543210");
    writeCart(localStorage, KEY, [{ product: second, quantity: 1 }], Date.now());
    await open();
    await order();
    expect(localStorage.getItem(MARKER)).toBeNull();
    expect(submitted[0]).toMatchObject({ clientRequestId: expect.any(String), items: [{ productId: second.id, quantity: 1 }] });
    expect(saved()).toEqual([]);
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(submitted[0].clientRequestId);
  });

  it("sends the Instagram tap with the order, and nothing when there was none", async () => {
    localStorage.setItem("postbus-buyer-phone:demo", "9876543210");
    writeCart(localStorage, KEY, [{ product: second, quantity: 1 }], Date.now());
    await open();
    await order();
    expect(submitted[0]).not.toHaveProperty("instagramClick");
    await act(async () => root.unmount());
    host.remove();
    writeCart(localStorage, KEY, [{ product: second, quantity: 1 }], Date.now());
    window.history.replaceState(null, "", "/store/demo?ig=AbCd_efGh-123456");
    await open();
    expect(window.location.search).toBe("");
    await order();
    expect(submitted[1]).toMatchObject({ instagramClick: "AbCd_efGh-123456" });
  });

  it("does not promise free delivery that a coupon can undo", async () => {
    const promise = "Free delivery on orders of ₹999 or more, after coupons";
    const promo = { code: "AUTO10", label: "10% off", description: null, autoApply: true, prepaidOnly: false, endsAt: null };
    writeCart(localStorage, KEY, [{ product: second, quantity: 3 }], Date.now());
    await open({ ...marketplaceFixture, promo });
    await press(/^Open cart/);
    expect(document.body.textContent).toContain(promise);
    expect(document.body.textContent).not.toContain("You've got free delivery");
    await act(async () => setSkipAutoCoupon("demo", true));
    expect(document.body.textContent).toContain("You've got free delivery");
    await act(async () => saveStoredCoupon("demo", { code: "SAVE50", label: null, source: "manual" }));
    expect(document.body.textContent).toContain(promise);
  });

  const receiptRows = () => Object.fromEntries([...document.querySelectorAll("dl > div")].map((row) => [row.querySelector("dt")!.textContent, row.querySelector("dd")!.textContent]));

  it("shows delivery on the receipt, and sends no prices to the server", async () => {
    localStorage.setItem("postbus-buyer-phone:demo", "9876543210");
    writeCart(localStorage, KEY, [{ product: second, quantity: 1 }], Date.now());
    submitAnswer = async () => ({ status: "SUBMITTED", orderId: "order-1", orderNumber: "WA-PB-1", total: 550, items: [], delivery: { charge: 60, codFee: 40, total: 100 } });
    await open();
    await order();
    expect(receiptRows()).toMatchObject({ Delivery: "₹60", "COD fee": "₹40", Total: "₹550" });
    expect(Object.keys(submitted[0]).filter((key) => /total|delivery|amount/i.test(key))).toEqual([]);
  });

  it.each([
    ["the server's charge, not the quote's", { charge: 80, codFee: 0, total: 80 }, "₹80"],
    ["a waived charge as free", { charge: 0, codFee: 0, total: 0 }, "Free"],
  ])("shows %s", async (_name, delivery, shown) => {
    localStorage.setItem("postbus-buyer-phone:demo", "9876543210");
    writeCart(localStorage, KEY, [{ product: second, quantity: 1 }], Date.now());
    submitAnswer = async () => ({ status: "SUBMITTED", orderId: "order-0", orderNumber: "WA-PB-0", total: 550, items: [], delivery });
    await open();
    await order();
    expect(receiptRows()).toMatchObject({ Delivery: shown });
    expect(receiptRows()).not.toHaveProperty("COD fee");
  });

  it("shows no delivery rows for a store that never charges", async () => {
    localStorage.setItem("postbus-buyer-phone:demo", "9876543210");
    writeCart(localStorage, KEY, [{ product: second, quantity: 1 }], Date.now());
    submitAnswer = async () => ({ status: "SUBMITTED", orderId: "order-0", orderNumber: "WA-PB-0", total: 450, items: [], delivery: { charge: 0, codFee: 0, total: 0 } });
    await open({ ...marketplaceFixture, delivery: undefined });
    await order();
    expect(receiptRows()).not.toHaveProperty("Delivery");
    expect(receiptRows()).not.toHaveProperty("COD fee");
  });

  it("leaves delivery off the receipt when a stored answer from before has none", async () => {
    localStorage.setItem("postbus-buyer-phone:demo", "9876543210");
    writeCart(localStorage, KEY, [{ product: second, quantity: 1 }], Date.now());
    submitAnswer = async () => ({ status: "SUBMITTED", orderId: "order-0", orderNumber: "WA-PB-0", total: 550, items: [] });
    await open();
    await order();
    expect(receiptRows()).toMatchObject({ Total: "₹550" });
    expect(receiptRows()).not.toHaveProperty("Delivery");
  });

  it("still restores a receipt saved before delivery was shown", async () => {
    sessionStorage.setItem("postbus-store-receipt:demo", JSON.stringify({ orderNumber: "WA-PB-9", total: 450, advanceAmount: 0, codAmount: 0, paymentMethod: "Prepaid", returnPolicy: "Returns", onlinePayment: { orderId: "order-9", token: "t", session: null, error: null } }));
    await open();
    expect(document.body.textContent).toContain("WA-PB-9");
    expect(receiptRows()).not.toHaveProperty("Delivery");
  });

  describe("an order without an answer", () => {
    beforeEach(() => {
      localStorage.setItem("postbus-buyer-phone:demo", "9876543210");
      writeCart(localStorage, KEY, [{ product: second, quantity: 1 }], Date.now());
    });
    const lost = async () => {
      throw new TypeError("Failed to fetch");
    };

    it("warns on return, in the cart and at checkout, until the shopper chooses to order", async () => {
      submitAnswer = lost;
      await open();
      await order();
      expect(noticeShown()).toBe(true);
      await reopen();
      await press(/^Open cart/);
      expect(noticeShown()).toBe(true);
      await press(/^Proceed to checkout/);
      expect(noticeShown()).toBe(true);
      await press(/^I still want to order$/);
      expect(noticeShown()).toBe(false);
      expect(localStorage.getItem(MARKER)).toBeNull();
      expect(cartCount()).toBe("Open cart, 1 items");
    });

    const resend = async () => {
      const before = submitted.length;
      await press(/^Place order/);
      await vi.waitFor(() => expect(submitted).toHaveLength(before + 1));
      await wait();
    };
    const addressed = (index: number) => submitted[index].clientRequestId;

    it("sends a plain retry as the same order, also after the page was reloaded", async () => {
      submitAnswer = lost;
      await open();
      await order();
      await resend();
      await reopen();
      await order();
      expect([addressed(1), addressed(2)]).toEqual([addressed(0), addressed(0)]);
    });

    it("sends a plain retry as the same order when the browser's storage is full", async () => {
      submitAnswer = lost;
      await open();
      for (const name of ["localStorage", "sessionStorage"] as const) {
        const held = window[name];
        vi.spyOn(window, name, "get").mockReturnValue({ length: 0, key: () => null, clear: () => {}, getItem: (key) => held.getItem(key), removeItem: (key) => held.removeItem(key), setItem: () => { throw new Error("full"); } });
      }
      try {
        await order();
        await resend();
        expect(addressed(0)).toMatch(/^[\w-]{36}$/);
        expect(addressed(1)).toBe(addressed(0));
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("sends a plain retry as the same order when the browser blocks storage", async () => {
      submitAnswer = lost;
      await open();
      for (const name of ["localStorage", "sessionStorage"] as const) vi.spyOn(window, name, "get").mockImplementation(() => { throw new Error("blocked"); });
      try {
        await press(/^Open cart/);
        await press(/^Proceed to checkout/);
        // Nothing remembers this shopper's number, so checkout asks for it.
        const phone = document.getElementById("customer-phone") as HTMLInputElement;
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(phone, "9876543210");
          phone.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await resend();
        await resend();
        expect(addressed(0)).toMatch(/^[\w-]{36}$/);
        expect(addressed(1)).toBe(addressed(0));
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("sends a new order once the shopper chooses to order anyway", async () => {
      submitAnswer = lost;
      await open();
      await order();
      await press(/^I still want to order$/);
      expect(JSON.stringify({ ...sessionStorage })).not.toContain(addressed(0));
      await resend();
      expect(addressed(1)).toEqual(expect.any(String));
      expect(addressed(1)).not.toBe(addressed(0));
    });

    it("sends a new order after the cart was emptied and filled again", async () => {
      submitAnswer = lost;
      await open();
      await order();
      await press(/^Close/);
      const decrease = host.querySelector<HTMLButtonElement>(`[aria-label="Decrease ${second.name}"]`)!;
      await act(async () => decrease.click());
      await otherTab([{ product: second, quantity: 2 }]);
      await order();
      expect(addressed(1)).not.toBe(addressed(0));
    });

    it("does not block ordering, and success leaves no marker", async () => {
      localStorage.setItem(MARKER, String(Date.now() - 60_000));
      await open();
      await order();
      expect(localStorage.getItem(MARKER)).toBeNull();
      expect(saved()).toEqual([]);
    });

    it("stays hidden while this tab is submitting, and after a clear rejection", async () => {
      let reject: (error: Error) => void = () => {};
      submitAnswer = () => new Promise((_resolve, fail) => (reject = fail));
      await open();
      await order();
      expect(localStorage.getItem(MARKER)).toMatch(/^\d+$/);
      expect(noticeShown()).toBe(false);
      await act(async () => reject(new ApiError("A product is no longer available.", 422, [{ code: "VALIDATION_ERROR" }])));
      expect(document.body.textContent).toContain("A product is no longer available.");
      expect(noticeShown()).toBe(false);
      expect(localStorage.getItem(MARKER)).toBeNull();
    });

    it("keeps an earlier warning when a later try is rejected", async () => {
      const earlier = String(Date.now() - 60_000);
      localStorage.setItem(MARKER, earlier);
      submitAnswer = async () => {
        throw new ApiError("Too many requests.", 429, [{ code: "RATE_LIMITED" }]);
      };
      await open();
      await order();
      expect(localStorage.getItem(MARKER)).toBe(earlier);
      expect(noticeShown()).toBe(true);
    });

    it("clears the warning when the cart is emptied by hand", async () => {
      localStorage.setItem(MARKER, String(Date.now()));
      await open();
      const decrease = host.querySelector<HTMLButtonElement>(`[aria-label="Decrease ${second.name}"]`)!;
      await act(async () => decrease.click());
      expect(localStorage.getItem(MARKER)).toBeNull();
      await press(/^Open cart/);
      expect(noticeShown()).toBe(false);
    });

    it("hides the warning when another tab's order goes through", async () => {
      localStorage.setItem(MARKER, String(Date.now()));
      await open();
      await press(/^Open cart/);
      expect(noticeShown()).toBe(true);
      await otherTab([]);
      expect(noticeShown()).toBe(false);
    });

    it("follows the marker when another tab clears it", async () => {
      localStorage.setItem(MARKER, String(Date.now()));
      await open();
      await press(/^Open cart/);
      expect(noticeShown()).toBe(true);
      localStorage.removeItem(MARKER);
      await act(async () => window.dispatchEvent(new StorageEvent("storage", { key: MARKER })));
      expect(noticeShown()).toBe(false);
    });
  });
});

describe("the look on the store root", () => {
  const themed = (tokens: Record<string, unknown>, marketplace = true) => {
    const store = { ...marketplaceFixture, marketplace, layout: storeLayoutSchema.parse({ tokens, sections: [makeSection("catalog", "catalog")] }) };
    const host = document.createElement("div");
    host.innerHTML = renderToString(<QueryClientProvider client={new QueryClient()}><StoreApp preview={store} workspace="demo" /></QueryClientProvider>);
    return host.querySelector<HTMLElement>("[data-font]")!;
  };
  const MAISON = { background: "#14110f", ink: "#f3e9dc", accent: "#d9b36c" };

  it("says dark only for a dark page, and display only when chosen", () => {
    const light = themed({ background: "#fbf7f4" });
    expect([light.hasAttribute("data-surface"), light.hasAttribute("data-scale")]).toEqual([false, false]);
    expect(light.style.getPropertyValue("--surface")).toBe("");
    const dark = themed({ ...MAISON, scale: "display" });
    expect([dark.dataset.surface, dark.dataset.scale]).toEqual(["dark", "display"]);
    expect([dark.style.getPropertyValue("--ink"), dark.style.getPropertyValue("--surface")]).toEqual(["#f3e9dc", "#211e1b"]);
  });
  it("leaves the classic store alone", () => {
    const classic = themed({ ...MAISON, scale: "display" }, false);
    expect([classic.hasAttribute("data-surface"), classic.hasAttribute("data-scale")]).toEqual([false, false]);
  });
  it("reaches the policy pages, which are light otherwise", () => {
    const policy = (background: string) => {
      const store = { ...marketplaceFixture, marketplace: true, layout: storeLayoutSchema.parse({ tokens: { ...MAISON, background }, sections: [] }) };
      const host = document.createElement("div");
      host.innerHTML = renderToString(<StorePolicyScreen store={store} title="Shipping" body="Packed in a day." />);
      return host.firstElementChild as HTMLElement;
    };
    expect(policy(MAISON.background).dataset.surface).toBe("dark");
    expect(policy(MAISON.background).style.getPropertyValue("--ink")).toBe("#f3e9dc");
    expect(policy("#fbf7f4").hasAttribute("data-surface")).toBe(false);
    expect(policy("#fbf7f4").hasAttribute("style")).toBe(false);
  });
  it("gives a text tile its own colour only where the button's can't be read", () => {
    expect(themed({ accent: "#7a7a7a" }).style.getPropertyValue("--tile-text")).toBe("#000000");
    expect(themed({ accent: "#e11d48" }).style.getPropertyValue("--tile-text")).toBe("");
  });
});
