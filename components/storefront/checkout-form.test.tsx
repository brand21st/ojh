// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckoutForm } from "@/components/storefront/checkout-form";
import type { CartLine } from "@/components/storefront/store-types";
import { createCheckoutDraft } from "@/modules/storefront/checkout-draft";

const PHONE = "9876543210";
const saved = { id: "address-1", customerName: "Saved Name", line1: "Saved House", line2: null, city: "Kochi", state: "Kerala", pincode: "682001" };
let lookup: unknown;

vi.mock("@/lib/hooks/use-api", () => ({
  api: vi.fn(async (path: string, init?: { body?: string }) => {
    if (path.endsWith("/checkout") && JSON.parse(init?.body ?? "{}").action === "lookup") return lookup;
    if (path.endsWith("/quote")) return { total: 499, amountDueNow: 0, amountOnDelivery: 499, expectedAdvance: 0, quoteVersion: "v1" };
    return {};
  }),
}));

const cart = [
  { product: { id: "p1", name: "Shirt", sku: "S", description: null, price: 499, compareAtPrice: null, discountPercent: null, imageUrls: [], onHand: 5, inStock: true, prepaidEnabled: true, codEnabled: true }, quantity: 1 },
] as CartLine[];

describe("CheckoutForm unsent details", () => {
  const draft = createCheckoutDraft();
  let host: HTMLDivElement;
  let root: Root;

  // A fresh mount and query cache each time, as when the shopper goes back to the cart and returns.
  async function open() {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <CheckoutForm apiRef={{ workspace: "demo" }} workspace="demo" accent="#111111" cart={cart} submitting={false} error={null} step="summary" onStepChange={() => {}} onSubmit={async () => {}} draft={draft} />
        </QueryClientProvider>
      );
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  }
  async function close() {
    await act(async () => root.unmount());
    host.remove();
  }
  const input = (id: string) => document.getElementById(id) as HTMLInputElement;
  async function type(id: string, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(id), value);
      input(id).dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    draft.clear();
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem("postbus-buyer-phone:demo", PHONE);
  });
  afterEach(async () => {
    await close();
    vi.unstubAllGlobals();
  });

  it("keeps a typed address when checkout is closed and opened again, in memory only", async () => {
    lookup = { status: "new" };
    await open();
    await type("customer-name", "Rahul");
    await type("delivery-address", "12 ABC House");
    await close();
    await open();
    expect(input("customer-name").value).toBe("Rahul");
    expect(input("delivery-address").value).toBe("12 ABC House");
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain("Rahul");
  });

  it("keeps the choice to type an address over a saved one", async () => {
    lookup = { status: "ready", addresses: [saved] };
    await open();
    const click = async (label: string) =>
      act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!.click());
    await click("Change");
    await click("Deliver to a new address");
    await type("delivery-address", "New House");
    await close();
    await open();
    expect(input("delivery-address").value).toBe("New House");
  });

  it("starts empty again once the draft is cleared", async () => {
    lookup = { status: "new" };
    await open();
    await type("customer-name", "Rahul");
    draft.clear();
    await close();
    await open();
    expect(input("customer-name").value).toBe("");
  });
});
