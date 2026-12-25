import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { fetchAll, fetchAllIn } from "@/lib/supabase/fetch-all";
import { writeAccountingAudit } from "@/modules/ai-accountant/audit";
import { loadBooksContext, type BooksContext } from "@/modules/ai-accountant/books-context";
import { computeGst, stateCodeFromName } from "@/modules/ai-accountant/gst";
import { buildGstr1, buildGstr3b, type CreditLedger, type SupplyLine } from "@/modules/ai-accountant/gst-returns";
import { itemKey, loadOrderLines, type OrderLine } from "@/modules/ai-accountant/items";
import { loadOrderEntries, loadPeriodParcels, returnDate, sentParcels } from "@/modules/ai-accountant/ledger/collect";
import { paiseFromNumeric } from "@/modules/ai-accountant/money";
import { istDate, monthPeriod } from "@/modules/ai-accountant/period";
import { accountTotals } from "@/modules/ai-accountant/reports/service";

const GSTIN_RE = /^[0-9]{2}[A-Z0-9]{13}$/;

export const taxProfileSchema = z.object({
  productId: z.string().uuid(),
  hsnSac: z.string().trim().regex(/^\d{4,8}$/, "HSN/SAC must be 4 to 8 digits.").optional().nullable(),
  rateBps: z.number().int().min(0).max(4000),
  cessBps: z.number().int().min(0).max(10000).default(0),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export async function listTaxProfiles(supabase: SupabaseClient, organizationId: string) {
  const [products, profiles, costs] = await Promise.all([
    fetchAll<{ id: string; name: string; sku: string; price: string | number | null; active: boolean }>((from, to) =>
      supabase.from("products").select("id, name, sku, price, active").eq("organization_id", organizationId).order("name").order("id").range(from, to)
    ),
    fetchAll<{ product_id: string; hsn_sac: string | null; rate_bps: number; cess_bps: number; effective_from: string }>((from, to) =>
      supabase
        .from("product_tax_profiles")
        .select("product_id, hsn_sac, rate_bps, cess_bps, effective_from")
        .eq("organization_id", organizationId)
        .order("effective_from")
        .order("id")
        .range(from, to)
    ),
    fetchAll<{ product_id: string | null; unit_cost: string | number }>((from, to) =>
      supabase
        .from("product_costs")
        .select("product_id, unit_cost, effective_from, created_at")
        .eq("organization_id", organizationId)
        .order("effective_from")
        .order("created_at")
        .order("id")
        .range(from, to)
    ),
  ]);
  const latest = new Map<string, Record<string, unknown>>();
  for (const row of profiles) latest.set(row.product_id, row);
  const latestCost = new Map<string, number>();
  for (const row of costs) if (row.product_id) latestCost.set(row.product_id, paiseFromNumeric(row.unit_cost));
  const rows = products.map((product) => ({
    ...product,
    profile: latest.get(product.id) ?? null,
    unitCostPaise: latestCost.get(product.id) ?? null,
  }));
  return { products: rows, missing: rows.filter((row) => !row.profile && row.active).length };
}

export async function saveTaxProfile(supabase: SupabaseClient, organizationId: string, raw: unknown, userId: string) {
  const body = taxProfileSchema.parse(raw);
  const { data: product, error: productError } = await supabase
    .from("products")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("id", body.productId)
    .maybeSingle();
  if (productError) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not check the product. Please try again.");
  if (!product) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Product not found.");
  const { error } = await supabase.from("product_tax_profiles").upsert(
    {
      organization_id: organizationId,
      product_id: body.productId,
      hsn_sac: body.hsnSac ?? null,
      rate_bps: body.rateBps,
      cess_bps: body.cessBps,
      effective_from: body.effectiveFrom ?? istDate(),
    },
    { onConflict: "organization_id,product_id,effective_from" }
  );
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not save the tax profile.");
  await writeAccountingAudit(supabase, {
    organizationId,
    actorId: userId,
    action: "tax_profile.saved",
    targetType: "product",
    targetId: body.productId,
    metadata: { rateBps: body.rateBps, hsn: body.hsnSac ?? null },
  });
  return { saved: true };
}

/** Bulk map "sku,hsn,rate%" lines (CSV paste) to product tax profiles. */
export async function importTaxProfilesCsv(supabase: SupabaseClient, organizationId: string, text: string, userId: string) {
  const products = await fetchAll<{ id: string; sku: string }>((from, to) =>
    supabase.from("products").select("id, sku").eq("organization_id", organizationId).order("id").range(from, to)
  );
  const bySku = new Map(products.map((row) => [String(row.sku).trim().toLowerCase(), row.id]));
  const today = istDate();
  const rows: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const [sku, hsn, rate] = line.split(",").map((cell) => cell?.trim().replace(/^"|"$/g, "") ?? "");
    if (!sku || /^sku$/i.test(sku)) return;
    const productId = bySku.get(sku.toLowerCase());
    const ratePct = Number(String(rate).replace("%", ""));
    if (!productId) return errors.push(`Line ${index + 1}: SKU ${sku} not found.`);
    if (!Number.isFinite(ratePct) || ratePct < 0 || ratePct > 40) return errors.push(`Line ${index + 1}: rate ${rate} is invalid.`);
    if (hsn && !/^\d{4,8}$/.test(hsn)) return errors.push(`Line ${index + 1}: HSN ${hsn} is invalid.`);
    rows.push({
      organization_id: organizationId,
      product_id: productId,
      hsn_sac: hsn || null,
      rate_bps: Math.round(ratePct * 100),
      effective_from: today,
    });
  });
  if (rows.length) {
    const { error } = await supabase.from("product_tax_profiles").upsert(rows, { onConflict: "organization_id,product_id,effective_from" });
    if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not save tax profiles.");
  }
  await writeAccountingAudit(supabase, { organizationId, actorId: userId, action: "tax_profile.imported", metadata: { saved: rows.length, errors: errors.length } });
  return { saved: rows.length, errors: errors.slice(0, 50) };
}

/** Largest-remainder allocation of a total across weights (integers). */
export function allocate(totalPaise: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? totalPaise : 0));
  const raw = weights.map((w) => (totalPaise * w) / sum);
  const out = raw.map(Math.floor);
  let rest = totalPaise - out.reduce((a, b) => a + b, 0);
  const order = raw.map((value, index) => ({ index, frac: value - Math.floor(value) })).sort((a, b) => b.frac - a.frac);
  for (const { index } of order) {
    if (rest <= 0) break;
    out[index]! += 1;
    rest -= 1;
  }
  return out;
}

type RateInfo = { rateBps: number; hsn: string | null };

/** Turns one order into GST supply lines; goods value is scaled to the order total. */
export function orderSupplyLines(input: {
  order: { id: string; orderNumber: string; date: string; totalPaise: number; shippingPaise: number; customerGstin: string | null };
  lines: OrderLine[];
  rateFor: (line: OrderLine) => RateInfo | null;
  merchantState: string;
  placeOfSupply: string | null;
  inclusive: boolean;
  isReturn: boolean;
}): { lines: SupplyLine[]; missing: string | null } {
  if (!input.placeOfSupply) return { lines: [], missing: "place_of_supply" };
  const rates = input.lines.map((line) => input.rateFor(line));
  if (!input.lines.length || rates.some((rate) => !rate)) return { lines: [], missing: "tax_rate" };
  const goodsPaise = Math.max(0, input.order.totalPaise - input.order.shippingPaise);
  const shares = allocate(goodsPaise, input.lines.map((line) => line.unitPricePaise * line.quantity));
  const principal = rates.reduce((best, rate) => (rate!.rateBps > best!.rateBps ? rate : best), rates[0])!;
  const parts: Array<{ amount: number; rate: RateInfo }> = shares.map((amount, i) => ({ amount, rate: rates[i]! }));
  // Shipping billed with goods is a composite supply taxed at the principal supply's rate.
  if (input.order.shippingPaise > 0) parts.push({ amount: input.order.shippingPaise, rate: principal });
  const out: SupplyLine[] = [];
  for (const part of parts) {
    if (part.amount <= 0) continue;
    const gst = computeGst({
      amountPaise: part.amount,
      inclusive: input.inclusive,
      rateBps: part.rate.rateBps,
      merchantState: input.merchantState,
      placeOfSupplyState: input.placeOfSupply,
    });
    out.push({
      orderId: input.order.id,
      orderNumber: input.order.orderNumber,
      date: input.order.date,
      placeOfSupply: input.placeOfSupply,
      customerGstin: input.order.customerGstin,
      hsn: part.rate.hsn,
      rateBps: part.rate.rateBps,
      taxablePaise: gst.taxablePaise,
      cgstPaise: gst.cgstPaise,
      sgstPaise: gst.sgstPaise,
      igstPaise: gst.igstPaise,
      isReturn: input.isReturn,
    });
  }
  return { lines: out, missing: null };
}

function customerGstinFrom(metadata: unknown): string | null {
  const meta = (metadata ?? {}) as Record<string, unknown>;
  const candidates = [meta.customer_gstin, meta.gstin, (meta.billing_address as Record<string, unknown> | undefined)?.gstin];
  for (const value of candidates) {
    const gstin = typeof value === "string" ? value.trim().toUpperCase() : "";
    if (GSTIN_RE.test(gstin)) return gstin;
  }
  return null;
}

/** Rate and HSN of an order line: the item's own, then the seller's defaults. Null without a rate. */
async function loadRates(supabase: SupabaseClient, organizationId: string) {
  const [items, { data: settings, error }] = await Promise.all([
    fetchAll<{ item_key: string; hsn_sac: string | null; rate_bps: number | null }>((from, to) =>
      supabase
        .from("accounting_items")
        .select("item_key, hsn_sac, rate_bps")
        .eq("organization_id", organizationId)
        .order("item_key")
        .range(from, to)
    ),
    supabase.from("accounting_settings").select("default_rate_bps, default_hsn").eq("organization_id", organizationId).maybeSingle(),
  ]);
  if (error) throw new Error(error.message, { cause: error });
  const byKey = new Map(items.map((row) => [row.item_key, row]));
  return (line: OrderLine): RateInfo | null => {
    const item = byKey.get(itemKey(line));
    const rateBps = item?.rate_bps ?? settings?.default_rate_bps ?? null;
    return rateBps === null ? null : { rateBps, hsn: item?.hsn_sac ?? settings?.default_hsn ?? null };
  };
}

/** Orders with a return in the books in a month. A later parcel change can hide them from the parcel search. */
async function ordersReturnedInBooks(supabase: SupabaseClient, organizationId: string, month: { from: string; to: string }) {
  const rows = await fetchAll<{ source_id: string }>((from, to) =>
    supabase
      .from("journal_entries")
      .select("source_id")
      .eq("organization_id", organizationId)
      .eq("source_type", "order")
      .eq("source_event", "rto")
      .gte("entry_date", month.from)
      .lte("entry_date", month.to)
      .order("id")
      .range(from, to)
  );
  return rows.map((row) => row.source_id);
}

/**
 * Supplies of a month by the ledger's rules, so drafts agree with the books: one sale per order on
 * the day of its first parcel, and one return once every parcel is back. A return already in the
 * books keeps its date there, unless it was reversed by hand.
 */
async function supplyLinesForMonth(supabase: SupabaseClient, organizationId: string, ctx: BooksContext, month: { from: string; to: string }) {
  const { orderIds, parcels } = await loadPeriodParcels(
    supabase,
    organizationId,
    month,
    await ordersReturnedInBooks(supabase, organizationId, month)
  );
  const books = await loadOrderEntries(supabase, organizationId, orderIds);
  const inMonth = (date: string) => date >= month.from && date <= month.to;
  const events: Array<{ orderId: string; date: string; addressId: string | null; isReturn: boolean }> = [];
  for (const orderId of orderIds) {
    const own = parcels.get(orderId) ?? [];
    const first = sentParcels(own)[0];
    if (!first) continue;
    const addressId = first.shipping_address_id;
    const soldOn = istDate(first.booked_at!);
    const posted = books.get(orderId)?.find((entry) => entry.event === "rto" && !entry.reversed);
    const returnedOn = posted?.date ?? returnDate(own, soldOn);
    if (inMonth(soldOn)) events.push({ orderId, date: soldOn, addressId, isReturn: false });
    if (returnedOn && inMonth(returnedOn)) events.push({ orderId, date: returnedOn, addressId, isReturn: true });
  }

  const eventOrderIds = events.map((event) => event.orderId);
  const [orderRows, orderLines, rateFor] = await Promise.all([
    fetchAllIn<{
      id: string;
      order_number: string | null;
      total_amount: string | number | null;
      shipping_amount: string | number | null;
      shipping_address_id: string | null;
      metadata: unknown;
    }>(eventOrderIds, (ids, from, to) =>
      supabase
        .from("orders")
        .select("id, order_number, total_amount, shipping_amount, shipping_address_id, metadata")
        .eq("organization_id", organizationId)
        .in("id", ids)
        .order("id")
        .range(from, to)
    ),
    loadOrderLines(supabase, organizationId, eventOrderIds),
    loadRates(supabase, organizationId),
  ]);
  const orders = new Map(orderRows.map((row) => [row.id, row]));
  const addressIds = events
    .map((event) => event.addressId ?? orders.get(event.orderId)?.shipping_address_id)
    .filter((id): id is string => Boolean(id));
  const addresses = await fetchAllIn<{ id: string; state: string | null }>(addressIds, (ids, from, to) =>
    supabase.from("addresses").select("id, state").eq("organization_id", organizationId).in("id", ids).order("id").range(from, to)
  );
  const states = new Map(addresses.map((row) => [row.id, stateCodeFromName(row.state)]));

  const supplies: SupplyLine[] = [];
  /** Orders left out, by what they lack. */
  const missingOrders = new Map<string, Set<string>>();
  for (const event of events) {
    const order = orders.get(event.orderId);
    const totalPaise = paiseFromNumeric(order?.total_amount);
    // The books have no sale for a free order either.
    if (!order || totalPaise <= 0) continue;
    const addressId = event.addressId ?? order.shipping_address_id;
    const result = orderSupplyLines({
      order: {
        id: event.orderId,
        orderNumber: order.order_number ?? event.orderId,
        date: event.date,
        totalPaise,
        shippingPaise: paiseFromNumeric(order.shipping_amount),
        customerGstin: customerGstinFrom(order.metadata),
      },
      lines: orderLines.get(event.orderId) ?? [],
      rateFor,
      merchantState: ctx.merchantState ?? "",
      placeOfSupply: addressId ? states.get(addressId) ?? null : null,
      inclusive: ctx.taxInclusive,
      isReturn: event.isReturn,
    });
    if (result.missing) missingOrders.set(result.missing, (missingOrders.get(result.missing) ?? new Set()).add(event.orderId));
    supplies.push(...result.lines);
  }
  const missing: Record<string, number> = Object.fromEntries([...missingOrders].map(([reason, ids]) => [reason, ids.size]));
  return { supplies, missing };
}

async function itcForMonth(supabase: SupabaseClient, organizationId: string, month: { from: string; to: string }): Promise<CreditLedger> {
  const totals = await accountTotals(supabase, organizationId, month);
  const credit = (key: string) =>
    Math.max(0, totals.filter((row) => row.system_key === key).reduce((sum, row) => sum + Number(row.debit_paise) - Number(row.credit_paise), 0));
  return { cgstPaise: credit("gst_input_cgst"), sgstPaise: credit("gst_input_sgst"), igstPaise: credit("gst_input_igst") };
}

export const gstDraftSchema = z.object({
  type: z.enum(["GSTR1", "GSTR3B"]),
  month: z.number().int().min(1).max(12),
  year: z.number().int().min(2017).max(2100),
});

/** Computes a GSTR-1 or GSTR-3B draft without storing it (read-only). */
export async function computeGstReturn(supabase: SupabaseClient, organizationId: string, raw: unknown) {
  const input = gstDraftSchema.parse(raw);
  const month = monthPeriod(input.year, input.month);
  const ctx = await loadBooksContext(supabase, organizationId);
  if (!ctx.gstRegistered || !ctx.merchantState) {
    return { input, payload: { status: "INCOMPLETE" as const, reason: "gst_registration_required", type: input.type, period: month } };
  }
  const { supplies, missing } = await supplyLinesForMonth(supabase, organizationId, ctx, month);
  const gstr1 = buildGstr1(supplies);
  const incompleteCount = Object.values(missing).reduce((a, b) => a + b, 0);
  const body =
    input.type === "GSTR1"
      ? gstr1
      : buildGstr3b({ outward: gstr1.totals, itc: await itcForMonth(supabase, organizationId, month) });
  return {
    input,
    payload: {
      type: input.type,
      period: month,
      status: incompleteCount ? ("NEEDS_REVIEW" as const) : ("DRAFT" as const),
      missing,
      incompleteCount,
      generatedAt: new Date().toISOString(),
      disclaimer: "Draft prepared from PostBus data. Review with your tax advisor before filing on the GST portal.",
      ...body,
    },
  };
}

/** Builds and stores a GSTR-1 or GSTR-3B draft. Never files anything. */
export async function prepareGstReturn(supabase: SupabaseClient, organizationId: string, raw: unknown) {
  const { input, payload } = await computeGstReturn(supabase, organizationId, raw);
  if (payload.status === "INCOMPLETE") return payload;
  const { error } = await supabase.from("gst_return_drafts").upsert(
    {
      organization_id: organizationId,
      return_type: input.type,
      period_month: input.month,
      period_year: input.year,
      status: payload.status,
      payload,
    },
    { onConflict: "organization_id,return_type,period_month,period_year" }
  );
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not save the GST draft. Please try again.");
  return payload;
}

export async function listGstDrafts(supabase: SupabaseClient, organizationId: string) {
  const { data, error } = await supabase
    .from("gst_return_drafts")
    .select("id, return_type, period_month, period_year, status, created_at, payload")
    .eq("organization_id", organizationId)
    .order("period_year", { ascending: false })
    .order("period_month", { ascending: false })
    .limit(48);
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load your GST drafts. Please try again.");
  return { drafts: data ?? [] };
}
