import type { BillingPageData, BillingPlan, PlanSummary } from "@/components/shopify-app/types";
import type { BadgeTone } from "@/components/shopify-app/format";

/** Pure copy and rules for the Billing page (no React, so they are unit-testable). */

/** Only what this app does; the website's plan list also names features Shopify merchants can't reach. */
export const PLAN_FEATURES: Record<string, string[]> = {
  starter: ["Book India Post shipments", "Shipping labels", "Tracking numbers sent to Shopify", "Live rates at checkout"],
  pro: ["Everything in Starter", "Book many orders at once", "Download labels in bulk", "Manifests", "Automation settings"],
  business: ["Everything in Pro", "Priority support"],
};

export function planPrice(plan: Pick<BillingPlan, "price" | "currency">) {
  const locale = plan.currency === "INR" ? "en-IN" : "en-US";
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: plan.currency,
    minimumFractionDigits: Number.isInteger(plan.price) ? 0 : 2,
  }).format(plan.price);
}

export function planDate(iso: string | null) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).format(
    new Date(iso)
  );
}

export function planBadge(state: BillingPageData["state"]): { label: string; tone: BadgeTone } {
  if (state === "trial") return { label: "Free trial", tone: "info" };
  if (state === "active" || state === "direct") return { label: "Active", tone: "success" };
  if (state === "cancelled") return { label: "Cancelled", tone: "warning" };
  if (state === "frozen") return { label: "On hold", tone: "critical" };
  return { label: "No plan", tone: "critical" };
}

export function planStatusLine(data: BillingPageData): string {
  const plan = data.plans.find((item) => item.slug === data.planSlug);
  const price = plan ? `${planPrice(plan)} every 30 days` : null;
  switch (data.state) {
    case "trial":
      return data.planName
        ? `Every feature is free until ${planDate(data.trialEndsAt)}. ${data.planName} starts after that${price ? `, at ${price}` : ""}.`
        : `Every feature is free until ${planDate(data.trialEndsAt)}. Choose a plan before then to keep booking.`;
    case "active":
      return `${price ? `${price}, on your Shopify bill. ` : ""}Renews on ${planDate(data.periodEndsAt)}.`;
    case "cancelled":
      return `You can keep using PostBus until ${planDate(data.periodEndsAt)}. Choose a plan to continue after that.`;
    case "frozen":
      return "Shopify paused this plan because your store has an unpaid Shopify bill. Booking restarts once it's paid.";
    case "direct":
      return "You pay PostBus directly for this plan, so Shopify doesn't charge you.";
    default:
      return "Your free trial or plan has ended. Choose a plan to book shipments again.";
  }
}

/** Null when the button should not be shown: this is the plan the merchant already has. */
export function planAction(data: BillingPageData, plan: BillingPlan): string | null {
  const renewing = data.planSlug && data.state !== "cancelled" && data.state !== "ended";
  if (!renewing) return `Choose ${plan.name}`;
  if (data.planSlug === plan.slug) return null;
  const current = data.plans.find((item) => item.slug === data.planSlug);
  return current && plan.orderLimit > current.orderLimit ? `Upgrade to ${plan.name}` : `Switch to ${plan.name}`;
}

/** Home shows a banner only when the merchant has something to do about their plan. */
export function homePlanBanner(plan: PlanSummary | null | undefined) {
  if (!plan) return null;
  if (plan.state === "trial" && !plan.planChosen) {
    return { tone: "info" as const, heading: `Your free trial ends on ${planDate(plan.trialEndsAt)}`, text: "Choose a plan to keep booking after that." };
  }
  if (plan.state === "ended") {
    return { tone: "critical" as const, heading: "Your free trial or plan has ended", text: "Choose a plan to book shipments again." };
  }
  if (plan.state === "frozen") {
    return { tone: "critical" as const, heading: "Your PostBus plan is on hold", text: "Pay your Shopify bill to start booking again." };
  }
  return null;
}
