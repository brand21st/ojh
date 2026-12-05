import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/modules/onboarding/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/onboarding/service")>();
  const { emptyFacts, evaluateSteps } = await import("@/modules/onboarding/steps");
  return {
    ...actual,
    loadOnboarding: vi.fn(async () => ({ row: null, facts: emptyFacts(), steps: evaluateSteps(emptyFacts(), {}) })),
  };
});

import {
  CRM_ONBOARDING_BATCH_MAX,
  briefFor,
  loadCrmOnboardingSummary,
  needsNudge,
  parseOnboardingIds,
  resetCrmOnboardingSummaryCache,
} from "@/modules/crm/onboarding";
import type { AdminOnboardingRow } from "@/modules/onboarding/admin";
import { STEP_KEYS, type EvaluatedStep } from "@/modules/onboarding/steps";

const NOW = new Date("2026-12-05T10:00:00Z");
const id = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;

function onboardingRow(overrides: Partial<AdminOnboardingRow> = {}): AdminOnboardingRow {
  const steps: EvaluatedStep[] = STEP_KEYS.map((key) => ({ key, status: "not_started", source: "auto" }));
  return {
    organizationId: id(1),
    name: "Acme",
    createdAt: "2026-12-04T09:00:00Z",
    progress: 0,
    activated: false,
    activatedAt: null,
    currentStep: "india_post_credentials",
    steps,
    welcomeCompleted: false,
    lastStepChangeAt: null,
    followupsPaused: false,
    ...overrides,
  };
}

describe("parseOnboardingIds", () => {
  it("dedupes and lowercases", () => {
    expect(parseOnboardingIds(`${id(1).toUpperCase()}, ${id(1)},${id(2)}`)).toEqual([id(1), id(2)]);
  });

  it("empty is fine", () => {
    expect(parseOnboardingIds(null)).toEqual([]);
    expect(parseOnboardingIds("")).toEqual([]);
  });

  it("caps the batch and rejects bad ids", () => {
    const tooMany = Array.from({ length: CRM_ONBOARDING_BATCH_MAX + 1 }, (_, i) => id(i + 1)).join(",");
    expect(() => parseOnboardingIds(tooMany)).toThrow(/at most/);
    expect(() => parseOnboardingIds("not-a-uuid")).toThrow(/Invalid/);
    expect(() => parseOnboardingIds(`${id(1)},1 or 1=1`)).toThrow(/Invalid/);
  });
});

describe("briefFor", () => {
  it("counts core steps and keeps the next step", () => {
    const row = onboardingRow({
      steps: STEP_KEYS.map((key) => ({
        key,
        status: key === "india_post_credentials" || key === "business_profile" ? "completed" : "not_started",
        source: "auto",
      })),
      currentStep: "contract_ids",
      progress: 22,
    });
    expect(briefFor(row, NOW)).toMatchObject({
      coreCompleted: 1,
      coreTotal: 5,
      completed: 2,
      total: 9,
      currentStep: "contract_ids",
      status: "in_progress",
    });
  });

  it("blocked beats stalled", () => {
    const steps = onboardingRow().steps.map((s) => (s.key === "india_post_credentials" ? { ...s, status: "blocked" as const } : s));
    expect(briefFor(onboardingRow({ steps, createdAt: "2026-11-01T00:00:00Z" }), NOW).status).toBe("blocked");
  });
});

describe("needsNudge", () => {
  it("lists blocked, help and stalled workspaces, longest stuck first; skips fresh and activated", () => {
    const fresh = onboardingRow({ organizationId: id(1), createdAt: "2026-12-05T08:00:00Z" });
    const stalledOld = onboardingRow({ organizationId: id(2), createdAt: "2026-11-20T00:00:00Z" });
    const stalledNewer = onboardingRow({ organizationId: id(3), createdAt: "2026-11-28T00:00:00Z" });
    const activated = onboardingRow({ organizationId: id(4), activated: true, createdAt: "2026-11-01T00:00:00Z" });
    const result = needsNudge([fresh, stalledNewer, activated, stalledOld], NOW);
    expect(result.map((r) => r.organizationId)).toEqual([id(2), id(3)]);
    expect(result[0].status).toBe("stalled");
  });
});

describe("loadCrmOnboardingSummary", () => {
  beforeEach(() => {
    resetCrmOnboardingSummaryCache();
    // Merchant-facing rollout is OFF: Sales must still see every workspace.
    delete process.env.ONBOARDING_V2_ENABLED;
    delete process.env.ONBOARDING_V2_ORG_ALLOWLIST;
  });

  function fakeAdmin(orgs: Array<{ id: string; name: string; created_at: string }>) {
    const calls: string[] = [];
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "lte"]) chain[m] = () => chain;
    chain.in = (...args: unknown[]) => {
      calls.push(`in:${String(args[0])}`);
      return chain;
    };
    chain.gte = (...args: unknown[]) => {
      calls.push(`gte:${String(args[0])}`);
      return chain;
    };
    chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: orgs, error: null });
    return { admin: { from: () => chain } as never, calls };
  }

  it("covers every workspace even with the ONBOARDING_V2 flag off, limited to recent signups", async () => {
    const { admin, calls } = fakeAdmin([
      { id: id(1), name: "A", created_at: "2026-12-04T00:00:00Z" },
      { id: id(2), name: "B", created_at: "2026-11-20T00:00:00Z" },
    ]);
    const summary = await loadCrmOnboardingSummary(admin, NOW);
    expect(summary.metrics.workspaces).toBe(2);
    expect(summary.funnel[0]).toMatchObject({ key: "signed_up", count: 2 });
    expect(summary.funnel.at(-1)?.key).toBe("activated");
    expect(calls).toContain("gte:created_at");
    expect(calls.some((c) => c.startsWith("in:"))).toBe(false);
    expect(summary.needsNudge.map((r) => r.organizationId)).toEqual([id(2)]);
  });

  it("serves fresh results from cache, stale ones at once while refreshing, and rebuilds when too old", async () => {
    const first = fakeAdmin([{ id: id(1), name: "A", created_at: "2026-12-04T00:00:00Z" }]);
    const second = fakeAdmin([]);
    await loadCrmOnboardingSummary(first.admin, NOW);
    // Fresh (30s): cached, no scan.
    expect((await loadCrmOnboardingSummary(second.admin, new Date(NOW.getTime() + 30_000))).metrics.workspaces).toBe(1);
    // Stale (10 min): old value returned immediately, refresh runs behind it.
    const stale = await loadCrmOnboardingSummary(second.admin, new Date(NOW.getTime() + 10 * 60_000));
    expect(stale.metrics.workspaces).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await loadCrmOnboardingSummary(second.admin, new Date(NOW.getTime() + 10 * 60_000 + 1000))).metrics.workspaces).toBe(0);
    // Too old (40 min): waits for a rebuild.
    const third = fakeAdmin([
      { id: id(1), name: "A", created_at: "2026-12-04T00:00:00Z" },
      { id: id(2), name: "B", created_at: "2026-12-04T00:00:00Z" },
    ]);
    expect((await loadCrmOnboardingSummary(third.admin, new Date(NOW.getTime() + 60 * 60_000))).metrics.workspaces).toBe(2);
  });

  it("concurrent callers share one scan; refresh forces a rebuild", async () => {
    const { admin, calls } = fakeAdmin([{ id: id(1), name: "A", created_at: "2026-12-04T00:00:00Z" }]);
    await Promise.all([loadCrmOnboardingSummary(admin, NOW), loadCrmOnboardingSummary(admin, NOW)]);
    expect(calls.filter((c) => c === "gte:created_at")).toHaveLength(1);
    await loadCrmOnboardingSummary(admin, NOW, { refresh: true });
    expect(calls.filter((c) => c === "gte:created_at")).toHaveLength(2);
  });

});
