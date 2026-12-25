/** Autopay facts read from a subscription row. No server imports: the Billing page uses this too. */

export const AUTOPAY_ON_STATUSES = ["authenticated", "active", "pending"] as const;

/** Razorpay can take a while to collect, and retries a failed charge for up to three days. */
export const AUTOPAY_GRACE_MS = 3 * 86_400_000;

/** Server-only switch, read on every call (always off in the browser). */
export function autopayEnabled() {
  return (process.env.POSTBUS_AUTOPAY_ENABLED ?? "").trim().toLowerCase() === "true";
}

export type AutopayFields = {
  autopay_subscription_id?: string | null;
  autopay_status?: string | null;
  autopay_plan_id?: string | null;
  autopay_amount_paise?: number | null;
  autopay_start_at?: string | null;
};

export function autopayIsOn(row: AutopayFields | null | undefined) {
  return (AUTOPAY_ON_STATUSES as readonly string[]).includes(row?.autopay_status ?? "");
}

/** Autopay is approved and its first charge is due or being collected, so access must not stop yet. */
export function autopayCoversGap(row: AutopayFields, now = Date.now()) {
  if (!autopayIsOn(row) || !row.autopay_start_at) return false;
  return now < new Date(row.autopay_start_at).getTime() + AUTOPAY_GRACE_MS;
}
