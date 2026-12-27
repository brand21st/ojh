import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { paysByHand } from "@/modules/billing/pays-by-hand";

type Row = Record<string, unknown>;
const paid = (over: Row = {}): Row => ({
  id: "p1", organization_id: "org-1", status: "CAPTURED", plan_id: "pro", razorpay_subscription_id: null,
  created_at: "2026-12-01T10:00:00.000Z", ...over,
});

function db(rows: Row[], error: { message: string } | null = null) {
  let found = rows;
  const keep = (test: (row: Row) => boolean) => {
    found = found.filter(test);
    return query;
  };
  const query: Record<string, unknown> = {
    select: () => query,
    eq: (column: string, value: unknown) => keep((row) => row[column] === value),
    is: (column: string) => keep((row) => row[column] == null),
    not: (column: string) => keep((row) => row[column] != null),
    lt: (column: string, value: string) => keep((row) => String(row[column]) < value),
    limit: async () => ({ data: error ? null : found, error }),
  };
  return { from: () => query } as unknown as SupabaseClient;
}

describe("paysByHand", () => {
  it("is true for a customer who paid for a plan before renewals existed", async () => {
    expect(await paysByHand(db([paid()]), "org-1")).toBe(true);
  });

  it("is false for new customers, also after they pay for one month", async () => {
    expect(await paysByHand(db([]), "org-1")).toBe(false);
    expect(await paysByHand(db([paid({ created_at: "2026-12-26T08:00:00.000Z" })]), "org-1")).toBe(false);
  });

  it("ignores AI credits, unfinished payments, renewals and other workspaces", async () => {
    const rows = [
      paid({ plan_id: null }), paid({ status: "PENDING" }), paid({ razorpay_subscription_id: "sub_1" }), paid({ organization_id: "org-2" }),
    ];
    expect(await paysByHand(db(rows), "org-1")).toBe(false);
  });

  it("offers no renewal when the payments cannot be read", async () => {
    expect(await paysByHand(db([], { message: "down" }), "org-1")).toBe(true);
  });
});
