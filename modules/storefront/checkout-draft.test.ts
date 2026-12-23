import { describe, expect, it } from "vitest";
import { checkoutDefaults, createCheckoutDraft, type CheckoutDraft } from "@/modules/storefront/checkout-draft";

const draft: CheckoutDraft = {
  values: {
    customerName: "Rahul",
    phone: "9876543210",
    line1: "12 ABC House",
    line2: "",
    city: "Kozhikode",
    state: "Kerala",
    pincode: "673001",
    paymentPreference: "COD",
    saveAddress: false,
  },
  manualFor: "9876543210",
  chosen: null,
  savedFor: null,
};

describe("checkoutDefaults", () => {
  it("starts empty with the remembered number and COD when the cart allows it", () => {
    expect(checkoutDefaults(null, { phone: "9000000000", prepaid: true, cod: true })).toMatchObject({
      customerName: "",
      phone: "9000000000",
      line1: "",
      paymentPreference: "COD",
      saveAddress: true,
    });
    expect(checkoutDefaults(null, { phone: "", prepaid: true, cod: false }).paymentPreference).toBe("PREPAID");
  });

  it("restores everything the shopper typed", () => {
    expect(checkoutDefaults(draft, { phone: "9000000000", prepaid: true, cod: true })).toEqual(draft.values);
  });

  it("drops a payment choice the cart no longer allows", () => {
    expect(checkoutDefaults(draft, { phone: "", prepaid: true, cod: false }).paymentPreference).toBe("PREPAID");
    const prepaid = { ...draft, values: { ...draft.values, paymentPreference: "PREPAID" as const } };
    expect(checkoutDefaults(prepaid, { phone: "", prepaid: false, cod: true }).paymentPreference).toBe("COD");
    expect(checkoutDefaults(prepaid, { phone: "", prepaid: true, cod: true }).paymentPreference).toBe("PREPAID");
  });
});

describe("createCheckoutDraft", () => {
  it("keeps the last save until it is cleared", () => {
    const store = createCheckoutDraft();
    expect(store.get()).toBeNull();
    store.save(draft);
    expect(store.get()).toEqual(draft);
    store.clear();
    expect(store.get()).toBeNull();
  });
});
