// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckoutForm, type CheckoutStep } from "@/components/storefront/checkout-form";
import type { CheckoutValues } from "@/components/storefront/fast-checkout";
import type { CartLine } from "@/components/storefront/store-types";
import { api } from "@/lib/hooks/use-api";
import { checkoutDefaults, createCheckoutDraft } from "@/modules/storefront/checkout-draft";

const PHONE = "9876543210";
const saved = { id: "address-1", customerName: "Saved Name", line1: "Saved House", line2: null, city: "Kochi", state: "Kerala", pincode: "682001" };
const goods = { subtotal: 499, discount: 0, coupon: null, couponError: null, items: [{ productId: "p1", unitPrice: 499 }], bundles: [] };
const prepaidQuote = { ...goods, total: 559, amountDueNow: 559, amountOnDelivery: 0, expectedAdvance: 0, quoteVersion: "prepaid-1", delivery: { charge: 60, codFee: 0, total: 60, amountToFree: 500 } };
const codQuote = { ...goods, total: 599, amountDueNow: 0, amountOnDelivery: 599, expectedAdvance: 0, quoteVersion: "cod-1", delivery: { charge: 60, codFee: 40, total: 100, amountToFree: 500 } };
type QuoteRequest = { paymentPreference: "PREPAID" | "COD"; couponCode: string | null; trackCouponApply: boolean };
let lookup: unknown;
let answerQuote: (request: QuoteRequest) => unknown;
let quoteRequests: QuoteRequest[];

vi.mock("@/lib/hooks/use-api", () => ({
  api: vi.fn(async (path: string, init?: { body?: string }) => {
    if (path.endsWith("/checkout") && JSON.parse(init?.body ?? "{}").action === "lookup") return lookup;
    if (path.endsWith("/quote")) {
      const request = JSON.parse(init!.body!) as QuoteRequest;
      quoteRequests.push(request);
      return answerQuote(request);
    }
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
    quoteRequests = [];
    answerQuote = ({ paymentPreference }) => (paymentPreference === "COD" ? codQuote : prepaidQuote);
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

describe("CheckoutForm prices and orders", () => {
  const delivery = { version: 1 as const, charge: 60, freeAbove: 999, codFee: 40 };
  let host: HTMLDivElement;
  let root: Root;
  let onSubmit: ReturnType<typeof vi.fn<(values: CheckoutValues) => Promise<void>>>;

  function Checkout({ lines, startCoupon, startMethod, values, ...props }: { lines: CartLine[]; values?: Partial<CheckoutValues>; startCoupon: string | null; startMethod: "PREPAID" | "COD"; delivery?: typeof delivery; preview?: boolean; step?: CheckoutStep }) {
    const [coupon, setCoupon] = useState(startCoupon);
    const [draft] = useState(() => {
      const created = createCheckoutDraft();
      created.save({ values: { ...checkoutDefaults(null, { phone: PHONE, prepaid: true, cod: true }), paymentPreference: startMethod, ...values }, manualFor: null, chosen: null, savedFor: null });
      return created;
    });
    return <CheckoutForm apiRef={{ workspace: "demo" }} workspace="demo" accent="#111111" cart={lines} submitting={false} error={null} step="summary" onStepChange={() => {}} onSubmit={onSubmit} draft={draft} couponCode={coupon} onCouponApply={setCoupon} onCouponRemove={() => setCoupon(null)} {...props} />;
  }
  const wait = (ms = 20) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
  async function open({ lines = cart, startCoupon = null as string | null, startMethod = "PREPAID" as "PREPAID" | "COD", ...props }: { lines?: CartLine[]; startMethod?: "PREPAID" | "COD"; startCoupon?: string | null; values?: Partial<CheckoutValues>; delivery?: typeof delivery; preview?: boolean; step?: CheckoutStep } = {}) {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } })}>
          <Checkout lines={lines} startCoupon={startCoupon} startMethod={startMethod} delivery={delivery} {...props} />
        </QueryClientProvider>
      );
    });
    await wait();
  }
  const card = (method: string) => host.querySelector(`input[value=${method}]`)!.closest("label")!.textContent!;
  const choose = (method: string) => act(async () => host.querySelector<HTMLInputElement>(`input[value=${method}]`)!.click());
  const rows = () => Object.fromEntries([...host.querySelectorAll("#checkout-price-details dl > div")].map((row) => [row.querySelector("dt")!.textContent, row.querySelector("dd")!.textContent]));
  const placeOrder = () => [...host.querySelectorAll("button")].find((button) => /^(Place order|Pay ₹)/.test(button.textContent!.trim()))!;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    localStorage.setItem("postbus-buyer-phone:demo", PHONE);
    lookup = { status: "ready", addresses: [saved] };
    quoteRequests = [];
    answerQuote = ({ paymentPreference }) => (paymentPreference === "COD" ? codQuote : prepaidQuote);
    onSubmit = vi.fn(async () => {});
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("shows each payment method's own quoted total", async () => {
    await open();
    expect(card("PREPAID")).toContain("₹559");
    expect(card("COD")).toContain("₹599");
    expect(quoteRequests.map((request) => request.paymentPreference).sort()).toEqual(["COD", "PREPAID"]);
  });

  it("lists delivery and the COD fee so the rows add up to the total", async () => {
    await open();
    await choose("COD");
    await wait();
    expect(rows()).toEqual({ "Item total": "₹499", Delivery: "₹60", "COD fee": "₹40", Total: "₹599" });
    await choose("PREPAID");
    await wait();
    expect(rows()).toEqual({ "Item total": "₹499", Delivery: "₹60", Total: "₹559" });
  });

  it("says Free when the charge is waived, and nothing when the store never charges", async () => {
    answerQuote = () => ({ ...prepaidQuote, total: 499, delivery: { charge: 0, codFee: 0, total: 0, amountToFree: null } });
    await open();
    expect(rows()).toMatchObject({ Delivery: "Free", Total: "₹499" });
    await act(async () => root.unmount());
    host.remove();
    await open({ delivery: undefined });
    expect(rows()).toEqual({ "Item total": "₹499", Total: "₹499" });
  });

  it("uses the quoted item prices when the cart is out of date", async () => {
    answerQuote = () => ({ ...prepaidQuote, subtotal: 550, discount: 50, total: 560, items: [{ productId: "p1", unitPrice: 550 }], coupon: { code: "SAVE50", label: "₹50 off", automatic: true, applied: true, discount: 50, subtotal: 550, message: null } });
    await open({ lines: [{ ...cart[0], product: { ...cart[0].product, compareAtPrice: 700 } }] });
    expect(rows()).toEqual({ "Item total (MRP)": "₹700", "Discount on MRP": "−₹150", "Coupon SAVE50": "−₹50", Delivery: "₹60", Total: "₹560" });
    expect(host.textContent).toContain("You've saved ₹200 so far");
  });

  it("never shows its own estimate while quotes load", async () => {
    answerQuote = () => new Promise(() => {});
    await open();
    expect(card("PREPAID")).not.toContain("₹");
    expect(card("COD")).not.toContain("₹");
    expect(rows()).toEqual({ "Item total": "Updating", Delivery: "Updating", Total: "Updating" });
    expect(placeOrder().disabled).toBe(true);
  });

  it("leaves the other method's amount out when only its quote fails", async () => {
    answerQuote = ({ paymentPreference }) => {
      if (paymentPreference === "PREPAID") throw new Error("Quote failed.");
      return codQuote;
    };
    await open();
    await choose("COD");
    await wait();
    expect(card("COD")).toContain("₹599");
    expect(card("PREPAID")).not.toContain("₹");
    expect(host.textContent).not.toContain("Quote failed.");
    expect(placeOrder().disabled).toBe(false);
  });

  it("does not quote in a preview", async () => {
    await open({ preview: true });
    expect(quoteRequests).toEqual([]);
    expect(rows().Total).toBe("—");
    expect(host.textContent).toContain("worked out on your live store");
  });

  it.each(["PREPAID", "COD"] as const)("sends nothing when an order is tried in a preview (%s)", async (startMethod) => {
    const values = { customerName: "Rahul", line1: "12 ABC House", city: "Kochi", state: "Kerala", pincode: "682001" };
    const place = async () => {
      await act(async () => placeOrder().click());
      // Also without the button, as the Enter key does.
      await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
      await wait();
    };
    await open({ preview: true, startMethod, values });
    // Filling in a PIN code looks up its city, also here.
    vi.mocked(api).mockClear();
    expect(placeOrder().disabled).toBe(true);
    await place();
    expect(vi.mocked(api).mock.calls).toEqual([]);
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    host.remove();
    // The same order is complete: on the live store it goes out.
    await open({ startMethod, values });
    await place();
    expect(onSubmit).toHaveBeenCalled();
  });

  it("previews the subtotal as the total when the store never charges", async () => {
    await open({ preview: true, delivery: undefined });
    expect(rows()).toEqual({ "Item total": "₹499", Total: "₹499" });
    expect(card("PREPAID")).toContain("₹499");
    expect(host.textContent).not.toContain("worked out on your live store");
    expect(host.textContent).not.toContain("—");
  });

  it("names the first step's amount a subtotal only when delivery is charged", async () => {
    await open({ step: "details" });
    expect(host.textContent).toContain("1 item · Subtotal");
    await act(async () => root.unmount());
    host.remove();
    await open({ step: "details", delivery: undefined });
    expect(host.textContent).not.toContain("Subtotal");
  });

  it("never mixes payment methods when the shopper switches while the order is placed", async () => {
    const same = { delivery: { charge: 0, codFee: 0, total: 0, amountToFree: null }, total: 499, quoteVersion: "same" };
    const answer = ({ paymentPreference }: QuoteRequest) => (paymentPreference === "COD" ? { ...codQuote, ...same, amountOnDelivery: 499 } : { ...prepaidQuote, ...same, amountDueNow: 499 });
    answerQuote = answer;
    await open();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    answerQuote = async (request) => {
      await held;
      return answer(request);
    };
    await act(async () => placeOrder().click());
    await wait();
    const locked = host.querySelector("input[value=COD]")!.closest("fieldset")?.disabled;
    await choose("COD");
    release();
    await wait();
    for (const [values] of onSubmit.mock.calls) expect(values).toMatchObject({ paymentPreference: "PREPAID", amountDueNow: 499 });
    expect(locked).toBe(true);
    expect(host.querySelector("input[value=COD]")!.closest("fieldset")!.disabled).toBe(false);
  });

  it("places the order with a fresh quote of the chosen method", async () => {
    await open();
    await choose("COD");
    await wait();
    quoteRequests = [];
    await act(async () => placeOrder().click());
    await wait();
    expect(quoteRequests.map((request) => request.paymentPreference)).toEqual(["COD"]);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ paymentPreference: "COD", quoteVersion: "cod-1", amountDueNow: 0 }));
  });

  it("asks for a review when the fresh quote differs", async () => {
    await open();
    answerQuote = ({ paymentPreference }) => (paymentPreference === "COD" ? codQuote : { ...prepaidQuote, total: 569, quoteVersion: "prepaid-2" });
    await choose("PREPAID");
    await act(async () => placeOrder().click());
    await wait();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Prices changed.");
    expect(rows().Total).toBe("₹569");
  });

  it("keeps a prepaid-only code until the shopper picks COD", async () => {
    answerQuote = ({ paymentPreference, couponCode }) => {
      const quote = paymentPreference === "COD" ? codQuote : prepaidQuote;
      return couponCode && paymentPreference === "COD" ? { ...quote, couponError: "This coupon works with prepaid orders only." } : quote;
    };
    await open({ startCoupon: "PRE50" });
    expect(quoteRequests.map((request) => request.couponCode)).toEqual(["PRE50", "PRE50"]);
    expect(host.textContent).not.toContain("prepaid orders only");
    await choose("COD");
    await wait();
    expect(host.textContent).toContain("prepaid orders only");
    expect(quoteRequests.at(-1)!.couponCode).toBeNull();
  });

  it("applies a typed code to both quotes, counts it once and does not place the order", async () => {
    await open();
    await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Have a coupon code?")!.click());
    const input = document.getElementById("store-coupon") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "SAVE50");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    quoteRequests = [];
    await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Apply")!.click());
    await wait(50);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(quoteRequests.map((request) => [request.paymentPreference, request.couponCode, request.trackCouponApply]).sort()).toEqual([["COD", "SAVE50", false], ["PREPAID", "SAVE50", true]]);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("shows the advance and what is left to pay for COD", async () => {
    answerQuote = ({ paymentPreference }) => (paymentPreference === "COD" ? { ...codQuote, amountDueNow: 100, amountOnDelivery: 499 } : prepaidQuote);
    await open({ startMethod: "COD", lines: [{ ...cart[0], product: { ...cart[0].product, codAdvancePercent: 20 } }] });
    expect(card("COD")).toContain("Advance ₹100 · pay ₹499 on delivery");
    expect(rows()).toMatchObject({ Total: "₹599", "Advance to pay now": "₹100", "Pay on delivery": "₹499" });
  });
});
