import type { SupabaseClient } from "@supabase/supabase-js";
import { loadCostBook, loadOrderLines, orderCogsPaise } from "@/modules/ai-accountant/items";
import { NOT_DISPATCHED } from "@/modules/ai-accountant/ledger/collect";
import { paiseFromNumeric } from "@/modules/ai-accountant/money";
import { istDate } from "@/modules/ai-accountant/period";

/**
 * Contribution for one order: revenue ex-tax − COGS (item costs on the booking day) −
 * India Post postage − COD commission. INCOMPLETE when any item lacks a cost.
 */
export async function orderContribution(
  supabase: SupabaseClient,
  organizationId: string,
  lookup: { orderId?: string; orderNumber?: string }
) {
  let query = supabase
    .from("orders")
    .select("id, order_number, subtotal, tax_amount, total_amount, shipping_amount")
    .eq("organization_id", organizationId)
    .limit(1);
  if (lookup.orderId) query = query.eq("id", lookup.orderId);
  else if (lookup.orderNumber) query = query.in("order_number", [lookup.orderNumber, `#${lookup.orderNumber.replace(/^#/, "")}`]);
  else return { completeness: "INCOMPLETE" as const, reason: "order_not_found" };
  const { data: order, error: orderError } = await query.maybeSingle();
  if (orderError) throw new Error(orderError.message, { cause: orderError });
  if (!order) return { completeness: "INCOMPLETE" as const, reason: "order_not_found" };

  const [lines, book, { data: shipments, error: shipmentsError }] = await Promise.all([
    loadOrderLines(supabase, organizationId, [order.id]),
    loadCostBook(supabase, organizationId),
    supabase.from("shipments").select("id, tariff_amount, status, booked_at").eq("organization_id", organizationId).eq("order_id", order.id),
  ]);
  if (shipmentsError) throw new Error(shipmentsError.message, { cause: shipmentsError });
  // Same day as the books: the first parcel that was sent, or today while nothing is booked.
  const bookedAt = (shipments ?? [])
    .filter((s) => s.booked_at && !NOT_DISPATCHED.has(String(s.status)))
    .map((s) => new Date(s.booked_at as string).getTime());
  const costDate = istDate(bookedAt.length ? new Date(Math.min(...bookedAt)) : new Date());
  const cogsPaise = orderCogsPaise(lines.get(order.id) ?? [], book, costDate);

  const shipmentIds = (shipments ?? []).map((s) => s.id as string);
  let commissionPaise = 0;
  if (shipmentIds.length) {
    const { data: recon, error: reconError } = await supabase
      .from("cod_reconciliations")
      .select("cod_report_rows(commission_amount)")
      .eq("organization_id", organizationId)
      .eq("status", "RECONCILED")
      .in("shipment_id", shipmentIds);
    if (reconError) throw new Error(reconError.message, { cause: reconError });
    for (const row of recon ?? []) {
      const reportRow = (Array.isArray(row.cod_report_rows) ? row.cod_report_rows[0] : row.cod_report_rows) as { commission_amount?: string } | null;
      commissionPaise += paiseFromNumeric(reportRow?.commission_amount);
    }
  }
  const shippingExpensePaise = (shipments ?? []).reduce((sum, s) => sum + paiseFromNumeric(s.tariff_amount), 0);
  const revenueExTaxPaise = paiseFromNumeric(order.total_amount) - paiseFromNumeric(order.tax_amount);
  const base = { orderNumber: order.order_number as string, revenueExTaxPaise, shippingExpensePaise, commissionPaise };
  if (cogsPaise === null) {
    return { completeness: "INCOMPLETE" as const, reason: "missing_product_cost", ...base };
  }
  return {
    completeness: "ACTUAL" as const,
    ...base,
    cogsPaise,
    contributionPaise: revenueExTaxPaise - cogsPaise - shippingExpensePaise - commissionPaise,
  };
}
