import { describe, expect, it } from "vitest";
import { checkEdit, costText, dropSaved, fillFields, itemLabel, leaveRow, parseCost, parseHsn, parseRate, savedItem, setFields, toPayload } from "@/components/ai-accountant/item-cost-edits";
import { saveItemsSchema, type SoldItem } from "@/modules/ai-accountant/items";

const item = (extra: Partial<SoldItem> = {}): SoldItem => ({
  itemKey: "t:tee|m", title: "Tee", variant: "M", sku: null, orders: 3, quantity: 4, lastSold: "2026-12-20", hsnSac: null, rateBps: null, unitCostPaise: null, ...extra,
});

describe("reading what was typed", () => {
  it("reads rupees as whole paise", () => {
    const read = (text: string) => { const cost = parseCost(text); return "value" in cost ? cost.value : cost.error; };
    expect(["50", "50.", "1.1", "4.35", ".5", "₹ 1,250.50", "Rs. 1,00,000", "19.99", "\u00a075 ", "10000000"].map(read)).toEqual([5000, 5000, 110, 435, 50, 125050, 10000000, 1999, 7500, 1_000_000_000]);
    expect(read("")).toBeNull();
    expect(["0", "0.00", "-5"].map(read)).toEqual(Array(3).fill("Cost must be more than zero."));
    expect(["abc", ".", "1.234", "12,50", "1.2.3", "5e3"].map(read)).toEqual(Array(6).fill("Enter the cost in rupees, like 250 or 249.50."));
    expect(read("10000000.01")).toBe("Cost can be at most ₹1,00,00,000.");
  });

  it("reads GST rates and HSN codes", () => {
    const rate = (text: string) => { const r = parseRate(text); return "value" in r ? r.value : "error"; };
    expect(["", "0", "5", "18%", "0.25", "40.00", "2.5 %"].map(rate)).toEqual([null, 0, 500, 1800, 25, 4000, 250]);
    expect(["40.01", "250", "-1", "1.234", "x", "018"].map(rate)).toEqual(Array(6).fill("error"));
    const hsn = (text: string) => { const h = parseHsn(text); return "value" in h ? h.value : "error"; };
    expect(["", "6109", "6109.10", "6109 1000", "123", "123456789", "61a9"].map(hsn)).toEqual([null, "6109", "610910", "61091000", "error", "error", "error"]);
  });

  it("shows paise as rupees", () => {
    expect([5000, 5050, 1, 110].map(costText)).toEqual(["50", "50.50", "0.01", "1.10"]);
  });
});

describe("what an edit changes", () => {
  const check = (stored: Partial<SoldItem>, fields: Record<string, string>) => checkEdit(setFields({}, item(stored), fields)["t:tee|m"]!);

  it("lists only fields that differ from what is stored", () => {
    expect(check({ unitCostPaise: 5000, rateBps: 500 }, { cost: "50.00", rate: "5", hsn: "6109" })).toEqual({ changes: { hsnSac: "6109" }, errors: {} });
    expect(check({ rateBps: 500, hsnSac: "6109" }, { rate: "", hsn: "" })).toEqual({ changes: { rateBps: null, hsnSac: null }, errors: {} });
  });

  it("does not take an emptied cost as a change", () => {
    expect(check({ unitCostPaise: 5000 }, { cost: " " })).toEqual({ changes: {}, errors: {} });
  });

  it("cannot save what the server would refuse", () => {
    for (const extra of [{ itemKey: `t:${"a".repeat(800)}|` }, { itemKey: "v:1", title: "a".repeat(1001) }, { itemKey: "v:1", sku: "a".repeat(1001) }, { itemKey: "v:1", variant: "a".repeat(1001) }]) {
      const edit = { item: item(extra), cost: "50" };
      expect(checkEdit(edit)).toMatchObject({ errors: { item: expect.stringContaining("too long") } });
      expect(saveItemsSchema.safeParse({ items: [toPayload(edit, { unitCostPaise: 5000 })], appliesFrom: "today" }).success).toBe(false);
    }
    const longest = { item: item({ itemKey: `t:${"a".repeat(797)}|`, title: "a".repeat(1000), variant: "b".repeat(1000), sku: "c".repeat(1000) }), cost: "10000000", rate: "40", hsn: "12345678" };
    const { changes, errors } = checkEdit(longest);
    expect(errors).toEqual({});
    expect(saveItemsSchema.safeParse({ items: [toPayload(longest, changes)], appliesFrom: "today" }).success).toBe(true);
  });
});

describe("keeping edits", () => {
  it("drops an edit that changes nothing once the row is left", () => {
    const stored = item({ unitCostPaise: 5000 });
    expect(leaveRow(setFields({}, stored, { cost: "" }), stored.itemKey)).toEqual({});
    expect(leaveRow(setFields({}, stored, { cost: "50.0", hsn: "61" }), stored.itemKey)).toEqual({ [stored.itemKey]: { item: stored, hsn: "61" } });
    expect(fillFields({}, stored, { cost: "50" })).toEqual({});
  });

  it("keeps what was typed while the save ran", () => {
    const sent = { item: item(), cost: "50", rate: "5" };
    const key = sent.item.itemKey;
    const other = { b: { item: item({ itemKey: "b" }), cost: "1" } };
    const after = savedItem(sent.item, { unitCostPaise: 5000, rateBps: 500 });
    expect(after).toMatchObject({ unitCostPaise: 5000, rateBps: 500, hsnSac: null });
    expect(dropSaved({ [key]: { ...sent, cost: "55" }, ...other }, sent, after)).toEqual({ [key]: { item: after, cost: "55" }, ...other });
    expect(dropSaved({ [key]: { ...sent }, ...other }, sent, after)).toEqual(other);
  });
});

it("names a product by its variant and SKU", () => {
  expect(itemLabel(item({ sku: "TEE-M" }))).toBe("Tee, M, SKU TEE-M");
  expect(itemLabel(item({ title: " ", variant: null }))).toBe("Unnamed product");
});
