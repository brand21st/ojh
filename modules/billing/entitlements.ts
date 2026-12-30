import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { autopayEnabled } from "@/modules/billing/autopay-state";
import type { PlanEnding } from "@/modules/billing/plan-ending";
import { PLAN_FEATURE_OPTIONS } from "@/modules/billing/plan-features";
import {
  getLiveSubscription,
  mapPlan,
  type PlanRow,
  type SubscriptionRow,
} from "@/modules/billing/subscriptions";
import { trialIsLive } from "@/modules/billing/trial-policy";
import { paysByHand } from "@/modules/billing/pays-by-hand";
import { planEndsSoon } from "@/modules/billing/plan-ending";
import { planEndingFor, subscriptionCoverageEnded } from "@/modules/billing/usage";

export const FEATURE = {
  shopify: "Shopify order sync",
  woocommerce: "WooCommerce order sync",
  shipments: "Shipment workspace",
  labels: "Label and barcode workflows",
  starterBundle: "Everything in Starter",
  bulk: "Bulk shipping tools",
  automation: "Automation rules",
  manifests: "Manifest management",
  invoices: "Invoices",
  trackingPage: "Tracking page",
  analytics: "Analytics",
  multiPrint: "Multi print",
  proBundle: "Everything in Pro",
  support: "Priority support",
  wati: "WhatsApp (Wati) notifications",
  indiaPost: "India Post booking",
  packing: "Custom packing labels",
} as const;

export type PlanFeatureName = (typeof PLAN_FEATURE_OPTIONS)[number];

export const STARTER_FEATURES: PlanFeatureName[] = [
  FEATURE.shopify,
  FEATURE.woocommerce,
  FEATURE.shipments,
  FEATURE.labels,
  FEATURE.indiaPost,
];

export const PRO_FEATURES: PlanFeatureName[] = [
  ...STARTER_FEATURES,
  FEATURE.bulk,
  FEATURE.automation,
  FEATURE.manifests,
  FEATURE.invoices,
  FEATURE.trackingPage,
  FEATURE.analytics,
  FEATURE.multiPrint,
];

export const BUSINESS_FEATURES: PlanFeatureName[] = [
  ...PRO_FEATURES,
  FEATURE.support,
  FEATURE.wati,
  FEATURE.packing,
];

export const UPGRADE_PLAN_MESSAGE = "This feature is on a higher plan. Upgrade to continue.";

const NAV_FEATURES: Array<{ href: string; feature: string }> = [
  { href: "/dashboard/analytics", feature: FEATURE.analytics },
  { href: "/dashboard/invoices", feature: FEATURE.invoices },
  { href: "/dashboard/tracking", feature: FEATURE.trackingPage },
  { href: "/dashboard/manifests", feature: FEATURE.manifests },
  { href: "/dashboard/labels/customize", feature: FEATURE.packing },
  { href: "/dashboard/labels/templates", feature: FEATURE.packing },
  { href: "/dashboard/labels/multi-print", feature: FEATURE.multiPrint },
  { href: "/dashboard/orders/bulk-excel", feature: FEATURE.bulk },
  { href: "/dashboard/integrations/wati", feature: FEATURE.wati },
  { href: "/dashboard/integrations/india-post", feature: FEATURE.indiaPost },
  { href: "/dashboard/integrations/shopify", feature: FEATURE.shopify },
  { href: "/dashboard/integrations/woocommerce", feature: FEATURE.woocommerce },
];

function asPlan(value: PlanRow | PlanRow[] | null | undefined): PlanRow | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

export function canonicalFeaturesForSlug(slug?: string | null): PlanFeatureName[] | null {
  const key = (slug ?? "").toLowerCase();
  if (key === "starter") return STARTER_FEATURES;
  if (key === "pro") return PRO_FEATURES;
  if (key === "business") return BUSINESS_FEATURES;
  return null;
}

const ORDERS_FEATURE = /^up to .+ orders per billing period$/i;

function savedPlanFeatures(features: string[] | null | undefined) {
  const listed = (features ?? []).map((line) => line.trim()).filter((line) => line && !ORDERS_FEATURE.test(line));
  const allowed = new Set<string>(listed);
  if (listed.includes("Operational analytics")) allowed.add(FEATURE.analytics);
  if (listed.includes(FEATURE.starterBundle)) STARTER_FEATURES.forEach((item) => allowed.add(item));
  if (listed.includes(FEATURE.proBundle)) PRO_FEATURES.forEach((item) => allowed.add(item));
  return [...allowed];
}

export function featuresForLiveSubscription(input: {
  coverageEnded: boolean;
  trial: boolean;
  status?: string | null;
  features?: string[] | null;
  slug?: string | null;
}) {
  if (input.coverageEnded || (input.status ?? "").toUpperCase() === "EXPIRED") return [];
  return expandPlanFeatures(input.features, { trial: input.trial, slug: input.slug });
}

export function expandPlanFeatures(
  features: string[] | null | undefined,
  input?: { trial?: boolean; slug?: string | null }
): string[] {
  if (input?.trial) return [...BUSINESS_FEATURES];
  const saved = savedPlanFeatures(features);
  const canonical = canonicalFeaturesForSlug(input?.slug);
  const catalog = new Set<string>(PLAN_FEATURE_OPTIONS);
  const hasCatalogChoice = saved.some((line) => catalog.has(line));
  if (canonical && !hasCatalogChoice) return [...new Set([...canonical, ...saved])];
  return saved;
}

export function hasPlanFeature(features: string[] | null | undefined, feature: string) {
  return (features ?? []).includes(feature);
}

/** Official India Post Label / Download Label PDF is Starter-only (hidden on Pro and Business). */
export function showsStarterOfficialIndiaPostLabel(input?: { slug?: string | null; trial?: boolean }) {
  if (input?.trial) return false;
  return (input?.slug ?? "").toLowerCase() === "starter";
}

export function automationToggleLock(camel: string, allows: (feature: string) => boolean): string | null {
  // AutoPack is on for every workspace. Do not hide the switch behind Pro or Shopify.
  if (camel === "autoPackageSelection") return null;
  if (!allows(FEATURE.automation)) return FEATURE.automation;
  if (camel.startsWith("autoWati") && !allows(FEATURE.wati)) return FEATURE.wati;
  if (camel === "autoManifest" && !allows(FEATURE.manifests)) return FEATURE.manifests;
  if (
    (camel === "autoShopifySync" ||
      camel === "autoShopifyFulfillment" ||
      camel === "autoShopifyProcessing" ||
      camel === "autoPackageSelection") &&
    !allows(FEATURE.shopify)
  ) {
    return FEATURE.shopify;
  }
  if (
    (camel === "autoWooCommerceSync" || camel === "autoWooCommerceTracking") &&
    !allows(FEATURE.woocommerce)
  ) {
    return FEATURE.woocommerce;
  }
  if (
    (camel === "autoBooking" ||
      camel === "autoTrackingSync" ||
      camel === "autoLabelGeneration" ||
      camel === "autoAiAddressCheck") &&
    !allows(FEATURE.indiaPost)
  ) {
    return FEATURE.indiaPost;
  }
  return null;
}

export function lockedFeatureForPath(pathname: string): string | null {
  const match = NAV_FEATURES.filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`)).sort(
    (a, b) => b.href.length - a.href.length
  )[0];
  return match?.feature ?? null;
}

export function lockedFeatureForApi(method: string, path: string, slugs: string[]): string | null {
  if (method === "POST" && (path === "india-post/tariff-quotes" || /^orders\/[^/]+\/tariff-quote$/.test(path))) return FEATURE.indiaPost;
  if (path === "dashboard/analytics" || (slugs[0] === "dashboard" && slugs[1] === "analytics")) {
    return FEATURE.analytics;
  }
  if (slugs[0] === "invoices" || slugs[0] === "invoice-template" || slugs[0] === "sales-invoices" || slugs[0] === "sales-invoice-settings") return FEATURE.invoices;
  if (slugs[0] === "tracking" || slugs[0] === "tracking-pages") return FEATURE.trackingPage;
  if (slugs[0] === "automation" && method !== "GET") return FEATURE.automation;
  if (slugs[0] === "manifests" && method !== "GET") return FEATURE.manifests;
  if (
    path === "label-template/multi-sheet" ||
    path === "label-template/multi-print-default" ||
    (slugs[0] === "label-template" && (slugs[1] === "multi-sheet" || slugs[1] === "multi-print-default"))
  ) {
    return FEATURE.multiPrint;
  }
  // Sample preview/download share the custom label renderer. Multi print also opens custom-preview.
  if (
    path === "label-template/custom-preview" ||
    path === "label-template/custom-download" ||
    (slugs[0] === "label-template" && (slugs[1] === "custom-preview" || slugs[1] === "custom-download"))
  ) {
    return null;
  }
  if (slugs[0] === "label-template" && method !== "GET") return FEATURE.packing;
  if (
    path === "labels/bulk-download" ||
    path === "labels/bulk-print" ||
    (slugs[0] === "labels" && (slugs[1] === "bulk-download" || slugs[1] === "bulk-print"))
  ) {
    return FEATURE.bulk;
  }
  if (path === "orders/bulk/status") return FEATURE.bulk;
  if (slugs[0] === "bookings" || slugs[0] === "booking-queue") return FEATURE.bulk;
  if (slugs[0] === "integrations") {
    if (slugs[1] === "shopify" && method !== "GET") return FEATURE.shopify;
    if (slugs[1] === "woocommerce" && method !== "GET") return FEATURE.woocommerce;
    if (slugs[1] === "wati" && method !== "GET") return FEATURE.wati;
    if (slugs[1] === "india-post" && method !== "GET") return FEATURE.indiaPost;
  }
  return null;
}

export type PlanEntitlements = {
  features: string[];
  trial: boolean;
  planName: string | null;
  planSlug: string | null;
  status: string | null;
  trialEnd: string | null;
  trialCohort: string | null;
  coverageEnded: boolean;
  planEnding: PlanEnding | null;
};

async function loadEntitlementSubscription(supabase: SupabaseClient, organizationId: string, options: { strict?: boolean }) {
  const live = await getLiveSubscription(supabase, organizationId, options);
  if (live) return live;
  const { data, error } = await supabase
    .from("subscriptions")
    .select("*, plans!plan_id(*)")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error && options.strict) throw new Error(`Could not read the subscription (${error.code ?? "no code"}).`);
  return (data as SubscriptionRow | null) ?? null;
}

/** A failed read looks like an ended plan, or with `strict` is an error. */
export async function getOrganizationEntitlements(
  supabase: SupabaseClient,
  organizationId: string,
  options: { strict?: boolean } = {}
): Promise<PlanEntitlements> {
  const live = await loadEntitlementSubscription(supabase, organizationId, options);
  const plan = asPlan(live?.plans);
  const mapped = plan ? mapPlan(plan) : null;
  const trial = live ? trialIsLive(live) : false;
  const coverageEnded = live ? subscriptionCoverageEnded(live) || live.status === "EXPIRED" : true;
  const features = featuresForLiveSubscription({
    coverageEnded,
    trial,
    status: live?.status,
    features: mapped?.features ?? [],
    slug: mapped?.slug,
  });
  const planEnding = planEndingFor(live, { monthlyOffered: autopayEnabled() });
  // Only looked up while the reminder shows, because this runs on almost every request.
  if (planEnding?.canStartMonthly && planEndsSoon(planEnding.endsAt, Date.now()) && (await paysByHand(supabase, organizationId))) {
    planEnding.canStartMonthly = false;
  }
  return {
    features,
    trial,
    planName: mapped?.name ?? null,
    planSlug: mapped?.slug ?? null,
    status: live?.status ?? null,
    trialEnd: live?.trial_end ?? live?.current_period_end ?? null,
    trialCohort: live?.trial_cohort ?? null,
    coverageEnded,
    planEnding,
  };
}

export async function assertPlanFeature(
  supabase: SupabaseClient,
  organizationId: string,
  feature: string
) {
  const entitlements = await getOrganizationEntitlements(supabase, organizationId);
  if (hasPlanFeature(entitlements.features, feature)) return entitlements;
  throw new AppError(ERROR_CODES.FORBIDDEN, UPGRADE_PLAN_MESSAGE, { feature });
}

export async function assertAnyPlanFeature(
  supabase: SupabaseClient,
  organizationId: string,
  features: string[]
) {
  const entitlements = await getOrganizationEntitlements(supabase, organizationId);
  if (features.some((feature) => hasPlanFeature(entitlements.features, feature))) return entitlements;
  throw new AppError(ERROR_CODES.FORBIDDEN, UPGRADE_PLAN_MESSAGE, { feature: features[0] ?? null });
}
