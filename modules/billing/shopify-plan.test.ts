import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { nextShopifyPeriod, planForShopifyName, rollShopifyPeriod, shopifyPlanPrice, trialDaysLeft } from "@/modules/billing/shopify-plan";
import { subscriptionCoverageEnded } from "@/modules/billing/usage";

const DAY = 86_400_000;
const now = Date.parse("2027-01-10T06:00:00.000Z");
const iso = (offset: number) => new Date(now + offset).toISOString();

describe("shopifyPlanPrice", () => {
  const starter = { slug: "starter", monthly_price_paise: 49900 };
  it("charges the website's rupee price to stores billed in rupees, dollars to the rest", () => {
    expect(shopifyPlanPrice(starter, "INR")).toEqual({ amount: 499, currency: "INR" });
    expect(shopifyPlanPrice(starter, "USD")).toEqual({ amount: 5.99, currency: "USD" });
    expect(shopifyPlanPrice(starter, "EUR")?.currency).toBe("USD");
  });
  it("never offers a plan without a price", () => {
    expect(shopifyPlanPrice({ slug: "custom", monthly_price_paise: 0 }, "INR")).toBeNull();
    expect(shopifyPlanPrice({ slug: "custom", monthly_price_paise: 9900 }, "USD")).toBeNull();
  });
});

it("matches a Shopify charge back to its plan by name", () => {
  const plans = [{ name: "Pro", slug: "pro" }, { name: "Business", slug: "business" }];
  expect(planForShopifyName(plans, "PostBus Business")?.slug).toBe("business");
  expect(planForShopifyName(plans, "PostBus Gold")).toBeNull();
});

it("gives Shopify only the trial days that are left", () => {
  expect(trialDaysLeft(iso(3 * DAY), now)).toBe(3);
  expect(trialDaysLeft(iso(1.2 * DAY), now)).toBe(2);
  expect(trialDaysLeft(iso(-1), now)).toBe(0);
  expect(trialDaysLeft(null, now)).toBe(0);
});

it("finds the 30-day period that contains today", () => {
  const fresh = nextShopifyPeriod(now - DAY, now);
  expect(fresh).toEqual({ start: iso(-DAY), end: iso(29 * DAY) });
  expect(nextShopifyPeriod(now - 65 * DAY, now)).toEqual({ start: iso(-5 * DAY), end: iso(25 * DAY) });
});

describe("subscriptionCoverageEnded for Shopify plans", () => {
  const past = { current_period_end: "2020-01-01T00:00:00Z", shopify_subscription_id: "gid://1" };
  it("keeps a renewing plan open past its stored period, including the end of the trial", () => {
    expect(subscriptionCoverageEnded({ ...past, status: "ACTIVE" })).toBe(false);
    expect(subscriptionCoverageEnded({ ...past, status: "TRIAL" })).toBe(false);
  });
  it("ends a cancelled plan, and a trial without a plan", () => {
    expect(subscriptionCoverageEnded({ ...past, status: "ACTIVE", cancel_at_period_end: true })).toBe(true);
    expect(subscriptionCoverageEnded({ ...past, status: "TRIAL", shopify_subscription_id: null })).toBe(true);
  });
});

describe("rollShopifyPeriod", () => {
  function recorder() {
    const updates: unknown[] = [];
    const chain = { eq: () => chain, then: (done: (value: unknown) => void) => done({ error: null }) };
    const admin = { from: () => ({ update: (patch: unknown) => (updates.push(patch), chain) }) } as unknown as SupabaseClient;
    return { admin, updates };
  }
  const row = { id: "s1", status: "TRIAL", order_limit: 10000, current_period_end: iso(-DAY), shopify_subscription_id: "gid://1" };

  it("turns a finished trial into the paid plan with its own order limit", async () => {
    const { admin, updates } = recorder();
    const rolled = await rollShopifyPeriod(admin, row, 500, now);
    expect(rolled).toMatchObject({ status: "ACTIVE", order_limit: 500, current_period_start: iso(-DAY), current_period_end: iso(29 * DAY) });
    expect(updates).toHaveLength(1);
  });
  it.each([
    ["cancelled", { cancel_at_period_end: true }],
    ["unpaid", { status: "PAUSED" }],
    ["not finished", { current_period_end: iso(DAY) }],
    ["not a Shopify plan", { shopify_subscription_id: null }],
  ])("leaves a plan alone when it is %s", async (_name, change) => {
    const { admin, updates } = recorder();
    const same = { ...row, ...change };
    expect(await rollShopifyPeriod(admin, same, 500, now)).toBe(same);
    expect(updates).toHaveLength(0);
  });
});
