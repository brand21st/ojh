import { describe, expect, it } from "vitest";
import { homePlanBanner, planAction, planPrice, planStatusLine } from "@/components/shopify-app/billing";
import type { BillingPageData } from "@/components/shopify-app/types";

const plans: BillingPageData["plans"] = [
  { slug: "starter", name: "Starter", price: 499, currency: "INR", orderLimit: 500 },
  { slug: "pro", name: "Pro", price: 1499, currency: "INR", orderLimit: 3000 },
  { slug: "business", name: "Business", price: 3500, currency: "INR", orderLimit: 10000 },
];
const base: BillingPageData = {
  state: "active",
  testStore: false,
  planSlug: "pro",
  planName: "Pro",
  trialEndsAt: "2026-12-26T06:00:00Z",
  periodEndsAt: "2027-01-25T06:00:00Z",
  usage: { used: 1, limit: 3000 },
  plans,
};

it("shows prices the way each currency is written", () => {
  expect(planPrice(plans[1])).toBe("₹1,499");
  expect(planPrice({ price: 5.99, currency: "USD" })).toBe("$5.99");
});

describe("planAction", () => {
  const actions = (data: BillingPageData) => data.plans.map((plan) => planAction(data, plan));
  it("offers up, down and nothing for the current plan", () => {
    expect(actions(base)).toEqual(["Switch to Starter", null, "Upgrade to Business"]);
  });
  it("offers every plan again after cancelling or ending, and during the trial", () => {
    const all = ["Choose Starter", "Choose Pro", "Choose Business"];
    expect(actions({ ...base, state: "cancelled" })).toEqual(all);
    expect(actions({ ...base, state: "ended" })).toEqual(all);
    expect(actions({ ...base, state: "trial", planSlug: null, planName: null })).toEqual(all);
  });
});

it("says when the first charge comes if a plan is chosen during the trial", () => {
  expect(planStatusLine({ ...base, state: "trial" })).toBe(
    "Every feature is free until 26 Dec 2026. Pro starts after that, at ₹1,499 every 30 days."
  );
  expect(planStatusLine({ ...base, state: "trial", planSlug: null, planName: null })).toMatch(/Choose a plan before then/);
});

it("shows a Home banner only when the merchant has to act", () => {
  const plan = { trialEndsAt: "2026-12-26T06:00:00Z", planChosen: false };
  expect(homePlanBanner({ ...plan, state: "trial" })?.heading).toBe("Your free trial ends on 26 Dec 2026");
  expect(homePlanBanner({ ...plan, state: "trial", planChosen: true })).toBeNull();
  expect(homePlanBanner({ ...plan, state: "active" })).toBeNull();
  expect(homePlanBanner({ ...plan, state: "ended" })?.tone).toBe("critical");
  expect(homePlanBanner(null)).toBeNull();
});
