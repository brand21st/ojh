import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";

type Row = Record<string, unknown>;
const DAY = 86_400_000;
const at = (offset: number) => new Date(Date.now() + offset).toISOString();

const PLANS: Row[] = [
  { id: "p1", slug: "starter", name: "Starter", monthly_price_paise: 49900, monthly_order_limit: 500, is_active: true },
  { id: "p2", slug: "pro", name: "Pro", monthly_price_paise: 149900, monthly_order_limit: 3000, is_active: true },
  { id: "p3", slug: "business", name: "Business", monthly_price_paise: 350000, monthly_order_limit: 10000, is_active: true },
];
const db = vi.hoisted(() => ({ subscriptions: [] as Array<Record<string, unknown>> }));
const shopify = vi.hoisted(() => ({
  currency: "INR",
  dev: false,
  active: [] as Array<Record<string, unknown>>,
  createErrors: [] as Array<{ message: string }>,
  calls: [] as Array<{ query: string; variables: Record<string, unknown> }>,
}));

vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logInfo: vi.fn() }));
vi.mock("@/lib/security/crypto", () => ({ decryptSecret: () => "token" }));
vi.mock("@/modules/billing/audit", () => ({ writeSubscriptionHistory: vi.fn() }));
vi.mock("@/modules/shopify/token-source", () => ({
  loadAppInstallationConnection: async () => ({ shop_domain: "a.myshopify.com", encrypted_access_token: "enc" }),
}));
vi.mock("@/modules/shopify/graphql/client", () => ({
  shopifyAdminGraphql: async (_shop: string, _token: string, query: string, variables: Record<string, unknown> = {}) => {
    shopify.calls.push({ query, variables });
    if (query.includes("appSubscriptionCreate")) {
      const failed = shopify.createErrors.length > 0;
      return { data: { appSubscriptionCreate: { confirmationUrl: failed ? null : "https://shop/confirm", userErrors: shopify.createErrors } } };
    }
    if (query.includes("appSubscriptionCancel")) return { data: { appSubscriptionCancel: { userErrors: [] } } };
    return {
      data: {
        shopBillingPreferences: { currency: shopify.currency },
        shop: { plan: { partnerDevelopment: shopify.dev } },
        currentAppInstallation: { app: { handle: "postbus-app" }, activeSubscriptions: shopify.active },
      },
    };
  },
}));
vi.mock("@/modules/billing/usage", async (original) => ({
  ...(await original<typeof import("@/modules/billing/usage")>()),
  getQuotaSnapshot: async () => ({ ordersUsed: 7, orderLimit: 500 }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  hasAdminClient: () => true,
  createAdminClient: () => ({
    from(table: string) {
      const rows: Row[] = table === "plans" ? PLANS : db.subscriptions;
      const filters: Array<[string, unknown]> = [];
      let patch: Row | null = null;
      let inserted: Row | null = null;
      const run = () => {
        if (inserted) return [inserted];
        const matched = rows.filter((row) => filters.every(([column, value]) => row[column] === value));
        if (patch) matched.forEach((row) => Object.assign(row, patch));
        return matched;
      };
      const chain = {
        select: () => chain,
        order: () => chain,
        limit: () => chain,
        eq: (column: string, value: unknown) => (filters.push([column, value]), chain),
        update: (values: Row) => ((patch = values), chain),
        insert(values: Row) {
          inserted = { id: `s${rows.length + 1}`, ...values };
          rows.push(inserted);
          return chain;
        },
        single: async () => ({ data: run()[0] ?? null, error: null }),
        then: (done: (value: unknown) => void) => done({ data: run(), error: null }),
      };
      return chain;
    },
  }),
}));

const { ensureShopifyTrial, handleShopifyBilling, markShopifyPlanCancelled, shopifyPlanSummary, syncShopifySubscription } =
  await import("@/lib/shopify-app/billing");

const owner = { organizationId: "o1", permissions: ["org.billing"] } as unknown as TenantContext;
const call = (method: string, path: string, body?: unknown, ctx = owner) =>
  handleShopifyBilling(
    new Request("https://x/api", { method, body: body === undefined ? undefined : JSON.stringify(body) }),
    path,
    ctx,
    { organizationId: "o1" }
  );
const choose = (plan: string) => call("POST", "billing/shopify/subscribe", { plan });
const created = () => shopify.calls.find((item) => item.query.includes("appSubscriptionCreate"))?.variables;
const remote = (name: string, extra: Row = {}) => ({
  id: `gid://${name}`,
  name: `PostBus ${name}`,
  status: "ACTIVE",
  test: false,
  createdAt: at(0),
  currentPeriodEnd: at(30 * DAY),
  ...extra,
});
const endTrial = () => Object.assign(db.subscriptions[0], { trial_end: at(-DAY), current_period_end: at(-DAY), status: "EXPIRED" });

beforeEach(() => {
  db.subscriptions = [];
  Object.assign(shopify, { currency: "INR", dev: false, active: [], createErrors: [], calls: [] });
});

describe("free trial", () => {
  it("gives a new store 3 days with the top plan's limit, only once", async () => {
    await ensureShopifyTrial("o1");
    const row = db.subscriptions[0];
    expect(row).toMatchObject({ status: "TRIAL", plan_id: "p3", order_limit: 10000, amount_paise: 0 });
    expect(Math.round((Date.parse(String(row.trial_end)) - Date.now()) / DAY)).toBe(3);
    endTrial();
    await ensureShopifyTrial("o1");
    expect(db.subscriptions).toHaveLength(1);
    expect(await shopifyPlanSummary("o1")).toMatchObject({ state: "ended", planChosen: false });
  });
});

describe("choosing a plan", () => {
  it("asks Shopify for the website's rupee price and only the remaining trial days", async () => {
    await ensureShopifyTrial("o1");
    db.subscriptions[0].trial_end = at(1.5 * DAY);
    expect(await choose("pro")).toEqual({ confirmationUrl: "https://shop/confirm" });
    expect(created()).toMatchObject({
      name: "PostBus Pro",
      trialDays: 2,
      test: false,
      returnUrl: "https://admin.shopify.com/store/a/apps/postbus-app/shopify/billing?approved=1",
      lineItems: [{ plan: { appRecurringPricingDetails: { price: { amount: 1499, currencyCode: "INR" }, interval: "EVERY_30_DAYS" } } }],
    });
    // Nothing changes until the merchant approves it in Shopify.
    expect(db.subscriptions[0]).not.toHaveProperty("shopify_subscription_id");
  });

  it("has no second trial, uses dollars outside India, and test charges on development stores", async () => {
    await ensureShopifyTrial("o1");
    endTrial();
    Object.assign(shopify, { currency: "USD", dev: true });
    await choose("starter");
    expect(created()).toMatchObject({ trialDays: 0, test: true });
    expect(JSON.stringify(created())).toContain('"amount":5.99,"currencyCode":"USD"');
  });

  it("refuses unknown plans, the current plan, non-owners and Shopify's own errors", async () => {
    await ensureShopifyTrial("o1");
    await expect(choose("gold")).rejects.toThrow(/isn't available/);
    const staff = { ...owner, permissions: [] } as unknown as TenantContext;
    await expect(call("POST", "billing/shopify/subscribe", { plan: "pro" }, staff)).rejects.toMatchObject({ status: 403 });
    shopify.createErrors = [{ message: "Managed pricing is on." }];
    await expect(choose("pro")).rejects.toThrow(/Managed pricing is on/);
    shopify.active = [remote("Pro")];
    await expect(choose("pro")).rejects.toThrow(/already on Pro/);
  });

  it("never charges a workspace that already pays PostBus directly", async () => {
    db.subscriptions = [{ id: "s1", organization_id: "o1", status: "ACTIVE", plan_id: "p2", current_period_end: at(10 * DAY), amount_paise: 149900 }];
    await expect(choose("pro")).rejects.toThrow(/paid to PostBus directly/);
    expect(created()).toBeUndefined();
    shopify.active = [remote("Pro")];
    await syncShopifySubscription("o1");
    expect(db.subscriptions[0].shopify_subscription_id).toBeUndefined();
    expect(await call("GET", "billing/shopify")).toMatchObject({ state: "direct", planName: "Pro" });
  });
});

describe("after approval", () => {
  it("keeps every feature until the trial ends", async () => {
    await ensureShopifyTrial("o1");
    const trialEnd = db.subscriptions[0].trial_end;
    shopify.active = [remote("Starter")];
    expect(await call("GET", "billing/shopify")).toMatchObject({ state: "trial", planSlug: "starter" });
    expect(db.subscriptions[0]).toMatchObject({
      status: "TRIAL", plan_id: "p1", order_limit: 10000, current_period_end: trialEnd, shopify_subscription_id: "gid://Starter",
    });
  });

  it("starts the paid plan at once when the trial is over", async () => {
    await ensureShopifyTrial("o1");
    endTrial();
    shopify.active = [remote("Starter")];
    await syncShopifySubscription("o1");
    expect(db.subscriptions[0]).toMatchObject({ status: "ACTIVE", plan_id: "p1", order_limit: 500, amount_paise: 49900 });
  });

  it("keeps this month's start on a plan change, so the order count isn't reset", async () => {
    const start = at(-10 * DAY);
    db.subscriptions = [{
      id: "s1", organization_id: "o1", status: "ACTIVE", plan_id: "p1", order_limit: 500, trial_end: at(-10 * DAY),
      current_period_start: start, current_period_end: at(20 * DAY), shopify_subscription_id: "gid://Starter",
    }];
    shopify.active = [remote("Pro")];
    await syncShopifySubscription("o1");
    expect(db.subscriptions[0]).toMatchObject({ plan_id: "p2", order_limit: 3000, current_period_start: start });
  });

  it("holds booking while Shopify's bill is unpaid, and counts no revenue for test charges", async () => {
    await ensureShopifyTrial("o1");
    endTrial();
    shopify.dev = true;
    shopify.active = [remote("Pro", { status: "FROZEN", test: true })];
    expect(await call("GET", "billing/shopify")).toMatchObject({ state: "frozen", testStore: true });
    expect(db.subscriptions[0]).toMatchObject({ status: "PAUSED", amount_paise: 0 });
  });

  it("ignores a test charge once the store is a real one", async () => {
    await ensureShopifyTrial("o1");
    endTrial();
    shopify.active = [remote("Pro", { test: true })];
    expect(await call("GET", "billing/shopify")).toMatchObject({ state: "ended", planSlug: null });
  });
});

describe("cancelling", () => {
  beforeEach(async () => {
    await ensureShopifyTrial("o1");
    endTrial();
    shopify.active = [remote("Pro")];
    await syncShopifySubscription("o1");
  });

  it("cancels in Shopify and keeps the paid days, even if Shopify still lists the plan", async () => {
    expect(await call("POST", "billing/shopify/cancel", {})).toMatchObject({ state: "cancelled" });
    expect(shopify.calls.some((item) => item.query.includes("appSubscriptionCancel") && item.variables.id === "gid://Pro")).toBe(true);
    await syncShopifySubscription("o1");
    expect(db.subscriptions[0]).toMatchObject({ status: "ACTIVE", cancel_at_period_end: true });
  });

  it("follows an uninstall, and starts again only after a new approval", async () => {
    await markShopifyPlanCancelled("o1", "shopify_app_uninstalled");
    expect(db.subscriptions[0].cancel_at_period_end).toBe(true);
    shopify.active = [remote("Pro", { id: "gid://new" })];
    await syncShopifySubscription("o1");
    expect(db.subscriptions[0]).toMatchObject({ cancel_at_period_end: false, shopify_subscription_id: "gid://new" });
  });

  it("notices a plan that ended in Shopify", async () => {
    shopify.active = [];
    await syncShopifySubscription("o1");
    expect(db.subscriptions[0].cancel_at_period_end).toBe(true);
  });
});
