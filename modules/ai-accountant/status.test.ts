import { describe, expect, it, vi } from "vitest";
import { fakeDb, type Row } from "@/modules/ai-accountant/fake-db.testkit";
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
  const todo = { items: 9, items_missing_cost: 6, orders_missing_cost: 40, items_missing_rate: 4 };

  it("counts sold items, and rates only when they are needed", async () => {
    const counts = async (settings: Row) =>
      (await loadAccountantStatus(fakeDb({ accounting_settings: [{ organization_id: "org-1", ...settings }], accounting_items_todo: [todo], cod_reconciliations: [{ organization_id: "org-1", status: "UNMATCHED" }] }).supabase, "org-1")).counts;
    expect(await counts({ gst_registered: true })).toEqual({ activeProducts: 9, productsMissingRate: 4, productsMissingCost: 6, codToReview: 1 });
    expect(await counts({ gst_registered: true, default_rate_bps: 500 })).toMatchObject({ productsMissingRate: 0 });
    expect(await counts({ gst_registered: false })).toMatchObject({ productsMissingRate: 0 });
  });

  it("throws when a read fails", async () => {
    for (const table of ["accounting_settings", "accounting_items_todo", "cod_reconciliations"]) {
      await expect(loadAccountantStatus(fakeDb({ accounting_items_todo: [todo] }, { fail: (call) => call.table === table }).supabase, "org-1"), table).rejects.toThrow();
    }
  });

  it("shows the state of the update", async () => {
    const update_state = { state: "failed", through: "2026-11", posted: 4, failed: 2, note: "not shown" };
    const db = fakeDb({ accounting_settings: [{ organization_id: "org-1", update_state }], accounting_items_todo: [todo] });
    expect((await loadAccountantStatus(db.supabase, "org-1")).update).toEqual({ state: "failed", through: "2026-11", posted: 4, failed: 2 });
    expect((await loadAccountantStatus(db.supabase, "org-2")).update).toEqual({ state: "idle" });
  });
});
