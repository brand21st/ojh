import { describe, expect, it } from "vitest";
import type { StoreProduct } from "@/components/storefront/store-types";
import { canonicalProductSlug, productStructuredData } from "@/modules/storefront/host-seo";
import { storeGroup, withGroup } from "@/modules/storefront/variants";

const url = (slug: string) => `https://demo.postbus.in/products/${slug}`;

function product(id: string, patch: Partial<StoreProduct> = {}): StoreProduct {
  return {
    id, slug: id, name: `Tee - ${id}`, sku: `TEE-${id}`, description: "Soft tee", price: 499, compareAtPrice: null, discountPercent: null,
    imageUrls: ["tee.jpg"], onHand: 5, inStock: true, prepaidEnabled: true, codEnabled: true, ...patch,
  };
}
function grouped(shown: string, members: StoreProduct[]) {
  const group = storeGroup(
    { id: "tee", name: "Tee", options: [{ name: "Size", values: members.map((member) => member.id) }] },
    members.map((member) => ({ product: member, values: { Size: member.id } }))
  );
  return withGroup(members.find((member) => member.id === shown)!, group);
}

describe("product search data", () => {
  it("offers a plain product at its price", () => {
    expect(productStructuredData(product("mug", { inStock: false, description: null }), "mug", url)).toEqual({
      "@context": "https://schema.org", "@type": "Product", name: "Tee - mug", description: undefined, image: ["tee.jpg"], sku: "TEE-mug",
      offers: { "@type": "Offer", priceCurrency: "INR", price: 499, availability: "https://schema.org/OutOfStock", url: url("mug") },
    });
  });

  it("gives the price range when variants cost different amounts", () => {
    const item = grouped("m", [product("s", { inStock: false }), product("m", { price: 599, inStock: false }), product("l", { price: 549.5 })]);
    expect(productStructuredData(item, "m", url)).toMatchObject({
      name: "Tee", sku: undefined,
      offers: { "@type": "AggregateOffer", priceCurrency: "INR", lowPrice: 499, highPrice: 599, offerCount: 3, availability: "https://schema.org/InStock", url: url("s") },
    });
    const soldOut = grouped("s", [product("s", { inStock: false }), product("m", { price: 599, inStock: false })]);
    expect(productStructuredData(soldOut, "s", url).offers.availability).toBe("https://schema.org/OutOfStock");
  });

  it("offers the variant on the page when all cost the same", () => {
    const item = grouped("m", [product("s"), product("m", { inStock: false })]);
    expect(productStructuredData(item, "m", url)).toMatchObject({
      name: "Tee - m", sku: "TEE-m", offers: { "@type": "Offer", price: 499, availability: "https://schema.org/OutOfStock", url: url("m") },
    });
  });

  it("points every variant at the first visible one", () => {
    const item = grouped("l", [product("s", { slug: "" }), product("m"), product("l")]);
    expect(canonicalProductSlug(item, "l")).toBe("m");
    expect(canonicalProductSlug(product("mug"), "mug")).toBe("mug");
  });
});
