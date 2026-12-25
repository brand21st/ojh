import { describe, expect, it } from "vitest";
import { deliverySettingsSchema, normalizeDelivery, parseDeliveryForm, quoteDelivery, type DeliverySettings } from "@/modules/storefront/delivery";

const settings: DeliverySettings = { version: 1, charge: 60, freeAbove: 999, codFee: 40 };
const none: DeliverySettings = { version: 1, charge: 0, freeAbove: null, codFee: 0 };

describe("quoteDelivery", () => {
  it.each([
    [998.99, "PREPAID", { charge: 60, codFee: 0, total: 60, amountToFree: 0.01 }],
    [999, "PREPAID", { charge: 0, codFee: 0, total: 0, amountToFree: null }],
    [500, "COD", { charge: 60, codFee: 40, total: 100, amountToFree: 499 }],
    [1500, "COD", { charge: 0, codFee: 40, total: 40, amountToFree: null }],
  ] as const)("goods of %d paid by %s", (goodsTotal, preference, expected) => {
    expect(quoteDelivery(settings, { goodsTotal, preference })).toEqual(expected);
  });

  it("charges nothing with the default settings", () => {
    expect(quoteDelivery(none, { goodsTotal: 500, preference: "COD" })).toEqual({ charge: 0, codFee: 0, total: 0, amountToFree: null });
  });

  it("has nothing left to unlock when delivery is never charged", () => {
    expect(quoteDelivery({ ...settings, charge: 0 }, { goodsTotal: 500, preference: "PREPAID" }).amountToFree).toBeNull();
  });

  it("always charges when there is no free delivery amount", () => {
    expect(quoteDelivery({ ...settings, freeAbove: null }, { goodsTotal: 50000, preference: "PREPAID" })).toEqual({ charge: 60, codFee: 0, total: 60, amountToFree: null });
  });

  it("adds paise without rounding drift", () => {
    expect(quoteDelivery({ ...settings, charge: 0.1, codFee: 0.2 }, { goodsTotal: 1, preference: "COD" }).total).toBe(0.3);
  });
});

describe("normalizeDelivery", () => {
  it.each([[{}], [null], [undefined], ["x"], [[]], [{ charge: -5 }], [{ ...settings, charge: "60" }], [{ ...settings, freeAbove: 0 }]])("turns %j into no charges", (value) => {
    expect(normalizeDelivery(value)).toEqual(none);
  });

  it("keeps saved settings", () => {
    expect(normalizeDelivery(settings)).toEqual(settings);
  });
});

describe("deliverySettingsSchema", () => {
  const accepts = (patch: Record<string, unknown>) => deliverySettingsSchema.safeParse({ ...settings, ...patch }).success;

  it("allows charges from 0 to 5000", () => {
    expect(accepts({ charge: 0, codFee: 5000 })).toBe(true);
    for (const value of [-1, 5000.01, Number.NaN, "60", null]) {
      expect(accepts({ charge: value })).toBe(false);
      expect(accepts({ codFee: value })).toBe(false);
    }
  });

  it("allows at most 2 decimals", () => {
    for (const value of [19.99, 0.07, 1.1, 4999.95]) expect(accepts({ charge: value, codFee: value, freeAbove: value })).toBe(true);
    for (const field of ["charge", "codFee", "freeAbove"]) expect(accepts({ [field]: 10.005 })).toBe(false);
  });

  it("needs a free delivery amount above 0, or none", () => {
    expect(accepts({ freeAbove: null })).toBe(true);
    expect(accepts({ freeAbove: 0 })).toBe(false);
    expect(accepts({ freeAbove: -1 })).toBe(false);
  });

  it("refuses a partial update instead of resetting the missing charge", () => {
    expect(deliverySettingsSchema.safeParse({ charge: 60 }).success).toBe(false);
  });
});

describe("parseDeliveryForm", () => {
  const form = { charge: "60", freeAbove: "999", codFee: "40" };

  it("reads typed amounts, with an empty free delivery amount meaning none", () => {
    expect(parseDeliveryForm(form)).toEqual({ value: settings, errors: {} });
    expect(parseDeliveryForm({ charge: " 1,250.50 ", freeAbove: " ", codFee: "" })).toEqual({ value: { version: 1, charge: 1250.5, freeAbove: null, codFee: 0 }, errors: {} });
  });

  it.each([
    ["charge", "abc", "Enter an amount in rupees, like 60."],
    ["charge", "1e3", "Enter an amount in rupees, like 60."],
    ["codFee", "9".repeat(400), "Enter an amount in rupees, like 60."],
    ["charge", "-5", "Enter 0 or more."],
    ["codFee", "5001", "Enter ₹5,000 or less."],
    ["codFee", "10.005", "Use at most 2 decimal places."],
    ["freeAbove", "0", "Enter an amount above 0, or leave it empty."],
  ])("explains a wrong %s of %s", (field, value, message) => {
    expect(parseDeliveryForm({ ...form, [field]: value })).toEqual({ value: null, errors: { [field]: message } });
  });
});
