import { describe, expect, it } from "vitest";
import { planEndingCopy } from "@/modules/billing/plan-ending";
import { planEndingFor } from "@/modules/billing/usage";

const endsAt = "2027-01-01T06:30:00.000Z"; // 12:00 noon in India
const at = (iso: string) => Date.parse(iso);
const copy = (now: string, canStartMonthly = true) =>
  planEndingCopy({ planName: "Business", ending: { endsAt, canStartMonthly }, now: at(now) });

describe("planEndingCopy", () => {
  it("starts 7 days before, counted in Indian calendar days", () => {
    expect(copy("2026-12-24T18:29:00.000Z")).toBeNull(); // 11:59 pm on 24 Dec
    expect(copy("2026-12-24T18:31:00.000Z")?.title).toBe("Your Business plan ends in 7 days, on 1 January 2027.");
  });

  it("says tomorrow, then today with the time, then stops", () => {
    expect(copy("2026-12-31T05:00:00.000Z")?.title).toBe("Your Business plan ends tomorrow, on 1 January 2027.");
    expect(copy("2026-12-31T19:00:00.000Z")).toMatchObject({ urgent: true });
    expect(copy("2026-12-31T19:00:00.000Z")?.title).toMatch(/^Your Business plan ends today at 12:00\spm\.$/i);
    expect(copy(endsAt)).toBeNull();
  });

  it("says when the first monthly payment is taken, only while that is true", () => {
    expect(copy("2026-12-28T05:00:00.000Z")?.message).toContain("first payment is taken that day");
    expect(copy("2026-12-28T05:00:00.000Z", false)?.message).not.toContain("monthly");
    // On the last day Razorpay may collect straight away.
    expect(copy("2027-01-01T03:00:00.000Z")?.message).not.toContain("first payment");
  });

  it("never says autopay", () => {
    for (const now of ["2026-12-26T05:00:00.000Z", "2026-12-31T05:00:00.000Z", "2027-01-01T03:00:00.000Z"])
      expect(JSON.stringify(copy(now))).not.toMatch(/auto-?\s?pay/i);
  });

  it("is quiet without an end date", () => {
    expect(planEndingCopy({ planName: "Business", ending: null, now: at(endsAt) })).toBeNull();
  });
});

describe("planEndingFor", () => {
  const now = at("2026-12-28T05:00:00.000Z");
  const paid = { status: "ACTIVE", billing_cycle: "monthly", current_period_end: endsAt, razorpay_subscription_id: null };

  it("covers a plan paid once, monthly or yearly", () => {
    expect(planEndingFor(paid, { monthlyOffered: true, now })).toEqual({ endsAt, canStartMonthly: true });
    expect(planEndingFor(paid, { monthlyOffered: false, now })).toEqual({ endsAt, canStartMonthly: false });
    expect(planEndingFor({ ...paid, billing_cycle: "yearly" }, { monthlyOffered: true, now })).toEqual({
      endsAt,
      canStartMonthly: false,
    });
  });

  it("covers a plan that was cancelled for the end of the period", () => {
    expect(
      planEndingFor({ ...paid, razorpay_subscription_id: "sub_1", cancel_at_period_end: true }, { monthlyOffered: true, now })
    ).toMatchObject({ endsAt });
  });

  it("skips plans that renew by themselves", () => {
    const approved = { ...paid, autopay_status: "authenticated", autopay_start_at: endsAt };
    expect(planEndingFor(approved, { monthlyOffered: true, now })).toBeNull();
    expect(planEndingFor({ ...paid, razorpay_subscription_id: "sub_1", autopay_status: "active" }, { monthlyOffered: true, now })).toBeNull();
    expect(planEndingFor({ ...paid, shopify_subscription_id: "gid" }, { monthlyOffered: true, now })).toBeNull();
    expect(
      planEndingFor({ ...paid, shopify_subscription_id: "gid", cancel_at_period_end: true }, { monthlyOffered: true, now })
    ).toBeNull();
  });

  it("still reminds when the monthly checkout was opened but never approved", () => {
    expect(
      planEndingFor({ ...paid, autopay_status: "created", autopay_start_at: endsAt }, { monthlyOffered: true, now })
    ).toMatchObject({ endsAt });
  });

  it("skips trials, failed payments and plans that already ended", () => {
    expect(planEndingFor({ ...paid, status: "TRIAL" }, { monthlyOffered: true, now })).toBeNull();
    expect(planEndingFor({ ...paid, status: "PAYMENT_FAILED" }, { monthlyOffered: true, now })).toBeNull();
    expect(planEndingFor(paid, { monthlyOffered: true, now: at(endsAt) + 1 })).toBeNull();
    expect(planEndingFor(null, { monthlyOffered: true, now })).toBeNull();
  });
});
