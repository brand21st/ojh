import { describe, expect, it } from "vitest";
import {
  autoFollowupsFor,
  createFollowupSchema,
  followupWindow,
  parseCrmAccountQuery,
  reopenTrialSchema,
  type CrmAutoSource,
} from "@/modules/crm/schema";

const params = (record: Record<string, string>) => new URLSearchParams(record);

const base: CrmAutoSource = {
  organization_id: "11111111-1111-4111-8111-111111111111",
  name: "Acme",
  created_at: "2026-11-30T10:00:00.000Z",
  subscription_id: "22222222-2222-4222-8222-222222222222",
  subscription_status: "TRIAL",
  trial_end: "2026-12-03T10:00:00.000Z",
  current_period_end: null,
  is_new: false,
  is_paid: false,
  is_trial_ending: false,
  is_at_risk: false,
  is_payment_failed: false,
  owner_admin_id: null,
};

describe("parseCrmAccountQuery", () => {
  it("defaults to all accounts, page 1", () => {
    expect(parseCrmAccountQuery(params({}))).toEqual({
      segment: "all",
      stage: null,
      page: 1,
      q: "",
      owner: "",
      sort: "",
      dir: "",
    });
  });

  it("ignores unknown segments and stages and strips filter syntax from search", () => {
    const parsed = parseCrmAccountQuery(params({ segment: "vip", stage: "x", q: 'a,b"(c)%', page: "-3" }));
    expect(parsed.segment).toBe("all");
    expect(parsed.stage).toBeNull();
    expect(parsed.page).toBe(1);
    expect(parsed.q).not.toMatch(/[,"()%]/);
  });

  it("accepts known segment, me/unassigned owner, rejects junk owner", () => {
    expect(parseCrmAccountQuery(params({ segment: "paid", owner: "me" }))).toMatchObject({ segment: "paid", owner: "me" });
    expect(parseCrmAccountQuery(params({ owner: "drop table" })).owner).toBe("");
  });

  it("sorts by expired date, newest first unless dir is asc", () => {
    expect(parseCrmAccountQuery(params({ sort: "expired" }))).toMatchObject({ sort: "expired", dir: "desc" });
    expect(parseCrmAccountQuery(params({ sort: "expired", dir: "asc" }))).toMatchObject({ sort: "expired", dir: "asc" });
    expect(parseCrmAccountQuery(params({ sort: "name" })).sort).toBe("");
  });
});

describe("followupWindow", () => {
  const now = new Date(2026, 11, 1, 15, 0, 0);
  it("overdue ends at start of today", () => {
    const w = followupWindow("overdue", now);
    expect(w.status).toBe("open");
    expect(new Date(w.before!).getHours()).toBe(0);
    expect(w.after).toBeNull();
  });
  it("due includes overdue and today", () => {
    const w = followupWindow("due", now);
    expect(new Date(w.before!).getTime()).toBe(new Date(2026, 11, 2).getTime());
    expect(w.after).toBeNull();
  });
  it("done ignores dates", () => {
    expect(followupWindow("done", now)).toEqual({ status: "done", before: null, after: null });
  });
});

describe("createFollowupSchema", () => {
  it("requires an account or a lead", () => {
    const result = createFollowupSchema.safeParse({ title: "Call", dueAt: "2026-12-01T10:00:00.000Z" });
    expect(result.success).toBe(false);
  });
  it("fills defaults", () => {
    const result = createFollowupSchema.parse({
      organizationId: base.organization_id,
      title: "Call back",
      dueAt: "2026-12-01T10:00:00.000Z",
    });
    expect(result).toMatchObject({ team: "sales", kind: "call", reason: "manual", priority: "normal" });
  });
});

describe("autoFollowupsFor", () => {
  const now = new Date("2026-12-01T09:00:00.000Z");

  it("creates nothing for a quiet account", () => {
    expect(autoFollowupsFor(base, now)).toEqual([]);
  });

  it("welcome call for a new unpaid signup, with a stable key", () => {
    const [first] = autoFollowupsFor({ ...base, is_new: true }, now);
    expect(first.reason).toBe("new_signup");
    expect(first.auto_key).toBe(`new_signup:${base.organization_id}`);
    // A later run while the trial is still live yields the same key (dedupe).
    expect(autoFollowupsFor({ ...base, is_new: true }, new Date("2026-12-02T00:00:00Z"))[0].auto_key).toBe(first.auto_key);
  });

  it("no welcome call once the new account is paying", () => {
    expect(autoFollowupsFor({ ...base, is_new: true, is_paid: true }, now)).toEqual([]);
  });

  it("trial ending key changes when the trial is extended", () => {
    const a = autoFollowupsFor({ ...base, is_trial_ending: true }, now)[0];
    const b = autoFollowupsFor({ ...base, is_trial_ending: true, trial_end: "2026-12-10T00:00:00Z" }, now)[0];
    expect(a.reason).toBe("trial_ending");
    expect(a.priority).toBe("high");
    expect(a.auto_key).not.toBe(b.auto_key);
  });

  it("payment failed goes to support and is assigned to the account owner", () => {
    const [row] = autoFollowupsFor({ ...base, is_payment_failed: true, owner_admin_id: "owner-1" }, now);
    expect(row).toMatchObject({ reason: "payment_failed", team: "support", assigned_to: "owner-1" });
  });

  it("at-risk follow-up repeats weekly, not daily", () => {
    const monday = autoFollowupsFor({ ...base, is_at_risk: true }, new Date("2026-11-30T09:00:00Z"))[0];
    const wednesday = autoFollowupsFor({ ...base, is_at_risk: true }, new Date("2026-12-02T09:00:00Z"))[0];
    const nextWeek = autoFollowupsFor({ ...base, is_at_risk: true }, new Date("2026-12-08T09:00:00Z"))[0];
    expect(monday.auto_key).toBe(wednesday.auto_key);
    expect(nextWeek.auto_key).not.toBe(monday.auto_key);
  });
});

describe("reopenTrialSchema", () => {
  it("accepts 3 and 7 days only", () => {
    expect(reopenTrialSchema.parse({ days: 3 })).toEqual({ days: 3 });
    expect(reopenTrialSchema.parse({ days: 7 })).toEqual({ days: 7 });
    for (const days of [5, 0, "7", 14, -3]) {
      expect(reopenTrialSchema.safeParse({ days }).success).toBe(false);
    }
  });
});
