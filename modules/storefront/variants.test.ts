import { describe, expect, it } from "vitest";
import type { StoreGroup, StoreProduct } from "@/components/storefront/store-types";
import {
  cardIds,
  cardInStock,
  cardName,
  cartProduct,
  catalogCard,
  choiceNote,
  collapseGroups,
  findVariant,
  hasVariants,
  inStockCard,
  nearestVariant,
  optionState,
  priceLabel,
  priceRange,
  selectVariant,
  storeGroup,
  summaryCard,
  variantLabel,
  withGroup,
} from "@/modules/storefront/variants";

const OPTIONS = [
  { name: "Size", values: ["S", "M", "L"] },
  { name: "Colour", values: ["Red", "Blue"] },
];

function product(id: string, patch: Partial<StoreProduct> = {}): StoreProduct {
  return {
    id, slug: id, name: id, sku: id.toUpperCase(), description: `About ${id}`, price: 499, compareAtPrice: null, discountPercent: null,
    weightGrams: 200, imageUrls: [`${id}.jpg`], onHand: 5, inStock: true, prepaidEnabled: true, codEnabled: true,
    codAdvancePercent: 0, returnAvailable: true, lowStockThreshold: 3, categoryIds: ["tops"], upsellIds: ["mug"], ...patch,
  };
}

const teeS = product("tee-S");
const teeM = product("tee-M", { price: 599, compareAtPrice: 799, discountPercent: 25, onHand: 0, inStock: false, imageUrls: [], codEnabled: false, codAdvancePercent: 20, categoryIds: ["other"] });
const teeL = product("tee-L");
const group = storeGroup({ id: "tee", name: "Tee", options: OPTIONS }, [
  { product: teeS, values: { Size: "S", Colour: "Red" } },
  { product: teeM, values: { Size: "M", Colour: "Red" } },
  { product: teeL, values: { Size: "L", Colour: "Blue" } },
]) as StoreGroup;
const [small, medium, large] = group.variants;
const card = withGroup(teeS, group);
const listCard = summaryCard(card);
const mug = product("mug", { price: 250 });

describe("store groups", () => {
  it("carries only the fields a variant needs", () => {
    expect(Object.keys(small).sort()).toEqual([
      "codAdvancePercent", "codEnabled", "compareAtPrice", "discountPercent", "id", "imageUrls", "inStock", "lowStockThreshold", "name", "onHand",
      "prepaidEnabled", "price", "returnAvailable", "sku", "slug", "values", "weightGrams",
    ]);
    expect(medium).toMatchObject({ id: "tee-M", price: 599, values: { Size: "M", Colour: "Red" }, imageUrls: [] });
  });

  it("shortens a card for lists, keeping what a card shows", () => {
    expect(listCard).toEqual({ ...teeS, group: { id: "tee", name: "Tee", minPrice: 499, maxPrice: 599, variantIds: ["tee-S", "tee-M", "tee-L"], inStock: true, optionCount: 2 } });
    expect(summaryCard(listCard)).toEqual(listCard);
    expect(summaryCard(mug)).toBe(mug);
    expect(card.group.variants).toHaveLength(3);
    expect([hasVariants(card), hasVariants(listCard), hasVariants(mug)]).toEqual([true, false, false]);
    expect([cardName(listCard), cardIds(listCard), priceRange(listCard)]).toEqual([cardName(card), cardIds(card), priceRange(card)]);
    expect(collapseGroups([listCard, card, mug]).map((item) => item.id)).toEqual(["tee-S", "mug"]);
    expect(cartProduct(listCard)).toEqual(teeS);
  });

  it("makes no group from fewer than two visible variants", () => {
    expect(storeGroup({ id: "tee", name: "Tee", options: OPTIONS }, [{ product: teeS, values: { Size: "S", Colour: "Red" } }])).toBeNull();
    expect(storeGroup({ id: "tee", name: "Tee", options: OPTIONS }, [])).toBeNull();
    expect(withGroup(teeS, null)).toBe(teeS);
    expect("group" in withGroup(teeS, undefined)).toBe(false);
  });

  it("drops option values no variant uses and values of options the group no longer has", () => {
    const two = storeGroup({ id: "tee", name: "Tee", options: [...OPTIONS, { name: "Fit", values: ["Slim"] }] }, [
      { product: teeS, values: { Size: "S", Colour: "Red", Old: "x" } },
      { product: teeL, values: { Size: "L", Colour: "Red" } },
    ]);
    expect(two?.options).toEqual([{ name: "Size", values: ["S", "L"] }, { name: "Colour", values: ["Red"] }]);
    expect(two?.variants[0].values).toEqual({ Size: "S", Colour: "Red" });
  });

  it("keeps one card per group, in the first place it appears", () => {
    expect(collapseGroups([card, mug, withGroup(teeM, group)]).map((item) => item.id)).toEqual(["tee-S", "mug"]);
    const plain = [mug, teeS, mug];
    expect(collapseGroups(plain)).toEqual(plain);
  });

  it("names the card after the group and gives its price range", () => {
    expect([cardName(card), cardName(mug)]).toEqual(["Tee", "mug"]);
    expect(priceRange(card)).toEqual({ min: 499, max: 599 });
    expect(priceRange(mug)).toEqual({ min: 250, max: 250 });
  });

  it("knows every product a card stands for", () => {
    expect(cardIds(card)).toEqual(["tee-S", "tee-M", "tee-L"]);
    expect(cardIds(mug)).toEqual(["mug"]);
  });

  it("switches a card to a variant but keeps its description, categories and group", () => {
    const chosen = selectVariant(card, large);
    expect(chosen).toMatchObject({ id: "tee-L", slug: "tee-L", name: "tee-L", sku: "TEE-L", description: "About tee-S", categoryIds: ["tops"], upsellIds: ["mug"], imageUrls: ["tee-L.jpg"] });
    expect(chosen.group).toBe(group);
    expect(chosen).not.toHaveProperty("values");
    expect(selectVariant(card, medium)).toMatchObject({ price: 599, compareAtPrice: 799, discountPercent: 25, onHand: 0, inStock: false, codEnabled: false, codAdvancePercent: 20 });
  });

  it("shows a variant without photos with the first photos of its group", () => {
    expect(selectVariant(card, medium).imageUrls).toEqual(["tee-S.jpg"]);
    expect(withGroup(teeM, group).imageUrls).toEqual(["tee-S.jpg"]);
    const bare = { ...group, variants: group.variants.map((variant) => ({ ...variant, imageUrls: [] })) };
    expect(selectVariant(withGroup(teeM, bare), bare.variants[0]).imageUrls).toEqual([]);
  });

  it("shows an in-stock variant when the card's own is sold out", () => {
    expect(inStockCard(withGroup(teeM, group)).id).toBe("tee-S");
    expect(inStockCard(withGroup(teeL, group)).id).toBe("tee-L");
    const soldOut = { ...group, variants: group.variants.map((variant) => ({ ...variant, inStock: false })) };
    expect(inStockCard(withGroup(teeM, soldOut)).id).toBe("tee-M");
    expect(inStockCard(mug)).toBe(mug);
  });

  it("shows the first in-stock variant where nobody chose one, like the catalogue", () => {
    expect(catalogCard(withGroup(teeL, group)).id).toBe("tee-S");
    const from = (stock: boolean[]) => catalogCard(withGroup(teeS, { ...group, variants: group.variants.map((variant, i) => ({ ...variant, inStock: stock[i] })) })).id;
    expect(from([false, false, true])).toBe("tee-L");
    expect(from([false, false, false])).toBe("tee-S");
    expect(catalogCard(mug)).toBe(mug);
  });

  it("sells a card while any of its variants is in stock", () => {
    expect(cardInStock(summaryCard(withGroup(teeM, group)))).toBe(true);
    const soldOut = storeGroup({ id: "tee", name: "Tee", options: OPTIONS }, ["S", "M"].map((Size) => ({ product: { ...teeM, id: Size }, values: { Size } })))!;
    expect(soldOut).toMatchObject({ inStock: false, optionCount: 1 });
    expect(cardInStock(summaryCard(withGroup(teeM, soldOut)))).toBe(false);
    expect([cardInStock(mug), cardInStock(teeM)]).toEqual([true, false]);
  });

  it("keeps each variant's own low-stock threshold", () => {
    const own = storeGroup({ id: "tee", name: "Tee", options: OPTIONS }, [{ product: teeS, values: { Size: "S" } }, { product: { ...teeL, lowStockThreshold: 12 }, values: { Size: "L" } }])!;
    expect(selectVariant(withGroup(teeS, own), own.variants[1]).lowStockThreshold).toBe(12);
  });

  it("names a cart line after the group and the choice, not the product", () => {
    expect([cartProduct(card), cartProduct(selectVariant(card, medium)), cartProduct(withGroup(teeL, group))].map((line) => line.name)).toEqual([
      "Tee - S / Red", "Tee - M / Red", "Tee - L / Blue",
    ]);
    const line = cartProduct(card);
    expect(cartProduct(line)).toBe(line);
    expect(cartProduct(mug)).toBe(mug);
  });

  it("puts a plain product in the cart", () => {
    const line = cartProduct(selectVariant(card, large));
    expect(line).toMatchObject({ id: "tee-L", price: 499 });
    expect("group" in line).toBe(false);
    expect(card.group).toBe(group);
  });

  it("finds a variant only when every option matches", () => {
    expect(findVariant(group, { Size: "M", Colour: "Red" })?.id).toBe("tee-M");
    expect(findVariant(group, { Size: "M", Colour: "Blue" })).toBeNull();
    expect(findVariant(group, { Size: "M" })).toBeNull();
  });

  it("marks missing combinations and sold-out ones", () => {
    expect(optionState(group, { Size: "S", Colour: "Red" }, "Size")).toEqual([
      { value: "S", exists: true, inStock: true },
      { value: "M", exists: true, inStock: false },
      { value: "L", exists: false, inStock: false },
    ]);
    expect(optionState(group, { Size: "L" }, "Colour")).toEqual([
      { value: "Red", exists: false, inStock: false },
      { value: "Blue", exists: true, inStock: true },
    ]);
    expect(optionState(group, {}, "Colour").map((state) => state.inStock)).toEqual([true, true]);
    expect(optionState(group, {}, "Fit")).toEqual([]);
  });

  it("moves to the closest combination that keeps the option just chosen", () => {
    const pick = (values: Record<string, string>, option: string) => nearestVariant(group, values, option)?.id;
    expect(pick({ Size: "M", Colour: "Red" }, "Size")).toBe("tee-M");
    expect(pick({ Size: "L", Colour: "Red" }, "Size")).toBe("tee-L");
    expect(pick({ Size: "S", Colour: "Blue" }, "Colour")).toBe("tee-L");
    // Two reds are equally close: the one in stock wins.
    expect(pick({ Size: "L", Colour: "Red" }, "Colour")).toBe("tee-S");
    expect(pick({ Size: "XL", Colour: "Red" }, "Size")).toBeUndefined();
  });

  it("says which other choices a move changed", () => {
    const shirt = storeGroup({ id: "shirt", name: "Shirt", options: [...OPTIONS, { name: "Fit", values: ["Slim", "Regular"] }] }, [
      ["S", "Red", "Slim"], ["M", "Blue", "Regular"], ["L", "Red", "Regular"], ["L", "Blue", "Slim"],
    ].map(([Size, Colour, Fit]) => ({ product: product([Size, Colour, Fit].join("-")), values: { Size, Colour, Fit } })))!;
    const from = { Size: "S", Colour: "Red", Fit: "Slim" };
    const note = (id: string) => choiceNote(shirt, from, shirt.variants.find((variant) => variant.id === id)!, "Size");
    expect(choiceNote(group, { Size: "S", Colour: "Red" }, large, "Size")).toBe("Red isn't available in L. Changed to Blue.");
    expect(note("M-Blue-Regular")).toBe("Red and Slim aren't available in M. Changed to Blue and Regular.");
    // Red does come in L, but not in Slim.
    expect(note("L-Blue-Slim")).toBe("Red isn't available in L / Slim. Changed to Blue.");
    expect(choiceNote(group, { Size: "S", Colour: "Red" }, medium, "Size")).toBe("");
  });

  it("names a choice and a price", () => {
    expect(variantLabel(group, medium)).toBe("M / Red");
    expect([priceLabel(listCard), priceLabel(mug)]).toEqual(["From ₹499", "₹250"]);
    expect(priceLabel({ ...listCard, group: { ...listCard.group!, maxPrice: 499 } })).toBe("₹499");
  });
});
