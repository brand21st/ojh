import { describe, expect, it } from "vitest";
import {
  addMissing,
  addOption,
  addValues,
  applyFirstPrice,
  buildPayload,
  editorFromGroup,
  editorFromProduct,
  isChanged,
  leavingProducts,
  listedRows,
  missingCombinations,
  moveProduct,
  newlyLeaving,
  removeOption,
  removeRow,
  removeValue,
  renameOption,
  renameValue,
  rowLabel,
  setDraft,
  updateRow,
  validateEditor,
  type EditorState,
} from "@/app/(site)/dashboard/inventory/variant-editor-state";
import { variantGroupInputSchema } from "@/modules/products/variant-options";

const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const TEE = { id: id(1), name: "Cotton tee", sku: "TEE", price: 499, compareAtPrice: 699, onHand: 10 };
const list = (count: number, prefix = "V") => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);

const labels = (state: EditorState) => listedRows(state).map((row) => rowLabel(state, row));
const row = (state: EditorState, label: string) => listedRows(state).find((item) => rowLabel(state, item) === label)!;
const option = (state: EditorState, name: string) => state.options.find((item) => item.name === name)!;
const value = (state: EditorState, name: string, text: string) => option(state, name).values.find((item) => item.text === text)!;
const add = (state: EditorState, name: string, ...texts: string[]) => addValues(state, option(state, name).id, texts).state;
const drop = (state: EditorState, name: string, text: string) => removeValue(state, option(state, name).id, value(state, name, text).id);

/** Cotton tee as S/M by Red/Blue, not saved yet. */
function newTee() {
  let state = add(editorFromProduct(TEE), "Size", "S", "M");
  state = addOption(state);
  return add(state, "Colour", "Red", "Blue");
}
/** A saved group: S, M in Red; S in Blue. M / Blue is not sold. */
function savedTee(base = id(1)) {
  const variant = (n: number, Size: string, Colour: string) => ({
    productId: id(n), name: `Tee ${Size} ${Colour}`, values: { Size, Colour }, sku: `TEE-${Size}-${Colour.toUpperCase()}`, price: 499, compareAtPrice: null, stock: n,
  });
  return editorFromGroup(
    { id: id(9), name: "Cotton tee", options: [{ name: "Size", values: ["S", "M"] }, { name: "Colour", values: ["Red", "Blue"] }], variants: [variant(1, "S", "Red"), variant(2, "S", "Blue"), variant(3, "M", "Red")] },
    base
  );
}

describe("starting from one product", () => {
  it("gives the product the first combination and fills in the others", () => {
    const state = newTee();
    expect(labels(state)).toEqual(["S / Red", "S / Blue", "M / Red", "M / Blue"]);
    expect(listedRows(state).map((item) => [item.productId, item.sku, item.price, item.compareAtPrice, item.stock])).toEqual([
      [id(1), "TEE", "499", "699", "10"],
      [null, "TEE-S-BLUE", "499", "699", "0"],
      [null, "TEE-M-RED", "499", "699", "0"],
      [null, "TEE-M-BLUE", "499", "699", "0"],
    ]);
    expect(leavingProducts(state)).toEqual([]);
  });

  it("moves the product to another combination, taking its SKU, price and stock along", () => {
    let state = newTee();
    state = updateRow(state, row(state, "S / Red").id, { price: "450" });
    state = moveProduct(state, id(1), row(state, "M / Blue").id);
    expect(row(state, "M / Blue")).toMatchObject({ productId: id(1), sku: "TEE", price: "450", stock: "10" });
    expect(row(state, "S / Red")).toMatchObject({ productId: null, sku: "TEE-S-RED", price: "499", stock: "0" });
    expect(labels(state)).toHaveLength(4);
  });

  it("keeps the product when its value, option or row is removed", () => {
    let state = drop(newTee(), "Size", "S");
    expect(labels(state)).toEqual(["M / Red", "M / Blue"]);
    expect(row(state, "M / Red")).toMatchObject({ productId: id(1), sku: "TEE" });
    state = removeOption(state, option(state, "Size").id);
    expect(row(state, "Red").productId).toBe(id(1));
    state = drop(drop(state, "Colour", "Red"), "Colour", "Blue");
    expect(listedRows(state).map((item) => item.productId)).toEqual([id(1)]);
    expect(removeRow(state, listedRows(state)[0].id)).toBe(state);
    expect(labels(add(state, "Colour", "Green"))).toEqual(["Green"]);
  });
});

describe("changing options", () => {
  it("adds rows for a new value and keeps what was typed", () => {
    let state = newTee();
    state = updateRow(state, row(state, "M / Blue").id, { sku: "MINE", price: "555", stock: "7" });
    state = add(state, "Size", "L");
    expect(labels(state)).toEqual(["S / Red", "S / Blue", "M / Red", "M / Blue", "L / Red", "L / Blue"]);
    expect(row(state, "M / Blue")).toMatchObject({ sku: "MINE", price: "555", stock: "7" });
    expect(row(state, "L / Red").sku).toBe("TEE-L-RED");
  });

  it("keeps product, SKU, price and stock when an option or value is renamed", () => {
    const before = savedTee();
    let state = renameOption(before, option(before, "Colour").id, "Shade");
    state = renameValue(state, option(state, "Shade").id, value(state, "Shade", "Red").id, "Crimson");
    expect(labels(state)).toEqual(["S / Crimson", "S / Blue", "M / Crimson"]);
    expect(buildPayload(state).variants[0]).toEqual({
      productId: id(1), values: { Size: "S", Shade: "Crimson" }, sku: "TEE-S-RED", price: 499, compareAtPrice: null, stock: 1,
    });
    expect(leavingProducts(state)).toEqual([]);
  });

  it("brings typed rows and saved products back when a removed value is added again", () => {
    let state = savedTee();
    state = updateRow(state, row(state, "S / Blue").id, { price: "555" });
    state = drop(state, "Colour", "Blue");
    expect(leavingProducts(state)).toEqual([{ productId: id(2), name: "Tee S Blue", sku: "TEE-S-BLUE" }]);
    state = add(state, "Colour", "Blue");
    expect(row(state, "S / Blue")).toMatchObject({ productId: id(2), price: "555" });
    expect(leavingProducts(state)).toEqual([]);
  });

  it("puts saved products under the first value of a new option, and back when it goes", () => {
    let state = addOption(savedTee());
    const third = state.options[2];
    state = addValues(renameOption(state, third.id, "Fit"), third.id, ["Slim", "Loose"]).state;
    expect(row(state, "S / Red / Slim").productId).toBe(id(1));
    expect(row(state, "S / Red / Loose").productId).toBeNull();
    state = drop(state, "Fit", "Slim");
    expect(row(state, "S / Red / Loose").productId).toBe(id(1));
    state = drop(state, "Fit", "Loose");
    expect(labels(state)).toEqual(["S / Red", "S / Blue", "M / Red"]);
    expect(leavingProducts(state)).toEqual([]);
  });

  it("lists the saved products that leave when an option is removed, keeping the opened one", () => {
    const before = savedTee(id(2));
    const after = removeOption(before, option(before, "Colour").id);
    expect(labels(after)).toEqual(["S", "M"]);
    expect(row(after, "S").productId).toBe(id(2));
    expect(newlyLeaving(before, after).map((item) => item.productId)).toEqual([id(1)]);
    expect(newlyLeaving(after, after)).toEqual([]);
  });

  it("splits nothing itself but refuses repeats, long values and more than 30", () => {
    const state = newTee();
    const size = option(state, "Size").id;
    expect(addValues(state, size, ["s", " XL "])).toMatchObject({ rejected: ["s"], error: "S is already listed." });
    expect(option(addValues(state, size, ["s", " XL "]).state, "Size").values.map((item) => item.text)).toEqual(["S", "M", "XL"]);
    expect(addValues(state, size, ["x".repeat(61)]).error).toBe("Option values must be 1 to 60 characters.");
    const one = add(editorFromProduct(TEE), "Size", ...list(30));
    expect(addValues(one, one.options[0].id, ["Extra"])).toMatchObject({ rejected: ["Extra"], error: "Each option needs between 1 and 30 values." });
  });

  it("does not add rows past 100, and leaves those combinations to be added one by one", () => {
    let state = add(editorFromProduct(TEE), "Size", ...list(10, "S"));
    state = add(addOption(state), "Colour", ...list(10, "C"));
    expect(listedRows(state)).toHaveLength(100);
    const result = addValues(state, option(state, "Colour").id, ["C11"]);
    expect(result.error).toBe("C11 would make 110 variants and the most is 100, so its combinations were not added. Add the ones you sell from the list below.");
    expect(result.rejected).toEqual([]);
    expect(listedRows(result.state)).toHaveLength(100);
    expect(missingCombinations(result.state)).toHaveLength(10);
    expect(new Set(listedRows(state).map((item) => item.sku.toLowerCase())).size).toBe(100);
  });
});

describe("single combinations", () => {
  it("removes one and adds it back with what was typed", () => {
    let state = newTee();
    state = updateRow(state, row(state, "M / Blue").id, { stock: "4" });
    state = removeRow(state, row(state, "M / Blue").id);
    expect(labels(state)).toEqual(["S / Red", "S / Blue", "M / Red"]);
    const missing = missingCombinations(state);
    expect(missing.map((item) => item.label)).toEqual(["M / Blue"]);
    state = addMissing(state, missing[0].key);
    expect(row(state, "M / Blue").stock).toBe("4");
    expect(missingCombinations(state)).toEqual([]);
  });

  it("offers combinations the saved group never had, with a SKU from the group's base", () => {
    let state = savedTee();
    const missing = missingCombinations(state);
    expect(missing.map((item) => item.label)).toEqual(["M / Blue"]);
    state = addMissing(state, missing[0].key);
    expect(row(state, "M / Blue")).toMatchObject({ productId: null, sku: "TEE-M-BLUE", price: "499", stock: "0" });
  });

  it("does not suggest the SKU of a product that is leaving the group", () => {
    let state = savedTee();
    state = removeOption(state, option(state, "Colour").id);
    state = add(addOption(state), "Colour", "Red", "Blue");
    expect(row(state, "S / Blue").sku).toBe("TEE-S-BLUE-2");
  });
});

describe("saving", () => {
  it("builds input the API accepts, with numbers and a null MRP when empty", () => {
    let state = newTee();
    state = updateRow(state, row(state, "S / Blue").id, { price: " 549.50 ", compareAtPrice: "", stock: "3" });
    const payload = buildPayload(state);
    expect(variantGroupInputSchema.safeParse(payload).success).toBe(true);
    expect(payload).toMatchObject({ baseProductId: id(1), name: "Cotton tee", options: [{ name: "Size", values: ["S", "M"] }, { name: "Colour", values: ["Red", "Blue"] }] });
    expect(payload.variants[1]).toEqual({ productId: null, values: { Size: "S", Colour: "Blue" }, sku: "TEE-S-BLUE", price: 549.5, compareAtPrice: null, stock: 3 });
    expect(validateEditor(state)).toBeNull();
  });

  it("copies the first price to every row and leaves the MRP alone", () => {
    let state = newTee();
    state = updateRow(state, listedRows(state)[0].id, { price: "399" });
    state = updateRow(state, listedRows(state)[2].id, { compareAtPrice: "800" });
    state = applyFirstPrice(state);
    expect(listedRows(state).map((item) => item.price)).toEqual(["399", "399", "399", "399"]);
    expect(listedRows(state)[2].compareAtPrice).toBe("800");
  });

  it("puts each problem next to its field", () => {
    let state = newTee();
    const [first, second, third, fourth] = listedRows(state);
    state = updateRow(state, first.id, { price: "" });
    state = updateRow(state, second.id, { compareAtPrice: "abc", stock: "1.5" });
    state = updateRow(state, third.id, { sku: "same" });
    state = updateRow(state, fourth.id, { sku: " SAME" });
    state = { ...state, name: " " };
    const size = option(state, "Size");
    state = renameValue(state, size.id, size.values[1].id, " ");
    state = setDraft(state, option(state, "Colour").id, "Gre");
    const errors = validateEditor(state)!;
    expect(errors.name).toBe("Enter a name between 1 and 200 characters.");
    expect(errors.rows[first.id].price).toBe("Enter a price of 0 or more for every variant.");
    expect(errors.rows[second.id]).toMatchObject({ compareAtPrice: "The compare-at price must be 0 or more.", stock: "Stock must be a whole number, 0 or more." });
    expect(errors.rows[third.id].sku).toBe("Two variants have the same SKU.");
    expect(errors.rows[fourth.id].sku).toBe("Two variants have the same SKU.");
    expect(errors.options[size.id]).toMatchObject({ values: "Option values must be 1 to 60 characters.", valueIds: [size.values[1].id] });
    expect(errors.options[option(state, "Colour").id].draft).toBe("Add this value or clear it before saving.");
  });

  it("finds repeated option names and values, and options without values", () => {
    let state = addOption(newTee());
    const third = state.options[2];
    expect(validateEditor(state)!.options[third.id].values).toBe("Each option needs between 1 and 30 values.");
    state = renameOption(state, third.id, " size ");
    expect(validateEditor(state)!.options[third.id].name).toBe("Two options have the same name.");
    const colour = option(state, "Colour");
    state = renameValue(state, colour.id, colour.values[1].id, "Red ");
    expect(validateEditor(state)!.options[colour.id]).toMatchObject({ values: "An option has the same value twice.", valueIds: [colour.values[1].id] });
  });

  it("needs at least one variant", () => {
    let state = savedTee();
    for (const item of listedRows(state)) state = removeRow(state, item.id);
    expect(validateEditor(state)!.general).toBe("Add between 1 and 100 variants.");
  });

  it("knows when something was typed or changed back", () => {
    const start = savedTee();
    expect(isChanged(start, start)).toBe(false);
    const typed = updateRow(start, listedRows(start)[0].id, { price: "1" });
    expect(isChanged(start, typed)).toBe(true);
    expect(isChanged(start, updateRow(typed, listedRows(start)[0].id, { price: "499" }))).toBe(false);
    expect(isChanged(start, setDraft(start, start.options[0].id, "X"))).toBe(true);
    expect(isChanged(start, removeRow(start, listedRows(start)[1].id))).toBe(true);
  });
});
