import { describe, expect, it } from "vitest";
import { planPreviewFeatures } from "./plan-preview";

describe("planPreviewFeatures", () => {
  it("shows WooCommerce on Business even though it is stored near the end", () => {
    const lines = planPreviewFeatures({
      monthlyOrderLimit: 10000,
      features: [
        "Up to 10,000 orders per billing period",
        "Shopify order sync",
        "Shipment workspace",
        "Label and barcode workflows",
        "Everything in Starter",
        "Bulk shipping tools",
        "WhatsApp (Wati) notifications",
        "Custom packing labels",
        "WooCommerce order sync",
      ],
    });
    expect(lines).toEqual([
      "Up to 10,000 orders/month",
      "Shopify order sync",
      "WooCommerce order sync",
      "WhatsApp (Wati) notifications",
      "Custom packing labels",
      "Shipment workspace",
    ]);
  });

  it("never adds a missing feature, or a plan that includes itself", () => {
    const lines = planPreviewFeatures({
      slug: "starter",
      monthlyOrderLimit: 500,
      features: [
        "Up to 500 orders per billing period",
        "Shopify order sync",
        "Shipment workspace",
        "Everything in Starter",
      ],
    });
    expect(lines).toEqual(["Up to 500 orders/month", "Shopify order sync", "Shipment workspace"]);
  });
});
