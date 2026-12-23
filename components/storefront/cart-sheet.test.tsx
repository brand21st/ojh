// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CartSheet } from "@/components/storefront/cart-sheet";
import type { CartLine } from "@/components/storefront/store-types";
import type { DeliverySettings } from "@/modules/storefront/delivery";

const charges: DeliverySettings = { version: 1, charge: 60, freeAbove: 999, codFee: 40 };
const line = (price: number, codAdvancePercent = 0) => ({ product: { id: "p1", name: "Shirt", sku: "S", description: null, price, compareAtPrice: null, discountPercent: null, imageUrls: [], onHand: 5, inStock: true, prepaidEnabled: true, codEnabled: true, codAdvancePercent }, quantity: 1 }) as CartLine;
let host: HTMLDivElement;
let root: Root;

const noop = () => {};
async function show(cart: CartLine[], delivery?: DeliverySettings) {
  await act(async () => root.render(<CartSheet cart={cart} accent="#111111" checkout={false} recommendations={[]} checkoutForm={null} delivery={delivery} onClose={noop} onCheckout={noop} onBack={noop} onAdd={noop} onDecrease={noop} onRemove={noop} />));
  return host.textContent!;
}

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

it("counts down to free delivery and keeps delivery out of the subtotal", async () => {
  const text = await show([line(450)], charges);
  expect(text).toContain("Add ₹549 more for free delivery");
  expect(text).toContain("Subtotal₹450");
  expect(text).toContain("Delivery calculated at checkout");
  expect(text).not.toContain("Total₹");
  expect(await show([line(999)], charges)).toContain("You've got free delivery");
});

it("says nothing about free delivery without an amount, a charge or items", async () => {
  expect(await show([line(450)], { ...charges, freeAbove: null })).not.toContain("free delivery");
  expect(await show([line(450)], { ...charges, charge: 0 })).not.toContain("free delivery");
  expect(await show([], charges)).not.toContain("free delivery");
});

it("does not mention delivery when the store never charges", async () => {
  for (const delivery of [undefined, { ...charges, charge: 0, codFee: 0 }]) expect(await show([line(450)], delivery)).not.toMatch(/delivery/i);
});

it("leaves out the pay on delivery estimate when delivery is charged", async () => {
  expect(await show([line(1000, 20)])).toContain("Pay on delivery₹800");
  const text = await show([line(1000, 20)], charges);
  expect(text).toContain("COD advance₹200");
  expect(text).not.toContain("Pay on delivery");
});
