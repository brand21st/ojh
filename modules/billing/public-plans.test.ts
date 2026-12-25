import { beforeEach, describe, expect, it, vi } from "vitest";

const listActivePlans = vi.fn();
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => ({})) }));
vi.mock("@/lib/env", () => ({ env: { supabaseUrl: "http://localhost", supabaseAnonKey: "anon" } }));
vi.mock("@/modules/billing/subscriptions", () => ({ listActivePlans: (...args: unknown[]) => listActivePlans(...args) }));

import { fetchPublicPlans, getPublicPlans } from "@/modules/billing/public-plans";

describe("public plans", () => {
  beforeEach(() => {
    listActivePlans.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("returns the active plans", async () => {
    listActivePlans.mockResolvedValue([{ id: "starter" }]);
    expect(await getPublicPlans()).toEqual([{ id: "starter" }]);
  });

  it("throws on an empty list so an outage is never cached", async () => {
    listActivePlans.mockResolvedValue([]);
    await expect(fetchPublicPlans()).rejects.toThrow("No active plans");
  });

  it("falls back to an empty list when billing cannot be read", async () => {
    listActivePlans.mockRejectedValue(new Error("down"));
    expect(await getPublicPlans()).toEqual([]);
  });
});
