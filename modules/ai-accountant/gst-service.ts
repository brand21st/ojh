import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { fetchAll, fetchAllIn } from "@/lib/supabase/fetch-all";
import { loadBooksContext, type BooksContext } from "@/modules/ai-accountant/books-context";
import { buildGstr1, buildGstr3b, type CreditLedger, type SupplyLine } from "@/modules/ai-accountant/gst-returns";
import { loadOrderLines } from "@/modules/ai-accountant/items";
import { loadSourceEntries } from "@/modules/ai-accountant/ledger/entries";
import { loadPeriodParcels, returnDate, sentParcels } from "@/modules/ai-accountant/ledger/collect";
import { gstTotal } from "@/modules/ai-accountant/ledger/posting-rules";
import { paiseFromNumeric } from "@/modules/ai-accountant/money";
import { loadRates, loadStates, orderGst } from "@/modules/ai-accountant/order-gst";
import { istDate, monthPeriod } from "@/modules/ai-accountant/period";
import { accountTotals } from "@/modules/ai-accountant/reports/service";

const GSTIN_RE = /^[0-9]{2}[A-Z0-9]{13}$/;

function customerGstinFrom(metadata: unknown): string | null {
  const meta = (metadata ?? {}) as Record<string, unknown>;
  const candidates = [meta.customer_gstin, meta.gstin, (meta.billing_address as Record<string, unknown> | undefined)?.gstin];
  for (const value of candidates) {
    const gstin = typeof value === "string" ? value.trim().toUpperCase() : "";
    if (GSTIN_RE.test(gstin)) return gstin;
  }
  return null;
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
  const books = await loadSourceEntries(supabase, organizationId, "order", orderIds);
  const inMonth = (date: string) => date >= month.from && date <= month.to;
  const events: Array<{ orderId: string; date: string; soldOn: string; addressId: string | null; isReturn: boolean }> = [];
  for (const orderId of orderIds) {
    const own = parcels.get(orderId) ?? [];
    const first = sentParcels(own)[0];
    if (!first) continue;
    const addressId = first.shipping_address_id;
    const soldOn = istDate(first.booked_at!);
    const posted = books.get(orderId)?.find((entry) => entry.event === "rto" && !entry.reversed);
    const returnedOn = posted?.date ?? returnDate(own, soldOn);
    if (inMonth(soldOn)) events.push({ orderId, date: soldOn, soldOn, addressId, isReturn: false });
    if (returnedOn && inMonth(returnedOn)) events.push({ orderId, date: returnedOn, soldOn, addressId, isReturn: true });
  }

  const eventOrderIds = events.map((event) => event.orderId);
  const [orderRows, orderLines, rateFor] = await Promise.all([
    fetchAllIn<{
      id: string;
      order_number: string | null;
      total_amount: string | number | null;
      shipping_amount: string | number | null;
      tax_amount: string | number | null;
      shipping_address_id: string | null;
      metadata: unknown;
    }>(eventOrderIds, (ids, from, to) =>
      supabase
        .from("orders")
        .select("id, order_number, total_amount, shipping_amount, tax_amount, shipping_address_id, metadata")
        .eq("organization_id", organizationId)
        .in("id", ids)
        .order("id")
        .range(from, to)
    ),
    loadOrderLines(supabase, organizationId, eventOrderIds),
    loadRates(supabase, organizationId, ctx),
  ]);
  const orders = new Map(orderRows.map((row) => [row.id, row]));
  const states = await loadStates(
    supabase,
    organizationId,
    events.map((event) => event.addressId ?? orders.get(event.orderId)?.shipping_address_id)
  );

  const supplies: SupplyLine[] = [];
  /** Orders left out, by what they lack. */
  const missingOrders = new Map<string, Set<string>>();
  /** Sales whose GST is not known, so the books hold none. One that also came back in the month changes nothing. */
  const untaxed = new Set<string>();
  for (const event of events) {
    const order = orders.get(event.orderId);
    const totalPaise = paiseFromNumeric(order?.total_amount);
    // The books have no sale for a free order either.
    if (!order || totalPaise <= 0) continue;
    const addressId = event.addressId ?? order.shipping_address_id;
    const lines = orderLines.get(event.orderId) ?? [];
    const result = orderGst(ctx, {
      order: {
        id: event.orderId,
        orderNumber: order.order_number ?? event.orderId,
        date: event.date,
        totalPaise,
        shippingPaise: paiseFromNumeric(order.shipping_amount),
        customerGstin: customerGstinFrom(order.metadata),
      },
      soldOn: event.soldOn,
      channelTaxPaise: paiseFromNumeric(order.tax_amount),
      lines,
      rateFor,
      placeOfSupply: addressId ? states.get(addressId) ?? null : null,
      isReturn: event.isReturn,
    });
    if (result.missing) {
      missingOrders.set(result.missing, (missingOrders.get(result.missing) ?? new Set()).add(event.orderId));
      const noRate = !lines.length || lines.some((line) => !rateFor(line));
      if (event.isReturn) untaxed.delete(event.orderId);
      else if (noRate && gstTotal(result.gst) === 0) untaxed.add(event.orderId);
    }
    supplies.push(...result.supplies);
  }
  const missing: Record<string, number> = Object.fromEntries([...missingOrders].map(([reason, ids]) => [reason, ids.size]));
  return { supplies, missing, ordersUntaxed: untaxed.size };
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
  const { supplies, missing, ordersUntaxed } = await supplyLinesForMonth(supabase, organizationId, ctx, month);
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
      ordersUntaxed,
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
