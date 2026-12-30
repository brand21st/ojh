import { describe, expect, it } from "vitest";
import {
  BUSINESS_FEATURES,
  FEATURE,
  PRO_FEATURES,
  STARTER_FEATURES,
  automationToggleLock,
  expandPlanFeatures,
  featuresForLiveSubscription,
  lockedFeatureForApi,
  lockedFeatureForPath,
  showsStarterOfficialIndiaPostLabel,
} from "@/modules/billing/entitlements";

describe("plan entitlements", () => {
  it("uses catalog floors for starter, pro, and business slugs", () => {
    expect(expandPlanFeatures([], { slug: "starter" })).toEqual(STARTER_FEATURES);
    expect(expandPlanFeatures([], { slug: "pro" })).toEqual(PRO_FEATURES);
    expect(PRO_FEATURES).toContain(FEATURE.analytics);
    expect(PRO_FEATURES).toContain(FEATURE.multiPrint);
    expect(STARTER_FEATURES).not.toContain(FEATURE.analytics);
    expect(STARTER_FEATURES).not.toContain(FEATURE.multiPrint);
    expect(expandPlanFeatures([], { slug: "business" })).toEqual(BUSINESS_FEATURES);
  });

  it("grants features saved on the plan, including Multi print", () => {
    const starter = expandPlanFeatures([FEATURE.shopify, FEATURE.multiPrint], { slug: "starter" });
    expect(starter).toContain(FEATURE.multiPrint);
    expect(starter).toContain(FEATURE.shopify);
    expect(starter).not.toContain(FEATURE.analytics);
    const pro = expandPlanFeatures(
      [FEATURE.multiPrint, FEATURE.wati, FEATURE.packing, FEATURE.support],
      { slug: "pro" }
    );
    expect(pro).toEqual(expect.arrayContaining([FEATURE.multiPrint, FEATURE.wati, FEATURE.packing, FEATURE.support]));
    expect(expandPlanFeatures([FEATURE.shopify], { slug: "pro" })).not.toContain(FEATURE.multiPrint);
    expect(expandPlanFeatures(["Up to 3,000 orders per billing period"], { slug: "pro" })).toEqual(PRO_FEATURES);
  });

  it("unlocks every catalog feature during trial", () => {
    expect(expandPlanFeatures([], { trial: true, slug: "starter" })).toEqual(BUSINESS_FEATURES);
  });

  it("removes plan features once paid coverage has ended", () => {
    expect(
      featuresForLiveSubscription({
        coverageEnded: true,
        trial: false,
        status: "ACTIVE",
        slug: "pro",
        features: PRO_FEATURES,
      })
    ).toEqual([]);
  });

  it("does not keep trial unlocks after the trial flag is false", () => {
    expect(expandPlanFeatures([], { trial: false, slug: "starter" })).toEqual(STARTER_FEATURES);
    expect(expandPlanFeatures([], { trial: false, slug: "starter" })).not.toContain(FEATURE.wati);
  });

  it("shows official India Post label buttons only on Starter", () => {
    expect(showsStarterOfficialIndiaPostLabel({ slug: "starter" })).toBe(true);
    expect(showsStarterOfficialIndiaPostLabel({ slug: "pro" })).toBe(false);
    expect(showsStarterOfficialIndiaPostLabel({ slug: "business" })).toBe(false);
    expect(showsStarterOfficialIndiaPostLabel({ slug: "starter", trial: true })).toBe(false);
  });

  it("expands Everything in Pro for custom slugs", () => {
    const features = expandPlanFeatures([FEATURE.proBundle, FEATURE.wati], { slug: "growth" });
    expect(features).toEqual(expect.arrayContaining([...PRO_FEATURES, FEATURE.wati]));
  });

  it("locks premium dashboard routes", () => {
    expect(lockedFeatureForPath("/dashboard/analytics")).toBe(FEATURE.analytics);
    expect(lockedFeatureForPath("/dashboard/invoices")).toBe(FEATURE.invoices);
    expect(lockedFeatureForPath("/dashboard/invoices/customize")).toBe(FEATURE.invoices);
    expect(lockedFeatureForPath("/dashboard/tracking")).toBe(FEATURE.trackingPage);
    expect(lockedFeatureForPath("/dashboard/labels/customize")).toBe(FEATURE.packing);
    expect(lockedFeatureForPath("/dashboard/labels/templates")).toBe(FEATURE.packing);
    expect(lockedFeatureForPath("/dashboard/labels/multi-print")).toBe(FEATURE.multiPrint);
    expect(lockedFeatureForPath("/dashboard/orders")).toBeNull();
    expect(lockedFeatureForPath("/dashboard/orders/bulk-excel")).toBe(FEATURE.bulk);
    expect(lockedFeatureForPath("/dashboard/integrations")).toBeNull();
    expect(lockedFeatureForPath("/dashboard/automation")).toBeNull();
    expect(lockedFeatureForPath("/dashboard/integrations/wati")).toBe(FEATURE.wati);
  });

  it("locks matching write APIs", () => {
    expect(lockedFeatureForApi("GET", "dashboard/analytics", ["dashboard", "analytics"])).toBe(FEATURE.analytics);
    expect(lockedFeatureForApi("GET", "sales-invoices", ["sales-invoices"])).toBe(FEATURE.invoices);
    expect(lockedFeatureForApi("GET", "invoices", ["invoices"])).toBe(FEATURE.invoices);
    expect(lockedFeatureForApi("PUT", "invoice-template", ["invoice-template"])).toBe(FEATURE.invoices);
    expect(lockedFeatureForApi("GET", "tracking", ["tracking"])).toBe(FEATURE.trackingPage);
    expect(lockedFeatureForApi("PATCH", "tracking-pages", ["tracking-pages"])).toBe(FEATURE.trackingPage);
    expect(lockedFeatureForApi("POST", "labels/bulk-download", ["labels", "bulk-download"])).toBe(FEATURE.bulk);
    expect(lockedFeatureForApi("POST", "labels/bulk-print", ["labels", "bulk-print"])).toBe(FEATURE.bulk);
    expect(lockedFeatureForApi("POST", "bookings/validate", ["bookings", "validate"])).toBe(FEATURE.bulk);
    expect(lockedFeatureForApi("POST", "bookings/excel-imports", ["bookings", "excel-imports"])).toBe(FEATURE.bulk);
    expect(lockedFeatureForApi("GET", "automation", ["automation"])).toBeNull();
    expect(lockedFeatureForApi("PATCH", "automation", ["automation"])).toBe(FEATURE.automation);
    expect(lockedFeatureForApi("POST", "integrations/shopify", ["integrations", "shopify"])).toBe(FEATURE.shopify);
    expect(lockedFeatureForApi("POST", "label-template/multi-sheet", ["label-template", "multi-sheet"])).toBe(
      FEATURE.multiPrint
    );
    expect(
      lockedFeatureForApi("PUT", "label-template/multi-print-default", ["label-template", "multi-print-default"])
    ).toBe(FEATURE.multiPrint);
    expect(lockedFeatureForApi("POST", "label-template/custom-preview", ["label-template", "custom-preview"])).toBeNull();
    expect(lockedFeatureForApi("POST", "label-template/custom-download", ["label-template", "custom-download"])).toBeNull();
    expect(lockedFeatureForApi("PUT", "label-template", ["label-template"])).toBe(FEATURE.packing);
    expect(lockedFeatureForApi("GET", "labels", ["labels"])).toBeNull();
  });

  it("locks automation toggles until the matching plan feature is included", () => {
    const starter = (feature: string) => STARTER_FEATURES.includes(feature as (typeof STARTER_FEATURES)[number]);
    const pro = (feature: string) => PRO_FEATURES.includes(feature as (typeof PRO_FEATURES)[number]);
    expect(automationToggleLock("autoShopifySync", starter)).toBe(FEATURE.automation);
    expect(automationToggleLock("autoPackageSelection", starter)).toBeNull();
    expect(automationToggleLock("autoShopifyProcessing", starter)).toBe(FEATURE.automation);
    expect(automationToggleLock("autoWatiBooked", pro)).toBe(FEATURE.wati);
    expect(automationToggleLock("autoManifest", pro)).toBeNull();
    expect(automationToggleLock("autoLabelPrinting", pro)).toBeNull();
    expect(automationToggleLock("autoShopifyProcessing", pro)).toBeNull();
    expect(automationToggleLock("autoShopifyProcessing", (feature) => feature === FEATURE.automation)).toBe(
      FEATURE.shopify
    );
    expect(automationToggleLock("autoAiAddressCheck", pro)).toBeNull();
    expect(automationToggleLock("autoAiAddressCheck", (feature) => feature === FEATURE.automation)).toBe(
      FEATURE.indiaPost
    );
  });
});
