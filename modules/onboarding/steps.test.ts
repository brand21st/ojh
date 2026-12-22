import { describe, expect, it } from "vitest";
import {
  emptyFacts,
  evaluateSteps,
  isActivated,
  progressPercent,
  shouldShowWelcome,
  STEP_KEYS,
  type OnboardingFacts,
  type StepKey,
  type WelcomeAnswers,
} from "@/modules/onboarding/steps";

const answers: WelcomeAnswers = {
  hasIndiaPostContract: "yes",
  hasApiCredentials: "yes",
  businessType: "d2c_brand",
  monthlyVolume: "100_500",
  salesChannel: "shopify",
  preferredLanguage: "en",
};

function facts(patch: Partial<OnboardingFacts> = {}): OnboardingFacts {
  return { ...emptyFacts(), ...patch };
}

function statusOf(f: OnboardingFacts, key: StepKey, overrides = {}) {
  return evaluateSteps(f, overrides).find((step) => step.key === key)!;
}

const configured = facts({
  orgPhone: true,
  orgAddressFields: 4,
  indiaPost: { status: "CONNECTED", hasCredentials: true, hasError: false, hasCustomerId: true, hasContractId: true, activeContracts: 1 },
  barcode: { activeRanges: 1, usableRanges: 1 },
});

describe("evaluateSteps", () => {
  it("returns every step in catalogue order", () => {
    expect(evaluateSteps(facts(), {}).map((s) => s.key)).toEqual([...STEP_KEYS]);
  });

  it("starts a fresh workspace at not_started", () => {
    for (const step of evaluateSteps(facts({ welcomeAnswers: answers }), {})) {
      if (step.key === "business_profile") continue;
      expect(step.status).toBe("not_started");
    }
  });

  it("business_profile needs answers and an org phone", () => {
    expect(statusOf(facts(), "business_profile").status).toBe("not_started");
    expect(statusOf(facts({ welcomeAnswers: answers }), "business_profile").status).toBe("in_progress");
    expect(statusOf(facts({ orgPhone: true }), "business_profile").status).toBe("in_progress");
    expect(statusOf(facts({ welcomeAnswers: answers, orgPhone: true }), "business_profile").status).toBe("completed");
  });

  it("india_post_credentials follows the connection status", () => {
    const ip = configured.indiaPost;
    expect(statusOf(facts({ indiaPost: { ...ip, status: "CONNECTED" } }), "india_post_credentials").status).toBe("completed");
    expect(statusOf(facts({ indiaPost: { ...ip, status: "PENDING" } }), "india_post_credentials").status).toBe("in_progress");
    expect(statusOf(facts({ indiaPost: { ...ip, hasCredentials: false, status: "NOT_CONNECTED" } }), "india_post_credentials").status).toBe(
      "not_started"
    );
    const blocked = statusOf(facts({ indiaPost: { ...ip, status: "ERROR" } }), "india_post_credentials");
    expect(blocked).toMatchObject({ status: "blocked", reason: "connection_error" });
    expect(statusOf(facts({ indiaPost: { ...ip, status: "DISCONNECTED" } }), "india_post_credentials").status).toBe("blocked");
  });

  it("a rejected India Post login (pending with an error) is blocked", () => {
    const ip = configured.indiaPost;
    const step = statusOf(facts({ indiaPost: { ...ip, status: "PENDING", hasError: true } }), "india_post_credentials");
    expect(step).toMatchObject({ status: "blocked", reason: "connection_error" });
    expect(statusOf(facts({ indiaPost: { ...ip, status: "CONNECTED", hasError: true } }), "india_post_credentials").status).toBe(
      "completed"
    );
  });

  it("contract_ids needs a customer id and a contract", () => {
    const ip = { ...configured.indiaPost, hasContractId: false, activeContracts: 0 };
    expect(statusOf(facts({ indiaPost: ip }), "contract_ids").status).toBe("in_progress");
    expect(statusOf(facts({ indiaPost: { ...ip, activeContracts: 2 } }), "contract_ids").status).toBe("completed");
    expect(statusOf(facts({ indiaPost: { ...ip, hasCustomerId: false } }), "contract_ids").status).toBe("not_started");
  });

  it("awb_series blocks when every active range is used up", () => {
    expect(statusOf(facts({ barcode: { activeRanges: 1, usableRanges: 1 } }), "awb_series").status).toBe("completed");
    expect(statusOf(facts({ barcode: { activeRanges: 2, usableRanges: 0 } }), "awb_series")).toMatchObject({
      status: "blocked",
      reason: "awb_exhausted",
    });
    expect(statusOf(facts(), "awb_series").status).toBe("not_started");
  });

  it("sender_address accepts a default pickup or a full org address", () => {
    expect(statusOf(facts({ hasPickup: true }), "sender_address").status).toBe("completed");
    expect(statusOf(facts({ orgAddressFields: 4 }), "sender_address").status).toBe("completed");
    expect(statusOf(facts({ orgAddressFields: 2 }), "sender_address").status).toBe("in_progress");
  });

  it("shopify follows the connection, and is skipped for non-Shopify sellers", () => {
    expect(statusOf(facts({ shopify: { status: "CONNECTED" } }), "shopify").status).toBe("completed");
    expect(statusOf(facts({ shopify: { status: "PENDING" } }), "shopify").status).toBe("in_progress");
    expect(statusOf(facts({ shopify: { status: "ERROR" } }), "shopify")).toMatchObject({ status: "blocked", reason: "shopify_error" });
    const offline = statusOf(facts({ welcomeAnswers: { ...answers, salesChannel: "offline" } }), "shopify");
    expect(offline).toMatchObject({ status: "skipped", source: "auto" });
  });

  it("first_booking, first_label and team_invite read real activity", () => {
    expect(statusOf(facts({ shipments: { booked: 0, inFlight: 1 } }), "first_booking").status).toBe("in_progress");
    expect(statusOf(facts({ shipments: { booked: 3, inFlight: 0 } }), "first_booking").status).toBe("completed");
    expect(statusOf(facts({ labels: { ready: 0, pending: 1 } }), "first_label").status).toBe("in_progress");
    expect(statusOf(facts({ labels: { ready: 1, pending: 0 } }), "first_label").status).toBe("completed");
    expect(statusOf(facts({ team: { invites: 1, members: 1 } }), "team_invite").status).toBe("completed");
    expect(statusOf(facts({ team: { invites: 0, members: 2 } }), "team_invite").status).toBe("completed");
    expect(statusOf(facts({ team: { invites: 0, members: 1 } }), "team_invite").status).toBe("not_started");
  });

  it("real evidence beats a stored skip", () => {
    const step = statusOf(facts({ shipments: { booked: 1, inFlight: 0 } }), "first_booking", {
      first_booking: { status: "skipped", source: "user" },
    });
    expect(step).toMatchObject({ status: "completed", source: "auto" });
  });

  it("a stored override wins over a non-completed computed status", () => {
    const step = statusOf(facts({ barcode: { activeRanges: 1, usableRanges: 0 } }), "awb_series", {
      awb_series: { status: "needs_assistance", source: "admin", note: "Waiting on post office" },
    });
    expect(step).toMatchObject({ status: "needs_assistance", source: "admin", note: "Waiting on post office" });
  });

  it("a manual override keeps the blocked reason for support", () => {
    const step = statusOf(facts({ barcode: { activeRanges: 1, usableRanges: 0 } }), "awb_series", {
      awb_series: { status: "needs_assistance", source: "user" },
    });
    expect(step).toMatchObject({ status: "needs_assistance", reason: "awb_exhausted" });
  });
});

describe("activation and progress", () => {
  it("is activated only when all five core steps are completed", () => {
    expect(isActivated(evaluateSteps(configured, {}))).toBe(false);
    const done = facts({ ...configured, hasPickup: true, shipments: { booked: 1, inFlight: 0 } });
    expect(isActivated(evaluateSteps(done, {}))).toBe(true);
  });

  it("counts completed and skipped toward progress", () => {
    expect(progressPercent(evaluateSteps(facts(), {}))).toBe(0);
    const steps = evaluateSteps(facts({ welcomeAnswers: { ...answers, salesChannel: "offline" }, orgPhone: true }), {});
    // business_profile completed + shopify skipped = 2 of 9
    expect(progressPercent(steps)).toBe(22);
  });
});

describe("shouldShowWelcome", () => {
  const fresh = evaluateSteps(facts(), {});

  it("shows for a new workspace with the flag on", () => {
    expect(shouldShowWelcome({ enabled: true, welcomeCompletedAt: null, welcomeDismissedAt: null, steps: fresh })).toBe(true);
  });

  it("never shows while the flag is off, or once completed or dismissed", () => {
    expect(shouldShowWelcome({ enabled: false, welcomeCompletedAt: null, welcomeDismissedAt: null, steps: fresh })).toBe(false);
    expect(shouldShowWelcome({ enabled: true, welcomeCompletedAt: "2026-12-01", welcomeDismissedAt: null, steps: fresh })).toBe(false);
    expect(shouldShowWelcome({ enabled: true, welcomeCompletedAt: null, welcomeDismissedAt: "2026-12-01", steps: fresh })).toBe(false);
  });

  it("does not show to a workspace configured before rollout", () => {
    const steps = evaluateSteps(facts({ ...configured, hasPickup: true }), {});
    expect(shouldShowWelcome({ enabled: true, welcomeCompletedAt: null, welcomeDismissedAt: null, steps })).toBe(false);
  });

  it("does not show to a workspace that already booked", () => {
    const steps = evaluateSteps(facts({ shipments: { booked: 4, inFlight: 0 } }), {});
    expect(shouldShowWelcome({ enabled: true, welcomeCompletedAt: null, welcomeDismissedAt: null, steps })).toBe(false);
  });
});
