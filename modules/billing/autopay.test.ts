import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertOnceUpsert } from "@/lib/supabase/insert-once.testkit";
import type { SupabaseClient } from "@supabase/supabase-js";
import { razorpayHmacHex } from "@/modules/razorpay/signature";

const razorpay = vi.hoisted(() => ({
  cancelRazorpaySubscription: vi.fn(),
  createRazorpayPlan: vi.fn(),
  createRazorpaySubscription: vi.fn(),
  createRazorpayCustomer: vi.fn(),
  createRazorpayOrder: vi.fn(),
  fetchRazorpayPayment: vi.fn(),
  fetchRazorpaySubscription: vi.fn(),
  listRazorpaySubscriptionInvoices: vi.fn(),
  pauseRazorpaySubscription: vi.fn(),
}));
vi.mock("@/modules/razorpay/client", () => razorpay);
vi.mock("@/modules/razorpay/config", () => ({ getRazorpayConfig: async () => ({ keyId: "rzp_test_key", keySecret: "secret" }) }));
vi.mock("@/modules/wallet/webhooks", () => ({ handleWalletRazorpayEvent: async () => null }));
vi.mock("@/modules/sheets-crm/enqueue", () => ({ scheduleSheetsCrmEvent: vi.fn() }));

import { confirmAutopay, startAutopay, stopAutopay, stopOrganizationAutopay, syncAutopay } from "@/modules/billing/autopay";
import { AUTOPAY_GRACE_MS } from "@/modules/billing/autopay-state";
import { activateSubscription, cancelSubscription, changePlan, startCheckout, type SubscriptionRow } from "@/modules/billing/subscriptions";
import { subscriptionCoverageEnded } from "@/modules/billing/usage";
import { processRazorpayEvent } from "@/modules/billing/webhooks";

type Row = Record<string, unknown>;
const ORG = "org-1";
const DAY = 86_400_000;
const unix = (ms: number) => Math.floor(ms / 1000);

function fakeDb(tables: Record<string, Row[]>) {
  let seq = 0;
  return {
    from(table: string) {
      const rows = (tables[table] ??= []);
      const filters: Array<(row: Row) => boolean> = [];
      let patch: Row | null = null;
      const where = (test: (row: Row) => boolean) => {
        filters.push(test);
        return query;
      };
      const join = (row: Row) => (table === "subscriptions" ? { ...row, plans: tables.plans.find((p) => p.id === row.plan_id) ?? null } : { ...row });
      const run = () => {
        const found = rows.filter((row) => filters.every((test) => test(row)));
        if (patch) for (const row of found) Object.assign(row, patch);
        return found.map(join);
      };
      const query: Record<string, unknown> = {
        select: () => query,
        order: () => query,
        limit: () => query,
        eq: (column: string, value: unknown) => where((row) => (row[column] ?? null) === value),
        is: (column: string) => where((row) => row[column] == null),
        not: (column: string) => where((row) => row[column] != null),
        lt: (column: string, value: string) => where((row) => String(row[column]) < value),
        in: (column: string, values: unknown[]) => where((row) => values.includes(row[column])),
        update(next: Row) {
          patch = next;
          return query;
        },
        upsert: (row: unknown, options?: { ignoreDuplicates?: boolean }) => insertOnceUpsert(query)(row, options),
        insert(row: Row) {
          const created = { id: `${table}-${++seq}`, ...row };
          rows.push(created);
          return {
            select: () => ({ single: async () => ({ data: created, error: null }) }),
            then: (resolve: (value: unknown) => void) => resolve({ data: null, error: null }),
          };
        },
        maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
        single: async () => ({ data: run()[0] ?? null, error: null }),
        then: (resolve: (value: unknown) => void) => resolve({ data: run(), error: null }),
      };
      return query;
    },
  } as unknown as SupabaseClient;
}

const plan = (id: string, price: number, limit: number): Row => ({
  id, slug: id, name: id, description: null, monthly_price_paise: price, yearly_price_paise: price * 10,
  monthly_order_limit: limit, features: [], is_active: true, razorpay_monthly_plan_id: null, razorpay_yearly_plan_id: null,
});

const trialEnd = Math.floor((Date.now() + 7 * DAY) / 1000) * 1000;
const trial = (over: Row = {}): Row => ({
  id: "sub-1", organization_id: ORG, plan_id: "business", billing_cycle: "monthly", status: "TRIAL", amount_paise: 0,
  order_limit: 10000, current_period_start: new Date(trialEnd - 7 * DAY).toISOString(),
  current_period_end: new Date(trialEnd).toISOString(), trial_end: new Date(trialEnd).toISOString(),
  cancel_at_period_end: false, razorpay_subscription_id: null, ...over,
});
const approved = (over: Row = {}) =>
  trial({
    autopay_subscription_id: "sub_auto", autopay_status: "authenticated", autopay_plan_id: "pro",
    autopay_amount_paise: 149900, autopay_start_at: new Date(trialEnd).toISOString(), ...over,
  });

const start = { organizationId: ORG, organizationName: "Shop", email: "a@b.c", userId: "u1", planId: "pro" };
const nextEnd = trialEnd + 30 * DAY;
const event = (name: string, payment?: Row) => ({
  event: name,
  payload: {
    subscription: { entity: { id: "sub_auto", current_start: unix(trialEnd), current_end: unix(nextEnd) } },
    ...(payment ? { payment: { entity: payment } } : {}),
  },
});

let tables: Record<string, Row[]>;
const sub = () => tables.subscriptions[0];
const notices = () => (tables.notifications ?? []).map((row) => row.type);

beforeEach(() => {
  vi.stubEnv("POSTBUS_AUTOPAY_ENABLED", "true");
  Object.values(razorpay).forEach((mock) => mock.mockReset());
  razorpay.createRazorpayPlan.mockResolvedValue({ id: "plan_rzp" });
  razorpay.createRazorpaySubscription.mockResolvedValue({ id: "sub_auto", status: "created" });
  razorpay.cancelRazorpaySubscription.mockResolvedValue({ status: "cancelled" });
  tables = { plans: [plan("starter", 49900, 300), plan("pro", 149900, 5000), plan("business", 350000, 10000)], subscriptions: [trial()], payments: [] };
});

describe("turning autopay on", () => {
  it("sets the first charge for the end of the trial and changes nothing else", async () => {
    const result = await startAutopay(fakeDb(tables), start);
    expect(razorpay.createRazorpaySubscription.mock.calls[0][0].startAt.getTime()).toBe(trialEnd);
    expect(result).toMatchObject({ razorpaySubscriptionId: "sub_auto", amountPaise: 149900 });
    expect(sub()).toMatchObject({ status: "TRIAL", plan_id: "business", amount_paise: 0, razorpay_subscription_id: null, autopay_status: "created" });
  });

  it("charges the first month at once when the trial is already over", async () => {
    tables.subscriptions = [trial({ status: "EXPIRED", current_period_end: new Date(Date.now() - DAY).toISOString() })];
    await startAutopay(fakeDb(tables), start);
    expect(razorpay.createRazorpaySubscription.mock.calls[0][0].startAt).toBeNull();
  });

  it("does nothing while the switch is off", async () => {
    vi.stubEnv("POSTBUS_AUTOPAY_ENABLED", "false");
    await expect(startAutopay(fakeDb(tables), start)).rejects.toThrow(/not available/i);
    expect(razorpay.createRazorpaySubscription).not.toHaveBeenCalled();
  });

  it("is refused for customers who paid for a plan before renewals existed", async () => {
    tables.payments = [{ organization_id: ORG, status: "CAPTURED", plan_id: "pro", created_at: "2026-12-01T10:00:00.000Z" }];
    await expect(startAutopay(fakeDb(tables), start)).rejects.toThrow(/one period at a time/);
    expect(razorpay.createRazorpaySubscription).not.toHaveBeenCalled();
  });

  it("reuses an unfinished request instead of making a second one", async () => {
    const db = fakeDb(tables);
    await startAutopay(db, start);
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ status: "created", start_at: unix(trialEnd) });
    await startAutopay(db, start);
    expect(razorpay.createRazorpaySubscription).toHaveBeenCalledTimes(1);
  });

  it("cancels the unfinished request when another plan is chosen", async () => {
    const db = fakeDb(tables);
    await startAutopay(db, start);
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ status: "created", start_at: unix(trialEnd) });
    razorpay.createRazorpaySubscription.mockResolvedValue({ id: "sub_two" });
    await startAutopay(db, { ...start, planId: "starter" });
    expect(razorpay.cancelRazorpaySubscription).toHaveBeenCalledWith("sub_auto", false);
    expect(sub()).toMatchObject({ autopay_subscription_id: "sub_two", autopay_amount_paise: 49900 });
  });

  it("refuses a second autopay, one-time checkout and plan change while it is on", async () => {
    tables.subscriptions = [approved()];
    const db = fakeDb(tables);
    await expect(startAutopay(db, start)).rejects.toThrow(/already on/i);
    await expect(startCheckout(db, { ...start, billingCycle: "monthly" })).rejects.toThrow(/renews every month/i);
    await expect(changePlan(db, { organizationId: ORG, userId: "u1", planId: "starter" })).rejects.toThrow(/stop monthly payments/i);
  });
});

describe("approval", () => {
  const confirm = (over: Row = {}) => ({
    organizationId: ORG, userId: "u1", paymentId: "pay_1", razorpaySubscriptionId: "sub_auto",
    signature: razorpayHmacHex("pay_1|sub_auto", "secret"), ...over,
  });

  it("keeps the trial and does not count the small bank check as a payment", async () => {
    tables.subscriptions = [approved({ autopay_status: "created" })];
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ status: "authenticated" });
    const result = await confirmAutopay(fakeDb(tables), confirm());
    expect(result).toMatchObject({ approved: true, charged: false });
    expect(sub()).toMatchObject({ status: "TRIAL", autopay_status: "authenticated", razorpay_subscription_id: null });
    expect(tables.payments).toHaveLength(0);
  });

  it("rejects a bad signature Razorpay does not back up, and another workspace's request", async () => {
    vi.useFakeTimers();
    tables.subscriptions = [approved({ autopay_status: "created" })];
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ status: "created" });
    const forged = expect(confirmAutopay(fakeDb(tables), confirm({ signature: "bad" }))).rejects.toThrow(/not confirmed/i);
    await vi.runAllTimersAsync();
    await forged;
    vi.useRealTimers();
    await expect(confirmAutopay(fakeDb(tables), confirm({ organizationId: "org-2" }))).rejects.toThrow(/not found/i);
    expect(sub().autopay_status).toBe("created");
  });

  it("accepts an approval Razorpay confirms even when the signature does not match", async () => {
    tables.subscriptions = [approved({ autopay_status: "created" })];
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ status: "authenticated" });
    const result = await confirmAutopay(fakeDb(tables), confirm({ signature: "bad" }));
    expect(result).toMatchObject({ approved: true, charged: false });
    expect(sub()).toMatchObject({ status: "TRIAL", autopay_status: "authenticated" });
  });

  it("without a matching signature, only activates for a payment listed under this autopay", async () => {
    const due = () => [approved({ status: "EXPIRED", autopay_status: "created", autopay_start_at: new Date(Date.now() - 1000).toISOString() })];
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ status: "active", current_start: unix(trialEnd), current_end: unix(nextEnd) });
    razorpay.fetchRazorpayPayment.mockResolvedValue({ status: "captured", amount: 149900 });

    tables.subscriptions = due();
    razorpay.listRazorpaySubscriptionInvoices.mockResolvedValue([{ status: "paid", payment_id: "pay_other" }]);
    expect(await confirmAutopay(fakeDb(tables), confirm({ signature: "bad" }))).toMatchObject({ charged: false });
    expect(sub().status).toBe("EXPIRED");
    expect(tables.payments).toHaveLength(0);

    tables.subscriptions = due();
    razorpay.listRazorpaySubscriptionInvoices.mockResolvedValue([{ status: "paid", payment_id: "pay_1" }]);
    expect(await confirmAutopay(fakeDb(tables), confirm({ signature: "bad" }))).toMatchObject({ charged: true });
    expect(sub()).toMatchObject({ status: "ACTIVE", plan_id: "pro" });
  });

  it("activates the plan when the first month was charged at checkout, once", async () => {
    tables.subscriptions = [approved({ status: "EXPIRED", autopay_status: "created", autopay_start_at: new Date(Date.now() - 1000).toISOString() })];
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ status: "active", current_start: unix(trialEnd), current_end: unix(nextEnd) });
    razorpay.fetchRazorpayPayment.mockResolvedValue({ status: "captured", amount: 149900 });
    const db = fakeDb(tables);
    await confirmAutopay(db, confirm());
    await processRazorpayEvent(db, event("subscription.charged", { id: "pay_1", amount: 149900 }), "evt");
    expect(sub()).toMatchObject({ status: "ACTIVE", plan_id: "pro", razorpay_subscription_id: "sub_auto" });
    expect(tables.payments).toHaveLength(1);
  });

  it("announces approval once when checkout and the webhook both report it", async () => {
    tables.subscriptions = [approved({ autopay_status: "created" })];
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ status: "authenticated" });
    const db = fakeDb(tables);
    await processRazorpayEvent(db, event("subscription.authenticated"), "evt");
    await confirmAutopay(db, confirm());
    expect(notices().filter((type) => type === "billing.autopay_on")).toHaveLength(1);
  });
});

describe("charges", () => {
  it("moves the trial to the chosen plan on the first charge, then renews", async () => {
    tables.subscriptions = [approved()];
    const db = fakeDb(tables);
    await processRazorpayEvent(db, event("subscription.activated"), "e1");
    expect(sub().status).toBe("TRIAL");
    await processRazorpayEvent(db, event("subscription.charged", { id: "pay_a", amount: 149900 }), "e2");
    await processRazorpayEvent(db, event("invoice.paid", { id: "pay_a", amount: 149900 }), "e3");
    expect(sub()).toMatchObject({ status: "ACTIVE", plan_id: "pro", amount_paise: 149900, order_limit: 5000, current_period_end: new Date(nextEnd).toISOString() });
    expect(tables.payments).toHaveLength(1);

    const renewal = event("subscription.charged", { id: "pay_b", amount: 149900 });
    renewal.payload.subscription.entity = { id: "sub_auto", current_start: unix(nextEnd), current_end: unix(nextEnd + 30 * DAY) };
    await processRazorpayEvent(db, renewal, "e4");
    expect(sub().current_period_end).toBe(new Date(nextEnd + 30 * DAY).toISOString());
    expect(tables.payments).toHaveLength(2);
  });

  it("does not activate on a wrong amount", async () => {
    tables.subscriptions = [approved()];
    await expect(processRazorpayEvent(fakeDb(tables), event("subscription.charged", { id: "pay_x", amount: 500 }), "e")).rejects.toThrow(/amount/i);
    expect(sub()).toMatchObject({ status: "TRIAL", plan_id: "business" });
  });

  it("marks a renewal late, then failed, and recovers when it is paid", async () => {
    tables.subscriptions = [approved({ status: "ACTIVE", razorpay_subscription_id: "sub_auto", autopay_status: "active" })];
    const db = fakeDb(tables);
    await processRazorpayEvent(db, event("subscription.pending"), "e1");
    expect(sub()).toMatchObject({ status: "PAST_DUE", autopay_status: "pending" });
    await processRazorpayEvent(db, event("subscription.halted"), "e2");
    expect(sub()).toMatchObject({ status: "PAYMENT_FAILED", autopay_status: "halted" });
    await processRazorpayEvent(db, event("subscription.charged", { id: "pay_late", amount: 149900 }), "e3");
    expect(sub()).toMatchObject({ status: "ACTIVE", autopay_status: "active" });
  });

  it("recovers a charge whose webhook never arrived", async () => {
    tables.subscriptions = [approved()];
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ id: "sub_auto", status: "active", current_start: unix(trialEnd), current_end: unix(nextEnd) });
    razorpay.listRazorpaySubscriptionInvoices.mockResolvedValue([{ id: "inv_1", status: "paid", payment_id: "pay_m", amount: 149900, paid_at: 1 }]);
    await syncAutopay(fakeDb(tables), sub() as SubscriptionRow);
    expect(sub().status).toBe("ACTIVE");
    expect(tables.payments[0]).toMatchObject({ razorpay_payment_id: "pay_m", status: "CAPTURED" });
  });
});

describe("access while the first charge is collected", () => {
  const row = (over: Row = {}) => approved(over) as Parameters<typeof subscriptionCoverageEnded>[0];
  it("continues for three days, and only with approved autopay", () => {
    expect(subscriptionCoverageEnded(row(), trialEnd + DAY)).toBe(false);
    expect(subscriptionCoverageEnded(row(), trialEnd + AUTOPAY_GRACE_MS + 1)).toBe(true);
    expect(subscriptionCoverageEnded(row({ autopay_status: "created" }), trialEnd + DAY)).toBe(true);
    expect(subscriptionCoverageEnded(row({ autopay_status: "halted" }), trialEnd + DAY)).toBe(true);
    expect(subscriptionCoverageEnded(row({ cancel_at_period_end: true }), trialEnd + DAY)).toBe(true);
  });
});

describe("turning autopay off", () => {
  it("keeps the trial and cancels at Razorpay at once", async () => {
    tables.subscriptions = [approved()];
    await stopAutopay(fakeDb(tables), sub() as SubscriptionRow, "u1");
    expect(razorpay.cancelRazorpaySubscription).toHaveBeenCalledWith("sub_auto", false);
    expect(sub()).toMatchObject({ status: "TRIAL", autopay_subscription_id: null, autopay_status: null });
  });

  it("keeps a paid month when the customer cancels from their bank or UPI app", async () => {
    tables.subscriptions = [approved({ status: "ACTIVE", razorpay_subscription_id: "sub_auto", autopay_status: "active" })];
    await processRazorpayEvent(fakeDb(tables), event("subscription.cancelled"), "e");
    expect(sub()).toMatchObject({ status: "ACTIVE", razorpay_subscription_id: null, autopay_status: null });
    expect(subscriptionCoverageEnded(sub() as never)).toBe(false);
    expect(subscriptionCoverageEnded(sub() as never, trialEnd + 1)).toBe(true);
  });

  it("does not claim autopay is off when Razorpay could not cancel it", async () => {
    tables.subscriptions = [approved()];
    razorpay.cancelRazorpaySubscription.mockRejectedValue(new Error("down"));
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ status: "authenticated" });
    await expect(stopOrganizationAutopay(fakeDb(tables), { organizationId: ORG, actor: "admin" })).rejects.toThrow("down");
    expect(sub().autopay_status).toBe("authenticated");
  });

  it("stops autopay when the plan is cancelled or paid for once", async () => {
    tables.subscriptions = [approved()];
    await cancelSubscription(fakeDb(tables), { organizationId: ORG, userId: "u1" });
    expect(sub()).toMatchObject({ autopay_subscription_id: null, cancel_at_period_end: true });

    tables.subscriptions = [approved({ autopay_status: "created", amount_paise: 49900 })];
    await activateSubscription(fakeDb(tables), { subscription: { ...sub() } as SubscriptionRow, paymentId: "pay_once", amountPaise: 49900, oneTime: true });
    expect(razorpay.cancelRazorpaySubscription).toHaveBeenCalledTimes(2);
    expect(sub()).toMatchObject({ status: "ACTIVE", autopay_subscription_id: null });
  });
});
