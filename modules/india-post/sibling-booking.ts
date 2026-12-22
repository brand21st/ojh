import type { SupabaseClient } from "@supabase/supabase-js";
import { readCeptSubmitIntentAt } from "@/modules/india-post/booking-intent";
import { isAuthoritativeIndiaPostBooking, shipmentBarcode } from "@/modules/india-post/booking-idempotency";
import { NEVER_SUBMITTED_CODES } from "@/modules/india-post/booking-retry-eligibility";

/** Another shipment of the same order is, or may be, at India Post. Booking this one would send a second parcel. */
export const ORDER_ALREADY_BOOKED = "ORDER_ALREADY_BOOKED";

export type SiblingShipment = {
  id: string;
  order_id?: string | null;
  status?: string | null;
  booked_at?: string | null;
  barcode?: string | null;
  tracking_number?: string | null;
  provider_ref?: string | null;
  last_error_code?: string | null;
  metadata?: unknown;
};

function siblingBlocksBooking(row: SiblingShipment) {
  const status = String(row.status ?? "").toUpperCase();
  if (status === "CANCELLED") return false;
  if (row.booked_at || isAuthoritativeIndiaPostBooking(row)) return true;
  if (status === "BOOKING" || status === "RECOVERY_REQUIRED") return true;
  if (readCeptSubmitIntentAt(row.metadata) || shipmentBarcode(row.tracking_number) || String(row.provider_ref ?? "").trim()) {
    return true;
  }
  // A failed row that kept its barcode may have been sent, unless its error proves it was not.
  return (
    status === "FAILED" &&
    Boolean(shipmentBarcode(row.barcode)) &&
    !NEVER_SUBMITTED_CODES.has(String(row.last_error_code ?? ""))
  );
}

/** Per order, its shipments that may be at India Post. */
export async function loadBlockingShipments(
  supabase: SupabaseClient,
  input: { organizationId: string; orderIds: string[] }
) {
  const byOrder = new Map<string, SiblingShipment[]>();
  const orderIds = [...new Set(input.orderIds.filter(Boolean))];
  // Chunked: a long id list does not fit in the request URL.
  for (let index = 0; index < orderIds.length; index += 200) {
    const { data, error } = await supabase
      .from("shipments")
      .select("id, order_id, status, booked_at, barcode, tracking_number, provider_ref, last_error_code, metadata")
      .eq("organization_id", input.organizationId)
      .in("order_id", orderIds.slice(index, index + 200));
    if (error) throw error;
    for (const row of (data ?? []) as SiblingShipment[]) {
      if (!siblingBlocksBooking(row)) continue;
      const orderId = String(row.order_id);
      byOrder.set(orderId, [...(byOrder.get(orderId) ?? []), row]);
    }
  }
  return byOrder;
}

export function siblingBookedMessage(sibling: SiblingShipment) {
  const barcode = shipmentBarcode(sibling.tracking_number || sibling.barcode);
  return sibling.booked_at
    ? `This order is already booked with India Post${barcode ? ` as ${barcode}` : ""}. Cancel this extra shipment.`
    : `Another shipment of this order${barcode ? ` (${barcode})` : ""} may already be with India Post. Check or cancel that one before booking this one.`;
}
