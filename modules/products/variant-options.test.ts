import { describe, expect, it } from "vitest";
import { catalogTitle, itemTitle, optionCombinations, suggestSku, variantGroupInputSchema } from "@/modules/products/variant-options";

const BASE = "11111111-1111-4111-8111-111111111111";
const list = (count: number, prefix = "V") => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
const variant = (values: Record<string, string>, over: Record<string, unknown> = {}) => ({
  productId: null,
  values,
  sku: `TEE-${Object.values(values).join("-")}`,
  price: 499,
  compareAtPrice: null,
  stock: 5,
  ...over,
});
const input = (over: Record<string, unknown> = {}) => ({
  baseProductId: BASE,
  name: "Cotton tee",
  options: [{ name: "Size", values: ["S", "M"] }],
  variants: [variant({ Size: "S" }, { productId: BASE }), variant({ Size: "M" })],
  expected: [{ productId: BASE, sku: "TEE", price: 499, compareAtPrice: null }],
  ...over,
});
const messages = (value: unknown) => {
  const result = variantGroupInputSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};

describe("optionCombinations", () => {
  it("lists every combination, the first option changing slowest", () => {
    expect(optionCombinations([{ name: "Size", values: ["S", "M"] }, { name: "Colour", values: ["Red", "Blue"] }])).toEqual([
      { Size: "S", Colour: "Red" },
      { Size: "S", Colour: "Blue" },
      { Size: "M", Colour: "Red" },
      { Size: "M", Colour: "Blue" },
    ]);
  });

  it("is empty without options or while an option has no values", () => {
    expect(optionCombinations([])).toEqual([]);
    expect(optionCombinations([{ name: "Size", values: ["S"] }, { name: "Colour", values: [] }])).toEqual([]);
  });
});

describe("variantGroupInputSchema", () => {
  it("trims the name, option names, values and SKUs", () => {
    const parsed = variantGroupInputSchema.parse(
      input({
        name: " Cotton tee ",
        options: [{ name: " Size ", values: [" S", "M "] }],
        variants: [variant({ " Size": "S " }, { sku: " TEE-S " }), variant({ Size: " M" }, { sku: "TEE-M" })],
      })
    );
    expect(parsed.name).toBe("Cotton tee");
    expect(parsed.options).toEqual([{ name: "Size", values: ["S", "M"] }]);
    expect(parsed.variants.map((row) => [row.values, row.sku])).toEqual([[{ Size: "S" }, "TEE-S"], [{ Size: "M" }, "TEE-M"]]);
  });

  it("accepts 3 options, 30 values and 100 variants", () => {
    const options = [{ name: "A", values: list(30) }, { name: "B", values: ["1", "2", "3", "4"] }, { name: "C", values: ["x"] }];
    const variants = optionCombinations(options).slice(0, 100).map((values) => variant(values));
    expect(messages(input({ options, variants }))).toEqual([]);
  });

  it.each([
    ["4 options", { options: list(4, "O").map((name) => ({ name, values: ["S"] })) }, "Add between 1 and 3 options, such as Size or Colour."],
    ["no options", { options: [] }, "Add between 1 and 3 options, such as Size or Colour."],
    ["31 values", { options: [{ name: "Size", values: ["S", "M", ...list(29)] }] }, "Each option needs between 1 and 30 values."],
    ["101 variants", { variants: list(101).map((v) => variant({ Size: "S" }, { sku: v })) }, "Add between 1 and 100 variants."],
    ["no variants", { variants: [] }, "Add between 1 and 100 variants."],
    ["a long option name", { options: [{ name: "x".repeat(31), values: ["S"] }] }, "Option names must be 1 to 30 characters."],
    ["a blank value", { options: [{ name: "Size", values: ["S", "M", " "] }] }, "Option values must be 1 to 60 characters."],
    ["the same option name twice", { options: [{ name: "Size", values: ["S", "M"] }, { name: " size", values: ["S"] }] }, "Two options have the same name."],
    ["the same value twice", { options: [{ name: "Size", values: ["S", "S ", "M"] }] }, "An option has the same value twice."],
    ["a missing option", { variants: [variant({})] }, "Choose one of the listed values for every option of each variant."],
    ["an extra option", { variants: [variant({ Size: "S", Fit: "Slim" })] }, "Choose one of the listed values for every option of each variant."],
    ["a value that isn't listed", { variants: [variant({ Size: "XL" })] }, "Choose one of the listed values for every option of each variant."],
    ["the same combination twice", { variants: [variant({ Size: "S" }), variant({ Size: "S " }, { sku: "B" })] }, "Two variants have the same options."],
    ["the same SKU twice", { variants: [variant({ Size: "S" }, { sku: "a" }), variant({ Size: "M" }, { sku: "A " })] }, "Two variants have the same SKU."],
    ["the same product twice", { variants: [variant({ Size: "S" }, { productId: BASE }), variant({ Size: "M" }, { productId: BASE.toUpperCase() })] }, "The same product is listed twice."],
    ["a request that does not say what was loaded", { expected: undefined }, "Refresh the page and try again."],
    ["a loaded product without its price", { expected: [{ productId: BASE, sku: "TEE", compareAtPrice: null }] }, "Refresh the page and try again."],
    ["a blank SKU", { variants: [variant({ Size: "S" }, { sku: " " })] }, "Enter a SKU of 1 to 64 characters for every variant."],
    ["a missing price", { variants: [variant({ Size: "S" }, { price: null })] }, "Enter a price of 0 or more for every variant."],
    ["a negative compare-at price", { variants: [variant({ Size: "S" }, { compareAtPrice: -1 })] }, "The compare-at price must be 0 or more."],
    ["a missing compare-at price", { variants: [variant({ Size: "S" }, { compareAtPrice: undefined })] }, "The compare-at price must be 0 or more."],
    ["part of an item in stock", { variants: [variant({ Size: "S" }, { stock: 1.5 })] }, "Stock must be a whole number, 0 or more."],
  ])("rejects %s", (_name, over, message) => {
    expect(messages(input(over))).toContain(message);
  });

  it("does not confuse combinations that join to the same text", () => {
    const options = [{ name: "A", values: ["x", "x / y"] }, { name: "B", values: ["y / z", "z"] }];
    const variants = [variant({ A: "x", B: "y / z" }, { sku: "1" }), variant({ B: "z", A: "x / y" }, { sku: "2" })];
    expect(messages(input({ options, variants }))).toEqual([]);
  });
});

describe("suggestSku", () => {
  it("adds the values and a number when the SKU is taken, ignoring case", () => {
    expect(suggestSku("TEE", { Size: "M", Colour: "Red" }, new Set())).toBe("TEE-M-RED");
    expect(suggestSku("TEE", { Size: "M", Colour: "Red" }, new Set(["tee-m-red"]))).toBe("TEE-M-RED-2");
    expect(suggestSku("TEE", { Size: "M", Colour: "Red" }, new Set(["TEE-M-RED", "tee-m-red-2"]))).toBe("TEE-M-RED-3");
  });

  it("uses letters and digits only from the values", () => {
    expect(suggestSku("TEE", { Size: "Extra large", Colour: "Café / crème" }, new Set())).toBe("TEE-EXTRA-LARGE-CAFE-CREME");
  });

  it("numbers values it cannot spell, and never returns the base SKU", () => {
    const taken = new Set<string>();
    const values = [{ Colour: "ചുവപ്പ്" }, { Colour: "നീല" }, { Colour: "★" }];
    const skus = values.map((value) => {
      const sku = suggestSku("TEE", value, taken);
      taken.add(sku.toLowerCase());
      return sku;
    });
    expect(skus).toEqual(["TEE-2", "TEE-3", "TEE-4"]);
    expect(suggestSku("TEE", { Size: "M", Colour: "നീല" }, new Set())).toBe("TEE-M");
    expect(suggestSku(" ", { Colour: "നീല" }, new Set())).toBe("ITEM-2");
  });

  it("falls back to ITEM when nothing usable is left of the base", () => {
    expect(suggestSku("-", { Colour: "നീല" }, new Set())).toBe("ITEM");
    expect(suggestSku("-", { Colour: "നീല" }, new Set(["item"]))).toBe("ITEM-2");
    expect(suggestSku("- -", { Size: "M" }, new Set(["ITEM-M"]))).toBe("ITEM-M-2");
    expect(suggestSku("-".repeat(64) + "TEE", { Size: "x".repeat(60) }, new Set())).toBe(`ITEM-${"X".repeat(40)}`);
  });

  it("stays within 64 characters and unique when everything is long", () => {
    const taken = new Set<string>();
    for (const base of ["B".repeat(64), "😀".repeat(32), "TEE"]) {
      for (let i = 0; i < 120; i += 1) {
        const sku = suggestSku(base, { Size: "x".repeat(60), Colour: "y".repeat(60), Fit: "z".repeat(60) }, taken);
        expect(sku.length).toBeLessThanOrEqual(64);
        expect(sku.isWellFormed()).toBe(true);
        expect(sku).toBe(sku.trim());
        expect(taken.has(sku.toLowerCase())).toBe(false);
        taken.add(sku.toLowerCase());
      }
    }
  });

  it("shortens a long base before the values", () => {
    expect(suggestSku("B".repeat(64), { Size: "M" }, new Set())).toBe(`${"B".repeat(62)}-M`);
  });
});

describe("item titles", () => {
  const group = { name: "Cotton Tee", options: [{ name: "Size", values: ["S", "M"] }, { name: "Colour", values: ["Red"] }] };

  it("follows the group's option order and leaves other products alone", () => {
    expect(itemTitle({ name: "old", group, optionValues: { Colour: "Red", Size: "M" } })).toBe("Cotton Tee - M / Red");
    expect(itemTitle({ name: " Mug - ", group: null, optionValues: { Size: "M" } })).toBe(" Mug - ");
    expect(itemTitle({ name: "Mug" })).toBe("Mug");
    expect(catalogTitle({ name: "Mug", group_id: null, option_values: {} })).toBe("Mug");
  });

  it("shortens the group name, never the choice", () => {
    const [size, colour] = ["x".repeat(60), "y".repeat(60)];
    const title = itemTitle({ name: "old", group: { ...group, name: "😀".repeat(100) }, optionValues: { Size: size, Colour: colour } });
    expect(title.length).toBeLessThanOrEqual(200);
    expect(title.isWellFormed()).toBe(true);
    expect(title.endsWith(`😀 - ${size} / ${colour}`)).toBe(true);
  });
});
