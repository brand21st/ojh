import type { CartLine, StoreProduct } from "@/components/storefront/store-types";
import { cardIds, cardInStock } from "@/modules/storefront/variants";

/** Checkout suggestions: only items the shopper can still buy with the chosen payment method. */
export function pickCheckoutRecommendations(source: StoreProduct[], cart: CartLine[], preference: "PREPAID" | "COD") {
  return pickStoreRecommendations(
    source.filter((item) => (preference === "COD" ? item.codEnabled : item.prepaidEnabled)),
    cart,
    cart.flatMap((line) => line.product.crossSellIds ?? []),
    { limit: 6 }
  );
}

export function pickStoreRecommendations(
  source: StoreProduct[],
  cart: CartLine[],
  configuredIds: string[],
  options?: { categoryIds?: string[]; excludeId?: string; limit?: number }
) {
  const limit = Math.min(8, Math.max(1, options?.limit ?? 3));
  const inCart = new Set(cart.map((line) => line.product.id));
  if (options?.excludeId) inCart.add(options.excludeId);
  const byId = new Map<string, StoreProduct>();
  for (const item of source) for (const id of cardIds(item)) if (!byId.has(id)) byId.set(id, item);
  const seen = new Set<string>();
  const picked: StoreProduct[] = [];

  function push(item: StoreProduct | undefined) {
    if (!item || !cardInStock(item) || cardIds(item).some((id) => inCart.has(id) || seen.has(id))) return;
    for (const id of cardIds(item)) seen.add(id);
    picked.push(item);
  }

  for (const id of configuredIds) push(byId.get(id));
  if (picked.length >= limit) return picked.slice(0, limit);

  const categoryIds = new Set(
    options?.categoryIds ??
      cart.flatMap((line) => line.product.categoryIds ?? [])
  );
  if (categoryIds.size) {
    for (const item of source) {
      if (item.categoryIds?.some((id) => categoryIds.has(id))) push(item);
      if (picked.length >= limit) return picked.slice(0, limit);
    }
  }

  for (const item of source) {
    push(item);
    if (picked.length >= limit) break;
  }
  return picked.slice(0, limit);
}
