import { describe, expect, it } from "vitest";
import {
  CRM_SEGMENT_COLUMN,
  autoFollowupsFor,
  isStaleAutoFollowup,
  parseCrmAccountQuery,
  primaryLifecycle,
  trialStatus,
  updateAccountSchema,
  type CrmAutoSource,
  type CrmLifecycleSource,
} from "@/modules/crm/schema";

const NOW = new Date("2026-12-05T10:00:00Z");

function row(overrides: Partial<CrmLifecycleSource> = {}): CrmLifecycleSource {
  return {
    is_new: false,
    is_on_trial: false,
    is_paid: false,
    is_trial_ending: false,
    is_at_risk: false,
    is_payment_failed: false,
    is_churned: false,
    is_trial_expired: false,
    subscription_status: null,
    trial_end: null,
    expired_at: null,
    ...overrides,
  };
}

describe("primaryLifecycle", () => {
  it("an expired trial is never New, even if a stale is_new says so", () => {
    const result = primaryLifecycle(row({ is_new: true, is_trial_expired: true, subscription_status: "EXPIRED" }));
    expect(result).toMatchObject({ key: "trial_expired", label: "Trial expired", isNew: false });
  });

  it("a fresh live trial is On trial and New", () => {
    expect(primaryLifecycle(row({ is_new: true, is_on_trial: true, subscription_status: "TRIAL" }))).toMatchObject({
      key: "on_trial",
      isNew: true,
    });
  });

  it("orders by urgency: payment failed > at risk > paid > trial ending", () => {
    expect(primaryLifecycle(row({ is_payment_failed: true, is_paid: true })).key).toBe("payment_failed");
    expect(primaryLifecycle(row({ is_at_risk: true, is_paid: true })).key).toBe("at_risk");
    expect(primaryLifecycle(row({ is_paid: true })).key).toBe("paid");
    expect(primaryLifecycle(row({ is_trial_ending: true, is_on_trial: true })).key).toBe("trial_ending");
  });

  it("churned, paused and no plan", () => {
    expect(primaryLifecycle(row({ is_churned: true, is_new: true })).isNew).toBe(false);
    expect(primaryLifecycle(row({ is_churned: true })).key).toBe("churned");
    expect(primaryLifecycle(row({ subscription_status: "PAUSED" })).key).toBe("paused");
    expect(primaryLifecycle(row()).key).toBe("no_plan");
  });
});

describe("trialStatus", () => {
  it("running trial shows its end date", () => {
    expect(trialStatus(row({ subscription_status: "TRIAL", trial_end: "2026-12-08T00:00:00Z" }), NOW)).toEqual({
      state: "running",
      at: "2026-12-08T00:00:00Z",
    });
  });

  it("a TRIAL row whose end passed reads as ended, never 'ends <past date>'", () => {
    expect(trialStatus(row({ subscription_status: "TRIAL", trial_end: "2026-12-01T00:00:00Z" }), NOW)?.state).toBe("ended");
  });

  it("expired trial uses expired_at", () => {
    expect(
      trialStatus(row({ is_trial_expired: true, subscription_status: "EXPIRED", expired_at: "2026-11-30T00:00:00Z" }), NOW)
    ).toEqual({ state: "ended", at: "2026-11-30T00:00:00Z" });
  });

  it("paid plans have no trial line", () => {
    expect(trialStatus(row({ is_paid: true, subscription_status: "ACTIVE" }), NOW)).toBeNull();
  });
});

describe("autoFollowupsFor welcome call", () => {
  const base: CrmAutoSource = {
    organization_id: "11111111-1111-4111-8111-111111111111",
    name: "Acme",
    created_at: "2026-12-01T00:00:00Z",
    subscription_id: "22222222-2222-4222-8222-222222222222",
    subscription_status: "TRIAL",
    trial_end: "2026-12-08T00:00:00Z",
    current_period_end: null,
    is_new: true,
    is_paid: false,
    is_trial_ending: false,
    is_at_risk: false,
    is_payment_failed: false,
    owner_admin_id: null,
  };

  it("goes to a new live trial", () => {
    expect(autoFollowupsFor(base, NOW).map((f) => f.reason)).toEqual(["new_signup"]);
  });

  it("never goes to a trial that already ended, even with a stale is_new", () => {
    expect(autoFollowupsFor({ ...base, trial_end: "2026-12-02T00:00:00Z" }, NOW)).toEqual([]);
    expect(autoFollowupsFor({ ...base, subscription_status: "EXPIRED" }, NOW)).toEqual([]);
  });
});

describe("segments and stage updates", () => {
  it("on_trial is a real segment backed by is_on_trial", () => {
    expect(CRM_SEGMENT_COLUMN.on_trial).toBe("is_on_trial");
    expect(parseCrmAccountQuery(new URLSearchParams("segment=on_trial")).segment).toBe("on_trial");
  });

  it("pipelineStage null means back to automatic", () => {
    expect(updateAccountSchema.parse({ pipelineStage: null })).toEqual({ pipelineStage: null });
    expect(() => updateAccountSchema.parse({ pipelineStage: "vip" })).toThrow();
  });
});

describe("isStaleAutoFollowup", () => {
  const live = { is_paid: false, is_trial_expired: false, is_churned: false };
  it("keeps calls for live trials", () => {
    expect(isStaleAutoFollowup("new_signup", live)).toBe(false);
    expect(isStaleAutoFollowup("trial_ending", live)).toBe(false);
  });
  it("closes welcome and trial-ending calls once the trial is over", () => {
    expect(isStaleAutoFollowup("new_signup", { ...live, is_trial_expired: true })).toBe(true);
    expect(isStaleAutoFollowup("trial_ending", { ...live, is_churned: true })).toBe(true);
  });
  it("closes the trial-ending call once they pay, keeps the welcome call", () => {
    expect(isStaleAutoFollowup("trial_ending", { ...live, is_paid: true })).toBe(true);
    expect(isStaleAutoFollowup("new_signup", { ...live, is_paid: true })).toBe(false);
  });
  it("never touches other reasons or unknown accounts", () => {
    expect(isStaleAutoFollowup("payment_failed", { ...live, is_trial_expired: true })).toBe(false);
    expect(isStaleAutoFollowup("manual", { ...live, is_churned: true })).toBe(false);
    expect(isStaleAutoFollowup("new_signup", undefined)).toBe(false);
  });
});
