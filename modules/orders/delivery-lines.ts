import { roundMoney } from "@/modules/orders/payment";

/**
 * What the shopper paid for delivery. `shipping_amount` includes a store order's COD fee, so it is
 * split by the saved breakdown when that still adds up to the amount.
 */
export function orderDeliveryLines(order: { shipping_amount?: number | string | null; metadata?: Record<string, unknown> | null }) {
  const shipping = roundMoney(Number(order.shipping_amount ?? 0) || 0);
  if (shipping <= 0) return [];
  const storefront = order.metadata?.storefront as { delivery?: { charge?: unknown; codFee?: unknown } | null } | null | undefined;
  const charge = Number(storefront?.delivery?.charge);
  const codFee = Number(storefront?.delivery?.codFee);
  if (roundMoney(charge + codFee) !== shipping) return [{ label: "Delivery", amount: shipping }];
  return [
    { label: "Delivery", amount: charge },
    { label: "COD fee", amount: codFee },
  ].filter((line) => line.amount > 0);
}
