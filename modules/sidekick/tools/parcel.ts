/** Which of an order's shipments is the parcel, and whether India Post has it. */

type Row = Record<string, unknown>;

/** A barcode can be reserved before India Post accepts the parcel, so these are not booked yet. */
const UNBOOKED_STATUSES = new Set(["DRAFT", "VALIDATING", "QUEUED", "BOOKING", "CANCELLED", "FAILED", "RECOVERY_REQUIRED"]);

const statusOf = (shipment: Row) => String(shipment.status ?? "DRAFT").toUpperCase();
const hasBarcode = (shipment: Row) => Boolean(shipment.barcode || shipment.tracking_number);

/** "unconfirmed": the booking was sent but its result is unknown, so India Post may have the parcel. */
export function bookingState(shipment: Row): "booked" | "unconfirmed" | "not_booked" {
  const status = statusOf(shipment);
  if (hasBarcode(shipment) && (shipment.booked_at || !UNBOOKED_STATUSES.has(status))) return "booked";
  if (status === "RECOVERY_REQUIRED" || (status === "BOOKING" && hasBarcode(shipment))) return "unconfirmed";
  return "not_booked";
}

/** An order can have a newer draft beside the parcel already with India Post: the parcel wins. */
export function parcelShipment(order: Row): Row | null {
  const rows = (Array.isArray(order.shipments) ? (order.shipments as Row[]) : [])
    .filter((row) => statusOf(row) !== "CANCELLED")
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
  return (
    rows.find((row) => bookingState(row) === "booked") ??
    rows.find((row) => bookingState(row) === "unconfirmed") ??
    (order.shipment as Row | null | undefined) ??
    null
  );
}
