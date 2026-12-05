import { describe, expect, it, vi } from "vitest";

const sync = vi.fn();
vi.mock("@/modules/onboarding/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/onboarding/service")>();
  const { emptyFacts, evaluateSteps } = await import("@/modules/onboarding/steps");
  return {
    ...actual,
    loadOnboarding: vi.fn(async () => ({ row: null, facts: emptyFacts(), steps: evaluateSteps(emptyFacts(), {}) })),
    syncOnboardingProgress: (...args: unknown[]) => sync(...args),
  };
});
vi.mock("@/modules/onboarding/analytics", () => ({ captureOnboardingAnalytics: async () => undefined }));

import { loadAdminOnboarding } from "@/modules/onboarding/admin";

function fakeAdmin(orgs: Array<{ id: string; name: string; created_at: string }>) {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "order", "limit", "in", "gte", "lte"]) chain[m] = () => chain;
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: orgs, error: null });
  return { from: () => chain } as never;
}

describe("loadAdminOnboarding", () => {
  it("is read-only: viewing the dashboard never stamps activation or emits analytics", async () => {
    process.env.ONBOARDING_V2_ENABLED = "true";
    process.env.ONBOARDING_V2_ORG_ALLOWLIST = "all";
    const admin = fakeAdmin([{ id: "11111111-1111-4111-8111-111111111111", name: "A", created_at: "2026-12-01T00:00:00Z" }]);
    const result = await loadAdminOnboarding(admin, {}, 1, 25);
    expect(result.items).toHaveLength(1);
    expect(sync).not.toHaveBeenCalled();
  });
});
