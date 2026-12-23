/**
 * Set by checkout on every store order. metadata.storefront alone is not enough: a customer
 * replying YES to a collection link order adds that key too (mergeWhatsappLifecycle).
 */
export const STORE_ORDER_COLUMN = "metadata->storefront->>paymentPreference";

type SourcedOrder = { source?: string | null; storefront_payment?: string | null; metadata?: unknown };

/** For display only. Store orders are saved with source WHATSAPP, and rules must keep reading `source`. */
export function displayOrderSource(order: SourcedOrder): string {
  const source = (order.source ?? "").toUpperCase();
  if (source !== "WHATSAPP") return source;
  const metadata = order.metadata as { storefront?: { paymentPreference?: unknown } | null } | null | undefined;
  return (order.storefront_payment ?? metadata?.storefront?.paymentPreference) != null ? "STORE" : source;
}
