import type { SupabaseClient } from "@supabase/supabase-js";
import { loadBooksContext, loadGstAnswered, type BooksContext } from "@/modules/ai-accountant/books-context";
import { loadCostBook, loadOrderLines, orderCogsPaise, type OrderLine } from "@/modules/ai-accountant/items";
import { codCommission, loadShortfalls } from "@/modules/ai-accountant/ledger/cod-decisions";
import { saleGst, sentParcels, TAX_EVENT, type OrderAmounts, type Parcel } from "@/modules/ai-accountant/ledger/collect";
import { loadPostedLines, loadSourceEntries, type BookEntry } from "@/modules/ai-accountant/ledger/entries";
import { gstTotal } from "@/modules/ai-accountant/ledger/posting-rules";
import { paiseFromNumeric } from "@/modules/ai-accountant/money";
import { chargesGst, loadRates, loadStates } from "@/modules/ai-accountant/order-gst";
import { istDate } from "@/modules/ai-accountant/period";

type Sale = { order: OrderAmounts; lines: OrderLine[]; soldOn: string; addressId: string | null; posted: BookEntry[] };

/** GST in the price of a sale: what the books hold, or will hold once it is posted. Null when it is not known. */
async function saleGstPaise(supabase: SupabaseClient, organizationId: string, ctx: BooksContext, sale: Sale): Promise<number | null> {
  const { order, lines, soldOn, addressId, posted } = sale;
  const channelTaxPaise = paiseFromNumeric(order.tax_amount);
  const inBooks = posted.find((entry) => entry.event === "sale" && !entry.reversed);
  const [rateFor, states, postedLines] = await Promise.all([
    loadRates(supabase, organizationId, ctx),
    loadStates(supabase, organizationId, [addressId]),
    loadPostedLines(supabase, organizationId, inBooks ? [inBooks.id, ...posted.filter((entry) => TAX_EVENT.test(entry.event) && !entry.reversed).map((entry) => entry.id)] : []),
  ]);
  const postedPaise = [...postedLines.values()]
    .flat()
    .filter((line) => line.accountKey.startsWith("gst_output_"))
    .reduce((sum, line) => sum + line.creditPaise - line.debitPaise, 0);
  if (postedPaise) return postedPaise;
  const rated = lines.length > 0 && lines.every((line) => rateFor(line));
  if (chargesGst(ctx, soldOn) && !rated && channelTaxPaise <= 0) return null;
  if (inBooks) return postedPaise;
  // Until the seller says whether GST applies, the store's tax is not counted as profit.
  if (!ctx.gstRegistered && channelTaxPaise > 0 && !(await loadGstAnswered(supabase, organizationId))) return channelTaxPaise;
  return gstTotal(saleGst(ctx, rateFor, order, lines, soldOn, addressId ? states.get(addressId) ?? null : null).gst);
}

/**
 * Contribution for one order: revenue without GST − COGS (item costs on the day of the sale) −
 * India Post postage − COD commission − COD that India Post did not pay. INCOMPLETE when an item
 * lacks a cost or the GST is not known. An order that came back has no sale and no product cost.
 */
export async function orderContribution(
  supabase: SupabaseClient,
  organizationId: string,
  lookup: { orderId?: string; orderNumber?: string }
) {
  let query = supabase
    .from("orders")
    .select("id, order_number, tax_amount, total_amount, shipping_amount, shipping_address_id")
    .eq("organization_id", organizationId)
    .limit(1);
  if (lookup.orderId) query = query.eq("id", lookup.orderId);
  else if (lookup.orderNumber) query = query.in("order_number", [lookup.orderNumber, `#${lookup.orderNumber.replace(/^#/, "")}`]);
  else return { completeness: "INCOMPLETE" as const, reason: "order_not_found" };
  const { data: order, error: orderError } = await query.maybeSingle<OrderAmounts>();
  if (orderError) throw new Error(orderError.message, { cause: orderError });
  if (!order) return { completeness: "INCOMPLETE" as const, reason: "order_not_found" };

  const [lines, book, ctx, books, { data, error: shipmentsError }] = await Promise.all([
    loadOrderLines(supabase, organizationId, [order.id]),
    loadCostBook(supabase, organizationId),
    loadBooksContext(supabase, organizationId),
    loadSourceEntries(supabase, organizationId, "order", [order.id]),
    supabase
      .from("shipments")
      .select("id, order_id, tariff_amount, status, booked_at, rto_initiated_at, updated_at, shipping_address_id")
      .eq("organization_id", organizationId)
      .eq("order_id", order.id),
  ]);
  if (shipmentsError) throw new Error(shipmentsError.message, { cause: shipmentsError });
  const shipments = (data ?? []) as Array<Parcel & { tariff_amount: string | number | null }>;
  const itemLines = lines.get(order.id) ?? [];
  const posted = books.get(order.id) ?? [];
  const sent = sentParcels(shipments);
  // Same day as the books: the first parcel that was sent, or today while nothing is booked.
  const soldOn = posted.find((entry) => entry.event === "sale" && !entry.reversed)?.date ?? istDate(sent[0]?.booked_at ?? new Date());
  const rto = posted.find((entry) => entry.event === "rto");
  // Not in the books yet: the next update takes a sale back once every parcel has come back.
  const returned = rto ? !rto.reversed : sent.length > 0 && sent.every((parcel) => parcel.status === "RTO");

  const shippingExpensePaise = shipments.reduce((sum, parcel) => sum + paiseFromNumeric(parcel.tariff_amount), 0);
  const commissionPaise = await codCommission(supabase, organizationId, shipments.map((parcel) => parcel.id));
  const spent = { orderNumber: order.order_number, returned, shippingExpensePaise, commissionPaise };
  if (returned) {
    // The sale, its GST, the product cost and any COD loss are all taken back.
    return {
      completeness: "ACTUAL" as const,
      ...spent,
      revenueExTaxPaise: 0,
      gstPaise: 0,
      cogsPaise: 0,
      codShortfallPaise: 0,
      contributionPaise: -shippingExpensePaise - commissionPaise,
    };
  }

  const [gstPaise, shortfalls] = await Promise.all([
    saleGstPaise(supabase, organizationId, ctx, { order, lines: itemLines, soldOn, addressId: sent[0]?.shipping_address_id ?? order.shipping_address_id ?? null, posted }),
    loadShortfalls(supabase, organizationId, [order.id]),
  ]);
  const codShortfallPaise = shortfalls.get(order.id) ?? 0;
  const cogsPaise = orderCogsPaise(itemLines, book, soldOn);
  const revenueExTaxPaise = gstPaise === null ? null : paiseFromNumeric(order.total_amount) - gstPaise;
  const base = { ...spent, revenueExTaxPaise, gstPaise, codShortfallPaise };
  if (cogsPaise === null || revenueExTaxPaise === null) {
    const missing = [...(cogsPaise === null ? ["missing_product_cost"] : []), ...(revenueExTaxPaise === null ? ["missing_gst_rate"] : [])];
    return { completeness: "INCOMPLETE" as const, reason: missing[0]!, missing, ...base };
  }
  return {
    completeness: "ACTUAL" as const,
    ...base,
    cogsPaise,
    contributionPaise: revenueExTaxPaise - cogsPaise - shippingExpensePaise - commissionPaise - codShortfallPaise,
  };
}
