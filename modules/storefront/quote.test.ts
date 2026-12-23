import { describe, expect, it } from "vitest";
import { catalogCodAdvancePaid } from "@/modules/products/payment";
import { priceStoreCart, quoteCatalogPayment, quotePublicStorePayment } from "@/modules/storefront/quote";

describe("store payment quote", () => {
  it("sums mixed COD advance percentages into rupees", () => {
    const quote = quoteCatalogPayment({
      preference: "COD",
      lines: [
        {
          unitPrice: 1000,
          quantity: 1,
          prepaidEnabled: true,
          codEnabled: true,
          codAdvancePercent: 30,
        },
        {
          unitPrice: 500,
          quantity: 1,
          prepaidEnabled: true,
          codEnabled: true,
          codAdvancePercent: 20,
        },
      ],
    });
    expect(catalogCodAdvancePaid([
      { unitPrice: 1000, quantity: 1, product: { prepaidEnabled: true, codEnabled: true, codAdvancePercent: 30 } },
      { unitPrice: 500, quantity: 1, product: { prepaidEnabled: true, codEnabled: true, codAdvancePercent: 20 } },
    ])).toBe(400);
    expect(quote).toEqual({
      preference: "COD",
      total: 1500,
      amountDueNow: 400,
      amountOnDelivery: 1100,
      expectedAdvance: 400,
    });
  });

  it("quotes prepaid as the full total with no COD remainder", () => {
    expect(
      quoteCatalogPayment({
        preference: "PREPAID",
        lines: [
          {
            unitPrice: 699,
            quantity: 2,
            prepaidEnabled: true,
            codEnabled: true,
            codAdvancePercent: 30,
          },
        ],
      })
    ).toEqual({
      preference: "PREPAID",
      total: 1398,
      amountDueNow: 1398,
      amountOnDelivery: 0,
      expectedAdvance: 0,
    });
  });
});

describe("store payment quote with delivery", () => {
  const line = (codAdvancePercent: number) => ({ unitPrice: 1000, quantity: 1, prepaidEnabled: true, codEnabled: true, codAdvancePercent });

  it("adds delivery to what a prepaid shopper pays now", () => {
    expect(quoteCatalogPayment({ preference: "PREPAID", lines: [line(20)], shipping: 60 })).toEqual({
      preference: "PREPAID", total: 1060, amountDueNow: 1060, amountOnDelivery: 0, expectedAdvance: 0,
    });
  });

  it("keeps the COD advance on goods only and collects delivery at the door", () => {
    expect(quoteCatalogPayment({ preference: "COD", lines: [line(20)], shipping: 60 })).toEqual({
      preference: "COD", total: 1060, amountDueNow: 200, amountOnDelivery: 860, expectedAdvance: 200,
    });
    expect(quoteCatalogPayment({ preference: "COD", lines: [line(0)], shipping: 60 })).toMatchObject({ total: 1060, amountDueNow: 0, amountOnDelivery: 1060 });
    expect(quoteCatalogPayment({ preference: "COD", lines: [line(100)], shipping: 60 })).toMatchObject({ total: 1060, amountDueNow: 1000, amountOnDelivery: 60 });
  });
});

const ORG = "org-1";
const PRODUCT = "70000000-0000-4000-8000-000000000001";
const DELIVERY = { version: 1, charge: 60, freeAbove: 999, codFee: 40 };

/** Supabase stand-in: each table answers every read with one fixed result. */
function fakeDb(results: Record<string, { data: unknown; error: unknown }>) {
  const from = (table: string) => {
    const result = results[table] ?? { data: null, error: null };
    const query: Record<string, unknown> = { maybeSingle: () => Promise.resolve(result), then: (ok: (value: unknown) => unknown) => Promise.resolve(result).then(ok) };
    for (const method of ["select", "eq", "neq", "in"]) query[method] = () => query;
    return query;
  };
  return { from } as never;
}

const settingsRow = (delivery: unknown) => ({ storefront_settings: { data: { delivery }, error: null } });
const couponRow = (patch: Record<string, unknown> = {}) => ({
  storefront_coupons: { data: { id: "coupon-1", code: "SAVE100", discount_type: "FIXED", value: 100, status: "ACTIVE", ...patch }, error: null },
});

function cart(unitPrice: number) {
  return {
    lines: [{ productId: PRODUCT, title: "Lamp", sku: "L1", quantity: 1, unitPrice, prepaidEnabled: true, codEnabled: true, codAdvancePercent: 0 }],
    bundles: [],
    quoteVersion: "base-version",
    returnAvailable: true,
  } as unknown as Parameters<typeof priceStoreCart>[2];
}

describe("priceStoreCart delivery", () => {
  it("compares the free delivery amount with the total after the coupon", async () => {
    const priced = await priceStoreCart(fakeDb({ ...settingsRow(DELIVERY), ...couponRow() }), ORG, cart(1050), "PREPAID", { code: "SAVE100" });
    expect(priced.coupon).toMatchObject({ applied: true, discount: 100 });
    expect(priced.delivery).toEqual({ charge: 60, codFee: 0, total: 60, amountToFree: 49 });
    const without = await priceStoreCart(fakeDb(settingsRow(DELIVERY)), ORG, cart(1050), "PREPAID");
    expect(without.delivery.total).toBe(0);
  });

  it("returns the delivery total for both ways to pay", async () => {
    const priced = await priceStoreCart(fakeDb(settingsRow(DELIVERY)), ORG, cart(500), "PREPAID");
    expect(priced.deliveryOptions).toEqual({ PREPAID: 60, COD: 100 });
  });

  it("uses the goods total of the requested payment method for both options", async () => {
    const db = fakeDb({ ...settingsRow(DELIVERY), ...couponRow({ prepaid_only: true, auto_apply: true }) });
    expect((await priceStoreCart(db, ORG, cart(1050), "PREPAID")).deliveryOptions).toEqual({ PREPAID: 60, COD: 100 });
    expect((await priceStoreCart(db, ORG, cart(1050), "COD")).deliveryOptions).toEqual({ PREPAID: 0, COD: 40 });
  });

  it.each([[{}], [null], ["x"], [{ charge: -5 }]])("charges nothing when the saved setting is %j", async (delivery) => {
    const priced = await priceStoreCart(fakeDb(settingsRow(delivery)), ORG, cart(500), "COD");
    expect(priced.delivery.total).toBe(0);
    expect(priced.quoteVersion).toBe("base-version");
  });

  it("charges nothing for a store that has no settings row", async () => {
    expect((await priceStoreCart(fakeDb({}), ORG, cart(500), "COD")).delivery.total).toBe(0);
  });

  it("refuses to price the cart when the setting cannot be read", async () => {
    const db = fakeDb({ storefront_settings: { data: null, error: { message: "connection lost" } } });
    await expect(priceStoreCart(db, ORG, cart(500), "COD")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("changes the quote version only when delivery costs something", async () => {
    const version = async (delivery: unknown, price = 500) => (await priceStoreCart(fakeDb(settingsRow(delivery)), ORG, cart(price), "PREPAID")).quoteVersion;
    expect(await version(DELIVERY, 1200)).toBe("base-version");
    const charged = await version(DELIVERY);
    expect(charged).not.toBe("base-version");
    expect(await version(DELIVERY)).toBe(charged);
    expect(await version({ ...DELIVERY, charge: 70 })).not.toBe(charged);
    expect(await version({ ...DELIVERY, freeAbove: 1500 })).toBe(charged);
  });
});

describe("quotePublicStorePayment delivery", () => {
  const products = {
    products: {
      data: [{ id: PRODUCT, name: "Lamp", sku: "L1", price: 500, active: true, store_visible: true, prepaid_enabled: true, cod_enabled: true, cod_advance_percent: 0, inventory_balances: [{ on_hand: 5 }] }],
      error: null,
    },
  };
  const items = [{ productId: PRODUCT, quantity: 1 }];

  it("adds delivery to the total and keeps the subtotal as goods only", async () => {
    const quote = await quotePublicStorePayment(fakeDb({ ...products, ...settingsRow(DELIVERY) }), ORG, items, "COD");
    expect(quote).toMatchObject({
      subtotal: 500, discount: 0, total: 600, amountDueNow: 0, amountOnDelivery: 600,
      delivery: { charge: 60, codFee: 40, total: 100, amountToFree: 499 },
      deliveryOptions: { PREPAID: 60, COD: 100 },
    });
  });

  it("quotes a store without delivery charges as before", async () => {
    const quote = await quotePublicStorePayment(fakeDb({ ...products, ...settingsRow({}) }), ORG, items, "COD");
    expect(quote).toMatchObject({ subtotal: 500, total: 500, amountOnDelivery: 500, deliveryOptions: { PREPAID: 0, COD: 0 } });
  });
});
