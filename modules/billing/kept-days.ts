/** Paying before a paid plan ends must not lose the days that are left. */

export type BillingCycle = "monthly" | "yearly";

export function addCycle(cycle: BillingCycle, from: Date) {
  const end = new Date(from);
  if (cycle === "yearly") end.setFullYear(end.getFullYear() + 1);
  else end.setMonth(end.getMonth() + 1);
  return end;
}

/**
 * When the newly paid month or year begins. The same plan keeps every unused day. Another plan gets
 * them by price, and never more days than were left, so a cheap plan cannot buy time on a bigger one.
 */
export function paidPeriodBegins(input: {
  running: {
    status?: string | null;
    plan_id: string;
    current_period_end?: string | null;
    shopify_subscription_id?: string | null;
  };
  runningMonthlyPaise?: number | null;
  nextPlanId: string;
  nextMonthlyPaise?: number | null;
  now: Date;
}) {
  const { running, now } = input;
  const left = running.current_period_end ? new Date(running.current_period_end).getTime() - now.getTime() : 0;
  // Trial days were not paid for, and Shopify plans are paid in Shopify.
  if (!(left > 0) || (running.status ?? "").toUpperCase() !== "ACTIVE" || running.shopify_subscription_id) return now;
  if (running.plan_id === input.nextPlanId) return new Date(now.getTime() + left);
  const from = Number(input.runningMonthlyPaise);
  const to = Number(input.nextMonthlyPaise);
  if (!(from > 0) || !(to > 0)) return now;
  return new Date(now.getTime() + Math.floor(left * Math.min(1, from / to)));
}
