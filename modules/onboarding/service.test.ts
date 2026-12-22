import { describe, expect, it, vi } from "vitest";
import { parseStepOverrideBody, parseWelcomeBody, parsePreferencesBody, planProgressSync } from "@/modules/onboarding/service";
import { emptyFacts, evaluateSteps } from "@/modules/onboarding/steps";

vi.mock("@/modules/onboarding/analytics", () => ({ captureOnboardingAnalytics: async () => undefined }));

describe("parseStepOverrideBody", () => {
  it("accepts skipped, needs_assistance and clearing", () => {
    expect(parseStepOverrideBody("awb_series", { status: "skipped" })).toEqual({ key: "awb_series", status: "skipped", note: null });
    expect(parseStepOverrideBody("shopify", { status: "needs_assistance", note: " stuck " })).toEqual({
      key: "shopify",
      status: "needs_assistance",
      note: "stuck",
    });
    expect(parseStepOverrideBody("shopify", { status: null })).toEqual({ key: "shopify", status: null, note: null });
  });

  it("rejects an unknown step key", () => {
    expect(() => parseStepOverrideBody("drop_table", { status: "skipped" })).toThrow(/step/i);
  });

  it("rejects completed, which only real data can set", () => {
    expect(() => parseStepOverrideBody("first_booking", { status: "completed" })).toThrow();
    expect(() => parseStepOverrideBody("first_booking", { status: "blocked" })).toThrow();
  });

  it("caps the note at 500 characters", () => {
    expect(() => parseStepOverrideBody("shopify", { status: "needs_assistance", note: "x".repeat(501) })).toThrow();
  });
});

describe("parseWelcomeBody", () => {
  it("accepts a dismissal", () => {
    expect(parseWelcomeBody({ dismissed: true })).toEqual({ dismissed: true });
  });

  it("accepts complete answers and rejects unknown options", () => {
    const answers = {
      hasIndiaPostContract: "no",
      hasApiCredentials: "unsure",
      businessType: "reseller",
      monthlyVolume: "lt_100",
      salesChannel: "whatsapp_instagram",
      preferredLanguage: "ml",
    };
    expect(parseWelcomeBody(answers)).toEqual({ answers });
    expect(() => parseWelcomeBody({ ...answers, preferredLanguage: "fr" })).toThrow();
    expect(() => parseWelcomeBody({ ...answers, extra: "x" })).toThrow();
  });
});

describe("parsePreferencesBody", () => {
  it("accepts a partial update and rejects an empty one", () => {
    expect(parsePreferencesBody({ demoMode: true })).toEqual({ demoMode: true });
    expect(parsePreferencesBody({ whatsappOptOut: false, preferredLanguage: "ta" })).toEqual({
      whatsappOptOut: false,
      preferredLanguage: "ta",
    });
    expect(() => parsePreferencesBody({})).toThrow();
  });
});


describe("planProgressSync", () => {
  const NOW = "2026-12-05T06:00:00.000Z";
  const activatedSteps = evaluateSteps(
    {
      ...emptyFacts(),
      orgAddressFields: 4,
      indiaPost: { status: "CONNECTED", hasCredentials: true, hasError: false, hasCustomerId: true, hasContractId: true, activeContracts: 1 },
      barcode: { activeRanges: 1, usableRanges: 1 },
      shipments: { booked: 4, inFlight: 0 },
    },
    {}
  );
  const blockedSteps = evaluateSteps({ ...emptyFacts(), barcode: { activeRanges: 1, usableRanges: 0 } }, {});
  const seenRow = { activated_at: null, last_step_change_at: "2026-12-01T00:00:00Z", blocked_since: null };

  it("backfills a workspace that was already activated before onboarding first saw it", () => {
    const plan = planProgressSync({ row: null, steps: activatedSteps, now: NOW, firstBookedAt: "2026-06-01T10:00:00Z" });
    expect(plan.patch.activated_at).toBe("2026-06-01T10:00:00Z");
    expect(plan.backfill).toBe(true);
  });

  it("stamps now and emits analytics for a workspace that activates while observed", () => {
    const plan = planProgressSync({ row: seenRow, steps: activatedSteps, now: NOW, firstBookedAt: NOW });
    expect(plan.patch.activated_at).toBe(NOW);
    expect(plan.backfill).toBe(false);
  });

  it("starts and clears the blocked clock", () => {
    expect(planProgressSync({ row: seenRow, steps: blockedSteps, now: NOW, firstBookedAt: null }).patch.blocked_since).toBe(NOW);
    const still = planProgressSync({ row: { ...seenRow, blocked_since: "2026-12-04T00:00:00Z" }, steps: blockedSteps, now: NOW, firstBookedAt: null });
    expect("blocked_since" in still.patch).toBe(false);
    const cleared = planProgressSync({ row: { ...seenRow, blocked_since: "2026-12-04T00:00:00Z" }, steps: activatedSteps, now: NOW, firstBookedAt: null });
    expect(cleared.patch.blocked_since).toBeNull();
  });
});
