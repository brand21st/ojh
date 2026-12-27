import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";

/** Monthly payments that renew by themselves started this day. Customers who paid for a plan before it keep paying one period at a time. */
export const MONTHLY_RENEWAL_SINCE = "2026-12-25T00:00:00.000Z";

/**
 * True for a workspace that bought a plan with one-time payments before renewals existed.
 * A failed read also gives true, so an existing customer is never offered a renewal by mistake.
 */
export async function paysByHand(supabase: SupabaseClient, organizationId: string) {
  const { data, error } = await supabase
    .from("payments")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("status", "CAPTURED")
    .not("plan_id", "is", null)
    .is("razorpay_subscription_id", null)
    .lt("created_at", MONTHLY_RENEWAL_SINCE)
    .limit(1);
  if (error) {
    logError("billing.pays_by_hand_unread", { organizationId, message: error.message });
    return true;
  }
  return Boolean(data?.length);
}
