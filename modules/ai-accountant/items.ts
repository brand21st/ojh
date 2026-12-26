/** Sold items: what identifies one, what it costs and its GST rate. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { fetchAll, fetchAllIn } from "@/lib/supabase/fetch-all";
import { writeAccountingAudit } from "@/modules/ai-accountant/audit";
import { queueUpdateAfterSave } from "@/modules/ai-accountant/ledger/update-job";
import { paiseFromNumeric } from "@/modules/ai-accountant/money";
import { addDays, istDate } from "@/modules/ai-accountant/period";

/** An item's first cost starts here, so it covers every past order. */
export const START_DATE = "2000-01-01";
const SOLD_WITHIN_DAYS = 90;
const DELETES_AT_ONCE = 20;

export type ItemLine = { variantId: string | null; sku: string | null; title: string; variant: string | null; quantity: number };

/** An item in an order, with its price each. */
export type OrderLine = ItemLine & { unitPricePaise: number };

/** Costs per item key, oldest first. */
export type CostBook = Map<string, Array<{ effectiveFrom: string; unitCostPaise: number }>>;

export type SoldItem = {
  itemKey: string;
  title: string;
  variant: string | null;
  sku: string | null;
  orders: number;
  quantity: number;
  lastSold: string;
  hsnSac: string | null;
  rateBps: number | null;
  unitCostPaise: number | null;
};

/** SQL trim(): plain spaces only, unlike String.trim(). */
function sqlTrim(value: string | null) {
  return (value ?? "").replace(/^ +| +$/g, "");
}

/** Variant id, else SKU, else name plus variant. Must match accounting_item_key in SQL; items.testkit.ts checks both. */
export function itemKey(line: Omit<ItemLine, "quantity">): string {
  const variantId = sqlTrim(line.variantId);
  if (variantId) return `v:${variantId}`;
  const sku = sqlTrim(line.sku);
  if (sku) return `s:${sku.toLowerCase()}`;
  return `t:${sqlTrim(line.title).toLowerCase()}|${sqlTrim(line.variant).toLowerCase()}`;
}

/** The latest cost that had started by `date`. */
export function unitCostOn(book: CostBook, key: string, date: string): number | null {
  return book.get(key)?.findLast((cost) => cost.effectiveFrom <= date)?.unitCostPaise ?? null;
}

/** Sum of unit cost x quantity on a date; null when any line lacks a cost. */
export function orderCogsPaise(lines: ItemLine[], book: CostBook, date: string): number | null {
  if (!lines.length) return null;
  let total = 0;
  for (const line of lines) {
    const cost = unitCostOn(book, itemKey(line), date);
    if (cost === null) return null;
    total += cost * line.quantity;
  }
  return total;
}

export async function loadCostBook(supabase: SupabaseClient, organizationId: string): Promise<CostBook> {
  const rows = await fetchAll<{ item_key: string; effective_from: string; unit_cost_paise: number | string }>((from, to) =>
    supabase
      .from("accounting_item_costs")
      .select("item_key, effective_from, unit_cost_paise")
      .eq("organization_id", organizationId)
      .order("item_key")
      .order("effective_from")
      .range(from, to)
  );
  const book: CostBook = new Map();
  for (const row of rows) {
    const costs = book.get(row.item_key) ?? [];
    costs.push({ effectiveFrom: row.effective_from, unitCostPaise: Number(row.unit_cost_paise) });
    book.set(row.item_key, costs);
  }
  return book;
}

/** The items in each order, by order id. */
export async function loadOrderLines(supabase: SupabaseClient, organizationId: string, orderIds: string[]) {
  const rows = await fetchAllIn<{
    order_id: string;
    title: string;
    variant: string | null;
    sku: string | null;
    shopify_variant_id: string | null;
    quantity: number | null;
    unit_price: string | number | null;
  }>(orderIds, (ids, from, to) =>
    supabase
      .from("order_line_items")
      .select("order_id, title, variant, sku, shopify_variant_id, quantity, unit_price")
      .eq("organization_id", organizationId)
      .in("order_id", ids)
      .order("id")
      .range(from, to)
  );
  const lines = new Map<string, OrderLine[]>();
  for (const row of rows) {
    const list = lines.get(row.order_id) ?? [];
    list.push({
      variantId: row.shopify_variant_id,
      sku: row.sku,
      title: row.title,
      variant: row.variant,
      quantity: Number(row.quantity ?? 1),
      unitPricePaise: paiseFromNumeric(row.unit_price),
    });
    lines.set(row.order_id, list);
  }
  return lines;
}

type SoldItemRow = {
  item_key: string;
  title: string;
  variant: string | null;
  sku: string | null;
  orders: number;
  quantity: number;
  last_sold: string;
  hsn_sac: string | null;
  rate_bps: number | null;
  unit_cost_paise: number | string | null;
};

/** Everything shipped in the last 90 days, most-shipped first. */
export async function listSoldItems(supabase: SupabaseClient, organizationId: string, today: string) {
  const since = addDays(today, -SOLD_WITHIN_DAYS);
  const rows = await fetchAll<SoldItemRow>((from, to) =>
    supabase
      .rpc("accounting_sold_items", { p_org: organizationId, p_since: since })
      .order("orders", { ascending: false })
      .order("item_key")
      .range(from, to)
  );
  const items = rows.map(
    (row): SoldItem => ({
      itemKey: row.item_key,
      title: row.title,
      variant: row.variant,
      sku: row.sku,
      orders: Number(row.orders),
      quantity: Number(row.quantity),
      lastSold: row.last_sold,
      hsnSac: row.hsn_sac,
      rateBps: row.rate_bps,
      unitCostPaise: row.unit_cost_paise === null ? null : Number(row.unit_cost_paise),
    })
  );
  return {
    items,
    missingCost: items.filter((item) => item.unitCostPaise === null).length,
    missingRate: items.filter((item) => item.rateBps === null).length,
  };
}

export type ItemsTodo = { items: number; missingCost: number; ordersMissingCost: number; missingRate: number };

/** What is still missing for the items of listSoldItems, without reading them all. */
export async function loadItemsTodo(supabase: SupabaseClient, organizationId: string, today: string): Promise<ItemsTodo> {
  const { data, error } = await supabase.rpc("accounting_items_todo", { p_org: organizationId, p_since: addDays(today, -SOLD_WITHIN_DAYS) });
  const row = (data as Array<Record<string, number>> | null)?.[0];
  if (error || !row) throw new Error(error?.message ?? "The item counts are missing.", { cause: error });
  return {
    items: Number(row.items),
    missingCost: Number(row.items_missing_cost),
    ordersMissingCost: Number(row.orders_missing_cost),
    missingRate: Number(row.items_missing_rate),
  };
}

/** Items that need a GST rate: none when the seller is not registered or has a default rate. */
export function itemsMissingRate(settings: { gst_registered?: boolean | null; default_rate_bps?: number | null } | null, todo: ItemsTodo) {
  return settings?.gst_registered === false || settings?.default_rate_bps != null ? 0 : todo.missingRate;
}

/** Whether itemKey() could have made this key. */
function isItemKey(key: string) {
  const rest = key.slice(2);
  if (rest !== sqlTrim(rest)) return false;
  if (key.startsWith("v:")) return rest !== "";
  // SKUs and names are in lower case. Only plain letters are checked: SQL and JavaScript may differ on others.
  return !/[A-Z]/.test(rest) && (key.startsWith("s:") ? rest !== "" : key.startsWith("t:") && rest.includes("|"));
}

const saveItemSchema = z.object({
  // The length keeps the longest key inside Postgres's index row limit.
  itemKey: z.string().max(800).refine(isItemKey, "Unknown product."),
  title: z.string().max(1000),
  variant: z.string().max(1000).nullable().optional(),
  sku: z.string().max(1000).nullable().optional(),
  unitCostPaise: z.number().int().positive("Cost must be more than zero.").max(1_000_000_000).optional(),
  hsnSac: z.string().trim().regex(/^\d{4,8}$/, "HSN/SAC must be 4 to 8 digits.").nullable().optional(),
  rateBps: z.number().int().min(0).max(4000).nullable().optional(),
});

export const saveItemsSchema = z.object({
  items: z
    .array(saveItemSchema)
    .min(1)
    .max(500)
    .refine((items) => new Set(items.map((item) => item.itemKey)).size === items.length, "The same product is listed twice."),
  appliesFrom: z.enum(["today", "start"]),
});

type SaveItem = z.infer<typeof saveItemSchema>;

function assertSaved(step: string, organizationId: string, error: { message: string } | null) {
  if (!error) return;
  logError("ai_accountant.save_items_failed", { organizationId, step, message: error.message });
  throw new AppError(ERROR_CODES.JOB_FAILED, "Could not save your products. Please try again.");
}

async function saveDetails(supabase: SupabaseClient, organizationId: string, items: SaveItem[]) {
  // One upsert writes the same columns for every row, so items are grouped by which of
  // HSN and rate they carry. Columns left out keep their stored value.
  const groups = new Map<string, Array<Record<string, unknown>>>();
  const updatedAt = new Date().toISOString();
  for (const item of items) {
    const row: Record<string, unknown> = {
      organization_id: organizationId,
      item_key: item.itemKey,
      title: item.title,
      variant: item.variant ?? null,
      sku: item.sku ?? null,
      updated_at: updatedAt,
    };
    if (item.hsnSac !== undefined) row.hsn_sac = item.hsnSac;
    if (item.rateBps !== undefined) row.rate_bps = item.rateBps;
    const shape = Object.keys(row).join();
    groups.set(shape, [...(groups.get(shape) ?? []), row]);
  }
  for (const rows of groups.values()) {
    const { error } = await supabase.from("accounting_items").upsert(rows, { onConflict: "organization_id,item_key" });
    assertSaved("details", organizationId, error);
  }
}

async function saveCosts(
  supabase: SupabaseClient,
  organizationId: string,
  items: SaveItem[],
  input: { appliesFrom: "today" | "start"; book: CostBook; userId: string }
) {
  const costed = items.filter((item) => item.unitCostPaise !== undefined);
  if (!costed.length) return;
  const today = istDate();
  const { error } = await supabase.from("accounting_item_costs").upsert(
    costed.map((item) => ({
      organization_id: organizationId,
      item_key: item.itemKey,
      effective_from: input.appliesFrom === "start" || !input.book.has(item.itemKey) ? START_DATE : today,
      unit_cost_paise: item.unitCostPaise,
      created_by: input.userId,
    })),
    { onConflict: "organization_id,item_key,effective_from" }
  );
  assertSaved("costs", organizationId, error);
  if (input.appliesFrom !== "start") return;

  // The new cost is already stored, so a failure here never leaves an item without one.
  const replaced = costed.filter((item) => input.book.get(item.itemKey)?.some((cost) => cost.effectiveFrom !== START_DATE));
  for (let i = 0; i < replaced.length; i += DELETES_AT_ONCE) {
    const results = await Promise.all(
      replaced.slice(i, i + DELETES_AT_ONCE).map((item) =>
        supabase
          .from("accounting_item_costs")
          .delete()
          .eq("organization_id", organizationId)
          .eq("item_key", item.itemKey)
          .neq("effective_from", START_DATE)
      )
    );
    for (const result of results) assertSaved("old_costs", organizationId, result.error);
  }
}

/** Saves item details, and costs from today or for all orders. An item's first cost always covers all orders. */
export async function saveItems(supabase: SupabaseClient, organizationId: string, raw: unknown, userId: string) {
  const { items, appliesFrom } = saveItemsSchema.parse(raw);
  const book = await loadCostBook(supabase, organizationId);
  await saveDetails(supabase, organizationId, items);
  await saveCosts(supabase, organizationId, items, { appliesFrom, book, userId });
  await writeAccountingAudit(supabase, {
    organizationId,
    actorId: userId,
    action: "items.saved",
    targetType: "item",
    metadata: { items: items.length, costs: items.filter((item) => item.unitCostPaise !== undefined).length, appliesFrom },
  });
  await queueUpdateAfterSave(supabase, organizationId, { userId });
  return { saved: items.length };
}
