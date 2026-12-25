/** Reads "name or SKU, cost, GST %, HSN" lines copied from Excel or typed with commas. */
import { costText, groupBy, parseCost, parseHsn, parseRate, rateText, type ItemFields } from "@/components/ai-accountant/item-cost-edits";
import type { SoldItem } from "@/modules/ai-accountant/items";

type Row = { line: number; cells: string[] };

export type PasteResult = {
  matched: Array<{ line: number; name: string; items: SoldItem[]; fields: ItemFields }>;
  unmatched: Array<{ line: number; name: string }>;
  invalid: Array<{ line: number; name: string; reason: string }>;
  /** Lines whose products a later line sets again. */
  replaced: Array<{ line: number; by: number; products: number }>;
  /** What each product gets, from the last line that names it. */
  fills: Array<{ item: SoldItem; fields: ItemFields }>;
};

function quotedCell(separator: string) {
  return new RegExp(` *"([^"]*(?:""[^"]*)*)" *(?=${separator}|\\r?\\n|\\r?$)`, "y");
}

/** Rows with the line they start on. Blank rows and blank cells at the end are left out. */
export function parsePaste(text: string): Row[] {
  const rows: Row[] = [];
  let at = 0;
  let line = 1;
  while (at < text.length) {
    // A quote opens a cell only when its partner ends one. Otherwise it is part of a name, like 5" nail.
    const first = quotedCell("[,\\t]");
    first.lastIndex = at;
    const from = at + (first.exec(text)?.[0].length ?? 0);
    const lineEnd = text.indexOf("\n", from);
    const comma = !text.slice(from, lineEnd < 0 ? undefined : lineEnd).includes("\t");
    const quoted = quotedCell(comma ? "," : "\\t");
    const plain = comma ? /[^,\n]*/y : /[^\t\n]*/y;
    const start = line;
    const cells: string[] = [];
    for (;;) {
      quoted.lastIndex = plain.lastIndex = at;
      const inQuotes = quoted.exec(text);
      const raw = inQuotes?.[0] ?? plain.exec(text)![0];
      cells.push((inQuotes ? inQuotes[1]!.replace(/""/g, '"') : raw).trim());
      line += raw.split("\n").length - 1;
      at += raw.length;
      if (text[at] === "\r") at += 1;
      const separator = text[at];
      at += 1;
      if (separator === undefined || separator === "\n") break;
    }
    line += 1;
    while (cells.length && !cells.at(-1)) cells.pop();
    if (cells.length) rows.push({ line: start, cells });
  }
  return rows;
}

function normal(text: string | null) {
  return (text ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function isHeader(cells: string[]) {
  return /cost|price|rate/i.test(cells[1] ?? "") && !/\d/.test(cells[1]!);
}

/** The values of a line as box text, or why it cannot be used. An empty cell leaves that value as it is. */
function readFields([, costCell = "", rateCell = "", hsnCell = "", ...more]: string[]): { fields: ItemFields } | { reason: string } {
  if (more.some(Boolean)) return { reason: "More than 4 columns. Put a name with a comma in quotes." };
  const cost = parseCost(costCell);
  if ("error" in cost) return { reason: cost.error };
  const rate = parseRate(rateCell);
  if ("error" in rate) return { reason: rate.error };
  const hsn = parseHsn(hsnCell);
  if ("error" in hsn) return { reason: hsn.error };
  const fields: ItemFields = {};
  if (cost.value !== null) fields.cost = costText(cost.value);
  if (rate.value !== null) fields.rate = rateText(rate.value);
  if (hsn.value !== null) fields.hsn = hsn.value;
  return Object.keys(fields).length ? { fields } : { reason: "No cost, GST or HSN." };
}

/** Finds the products each line is about: by SKU first, then by name, which means all its variants. */
export function matchPaste(text: string, items: SoldItem[]): PasteResult {
  const bySku = groupBy(items, (item) => normal(item.sku));
  const byName = groupBy(items, (item) => normal(item.title));
  const result: PasteResult = { matched: [], unmatched: [], invalid: [], replaced: [], fills: [] };
  const last = new Map<string, { line: number; item: SoldItem; fields: ItemFields }>();
  parsePaste(text).forEach(({ line, cells }, index) => {
    if (index === 0 && isHeader(cells)) return;
    const name = cells[0]!;
    if (!name) return result.invalid.push({ line, name, reason: "No product name or SKU." });
    const found = bySku.get(normal(name)) ?? byName.get(normal(name));
    if (!found) return result.unmatched.push({ line, name });
    const read = readFields(cells);
    if ("reason" in read) return result.invalid.push({ line, name, reason: read.reason });
    result.matched.push({ line, name, items: found, fields: read.fields });
    const replaced = new Map<number, number>();
    for (const item of found) {
      const earlier = last.get(item.itemKey)?.line;
      if (earlier !== undefined) replaced.set(earlier, (replaced.get(earlier) ?? 0) + 1);
      last.set(item.itemKey, { line, item, fields: read.fields });
    }
    for (const [earlier, products] of replaced) result.replaced.push({ line: earlier, by: line, products });
  });
  result.fills = [...last.values()].map(({ item, fields }) => ({ item, fields }));
  return result;
}
