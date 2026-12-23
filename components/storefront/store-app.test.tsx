// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreApp } from "@/components/storefront/store-app";
import type { CartLine, StoreProduct } from "@/components/storefront/store-types";
import { ApiError } from "@/lib/hooks/use-api";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { readCart, writeCart } from "@/modules/storefront/cart-storage";

const KEY = "postbus-store-cart:demo";
const [first, second] = marketplaceFixture.products.items;
let answers: Record<string, StoreProduct | Error>;
let hold: Promise<void> | null;
let refreshed: string[];
let submitted: Array<Record<string, unknown>>;

vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<typeof import("@/lib/hooks/use-api")>()),
  api: vi.fn(async (path: string, init?: { body?: string }) => {
    if (path.endsWith("/checkout")) return { status: "ready", addresses: [{ id: "address-1", customerName: "Rahul", line1: "12 ABC House", line2: null, city: "Kochi", state: "Kerala", pincode: "682001" }] };
    if (path.endsWith("/quote")) return { total: 450, amountDueNow: 0, amountOnDelivery: 450, expectedAdvance: 0, quoteVersion: "v1" };
    if (path.includes("/submit?")) {
      submitted.push(JSON.parse(init!.body!));
      return { status: "SUBMITTED", orderId: "order-1", orderNumber: "WA-PB-1", total: 450, items: [] };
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

  async function open() {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <StoreApp workspace="demo" basePath="/store/demo" initialStore={{ ...marketplaceFixture, workspace: "demo" }} />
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
  const cartCount = () => host.querySelector("[aria-label^='Open cart']")?.getAttribute("aria-label");

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    localStorage.clear();
    sessionStorage.clear();
    answers = { [first.id]: first, [second.id]: second };
    hold = null;
    refreshed = [];
    submitted = [];
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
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
    const press = async (name: RegExp) => {
      const button = await vi.waitFor(async () => {
        await wait();
        const found = [...document.querySelectorAll("button")].find((item) => !item.disabled && name.test(item.getAttribute("aria-label") ?? item.textContent ?? ""));
        if (!found) throw new Error(`No button ${name}`);
        return found;
      }, { timeout: 3000 });
      await act(async () => button.click());
    };
    await press(/^Open cart/);
    await press(/^Proceed to checkout/);
    await press(/^Place order/);
    await vi.waitFor(() => expect(submitted).toHaveLength(1));
    await wait();
    expect(submitted[0]).toMatchObject({ clientRequestId: expect.any(String), items: [{ productId: second.id, quantity: 1 }] });
    expect(saved()).toEqual([]);
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(submitted[0].clientRequestId);
  });
});
