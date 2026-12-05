import { describe, expect, it, vi } from "vitest";

vi.mock("@/modules/onboarding/analytics", () => ({ captureOnboardingAnalytics: async () => undefined }));

import {
  filterWorkspaces,
  onboardingFunnel,
  onboardingMetrics,
  parseAdminAction,
  workspaceStatus,
  workspacesCsv,
  writeOnboardingAudit,
  type AdminOnboardingRow,
} from "@/modules/onboarding/admin";
import { emptyFacts, evaluateSteps } from "@/modules/onboarding/steps";

const NOW = new Date("2026-12-05T12:00:00Z");

function row(patch: Partial<AdminOnboardingRow>): AdminOnboardingRow {
  return {
    organizationId: "11111111-1111-4111-8111-111111111111",
    name: "Org",
    createdAt: "2026-12-01T00:00:00Z",
    progress: 0,
    activated: false,
    activatedAt: null,
    currentStep: "business_profile",
    steps: evaluateSteps(emptyFacts(), {}),
    welcomeCompleted: false,
    lastStepChangeAt: null,
    followupsPaused: false,
    ...patch,
  };
}

const blockedSteps = (() => {
  const f = emptyFacts();
  f.barcode = { activeRanges: 1, usableRanges: 0 };
  return evaluateSteps(f, {});
})();
const helpSteps = evaluateSteps(emptyFacts(), { shopify: { status: "needs_assistance", source: "user" } });

const rows = [
  row({ organizationId: "a", name: "Activated, Ltd", activated: true, activatedAt: "2026-12-02T00:00:00Z", welcomeCompleted: true, progress: 80 }),
  row({ organizationId: "b", name: "Blocked Co", steps: blockedSteps, currentStep: "awb_series", lastStepChangeAt: "2026-12-05T10:00:00Z" }),
  row({ organizationId: "c", name: "Help Co", steps: helpSteps, createdAt: "2026-11-20T00:00:00Z", lastStepChangeAt: "2026-11-25T00:00:00Z" }),
];

describe("workspaceStatus", () => {
  it("classifies activated, blocked, needs assistance and stalled", () => {
    expect(workspaceStatus(rows[0], NOW)).toBe("activated");
    expect(workspaceStatus(rows[1], NOW)).toBe("blocked");
    expect(workspaceStatus(rows[2], NOW)).toBe("needs_assistance");
    expect(workspaceStatus(row({ createdAt: "2026-12-01T00:00:00Z" }), NOW)).toBe("stalled");
    expect(workspaceStatus(row({ createdAt: "2026-12-05T00:00:00Z" }), NOW)).toBe("in_progress");
  });
});

describe("onboardingMetrics", () => {
  it("summarises rows", () => {
    expect(onboardingMetrics(rows, NOW)).toEqual({
      workspaces: 3,
      welcomeCompleted: 1,
      activated: 1,
      activationRate: 33,
      medianHoursToActivation: 24,
      needsAssistance: 1,
      blocked: 1,
      stalled: 0,
    });
  });
});

describe("onboardingFunnel", () => {
  it("orders stages and keeps counts", () => {
    const funnel = onboardingFunnel({ signedUp: 10, welcomeCompleted: 6, stepCounts: { india_post_credentials: 4, first_booking: 2 } });
    expect(funnel[0]).toEqual({ stage: "signed_up", count: 10 });
    expect(funnel[1]).toEqual({ stage: "welcome_completed", count: 6 });
    expect(funnel.find((s) => s.stage === "india_post_credentials")?.count).toBe(4);
    expect(funnel.find((s) => s.stage === "awb_series")?.count).toBe(0);
    expect(funnel).toHaveLength(11);
  });
});

describe("filterWorkspaces", () => {
  it("filters by status, step and search", () => {
    expect(filterWorkspaces(rows, { status: "blocked" }, NOW).map((r) => r.organizationId)).toEqual(["b"]);
    expect(filterWorkspaces(rows, { q: "help" }, NOW).map((r) => r.organizationId)).toEqual(["c"]);
    expect(filterWorkspaces(rows, { step: "awb_series" }, NOW).map((r) => r.organizationId)).toEqual(["b"]);
    expect(filterWorkspaces(rows, {}, NOW)).toHaveLength(3);
  });
});

describe("workspacesCsv", () => {
  it("escapes commas and never includes contact details", () => {
    const csv = workspacesCsv(rows, NOW);
    expect(csv).toContain('"Activated, Ltd"');
    expect(csv.split("\n")[0]).toContain("organization_id");
    expect(csv).not.toMatch(/@|phone|email/i);
    expect(csv).toContain("awb_series:awb_exhausted");
  });
});

describe("parseAdminAction", () => {
  it("validates actions", () => {
    expect(parseAdminAction({ action: "set_step", stepKey: "shopify", status: "skipped" })).toMatchObject({ action: "set_step" });
    expect(parseAdminAction({ action: "pause_followups" })).toEqual({ action: "pause_followups" });
    expect(() => parseAdminAction({ action: "set_step", stepKey: "shopify", status: "completed" })).toThrow();
    expect(() => parseAdminAction({ action: "set_step", status: "skipped" })).toThrow();
    expect(() => parseAdminAction({ action: "send_followup" })).toThrow();
    expect(() => parseAdminAction({ action: "delete_org" })).toThrow();
  });
});

describe("writeOnboardingAudit", () => {
  it("writes one org-scoped audit_logs row per action", async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    const admin = { from: vi.fn(() => ({ insert })) };
    await writeOnboardingAudit(admin as never, {
      organizationId: "org-1",
      actorId: "admin-1",
      action: { action: "set_step", stepKey: "shopify", status: "skipped", note: null },
      ip: "1.2.3.4",
    });
    expect(admin.from).toHaveBeenCalledWith("audit_logs");
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert.mock.calls[0][0]).toMatchObject({
      organization_id: "org-1",
      actor_id: "admin-1",
      action: "onboarding.admin.set_step",
      entity_type: "onboarding",
      ip: "1.2.3.4",
      after: { action: "set_step", stepKey: "shopify", status: "skipped", note: null },
    });
  });
});
