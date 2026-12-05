import { describe, expect, it } from "vitest";
import { closeStaleAutoFollowups } from "@/modules/crm/admin";

const ORG_LIVE = "11111111-1111-4111-8111-111111111111";
const ORG_EXPIRED = "22222222-2222-4222-8222-222222222222";
const ORG_PAID = "33333333-3333-4333-8333-333333333333";

/** Minimal PostgREST-shaped fake: records filters and the update, returns canned rows per table. */
function fakeDb() {
  const updates: Array<{ patch: Record<string, unknown>; ids: string[]; filters: string[] }> = [];
  const followups = [
    { id: "f-live-welcome", organization_id: ORG_LIVE, reason: "new_signup" },
    { id: "f-expired-welcome", organization_id: ORG_EXPIRED, reason: "new_signup" },
    { id: "f-expired-ending", organization_id: ORG_EXPIRED, reason: "trial_ending" },
    { id: "f-paid-welcome", organization_id: ORG_PAID, reason: "new_signup" },
    { id: "f-paid-ending", organization_id: ORG_PAID, reason: "trial_ending" },
  ];
  const accounts = [
    { organization_id: ORG_LIVE, is_paid: false, is_trial_expired: false, is_churned: false },
    { organization_id: ORG_EXPIRED, is_paid: false, is_trial_expired: true, is_churned: false },
    { organization_id: ORG_PAID, is_paid: true, is_trial_expired: false, is_churned: false },
  ];
  const selectFilters: string[] = [];

  function chain(table: string) {
    let patch: Record<string, unknown> | null = null;
    let ids: string[] = [];
    const filters: string[] = [];
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.limit = () => q;
    q.eq = (column: string, value: unknown) => (filters.push(`eq:${column}=${String(value)}`), q);
    q.not = (column: string, op: string, value: unknown) => (filters.push(`not:${column}.${op}.${String(value)}`), q);
    q.in = (column: string, values: string[]) => {
      filters.push(`in:${column}`);
      if (column === "id") ids = values;
      return q;
    };
    q.update = (value: Record<string, unknown>) => ((patch = value), q);
    q.then = (resolve: (v: unknown) => unknown) => {
      if (table === "crm_followups" && patch) {
        updates.push({ patch, ids, filters });
        return resolve({ data: ids.map((id) => ({ id })), error: null });
      }
      if (table === "crm_followups") {
        selectFilters.push(...filters);
        return resolve({ data: followups, error: null });
      }
      return resolve({ data: accounts, error: null });
    };
    return q;
  }
  return { db: { from: (table: string) => chain(table) } as never, updates, selectFilters };
}

describe("closeStaleAutoFollowups", () => {
  it("cancels only automatic welcome / trial-ending calls whose trial ended (or trial-ending once paid)", async () => {
    const { db, updates, selectFilters } = fakeDb();
    const closed = await closeStaleAutoFollowups(db, new Date("2026-12-05T10:00:00Z"));
    expect(closed).toBe(3);
    expect(updates).toHaveLength(1);
    expect(updates[0].ids.sort()).toEqual(["f-expired-ending", "f-expired-welcome", "f-paid-ending"]);
    expect(updates[0].patch).toMatchObject({ status: "cancelled", completed_at: "2026-12-05T10:00:00.000Z" });
    // Still open at update time (no double close), and only automatic rows were loaded.
    expect(updates[0].filters).toContain("eq:status=open");
    expect(selectFilters).toContain("not:auto_key.is.null");
    expect(selectFilters).toContain("in:reason");
  });
});
