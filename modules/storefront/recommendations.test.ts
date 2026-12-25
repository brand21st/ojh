import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/api/errors";
import { quoteCatalogPayment } from "@/modules/storefront/quote";
import { pickCheckoutRecommendations, pickStoreRecommendations } from "@/modules/storefront/recommendations";
import { assertStorePublished } from "@/modules/storefront/public";
import { storeGroup, withGroup } from "@/modules/storefront/variants";
import type { StoreProduct } from "@/components/storefront/store-types";

function product(partial: Partial<StoreProduct> & { id: string; name: string }): StoreProduct {
  return {
    sku: partial.id,
    description: null,
    price: 100,
    compareAtPrice: null,
    discountPercent: null,
    imageUrls: [],
    onHand: 4,
    inStock: true,
    prepaidEnabled: true,
    codEnabled: true,
    ...partial,
  };
}

describe("store recommendations", () => {
  it("prefers configured ids then same-category fallback within a 4-item cap", () => {
    const catalog = [
      product({ id: "a", name: "A", categoryIds: ["c1"] }),
      product({ id: "b", name: "B", categoryIds: ["c1"] }),
      product({ id: "c", name: "C", categoryIds: ["c2"] }),
      product({ id: "d", name: "D", categoryIds: ["c1"] }),
      product({ id: "e", name: "E", categoryIds: ["c1"] }),
    ];
    const picked = pickStoreRecommendations(catalog, [{ product: catalog[0], quantity: 1 }], ["c"], {
      categoryIds: ["c1"],
      excludeId: "a",
      limit: 4,
    });
    expect(picked.map((item) => item.id)).toEqual(["c", "b", "d", "e"]);
  });

  it("treats every size of a group as one suggestion", () => {
    const sizes = ["s", "m"].map((id) => product({ id, name: id }));
    const tee = withGroup(sizes[0], storeGroup({ id: "tee", name: "Tee", options: [{ name: "Size", values: ["s", "m"] }] }, sizes.map((item) => ({ product: item, values: { Size: item.id } }))));
    const mug = product({ id: "mug", name: "Mug" });
    const pick = (cart: StoreProduct[], configured: string[], excludeId?: string) =>
      pickStoreRecommendations([mug, tee, { ...tee, id: "m" }], cart.map((item) => ({ product: item, quantity: 1 })), configured, { excludeId }).map((item) => item.name);
    expect(pick([], ["m"])).toEqual(["s", "Mug"]);
    expect(pick([], ["m", "s"])).toEqual(["s", "Mug"]);
    expect(pick([sizes[1]], ["s"])).toEqual(["Mug"]);
    expect(pick([], ["s"], "m")).toEqual(["Mug"]);
  });

  it("looks past items the chosen payment method cannot buy before limiting the list", () => {
    const inCart = product({ id: "cart", name: "Cart" });
    const catalog = [
      inCart,
      ...Array.from({ length: 6 }, (_, index) => product({ id: `prepaid-${index}`, name: "Prepaid only", codEnabled: false })),
      ...Array.from({ length: 7 }, (_, index) => product({ id: `cod-${index}`, name: "COD only", prepaidEnabled: false })),
    ];
    const cart = [{ product: inCart, quantity: 1 }];
    expect(pickCheckoutRecommendations(catalog, cart, "COD").map((item) => item.id)).toEqual(["cod-0", "cod-1", "cod-2", "cod-3", "cod-4", "cod-5"]);
    expect(pickCheckoutRecommendations(catalog, cart, "PREPAID")).toHaveLength(6);
    expect(pickCheckoutRecommendations(catalog, cart, "PREPAID").every((item) => item.prepaidEnabled)).toBe(true);
  });
});

describe("unpublished stores", () => {
  it("blocks public catalog access when the store is unpublished", async () => {
    const supabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { published: false }, error: null }),
          }),
        }),
      }),
    };
    await expect(assertStorePublished(supabase as never, "org-1")).rejects.toThrow(AppError);
    await expect(assertStorePublished(supabase as never, "org-1")).rejects.toThrow(/unavailable/i);
  });
});

describe("quote validation", () => {
  it("rejects mixed prepaid-ineligible carts", () => {
    expect(() =>
      quoteCatalogPayment({
        preference: "PREPAID",
        lines: [
          {
            unitPrice: 100,
            quantity: 1,
            prepaidEnabled: false,
            codEnabled: true,
            codAdvancePercent: 0,
          },
        ],
      })
    ).toThrow(/prepaid/i);
  });
});
