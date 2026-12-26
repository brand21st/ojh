import { describe, expect, it } from "vitest";
import { matchPaste, parsePaste } from "@/components/ai-accountant/item-cost-paste";
import type { SoldItem } from "@/modules/ai-accountant/items";

const item = (itemKey: string, title: string, variant: string | null = null, sku: string | null = null): SoldItem => ({
  itemKey, title, variant, sku, orders: 1, quantity: 1, lastSold: "2026-12-20", hsnSac: null, rateBps: null, unitCostPaise: null,
});
const TEE_M = item("v:1", "Blue Tee", "M", "TEE-M");
const TEE_L = item("v:2", "blue tee ", "L", "TEE-L");
const MUG = item("t:mug, large|", "Mug, large");
const INCH = item("t:\"5 inch\" nail|", '"5 inch" nail');
const ITEMS = [TEE_M, TEE_L, MUG, INCH];
const parsed = (text: string) => parsePaste(text).map(({ line, cells }) => ({ line, cells }));
const fills = (text: string) => matchPaste(text, ITEMS).fills.map((fill) => [fill.item.itemKey, fill.fields]);

describe("parsePaste", () => {
  it("splits tabs, commas, quotes and Windows line endings", () => {
    expect(parsed('Mug, large\t50\t18%\t6912\t\t\r\n\r\n"Mug, large", 1.5 ,5\r\n"a ""b""\nc"\t2')).toEqual([
      { line: 1, cells: ["Mug, large", "50", "18%", "6912"] },
      { line: 3, cells: ["Mug, large", "1.5", "5"] },
      { line: 4, cells: ['a "b"\nc', "2"] },
    ]);
  });

  it("leaves a quote that is part of a name alone", () => {
    expect(parsed('"5 inch" nail\t50\n"open\t5\nnext,6')).toEqual([
      { line: 1, cells: ['"5 inch" nail', "50"] },
      { line: 2, cells: ['"open', "5"] },
      { line: 3, cells: ["next", "6"] },
    ]);
  });
});

describe("matchPaste", () => {
  it("matches the SKU first, then the name for all its variants", () => {
    expect(fills(" tee-m ,50,5,6109\nBLUE   tee\t60")).toEqual([
      ["v:1", { cost: "60", rate: "5", hsn: "6109" }],
      ["v:2", { cost: "60" }],
    ]);
    expect(fills("BLUE tee\t60\ntee-m,50,5,6109")).toEqual([
      ["v:1", { cost: "50", rate: "5", hsn: "6109" }],
      ["v:2", { cost: "60" }],
    ]);
    // A SKU that is also another product's name belongs to the SKU.
    expect(matchPaste("TEE-M,5", [item("t:tee-m|", "TEE-M"), TEE_M]).fills.map((fill) => fill.item.itemKey)).toEqual(["v:1"]);
    expect(fills('"5 inch" nail\t2')).toEqual([[INCH.itemKey, { cost: "2" }]]);
  });

  it("skips a header line but reports any other first line it cannot read", () => {
    expect(matchPaste("name or SKU, cost, GST %, HSN\nTEE-M,50", ITEMS)).toMatchObject({ unmatched: [], invalid: [], matched: [{ line: 2 }] });
    expect(matchPaste("TEE-M,fifty", ITEMS).invalid).toEqual([{ line: 1, name: "TEE-M", reason: "Enter the cost in rupees, like 250 or 249.50." }]);
  });

  it("says why a line cannot be used, with its number", () => {
    const result = matchPaste("\nHat,50\nTEE-M,0\nTEE-M,1,250\nTEE-M,5,5,61\n,50\nTEE-M\nTEE-M,1,2,6109,9", ITEMS);
    expect(result.unmatched).toEqual([{ line: 2, name: "Hat" }]);
    expect(result.invalid.map((row) => [row.line, row.reason])).toEqual([
      [3, "Cost must be more than zero."],
      [4, "GST must be 0 to 40, like 5 or 18."],
      [5, "HSN must be 4 to 8 digits."],
      [6, "No product name or SKU."],
      [7, "No cost, GST or HSN."],
      [8, "More than 4 columns. Put a name or number with a comma in quotes."],
    ]);
    expect(result.fills).toEqual([]);
  });

  it("merges lines for the same product, and the later value wins", () => {
    const result = matchPaste("Blue Tee,50\nTEE-M,60,5\nBlue tee,,12\nTEE-L,,,6109", ITEMS);
    expect(result.replaced).toEqual([
      { line: 1, by: 2, products: 1 },
      { line: 2, by: 3, products: 1 },
    ]);
    expect(result.fills.map((fill) => fill.fields)).toEqual([{ cost: "60", rate: "12" }, { cost: "50", rate: "12", hsn: "6109" }]);
  });

  it("asks for quotes around a name with a comma", () => {
    const short = item("t:mug|", "Mug");
    const number = item("t:mug, 50|", "Mug, 50");
    const reasons = (text: string, items: SoldItem[]) => { const { invalid, fills: filled } = matchPaste(text, items); expect(filled).toEqual([]); return invalid.map((row) => row.reason); };
    expect(reasons("Mug,50 , 95", [short, number])).toEqual(['This can mean "Mug" or "Mug, 50". Put the name in quotes.']);
    expect(reasons("Mug, large, 95", [MUG])).toEqual(['Put the name in quotes: "Mug, large".']);
    expect(reasons("Hat, red, 95, 5, 6109", ITEMS)).toEqual(["A name with a comma needs quotes around it."]);
    // Quotes and tabs leave no doubt.
    expect(matchPaste('"Mug", 50, 5\nMug\t50\t5', [short, number])).toMatchObject({ invalid: [], matched: [{ items: [short] }, { items: [short] }] });
    expect(matchPaste('"Mug, 50", 95', [short, number]).fills).toEqual([{ item: number, fields: { cost: "95" } }]);
  });

  it("asks about a GST rate below 1% but keeps it", () => {
    const result = matchPaste("TEE-M,50,0.18\nTEE-L,50,0\nBlue Tee,50,1", ITEMS);
    expect(result.notes).toEqual([{ line: 1, text: "GST is 0.18%. Did you mean 18%?" }]);
    expect(matchPaste("TEE-M,50,0.18", ITEMS).fills[0]!.fields.rate).toBe("0.18");
    expect(matchPaste("TEE-M,50,0.99", ITEMS).notes).toEqual([{ line: 1, text: "GST is 0.99%. Is that right?" }]);
  });
});
