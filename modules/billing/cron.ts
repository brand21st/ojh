import type { SupabaseClient } from "@supabase/supabase-js";
import { BILLING_NOTICE, insertBillingNotification } from "@/lib/notifications/billing";
import { writeSubscriptionHistory } from "@/modules/billing/audit";
import { autopayCoversGap, autopayIsOn } from "@/modules/billing/autopay-state";
import { fetchRazorpaySubscription } from "@/modules/razorpay/client";
import { isBillingConfiguredAsync } from "@/modules/razorpay/config";
import { logError } from "@/lib/logger";

export async function runBillingSweep(supabase: SupabaseClient) {
  const now = new Date();
  const { data: expiring } = await supabase
    .from("subscriptions")
    .select("id, organization_id, status, cancel_at_period_end, current_period_end, trial_end, trial_manual_override, razorpay_subscription_id, shopify_subscription_id, autopay_status, autopay_start_at")
    .in("status", ["TRIAL", "ACTIVE", "PAST_DUE", "PAYMENT_FAILED"])
    .lte("current_period_end", now.toISOString());

  let expired = 0;
  for (const row of expiring ?? []) {
    const trialEnd = row.trial_end ? new Date(row.trial_end).getTime() : NaN;
    if (row.trial_manual_override && Number.isFinite(trialEnd) && trialEnd > now.getTime()) {
      continue;
    }
    if (row.shopify_subscription_id && !row.cancel_at_period_end) {
      // Shopify renews by itself. Asking it also catches a cancellation whose webhook never arrived.
      try {
        const { syncShopifySubscription } = await import("@/lib/shopify-app/billing");
        await syncShopifySubscription(row.organization_id);
      } catch (error) {
        logError("billing.shopify_sync_failed", {
          subscriptionId: row.id,
          message: error instanceof Error ? error.message : "unknown",
        });
      }
      continue;
    }
    // Razorpay is still collecting the first autopay payment.
    if (!row.cancel_at_period_end && autopayCoversGap(row, now.getTime())) continue;
    // One-time checkout buys a single period; only Razorpay recurring subscriptions renew themselves.
    const oneTimePeriod = !row.razorpay_subscription_id;
    const shouldExpire =
      row.cancel_at_period_end || oneTimePeriod || row.status === "TRIAL" || row.status === "PAYMENT_FAILED";
    if (!shouldExpire) continue;
    await supabase.from("subscriptions").update({ status: "EXPIRED" }).eq("id", row.id);
    await writeSubscriptionHistory(supabase, {
      organizationId: row.organization_id,
      subscriptionId: row.id,
      fromStatus: row.status,
      toStatus: "EXPIRED",
      reason: "period_ended",
      actor: "SYSTEM",
    });
    expired += 1;
    const { scheduleSheetsCrmEvent } = await import("@/modules/sheets-crm/enqueue");
    scheduleSheetsCrmEvent({ eventType: "subscription.updated", organizationId: row.organization_id });
  }

  const soon = new Date(Date.now() + 3 * 86400000).toISOString();
  const { data: ending } = await supabase
    .from("subscriptions")
    .select("id, organization_id, current_period_end, autopay_status")
    .eq("status", "ACTIVE")
    .lte("current_period_end", soon)
    .gte("current_period_end", now.toISOString());
  for (const row of ending ?? []) {
    if (autopayIsOn(row)) continue;
    await insertBillingNotification(supabase, {
      organizationId: row.organization_id,
      ...BILLING_NOTICE.expiring,
      entityId: row.id,
    });
  }

  let reconciled = 0;
  if (await isBillingConfiguredAsync()) {
    const { data: autopay } = await supabase
      .from("subscriptions")
      .select("*, plans!plan_id(*)")
      .not("autopay_subscription_id", "is", null);
    for (const row of autopay ?? []) {
      try {
        const { syncAutopay } = await import("@/modules/billing/autopay");
        await syncAutopay(supabase, row);
      } catch (error) {
        logError("billing.autopay_sync_failed", {
          subscriptionId: row.id,
          message: error instanceof Error ? error.message : "unknown",
        });
      }
    }
    const { data: live } = await supabase
      .from("subscriptions")
      .select("id, razorpay_subscription_id, status")
      .is("autopay_subscription_id", null)
      .not("razorpay_subscription_id", "is", null)
      .in("status", ["ACTIVE", "PAST_DUE", "PAUSED", "PAYMENT_FAILED"]);
    for (const row of live ?? []) {
      try {
        const remote = await fetchRazorpaySubscription(String(row.razorpay_subscription_id));
        const remoteStatus = String(remote.status ?? "");
        const mapped =
          remoteStatus === "active"
            ? "ACTIVE"
            : remoteStatus === "paused"
              ? "PAUSED"
              : remoteStatus === "cancelled"
                ? "CANCELLED"
                : remoteStatus === "completed"
                  ? "EXPIRED"
                  : remoteStatus === "halted"
                    ? "PAYMENT_FAILED"
                    : null;
        if (mapped && mapped !== row.status) {
          await supabase.from("subscriptions").update({ status: mapped }).eq("id", row.id);
          reconciled += 1;
        }
      } catch (error) {
        logError("billing.reconcile_failed", {
          subscriptionId: row.id,
          message: error instanceof Error ? error.message : "unknown",
        });
      }
    }
  }

  return { expired, expiringNotices: ending?.length ?? 0, reconciled };
}
