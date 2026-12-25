import { describe, expect, it } from "vitest";
import { formatOrderWindow, orderWindowRemaining, searchMatches, trendingProducts } from "@/modules/storefront/trending";
import { storeGroup, withGroup } from "@/modules/storefront/variants";
import type { StoreProduct } from "@/components/storefront/store-types";

function product(partial: Partial<StoreProduct> & { id: string; name: string }): StoreProduct {
  return {
    sku: partial.id, description: null, price: 100, compareAtPrice: null, discountPercent: null,
    imageUrls: [], onHand: 3, inStock: true, prepaidEnabled: true, codEnabled: true, ...partial,
  };
}

describe("trending search", () => {
  it("prefers in-stock best sellers and skips duplicates", () => {
    const items = [
      product({ id: "a", name: "Alpha" }),
      product({ id: "b", name: "Beta", bestSeller: true }),
      product({ id: "b", name: "Beta", bestSeller: true }),
      product({ id: "c", name: "Gamma", inStock: false }),
    ];
    expect(trendingProducts(items, 3).map((item) => item.id)).toEqual(["b", "a"]);
    expect(searchMatches(items, "alp").map((item) => item.id)).toEqual(["a"]);
  });
});

it("suggests a group whose shown size is sold out while another is not", () => {
  const sizes = [product({ id: "s", name: "Tee - S", inStock: false, onHand: 0 }), product({ id: "m", name: "Tee - M" })];
  const group = storeGroup({ id: "tee", name: "Tee", options: [{ name: "Size", values: ["s", "m"] }] }, sizes.map((item) => ({ product: item, values: { Size: item.id } })));
  expect(trendingProducts([withGroup(sizes[0], group)]).map((item) => item.id)).toEqual(["s"]);
});

it("suggests a group once, whichever of its sizes come up", () => {
  const sizes = [product({ id: "s", name: "Tee S" }), product({ id: "m", name: "Tee M" })];
  const group = storeGroup({ id: "tee", name: "Tee", options: [{ name: "Size", values: ["s", "m"] }] }, sizes.map((item) => ({ product: item, values: { Size: item.id } })));
  expect(trendingProducts([...sizes.map((item) => withGroup(item, group)), product({ id: "a", name: "Zinc" })]).map((item) => item.id)).toEqual(["m", "a"]);
});

describe("order window", () => {
  it("counts down until 6:00 pm IST and stops after that", () => {
    expect(orderWindowRemaining(new Date("2026-10-11T15:00:00+05:30"))).toBe(3 * 3600);
    expect(orderWindowRemaining(new Date("2026-10-11T18:00:00+05:30"))).toBeNull();
    expect(formatOrderWindow(3 * 3600 + 5 * 60)).toBe("3h 05m");
  });
});
