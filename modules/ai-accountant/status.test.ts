import { describe, expect, it, vi } from "vitest";
import { fakeDb } from "@/modules/ai-accountant/fake-db.testkit";
import { loadAccountantStatus, setupSteps } from "@/modules/ai-accountant/status";

vi.mock("@/modules/ai-accountant/assistant/run", () => ({ remainingAssistantQuota: async () => ({ included: 1, used: 0, remaining: 1 }) }));

const base = { gstReady: false, productsMissingRate: 3, hasDefaultRate: false, costsReady: false, lastSyncedAt: null, codToReview: 2 };

describe("setupSteps", () => {
  it("lists every step in order, all pending for a new workspace", () => {
    const steps = setupSteps(base);
    expect(steps.map((s) => s.key)).toEqual(["gst", "tax_rates", "costs", "sync", "cod"]);
    expect(steps.every((s) => !s.done)).toBe(true);
  });

  it("treats a default rate as covering products without their own rate", () => {
    expect(setupSteps({ ...base, hasDefaultRate: true }).find((s) => s.key === "tax_rates")?.done).toBe(true);
    expect(setupSteps({ ...base, productsMissingRate: 0 }).find((s) => s.key === "tax_rates")?.done).toBe(true);
  });

  it("is complete once everything is in place", () => {
    const steps = setupSteps({ gstReady: true, productsMissingRate: 0, hasDefaultRate: false, costsReady: true, lastSyncedAt: "2026-10-26T00:00:00Z", codToReview: 0 });
    expect(steps.every((s) => s.done)).toBe(true);
  });
});

describe("loadAccountantStatus", () => {
  it("shows the state of the update", async () => {
    const update_state = { state: "failed", through: "2026-11", posted: 4, failed: 2, note: "not shown" };
    const db = fakeDb({ accounting_settings: [{ organization_id: "org-1", update_state }] });
    expect((await loadAccountantStatus(db.supabase, "org-1")).update).toEqual({ state: "failed", through: "2026-11", posted: 4, failed: 2 });
    expect((await loadAccountantStatus(db.supabase, "org-2")).update).toEqual({ state: "idle" });
  });
});
