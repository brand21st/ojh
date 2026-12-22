/**
 * Onboarding step engine. Pure: no I/O. Every status except skipped / needs_assistance comes
 * from real workspace data (OnboardingFacts). Stored overrides never mark a step completed,
 * and proof of completion always beats a stored override.
 */

export const STEP_KEYS = [
  "business_profile",
  "india_post_credentials",
  "contract_ids",
  "awb_series",
  "sender_address",
  "shopify",
  "first_booking",
  "first_label",
  "team_invite",
] as const;

export type StepKey = (typeof STEP_KEYS)[number];

export const STEP_STATUSES = [
  "not_started",
  "in_progress",
  "completed",
  "skipped",
  "blocked",
  "needs_assistance",
] as const;

export type StepStatus = (typeof STEP_STATUSES)[number];

export const OVERRIDE_STATUSES = ["skipped", "needs_assistance"] as const;
export type OverrideStatus = (typeof OVERRIDE_STATUSES)[number];

/** The steps that must be completed before a workspace counts as activated. */
export const CORE_STEPS: readonly StepKey[] = [
  "india_post_credentials",
  "contract_ids",
  "awb_series",
  "sender_address",
  "first_booking",
];

/** Setup steps that mean an existing customer has already configured PostBus. */
const SETUP_CORE: readonly StepKey[] = ["india_post_credentials", "contract_ids", "awb_series", "sender_address"];

export const ONBOARDING_LANGUAGES = ["en", "ml", "hi", "ta"] as const;
export type OnboardingLanguage = (typeof ONBOARDING_LANGUAGES)[number];

export const WELCOME_OPTIONS = {
  hasIndiaPostContract: ["yes", "no", "unsure"],
  hasApiCredentials: ["yes", "no", "unsure"],
  businessType: ["d2c_brand", "reseller", "marketplace_seller", "offline_store", "other"],
  monthlyVolume: ["lt_100", "100_500", "500_2000", "gt_2000"],
  salesChannel: ["shopify", "woocommerce", "website_other", "whatsapp_instagram", "offline"],
  preferredLanguage: ONBOARDING_LANGUAGES,
} as const;

export type WelcomeAnswers = {
  hasIndiaPostContract: (typeof WELCOME_OPTIONS.hasIndiaPostContract)[number];
  hasApiCredentials: (typeof WELCOME_OPTIONS.hasApiCredentials)[number];
  businessType: (typeof WELCOME_OPTIONS.businessType)[number];
  monthlyVolume: (typeof WELCOME_OPTIONS.monthlyVolume)[number];
  salesChannel: (typeof WELCOME_OPTIONS.salesChannel)[number];
  preferredLanguage: OnboardingLanguage;
};

export type OnboardingFacts = {
  welcomeAnswers: WelcomeAnswers | null;
  orgPhone: boolean;
  /** How many of line1, city, state, pincode are set on the organization (0-4). */
  orgAddressFields: number;
  hasPickup: boolean;
  indiaPost: {
    status: string | null;
    hasCredentials: boolean;
    /** last_error is set (text never leaves facts.ts). */
    hasError: boolean;
    hasCustomerId: boolean;
    hasContractId: boolean;
    activeContracts: number;
  };
  barcode: { activeRanges: number; usableRanges: number };
  shopify: { status: string | null };
  shipments: { booked: number; inFlight: number };
  labels: { ready: number; pending: number };
  team: { invites: number; members: number };
};

export type StepOverride = {
  status: OverrideStatus;
  source: "user" | "admin";
  note?: string | null;
};

export type EvaluatedStep = {
  key: StepKey;
  status: StepStatus;
  source: "auto" | "user" | "admin";
  /** Machine code only; never raw provider error text. */
  reason?: string;
  note?: string | null;
};

export function emptyFacts(): OnboardingFacts {
  return {
    welcomeAnswers: null,
    orgPhone: false,
    orgAddressFields: 0,
    hasPickup: false,
    indiaPost: { status: null, hasCredentials: false, hasError: false, hasCustomerId: false, hasContractId: false, activeContracts: 0 },
    barcode: { activeRanges: 0, usableRanges: 0 },
    shopify: { status: null },
    shipments: { booked: 0, inFlight: 0 },
    labels: { ready: 0, pending: 0 },
    team: { invites: 0, members: 1 },
  };
}

export function isStepKey(value: unknown): value is StepKey {
  return typeof value === "string" && (STEP_KEYS as readonly string[]).includes(value);
}

type Computed = { status: StepStatus; reason?: string };

function upper(value: string | null) {
  return (value ?? "").toUpperCase();
}

function compute(key: StepKey, f: OnboardingFacts): Computed {
  switch (key) {
    case "business_profile": {
      const parts = Number(Boolean(f.welcomeAnswers)) + Number(f.orgPhone);
      return { status: parts === 2 ? "completed" : parts === 1 ? "in_progress" : "not_started" };
    }
    case "india_post_credentials": {
      const status = upper(f.indiaPost.status);
      if (status === "CONNECTED") return { status: "completed" };
      // A rejected login leaves status PENDING with last_error set; only the boolean reaches here.
      if (status === "ERROR" || status === "DISCONNECTED" || f.indiaPost.hasError) {
        return { status: "blocked", reason: "connection_error" };
      }
      return { status: f.indiaPost.hasCredentials ? "in_progress" : "not_started" };
    }
    case "contract_ids": {
      const contract = f.indiaPost.hasContractId || f.indiaPost.activeContracts > 0;
      if (f.indiaPost.hasCustomerId && contract) return { status: "completed" };
      return { status: f.indiaPost.hasCustomerId || contract ? "in_progress" : "not_started" };
    }
    case "awb_series": {
      if (f.barcode.usableRanges > 0) return { status: "completed" };
      if (f.barcode.activeRanges > 0) return { status: "blocked", reason: "awb_exhausted" };
      return { status: "not_started" };
    }
    case "sender_address": {
      if (f.hasPickup || f.orgAddressFields >= 4) return { status: "completed" };
      return { status: f.orgAddressFields > 0 ? "in_progress" : "not_started" };
    }
    case "shopify": {
      const status = upper(f.shopify.status);
      if (status === "CONNECTED") return { status: "completed" };
      if (status === "ERROR") return { status: "blocked", reason: "shopify_error" };
      if (status) return { status: "in_progress" };
      if (f.welcomeAnswers && f.welcomeAnswers.salesChannel !== "shopify") return { status: "skipped", reason: "not_shopify" };
      return { status: "not_started" };
    }
    case "first_booking":
      if (f.shipments.booked > 0) return { status: "completed" };
      return { status: f.shipments.inFlight > 0 ? "in_progress" : "not_started" };
    case "first_label":
      if (f.labels.ready > 0) return { status: "completed" };
      return { status: f.labels.pending > 0 ? "in_progress" : "not_started" };
    case "team_invite":
      return { status: f.team.invites > 0 || f.team.members > 1 ? "completed" : "not_started" };
  }
}

export function evaluateSteps(
  facts: OnboardingFacts,
  overrides: Partial<Record<StepKey, StepOverride>>
): EvaluatedStep[] {
  return STEP_KEYS.map((key) => {
    const computed = compute(key, facts);
    const override = overrides[key];
    if (computed.status !== "completed" && override) {
      return {
        key,
        status: override.status,
        source: override.source,
        note: override.note ?? null,
        ...(computed.reason ? { reason: computed.reason } : {}),
      };
    }
    return { key, status: computed.status, source: "auto", ...(computed.reason ? { reason: computed.reason } : {}) };
  });
}

function done(steps: EvaluatedStep[], keys: readonly StepKey[]) {
  return keys.every((key) => steps.find((step) => step.key === key)?.status === "completed");
}

export function isActivated(steps: EvaluatedStep[]): boolean {
  return done(steps, CORE_STEPS);
}

export function progressPercent(steps: EvaluatedStep[]): number {
  if (steps.length === 0) return 0;
  const finished = steps.filter((step) => step.status === "completed" || step.status === "skipped").length;
  return Math.round((finished / steps.length) * 100);
}

/** The next step a merchant should work on: first not completed / skipped step. */
export function currentStep(steps: EvaluatedStep[]): EvaluatedStep | null {
  return steps.find((step) => step.status !== "completed" && step.status !== "skipped") ?? null;
}

export function shouldShowWelcome(input: {
  enabled: boolean;
  welcomeCompletedAt: string | null;
  welcomeDismissedAt: string | null;
  steps: EvaluatedStep[];
}): boolean {
  if (!input.enabled) return false;
  if (input.welcomeCompletedAt || input.welcomeDismissedAt) return false;
  if (done(input.steps, SETUP_CORE)) return false;
  if (done(input.steps, ["first_booking"])) return false;
  return true;
}
