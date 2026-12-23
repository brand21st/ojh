import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { enqueueShopifyOrderSync, latestShopifySyncJob } from "@/modules/shopify/sync-job";

/** Opening Orders imports new Shopify orders at most this often per store. */
export const ORDER_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

export type OrderRefreshResult = {
  /** True when this call started an import (or one was already running). */
  queued: boolean;
  /** Why no new import was started, when queued is false. */
  reason: "recent" | "not_connected" | null;
  lastImportAt: string | null;
};

/** True when the last import started recently enough that another one would only repeat it. */
export function orderRefreshIsRecent(lastCreatedAt: string | null | undefined, now = Date.now()) {
  if (!lastCreatedAt) return false;
  const started = Date.parse(lastCreatedAt);
  return Number.isFinite(started) && now - started < ORDER_REFRESH_INTERVAL_MS;
}

/**
 * Starts a Shopify order import when the Orders page opens. Order webhooks can be missing or late,
 * so this is what brings new unfulfilled orders in. Throttled per store; a running import is reused.
 */
export async function refreshShopifyOrders(
  supabase: SupabaseClient,
  ctx: TenantContext,
  now = Date.now()
): Promise<OrderRefreshResult> {
  const last = await latestShopifySyncJob(supabase, ctx.organizationId);
  const lastImportAt = (last?.created_at as string | undefined) ?? null;
  if (orderRefreshIsRecent(lastImportAt, now)) {
    return { queued: false, reason: "recent", lastImportAt };
  }
  // force skips the dashboard's "auto sync" switch: the merchant opened Orders and expects new orders.
  const result = await enqueueShopifyOrderSync(supabase, {
    organizationId: ctx.organizationId,
    userId: ctx.userId,
    force: true,
  });
  if (!result.connected) return { queued: false, reason: "not_connected", lastImportAt };
  return { queued: true, reason: null, lastImportAt: new Date(now).toISOString() };
}
