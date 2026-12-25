import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import {
  collectErrorFacts,
  finalErrorFromFacts,
  type ErrorFact,
  type ErrorFactKind,
} from "@/modules/orders/error-facts";

const LIMIT = 50;

export type OrderErrorStatus = {
  orderId: string;
  status: string;
  summary: string;
  source: "rules";
  kind?: ErrorFactKind;
  /** Exact recorded errors, unedited, so the UI can show what India Post actually said. */
  facts: ErrorFact[];
};

function preferredShipment(shipments: unknown) {
  const rows = Array.isArray(shipments) ? shipments : [];
  const ranked = [...rows].sort((left, right) =>
    String((right as { created_at?: string }).created_at ?? "").localeCompare(
      String((left as { created_at?: string }).created_at ?? "")
    )
  );
  return (
    ranked.find((item) => String((item as { status?: string }).status ?? "").toUpperCase() !== "CANCELLED") ??
    ranked[0] ??
    null
  );
}

export async function explainOrderErrorStatuses(
  supabase: SupabaseClient,
  ctx: TenantContext,
  orderIds: string[]
): Promise<{ orders: OrderErrorStatus[] }> {
  const ids = [...new Set(orderIds.map((id) => id.trim()).filter(Boolean))].slice(0, LIMIT);
  if (!ids.length) return { orders: [] };
  const { data, error } = await supabase
    .from("orders")
    .select(
      "id, status, payment_status, parcel_weight_mode, parcel_weight_grams, shipments(status, last_error, last_error_code, length_cm, width_cm, height_cm, weight_grams, created_at), shipping_invoices(status, error_message), order_line_items(quantity, weight_grams)"
    )
    .eq("organization_id", ctx.organizationId)
    .in("id", ids);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);

  const rows = new Map((data ?? []).map((row) => [String(row.id), row]));
  const orders: OrderErrorStatus[] = ids.map((orderId) => {
    const row = rows.get(orderId);
    const shipment = preferredShipment(row?.shipments);
    const invoices = Array.isArray(row?.shipping_invoices) ? row.shipping_invoices : row?.shipping_invoices ? [row.shipping_invoices] : [];
    const facts = row
      ? collectErrorFacts({
          status: row.status,
          payment_status: row.payment_status,
          parcel_weight_mode: row.parcel_weight_mode,
          parcel_weight_grams: row.parcel_weight_grams,
          lineItems: row.order_line_items as FactLine[] | null,
          shipment: shipment as FactSourceShipment,
          invoice: (invoices[0] ?? null) as FactSourceInvoice,
        })
      : [];
    const fallback = finalErrorFromFacts(facts);
    return {
      orderId,
      status: fallback?.status ?? "",
      summary: fallback?.summary ?? "",
      source: "rules" as const,
      kind: fallback?.kind,
      facts,
    };
  });

  return { orders: orders.filter((row) => row.status) };
}

type FactLine = { quantity?: number | null; weight_grams?: number | null };
type FactSourceShipment = NonNullable<Parameters<typeof collectErrorFacts>[0]["shipment"]>;
type FactSourceInvoice = NonNullable<Parameters<typeof collectErrorFacts>[0]["invoice"]>;
