import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** A yearly workspace in its fifth month: the row being counted is not the one from the start of the plan. */
const live = {
  id: "sub-1", organization_id: "org-1", plan_id: "starter", status: "ACTIVE", billing_cycle: "yearly",
  current_period_start: "2027-01-04T10:00:00Z", current_period_end: "2028-01-04T10:00:00Z",
};
const pro = { id: "pro", name: "Pro", monthly_price_paise: 149900, yearly_price_paise: 1439000, monthly_order_limit: 3000 };
let calls: Array<{ table: string; action: string; values?: unknown; where: Record<string, unknown> }> = [];
let ensured: { data: unknown; error: { message: string } | null };

vi.mock("@/lib/supabase/admin", () => ({
  hasAdminClient: () => true,
  createAdminClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ table: name, action: "rpc", where: args });
      return ensured;
    },
    from(table: string) {
      const call: (typeof calls)[number] = { table, action: "select", where: {} };
      calls.push(call);
      const chain: Record<string, unknown> = {};
      for (const name of ["select", "in", "order", "limit"]) chain[name] = () => chain;
      chain.eq = (column: string, value: unknown) => { call.where[column] = value; return chain; };
      for (const action of ["update", "insert", "upsert"])
        chain[action] = (values: unknown) => { Object.assign(call, { action, values }); return chain; };
      const result = () => ({ data: table === "subscriptions" ? live : table === "plans" ? pro : null, error: null });
      chain.maybeSingle = async () => result();
      chain.single = async () => result();
      chain.then = (done: (value: unknown) => unknown) => Promise.resolve(result()).then(done);
      return chain;
    },
  }),
}));
vi.mock("@/lib/admin/action-pin", () => ({ assertAdminActionPin: () => undefined }));
vi.mock("@/modules/billing/audit", () => ({ writeBillingAudit: async () => undefined, writeSubscriptionHistory: async () => undefined }));

async function post(action: string, body: unknown) {
  const { handleAdminRoutes } = await import("@/lib/api/admin/handle");
  const request = new NextRequest(`http://localhost/api/admin/accounts/org-1/${action}`, { method: "POST", body: JSON.stringify(body) });
  return handleAdminRoutes(request, { userId: "admin-1", email: "admin@example.com" } as never, ["accounts", "org-1", action], "POST");
}
const usageWrites = () => calls.filter((call) => call.table === "billing_usage" && call.action !== "select");

describe("admin actions on a yearly plan", { timeout: 20000 }, () => {
  // Loading every admin route takes a while when the whole suite runs at once.
  beforeAll(async () => { await import("@/lib/api/admin/handle"); }, 60000);
  beforeEach(() => {
    calls = [];
    ensured = { data: { id: "usage-month-5", orders_used: 90 }, error: null };
  });

  it("resets the month being counted now", async () => {
    await post("reset-usage", {});
    expect(usageWrites()).toEqual([
      expect.objectContaining({ action: "update", where: { id: "usage-month-5" }, values: expect.objectContaining({ orders_used: 0 }) }),
    ]);
  });

  it("says so when usage could not be reset", async () => {
    ensured = { data: null, error: { message: "down" } };
    await expect(post("reset-usage", {})).rejects.toThrow("down");
    expect(usageWrites()).toEqual([]);
  });

  it("gives the new plan's limit after the plan is saved, without touching the first month", async () => {
    await post("change-plan", { planId: "11111111-1111-4111-8111-111111111111", pin: "0" });
    const saved = calls.findIndex((call) => call.table === "subscriptions" && call.action === "update");
    const counted = calls.findIndex((call) => call.table === "ensure_billing_period");
    expect(calls[saved].values).toMatchObject({ plan_id: "pro", order_limit: 3000 });
    expect(counted).toBeGreaterThan(saved);
    expect(calls[counted].where).toEqual({ p_org: "org-1" });
    expect(usageWrites()).toEqual([]);
  });
});
