/** What a seller typed on the Products & costs page, and what it changes. */
import type { SoldItem } from "@/modules/ai-accountant/items";

/** The text in each box that was touched, with the product as it was at the first touch. */
export type ItemFields = { cost?: string; rate?: string; hsn?: string };
export type ItemEdit = ItemFields & {
  item: SoldItem;
  /** A save of this row has no answer yet, so `item` may be old and every value counts as a change. */
  unsure?: true;
};
/** By item key. */
export type Edits = Record<string, ItemEdit>;
export type ItemChanges = { unitCostPaise?: number; rateBps?: number | null; hsnSac?: string | null };
export type CheckedEdit = { changes: ItemChanges; errors: ItemFields & { item?: string } };
type Read<T> = { value: T | null } | { error: string };

const FIELDS = ["cost", "rate", "hsn"] as const;
/** The largest values saveItemsSchema accepts. */
const MAX_COST_PAISE = 1_000_000_000;
const MAX_KEY = 800;
const MAX_TEXT = 1000;

/** Rupees as whole paise. Commas count only where a number has them, so "12,50" is not 1,250. */
export function parseCost(text: string): Read<number> {
  const typed = text.trim().replace(/^(?:₹|rs\.?|inr)\s*/i, "");
  if (!typed) return { value: null };
  if (/^-\s*[\d.]/.test(typed)) return { error: "Cost must be more than zero." };
  const match = typed.match(/^(\d+|\d{1,3}(?:,\d{2,3})*,\d{3})?(?:\.(\d{0,2}))?$/);
  if (!match || !/\d/.test(typed)) return { error: "Enter the cost in rupees, like 250 or 249.50." };
  const paise = Number((match[1] ?? "0").replace(/,/g, "")) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (paise === 0) return { error: "Cost must be more than zero." };
  if (paise > MAX_COST_PAISE) return { error: "Cost can be at most ₹1,00,00,000." };
  return { value: paise };
}

/** A GST percentage as basis points. */
export function parseRate(text: string): Read<number> {
  const typed = text.trim().replace(/\s*%$/, "");
  if (!typed) return { value: null };
  const match = typed.match(/^(0|[1-9]\d?)(?:\.(\d{0,2}))?$/);
  const bps = match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
  return bps === null || bps > 4000 ? { error: "GST must be 0 to 40, like 5 or 18." } : { value: bps };
}

export function parseHsn(text: string): Read<string> {
  const typed = text.replace(/[\s.]/g, "");
  if (!typed) return { value: null };
  return /^\d{4,8}$/.test(typed) ? { value: typed } : { error: "HSN must be 4 to 8 digits." };
}

export function costText(paise: number) {
  return paise % 100 ? (paise / 100).toFixed(2) : String(paise / 100);
}

export function rateText(bps: number) {
  return String(bps / 100);
}

/** What the boxes show before anything is typed. */
export function storedText(item: SoldItem): Required<ItemFields> {
  return {
    cost: item.unitCostPaise === null ? "" : costText(item.unitCostPaise),
    rate: item.rateBps === null ? "" : rateText(item.rateBps),
    hsn: item.hsnSac ?? "",
  };
}

export function itemLabel(item: SoldItem) {
  return [item.title.trim() || "Unnamed product", item.variant?.trim(), item.sku?.trim() && `SKU ${item.sku.trim()}`].filter(Boolean).join(", ");
}

export function groupBy<T>(rows: T[], keyOf: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

/** The changes of one row and what is wrong with it. An emptied cost is not a change: costs are never removed. */
export function checkEdit(edit: ItemEdit): CheckedEdit {
  const { item } = edit;
  const changes: ItemChanges = {};
  const errors: CheckedEdit["errors"] = {};
  const cost = parseCost(edit.cost ?? "");
  if ("error" in cost) errors.cost = cost.error;
  else if (cost.value !== null && (edit.unsure || cost.value !== item.unitCostPaise)) changes.unitCostPaise = cost.value;
  if (edit.rate !== undefined) {
    const rate = parseRate(edit.rate);
    if ("error" in rate) errors.rate = rate.error;
    else if (edit.unsure || rate.value !== item.rateBps) changes.rateBps = rate.value;
  }
  if (edit.hsn !== undefined) {
    const hsn = parseHsn(edit.hsn);
    if ("error" in hsn) errors.hsn = hsn.error;
    else if (edit.unsure || hsn.value !== item.hsnSac) changes.hsnSac = hsn.value;
  }
  // The server would refuse it, and every product sent with it.
  const tooLong = item.itemKey.length > MAX_KEY || [item.title, item.variant, item.sku].some((text) => (text?.length ?? 0) > MAX_TEXT);
  if (tooLong && Object.keys(changes).length) errors.item = "The name of this product is too long to save.";
  return { changes, errors };
}

export function isUnsaved({ changes, errors }: CheckedEdit) {
  return Object.keys(changes).length > 0 || Object.keys(errors).length > 0;
}

export function setFields(edits: Edits, item: SoldItem, fields: ItemFields): Edits {
  return { ...edits, [item.itemKey]: { ...(edits[item.itemKey] ?? { item }), ...fields } };
}

/** Drops the fields of a row that change nothing. */
export function leaveRow(edits: Edits, key: string): Edits {
  const edit = edits[key];
  if (!edit) return edits;
  const kept = FIELDS.filter((field) => edit[field] !== undefined && isUnsaved(checkEdit({ item: edit.item, unsure: edit.unsure, [field]: edit[field] })));
  if (kept.length === FIELDS.filter((field) => edit[field] !== undefined).length) return edits;
  return keepFields(edits, key, { item: edit.item, unsure: edit.unsure }, kept);
}

/** Like setFields, for values that were not typed in the row itself. */
export function fillFields(edits: Edits, item: SoldItem, fields: ItemFields): Edits {
  return leaveRow(setFields(edits, item, fields), item.itemKey);
}

/** Forgets what was saved, but not what was typed in the row since it was sent. */
export function dropSaved(edits: Edits, sent: ItemEdit, saved: SoldItem): Edits {
  const key = sent.item.itemKey;
  const edit = edits[key];
  if (!edit) return edits;
  return leaveRow(keepFields(edits, key, { item: saved }, FIELDS.filter((field) => edit[field] !== undefined && edit[field] !== sent[field])), key);
}

/** Compares a row with what is stored now, once that is known. */
export function rebaseRow(edits: Edits, key: string, stored: SoldItem): Edits {
  const edit = edits[key];
  return edit ? leaveRow(keepFields(edits, key, { item: stored }, FIELDS.filter((field) => edit[field] !== undefined)), key) : edits;
}

function keepFields(edits: Edits, key: string, base: Pick<ItemEdit, "item" | "unsure">, fields: ReadonlyArray<keyof ItemFields>): Edits {
  const { [key]: edit, ...others } = edits;
  if (!fields.length) return others;
  const kept: ItemEdit = { ...base };
  for (const field of fields) kept[field] = edit![field];
  return { ...edits, [key]: kept };
}

export function savedItem(item: SoldItem, changes: ItemChanges): SoldItem {
  return { ...item, ...changes };
}

/** A row as the server takes it. The name always goes along: one left out is stored as empty. */
export function toPayload({ item }: ItemEdit, changes: ItemChanges) {
  return { itemKey: item.itemKey, title: item.title, variant: item.variant, sku: item.sku, ...changes };
}
