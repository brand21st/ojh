import { ApiError } from "@/lib/hooks/use-api";

/** Marks an order that was sent but never answered. Holds only the time it was sent. */
export const PENDING_ORDER_TTL_MS = 86_400_000;

export function readPendingOrder(local: Storage, key: string, now: number): number | null {
  try {
    const saved = local.getItem(key);
    if (saved === null) return null;
    const sentAt = Number(saved);
    if (sentAt > 0 && now - sentAt < PENDING_ORDER_TTL_MS) return sentAt;
    local.removeItem(key);
  } catch {
    // storage unavailable
  }
  return null;
}

export function savePendingOrder(local: Storage, key: string, sentAt: number): void {
  try {
    local.setItem(key, String(sentAt));
  } catch {
    // storage full or unavailable
  }
}

export function clearPendingOrder(local: Storage, key: string): void {
  try {
    local.removeItem(key);
  } catch {
    // storage unavailable
  }
}

// Conflicts raised before an order is saved. "Already being submitted" is also a conflict, so an unknown one proves nothing.
const REJECTED_CONFLICT = /\bplac(?:e|ing) your order\b|^Could not apply the coupon\b/;

/** True only when the server clearly refused this attempt. Anything else may have become an order. */
export function provesNoOrder(error: unknown) {
  if (!(error instanceof ApiError) || !error.code || error.status < 400 || error.status >= 500) return false;
  return error.code !== "CONFLICT" || REJECTED_CONFLICT.test(error.message);
}
