import { describe, expect, it } from "vitest";
import { displayOrderSource } from "@/lib/orders/store-order";

describe("displayOrderSource", () => {
  it("shows a WhatsApp-sourced order placed in the store as STORE", () => {
    expect(displayOrderSource({ source: "WHATSAPP", metadata: { storefront: { paymentPreference: "COD" } } })).toBe("STORE");
    expect(displayOrderSource({ source: "WHATSAPP", storefront_payment: "PREPAID" })).toBe("STORE");
  });

  it("keeps other WhatsApp orders as WHATSAPP", () => {
    expect(displayOrderSource({ source: "WHATSAPP", metadata: null })).toBe("WHATSAPP");
    expect(displayOrderSource({ source: "WHATSAPP", metadata: {}, storefront_payment: null })).toBe("WHATSAPP");
    expect(displayOrderSource({ source: "WHATSAPP" })).toBe("WHATSAPP");
  });

  it("does not relabel a collection link order after the customer replies YES", () => {
    // mergeWhatsappLifecycle writes metadata.storefront on every WhatsApp order it touches.
    expect(
      displayOrderSource({ source: "WHATSAPP", metadata: { storefront: { customer_confirmed_at: "2026-12-23T00:00:00Z" } } })
    ).toBe("WHATSAPP");
  });

  it("never relabels another source", () => {
    expect(displayOrderSource({ source: "SHOPIFY", metadata: { storefront: { paymentPreference: "COD" } } })).toBe("SHOPIFY");
    expect(displayOrderSource({ source: "MANUAL", storefront_payment: "COD" })).toBe("MANUAL");
    expect(displayOrderSource({ source: null })).toBe("");
  });
});
