import type { CartLine, StoreProduct } from "@/components/storefront/store-types";
import { ApiError } from "@/lib/hooks/use-api";

export const CART_TTL_MS = 30 * 86_400_000;

type SavedCart = { v: 1; savedAt: number; lines: CartLine[] };

function getItem(storage: Storage, key: string) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function removeItem(storage: Storage, key: string) {
  try {
    storage.removeItem(key);
  } catch {
    // storage unavailable
  }
}

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function usableLines(lines: CartLine[]) {
  return lines.filter((line) => line?.product?.id && line.quantity > 0);
}

/** The shopper's cart for one store. Expired or damaged data is removed; an old per-tab cart is moved over once. */
export function readCart(local: Storage, session: Storage, key: string, now: number): CartLine[] {
  const saved = getItem(local, key);
  const old = getItem(session, key);
  if (saved === null) {
    if (old === null) return [];
    const lines = parse(old);
    const moved = Array.isArray(lines) ? usableLines(lines) : [];
    if (moved.length) writeCart(local, key, moved, now);
    if (!moved.length || getItem(local, key) !== null) removeItem(session, key);
    return moved;
  }
  // Removed even when unused, so an old cart can never return after a newer one is emptied.
  if (old !== null) removeItem(session, key);
  const cart = parse(saved) as Partial<SavedCart> | null;
  if (cart?.v !== 1 || typeof cart.savedAt !== "number" || !Array.isArray(cart.lines) || now - cart.savedAt > CART_TTL_MS) {
    removeItem(local, key);
    return [];
  }
  return usableLines(cart.lines);
}

export function writeCart(local: Storage, key: string, lines: CartLine[], now: number): void {
  try {
    local.setItem(key, JSON.stringify({ v: 1, savedAt: now, lines } satisfies SavedCart));
  } catch {
    // storage full or unavailable: the cart still works in this page view
  }
}

/** `null` means the product is gone; a missing id means its refresh failed. Bundles are priced as a group and stay as they are. */
export function mergeRefreshedCart(current: CartLine[], fresh: Map<string, StoreProduct | null>): CartLine[] {
  return current.flatMap((line) => {
    if (line.bundle) return [line];
    const product = fresh.get(line.product.id);
    if (product === undefined) return [line];
    if (product === null) return [];
    const quantity = Math.min(line.quantity, product.onHand);
    return quantity > 0 ? [{ ...line, product, quantity }] : [];
  });
}

/** A paused store or a dead link is also a 404, so only an answer about this product counts. */
export function isMissingProduct(error: unknown, productId: string) {
  if (!(error instanceof ApiError) || error.code !== "RESOURCE_NOT_FOUND") return false;
  const details = (error.errors[0] as { details?: { productId?: unknown } | null }).details;
  return details?.productId === productId;
}
