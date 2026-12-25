import { describe, expect, it } from "vitest";
import type { CartLine } from "@/components/storefront/store-types";
import { checkoutPrices } from "@/modules/storefront/checkout-prices";

const line = (id: string, price: number, quantity = 1, compareAtPrice: number | null = null) => ({ product: { id, price, compareAtPrice }, quantity }) as CartLine;
const bundle = (id: string, price: number, quantity: number, compareAtPrice: number) => ({ ...line(`bundle:${id}`, price, quantity, compareAtPrice), bundle: { id } }) as CartLine;

describe("checkoutPrices", () => {
  it("uses the quoted prices when the cart is out of date", () => {
    const prices = checkoutPrices([line("a", 500, 2, 700)], { subtotal: 1200, items: [{ productId: "a", unitPrice: 600 }], bundles: [] });
    expect(prices).toEqual({ lines: [{ amount: 1200, compareAmount: 1400 }], subtotal: 1200, mrpTotal: 1400, mrpSavings: 200 });
  });

  it("does not call a price drop a discount on MRP", () => {
    const prices = checkoutPrices([line("a", 500)], { subtotal: 450, items: [{ productId: "a", unitPrice: 450 }], bundles: [] });
    expect(prices).toEqual({ lines: [{ amount: 450, compareAmount: null }], subtotal: 450, mrpTotal: 450, mrpSavings: 0 });
  });

  it("prices a bundle by its quoted total, apart from the same product bought alone", () => {
    const prices = checkoutPrices([bundle("set", 800, 2, 1000), line("a", 500)], {
      subtotal: 2300,
      items: [{ productId: "a", unitPrice: 500 }, { productId: "a", unitPrice: 450 }, { productId: "b", unitPrice: 450 }],
      bundles: [{ id: "set", total: 900 }],
    });
    expect(prices.lines).toEqual([{ amount: 1800, compareAmount: 2000 }, { amount: 500, compareAmount: null }]);
    expect(prices.mrpTotal - prices.mrpSavings).toBe(prices.subtotal);
  });

  it("falls back to cart prices before a quote", () => {
    expect(checkoutPrices([line("a", 99.99, 3)])).toMatchObject({ subtotal: 299.97, mrpTotal: 299.97, mrpSavings: 0 });
  });
});
