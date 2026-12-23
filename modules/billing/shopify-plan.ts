import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";

/** Rules for plans charged by Shopify. Pure except rollShopifyPeriod, so they are unit-testable. */

export const SHOPIFY_TRIAL_DAYS = 3;
/** Shopify's monthly interval is exactly 30 days. */
export const SHOPIFY_CYCLE_MS = 30 * 86_400_000;

/**
 * Shopify charges an app in the store's own billing currency or in US dollars. Indian stores pay the
 * website's rupee price; every other store pays this dollar price.
 */
export const SHOPIFY_USD_PRICES: Record<string, number> = { starter: 5.99, pro: 16.99, business: 39.99 };

export type ShopifyPlanPrice = { amount: number; currency: "INR" | "USD" };

export function shopifyPlanPrice(
  plan: { slug: string; monthly_price_paise: number },
  billingCurrency: string
): ShopifyPlanPrice | null {
  if (billingCurrency === "INR") {
    const amount = Number(plan.monthly_price_paise) / 100;
    return amount > 0 ? { amount, currency: "INR" } : null;
  }
  const usd = SHOPIFY_USD_PRICES[plan.slug];
  return usd ? { amount: usd, currency: "USD" } : null;
}

export function shopifyPlanName(plan: { name: string }) {
  return `PostBus ${plan.name}`;
}

/** The charge only carries a name back, so the name is how a Shopify subscription maps to a plan. */
export function planForShopifyName<T extends { name: string; slug: string }>(plans: T[], name: string): T | null {
  const wanted = name.trim().toLowerCase();
  return plans.find((plan) => shopifyPlanName(plan).toLowerCase() === wanted) ?? null;
}

/** Whole days for Shopify, rounded up so the first charge never lands before the PostBus trial ends. */
export function trialDaysLeft(trialEnd: string | null | undefined, now = Date.now()) {
  const left = trialEnd ? new Date(trialEnd).getTime() - now : 0;
  return left > 0 ? Math.ceil(left / 86_400_000) : 0;
}

/** Next 30-day window after `endedAt` that contains `now`. */
export function nextShopifyPeriod(endedAt: number, now = Date.now()) {
  const passed = Math.max(0, Math.floor((now - endedAt) / SHOPIFY_CYCLE_MS));
  const start = endedAt + passed * SHOPIFY_CYCLE_MS;
  return { start: new Date(start).toISOString(), end: new Date(start + SHOPIFY_CYCLE_MS).toISOString() };
}

export type ShopifyPeriodRow = {
  id: string;
  status: string;
  order_limit?: number | null;
  current_period_start?: string | null;
  current_period_end?: string | null;
  cancel_at_period_end?: boolean | null;
  shopify_subscription_id?: string | null;
};

/**
 * Shopify renews on its own and sends no renewal webhook, so the next order allowance starts here when
 * the stored period has passed. A cancelled or unpaid (paused) plan never rolls.
 */
export async function rollShopifyPeriod<T extends ShopifyPeriodRow>(
  admin: SupabaseClient,
  row: T,
  planOrderLimit: number | null,
  now = Date.now()
): Promise<T> {
  const ended = row.current_period_end ? new Date(row.current_period_end).getTime() : NaN;
  if (!row.shopify_subscription_id || row.cancel_at_period_end || !(ended <= now)) return row;
  if (row.status !== "TRIAL" && row.status !== "ACTIVE") return row;
  const period = nextShopifyPeriod(ended, now);
  const patch = {
    status: "ACTIVE",
    order_limit: planOrderLimit,
    current_period_start: period.start,
    current_period_end: period.end,
    renews_at: period.end,
    expires_at: period.end,
  };
  // Matching the old period end means two workers can't both roll it.
  const { error } = await admin
    .from("subscriptions")
    .update(patch)
    .eq("id", row.id)
    .eq("current_period_end", row.current_period_end as string);
  if (error) {
    logError("billing.shopify_roll_failed", { subscriptionId: row.id, message: error.message });
    return row;
  }
  return { ...row, ...patch };
}
