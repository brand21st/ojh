import { displayPlanFeatures } from "@/modules/billing/plan-features";

type PreviewPlan = { slug?: string | null; monthlyOrderLimit: number; features: string[] };

const MAX_LINES = 6;
/** Always shown when the plan has them, so a bigger plan never looks like it has less. */
const PRIORITY_FEATURES = [
  "Shopify order sync",
  "WooCommerce order sync",
  "WhatsApp (Wati) notifications",
  "Custom packing labels",
];
const QUOTA_LINE = /^up to [\d,]+ orders/i;

export function formatOrderQuota(limit: number) {
  return limit.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** The short feature list on a homepage plan card. */
export function planPreviewFeatures(plan: PreviewPlan) {
  const features = displayPlanFeatures(plan.features, plan.slug).filter((feature) => !QUOTA_LINE.test(feature));
  const priority = PRIORITY_FEATURES.filter((feature) => features.includes(feature));
  const rest = features.filter((feature) => !priority.includes(feature));
  return [`Up to ${formatOrderQuota(plan.monthlyOrderLimit)} orders/month`, ...priority, ...rest].slice(0, MAX_LINES);
}
