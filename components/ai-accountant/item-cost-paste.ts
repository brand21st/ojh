/** Reads "name or SKU, cost, GST %, HSN" lines copied from Excel or typed with commas. */
import { costText, groupBy, parseCost, parseHsn, parseRate, rateText, type ItemFields } from "@/components/ai-accountant/item-cost-edits";
import type { SoldItem } from "@/modules/ai-accountant/items";

/** `loose` is a comma line whose name has no quotes, so a comma may belong to the name. */
type Row = { line: number; cells: string[]; loose: boolean };

export type PasteResult = {
  matched: Array<{ line: number; name: string; items: SoldItem[]; fields: ItemFields }>;
  unmatched: Array<{ line: number; name: string }>;
  invalid: Array<{ line: number; name: string; reason: string }>;
  /** Values that are accepted but look like a slip. */
  notes: Array<{ line: number; text: string }>;
  /** Lines with values that a later line changes. */
  replaced: Array<{ line: number; by: number; products: number }>;
  /** What each product gets, from all lines that name it. */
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
    const loose = comma && from === at;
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
    if (cells.length) rows.push({ line: start, cells, loose });
  }
  return rows;
}

function normal(text: string | null) {
  return (text ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function isHeader(cells: string[]) {
  return /cost|price|rate/i.test(cells[1] ?? "") && !/\d/.test(cells[1]!);
}

const COMMA_IN_NAME = "A name with a comma needs quotes around it.";

/** The values of a line as box text, or why it cannot be used. An empty cell leaves that value as it is. */
function readFields({ cells: [, costCell = "", rateCell = "", hsnCell = "", ...more], loose }: Row): { fields: ItemFields } | { reason: string } {
  const cost = parseCost(costCell);
  if (more.length && loose) return { reason: "error" in cost ? COMMA_IN_NAME : "More than 4 columns. Put a name or number with a comma in quotes." };
  if (more.length) return { reason: "More than 4 columns." };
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

/** A name in the sheet as one text, with the spaces around its commas taken out. */
function joined(text: string) {
  return normal(text).replace(/ ?, ?/g, ",");
}

function rateNote(rate: string | undefined) {
  const bps = Math.round(Number(rate ?? 0) * 100);
  if (bps <= 0 || bps >= 100) return null;
  return `GST is ${rate}%. ${bps <= 40 ? `Did you mean ${bps}%?` : "Is that right?"}`;
}

/** Finds the products each line is about: by SKU first, then by name, which means all its variants. */
export function matchPaste(text: string, items: SoldItem[]): PasteResult {
  const bySku = groupBy(items, (item) => normal(item.sku));
  const byName = groupBy(items, (item) => normal(item.title));
  const withComma = new Map(items.flatMap((item) => [item.title, item.sku ?? ""]).filter((name) => name.includes(",")).map((name) => [joined(name), name.trim()]));
  /** The longest name with a comma that the start of an unquoted line spells. */
  const longerName = ({ cells, loose }: Row) => {
    if (!loose) return undefined;
    for (let size = cells.length; size > 1; size -= 1) {
      const name = withComma.get(joined(cells.slice(0, size).join(",")));
      if (name) return name;
    }
  };
  const result: PasteResult = { matched: [], unmatched: [], invalid: [], notes: [], replaced: [], fills: [] };
  /** What each product has so far, and the line of each value. */
  const filled = new Map<string, { item: SoldItem; fields: ItemFields; lines: { [field in keyof ItemFields]: number } }>();
  parsePaste(text).forEach((row, index) => {
    const { line, cells } = row;
    if (index === 0 && isHeader(cells)) return;
    const name = cells[0]!;
    const refuse = (reason: string) => void result.invalid.push({ line, name, reason });
    if (!name) return refuse("No product name or SKU.");
    const found = bySku.get(normal(name)) ?? byName.get(normal(name));
    const longer = longerName(row);
    if (longer) return refuse(found ? `This can mean "${name}" or "${longer}". Put the name in quotes.` : `Put the name in quotes: "${longer}".`);
    const read = readFields(row);
    if (!found && !("reason" in read && read.reason === COMMA_IN_NAME)) return void result.unmatched.push({ line, name });
    if ("reason" in read) return refuse(read.reason);
    const { fields } = read;
    result.matched.push({ line, name, items: found!, fields });
    const note = rateNote(fields.rate);
    if (note) result.notes.push({ line, text: note });
    const replaced = new Map<number, number>();
    for (const item of found!) {
      const before = filled.get(item.itemKey);
      const named = Object.keys(fields) as Array<keyof ItemFields>;
      for (const earlier of new Set(named.flatMap((field) => before?.lines[field] ?? []))) replaced.set(earlier, (replaced.get(earlier) ?? 0) + 1);
      filled.set(item.itemKey, { item, fields: { ...before?.fields, ...fields }, lines: { ...before?.lines, ...Object.fromEntries(named.map((field) => [field, line])) } });
    }
    for (const [earlier, products] of replaced) result.replaced.push({ line: earlier, by: line, products });
  });
  result.fills = [...filled.values()].map(({ item, fields }) => ({ item, fields }));
  return result;
}
