import { z } from "zod";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError, logInfo } from "@/lib/logger";
import { decryptSecret } from "@/lib/security/crypto";
import type { ShopifyAppContext } from "@/lib/shopify-app/context";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeSubscriptionHistory } from "@/modules/billing/audit";
import {
  nextShopifyPeriod,
  planForShopifyName,
  SHOPIFY_CYCLE_MS,
  SHOPIFY_TRIAL_DAYS,
  shopifyPlanName,
  shopifyPlanPrice,
  trialDaysLeft,
} from "@/modules/billing/shopify-plan";
import type { PlanRow, SubscriptionRow } from "@/modules/billing/subscriptions";
import { autopayIsOn } from "@/modules/billing/autopay-state";
import { getQuotaSnapshot, LIVE_STATUSES, subscriptionCoverageEnded } from "@/modules/billing/usage";
import { shopifyAdminGraphql } from "@/modules/shopify/graphql/client";
import { loadAppInstallationConnection } from "@/modules/shopify/token-source";

type AdminClient = ReturnType<typeof createAdminClient>;

type RemoteSubscription = {
  id: string;
  name: string;
  status: string;
  test: boolean;
  createdAt: string;
  currentPeriodEnd: string | null;
};

type ShopifyBillingState = {
  shopDomain: string;
  token: string;
  currency: string;
  /** Development stores can only approve test charges, which never cost anything. */
  testStore: boolean;
  appHandle: string;
  subscription: RemoteSubscription | null;
};

export type ShopifyPlanState = "none" | "trial" | "active" | "cancelled" | "frozen" | "ended" | "direct";

const REOPEN_MESSAGE = "Shopify is reconnecting. Reload PostBus and try again.";

const isLive = (row: Pick<SubscriptionRow, "status"> | null) =>
  Boolean(row && (LIVE_STATUSES as readonly string[]).includes(row.status));

/** Paid to PostBus directly (Razorpay or assigned by support), so Shopify must not charge as well. */
function paidDirectly(row: SubscriptionRow | null) {
  return Boolean(
    row && isLive(row) && (row.status !== "TRIAL" || autopayIsOn(row)) && !row.shopify_subscription_id && !subscriptionCoverageEnded(row)
  );
}

async function latestSubscription(admin: AdminClient, organizationId: string): Promise<SubscriptionRow | null> {
  const { data, error } = await admin
    .from("subscriptions")
    .select("*, plans!plan_id(*)")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false })
    .limit(5);
  if (error) throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Unable to load your plan. Try again.");
  const rows = (data ?? []) as SubscriptionRow[];
  return rows.find(isLive) ?? rows[0] ?? null;
}

async function loadPlans(admin: AdminClient): Promise<PlanRow[]> {
  const { data, error } = await admin.from("plans").select("*").order("display_order", { ascending: true });
  if (error) throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Unable to load plans. Try again.");
  return (data ?? []) as PlanRow[];
}

const activePlans = (plans: PlanRow[]) => plans.filter((plan) => plan.is_active);

const topPlan = (plans: PlanRow[]) =>
  activePlans(plans).reduce<PlanRow | null>(
    (best, plan) => (best && best.monthly_order_limit >= plan.monthly_order_limit ? best : plan),
    null
  );

/**
 * Three free days with every feature, once per store. The row outlives an uninstall, so installing
 * again never restarts the trial.
 */
export async function ensureShopifyTrial(organizationId: string) {
  const admin = createAdminClient();
  const existing = await latestSubscription(admin, organizationId);
  if (existing) return existing;
  const plan = topPlan(await loadPlans(admin));
  if (!plan) return null;
  const now = new Date().toISOString();
  const end = new Date(Date.now() + SHOPIFY_TRIAL_DAYS * 86_400_000).toISOString();
  const { data, error } = await admin
    .from("subscriptions")
    .insert({
      organization_id: organizationId,
      plan_id: plan.id,
      billing_cycle: "monthly",
      status: "TRIAL",
      amount_paise: 0,
      order_limit: plan.monthly_order_limit,
      started_at: now,
      current_period_start: now,
      current_period_end: end,
      renews_at: end,
      expires_at: end,
      trial_start: now,
      trial_end: end,
    })
    .select("id")
    .single();
  // 23505: another tab started the same trial a moment ago (one live subscription per workspace).
  if (error && error.code !== "23505") {
    throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Unable to start your trial. Try again.");
  }
  if (data) {
    await writeSubscriptionHistory(admin, {
      organizationId,
      subscriptionId: data.id,
      toStatus: "TRIAL",
      toPlanId: plan.id,
      reason: "shopify_trial_started",
    });
  }
  return latestSubscription(admin, organizationId);
}

export async function readShopifyBilling(organizationId: string): Promise<ShopifyBillingState> {
  const connection = await loadAppInstallationConnection(organizationId);
  if (!connection) throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, REOPEN_MESSAGE);
  const token = decryptSecret(connection.encrypted_access_token);
  const { data } = await shopifyAdminGraphql<{
    shopBillingPreferences: { currency: string };
    shop: { plan: { partnerDevelopment: boolean } };
    currentAppInstallation: { app: { handle: string | null }; activeSubscriptions: RemoteSubscription[] };
  }>(
    connection.shop_domain,
    token,
    `query PostbusBilling {
      shopBillingPreferences { currency }
      shop { plan { partnerDevelopment } }
      currentAppInstallation {
        app { handle }
        activeSubscriptions { id name status test createdAt currentPeriodEnd }
      }
    }`
  );
  const testStore = data.shop.plan.partnerDevelopment;
  return {
    shopDomain: connection.shop_domain,
    token,
    currency: data.shopBillingPreferences.currency,
    testStore,
    appHandle: data.currentAppInstallation.app.handle ?? "",
    // A test charge must not keep working once a development store becomes a real, paying store.
    subscription:
      data.currentAppInstallation.activeSubscriptions.find(
        (item) => (item.status === "ACTIVE" || item.status === "FROZEN") && (!item.test || testStore)
      ) ?? null,
  };
}

/** Ends renewal but keeps the days already covered. Safe to call twice. */
export async function markShopifyPlanCancelled(organizationId: string, reason: string) {
  const admin = createAdminClient();
  const row = await latestSubscription(admin, organizationId);
  if (!row || !isLive(row) || !row.shopify_subscription_id || row.cancel_at_period_end) return row;
  const patch = { cancel_at_period_end: true, cancelled_at: new Date().toISOString(), renews_at: null };
  const { error } = await admin.from("subscriptions").update(patch).eq("id", row.id);
  if (error) throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Unable to save the cancellation. Try again.");
  await writeSubscriptionHistory(admin, {
    organizationId,
    subscriptionId: row.id,
    fromStatus: row.status,
    toStatus: row.status,
    fromPlanId: row.plan_id,
    reason,
    metadata: { shopifySubscriptionId: row.shopify_subscription_id },
  });
  return { ...row, ...patch } as SubscriptionRow;
}

/** The dates and limits a live Shopify subscription gives the workspace right now. */
export function shopifySubscriptionValues(
  remote: RemoteSubscription,
  plan: PlanRow,
  row: SubscriptionRow | null,
  trialOrderLimit: number,
  now = Date.now()
) {
  const trialEnd = row?.trial_end && new Date(row.trial_end).getTime() > now ? row.trial_end : null;
  const frozen = remote.status === "FROZEN";
  const base = {
    plan_id: plan.id,
    billing_cycle: "monthly" as const,
    // Test charges bring in no money, so they must not count as revenue.
    amount_paise: remote.test ? 0 : Number(plan.monthly_price_paise),
    shopify_subscription_id: remote.id,
    cancel_at_period_end: false,
    cancelled_at: null,
    pending_plan_id: null,
    pending_billing_cycle: null,
  };
  if (trialEnd) {
    return {
      ...base,
      status: frozen ? "PAUSED" : "TRIAL",
      order_limit: Math.max(trialOrderLimit, plan.monthly_order_limit),
      current_period_start: row?.current_period_start ?? new Date(now).toISOString(),
      current_period_end: trialEnd,
      renews_at: trialEnd,
      expires_at: trialEnd,
    };
  }

  const storedEnd = row?.current_period_end ? new Date(row.current_period_end).getTime() : 0;
  let start: string;
  let end: string;
  if (row?.shopify_subscription_id && row.status !== "TRIAL" && storedEnd > now && row.current_period_start) {
    // Same cycle (also after a plan change): keep the start, or this month's order count would reset.
    start = row.current_period_start;
    end = row.current_period_end as string;
  } else {
    const shopifyEnd = remote.currentPeriodEnd ? new Date(remote.currentPeriodEnd).getTime() : 0;
    if (shopifyEnd > now) {
      start = new Date(Math.min(shopifyEnd - SHOPIFY_CYCLE_MS, now)).toISOString();
      end = new Date(shopifyEnd).toISOString();
    } else {
      const anchor = row?.shopify_subscription_id && storedEnd ? storedEnd : new Date(remote.createdAt).getTime();
      ({ start, end } = nextShopifyPeriod(anchor, now));
    }
  }
  return {
    ...base,
    status: frozen ? "PAUSED" : "ACTIVE",
    order_limit: plan.monthly_order_limit,
    current_period_start: start,
    current_period_end: end,
    renews_at: end,
    expires_at: end,
  };
}

/** Copies Shopify's current subscription onto the workspace. Shopify is always right. */
export async function syncShopifySubscription(organizationId: string, known?: ShopifyBillingState) {
  const state = known ?? (await readShopifyBilling(organizationId));
  const admin = createAdminClient();
  const row = await latestSubscription(admin, organizationId);
  const remote = state.subscription;
  if (!remote) return markShopifyPlanCancelled(organizationId, "shopify_plan_ended");
  // Shopify can still list a plan for a moment after it was cancelled here.
  if (row?.cancel_at_period_end && row.shopify_subscription_id === remote.id) return row;
  if (paidDirectly(row)) {
    logError("shopify_app.billing.paid_twice", { organizationId, shopifySubscriptionId: remote.id });
    return row;
  }
  const plans = await loadPlans(admin);
  const plan = planForShopifyName(plans, remote.name);
  if (!plan) {
    logError("shopify_app.billing.unknown_plan", { organizationId, name: remote.name });
    return row;
  }

  const values = shopifySubscriptionValues(remote, plan, row, topPlan(plans)?.monthly_order_limit ?? 0);
  const startedAt = row?.started_at ?? new Date().toISOString();
  const saved = row
    ? await admin.from("subscriptions").update({ ...values, started_at: startedAt }).eq("id", row.id).select("id").single()
    : await admin
        .from("subscriptions")
        .insert({ ...values, organization_id: organizationId, started_at: startedAt })
        .select("id")
        .single();
  if (saved.error || !saved.data) {
    logError("shopify_app.billing.save_failed", { organizationId, message: saved.error?.message });
    throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Your plan is approved, but PostBus couldn't save it. Reload to try again.");
  }
  if (row?.shopify_subscription_id !== remote.id || row.status !== values.status) {
    await writeSubscriptionHistory(admin, {
      organizationId,
      subscriptionId: saved.data.id,
      fromStatus: row?.status ?? null,
      toStatus: values.status,
      fromPlanId: row?.plan_id ?? null,
      toPlanId: plan.id,
      reason: row?.shopify_subscription_id === remote.id ? "shopify_status_changed" : "shopify_plan_approved",
      metadata: { shopifySubscriptionId: remote.id, test: remote.test },
    });
    logInfo("shopify_app.billing.synced", { organizationId, plan: plan.slug, status: values.status, test: remote.test });
  }
  return latestSubscription(admin, organizationId);
}

export function shopifyPlanState(row: SubscriptionRow | null): ShopifyPlanState {
  if (!row) return "none";
  if (!isLive(row) || subscriptionCoverageEnded(row)) return "ended";
  if (row.cancel_at_period_end) return "cancelled";
  if (paidDirectly(row)) return "direct";
  if (row.status === "PAUSED") return "frozen";
  return row.trial_end && new Date(row.trial_end).getTime() > Date.now() ? "trial" : "active";
}

/** What Home needs, from the database only. Null when billing can't be read, so Home still opens. */
export async function shopifyPlanSummary(organizationId: string) {
  try {
    const row = await ensureShopifyTrial(organizationId);
    return {
      state: shopifyPlanState(row),
      trialEndsAt: row?.trial_end ?? null,
      planChosen: Boolean(row?.shopify_subscription_id && !row.cancel_at_period_end),
    };
  } catch (error) {
    logError("shopify_app.billing.summary_failed", {
      organizationId,
      message: error instanceof Error ? error.message : "unknown",
    });
    return null;
  }
}

async function billingPage(organizationId: string, state: ShopifyBillingState) {
  const admin = createAdminClient();
  await ensureShopifyTrial(organizationId);
  await syncShopifySubscription(organizationId, state);
  // Usage first: it moves a finished Shopify period on to the next one.
  const usage = await getQuotaSnapshot(admin, organizationId);
  const [row, plans] = await Promise.all([latestSubscription(admin, organizationId), loadPlans(admin)]);
  const chosen = row?.shopify_subscription_id ? plans.find((plan) => plan.id === row.plan_id) : null;
  const directPlan = paidDirectly(row) ? plans.find((plan) => plan.id === row?.plan_id) : null;
  return {
    state: shopifyPlanState(row),
    testStore: state.testStore,
    planSlug: chosen?.slug ?? null,
    planName: chosen?.name ?? directPlan?.name ?? null,
    trialEndsAt: row?.trial_end ?? null,
    periodEndsAt: row?.current_period_end ?? null,
    usage: { used: usage.ordersUsed, limit: usage.orderLimit },
    plans: activePlans(plans).flatMap((plan) => {
      const price = shopifyPlanPrice(plan, state.currency);
      return price
        ? [{ slug: plan.slug, name: plan.name, price: price.amount, currency: price.currency, orderLimit: plan.monthly_order_limit }]
        : [];
    }),
  };
}

export type ShopifyBillingPage = Awaited<ReturnType<typeof billingPage>>;

/** Shopify sends the merchant here after approving; the page then reads the plan back from Shopify. */
export function shopifyBillingReturnUrl(shopDomain: string, appHandle: string) {
  const store = shopDomain.replace(".myshopify.com", "");
  return `https://admin.shopify.com/store/${store}/apps/${appHandle}/shopify/billing?approved=1`;
}

async function subscribe(request: Request, ctx: TenantContext, state: ShopifyBillingState) {
  const { plan: slug } = z.object({ plan: z.string().min(1).max(40) }).parse(await request.json());
  const admin = createAdminClient();
  const row = await latestSubscription(admin, ctx.organizationId);
  if (paidDirectly(row)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "This workspace already has a plan paid to PostBus directly.");
  }
  const plan = activePlans(await loadPlans(admin)).find((item) => item.slug === slug);
  const price = plan ? shopifyPlanPrice(plan, state.currency) : null;
  if (!plan || !price) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "This plan isn't available. Reload and choose again.");
  if (state.subscription?.name === shopifyPlanName(plan) && row && !row.cancel_at_period_end) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, `You're already on ${plan.name}.`);
  }
  if (!state.appHandle) throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, REOPEN_MESSAGE);

  const { data } = await shopifyAdminGraphql<{
    appSubscriptionCreate: { confirmationUrl: string | null; userErrors: Array<{ message: string }> };
  }>(
    state.shopDomain,
    state.token,
    `mutation PostbusSubscribe($name: String!, $returnUrl: URL!, $trialDays: Int, $test: Boolean, $lineItems: [AppSubscriptionLineItemInput!]!) {
      appSubscriptionCreate(name: $name, returnUrl: $returnUrl, trialDays: $trialDays, test: $test, lineItems: $lineItems) {
        confirmationUrl
        userErrors { message }
      }
    }`,
    {
      name: shopifyPlanName(plan),
      returnUrl: shopifyBillingReturnUrl(state.shopDomain, state.appHandle),
      trialDays: trialDaysLeft(row?.trial_end),
      test: state.testStore,
      lineItems: [
        {
          plan: {
            appRecurringPricingDetails: {
              price: { amount: price.amount, currencyCode: price.currency },
              interval: "EVERY_30_DAYS",
            },
          },
        },
      ],
    }
  );
  const { confirmationUrl, userErrors } = data.appSubscriptionCreate;
  if (!confirmationUrl) {
    const reason = userErrors[0]?.message ?? "Try again in a minute.";
    logError("shopify_app.billing.create_failed", { organizationId: ctx.organizationId, plan: slug, reason });
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, `Shopify couldn't start this plan: ${reason}`);
  }
  return { confirmationUrl };
}

async function cancel(ctx: TenantContext, state: ShopifyBillingState) {
  if (state.subscription) {
    const { data } = await shopifyAdminGraphql<{ appSubscriptionCancel: { userErrors: Array<{ message: string }> } }>(
      state.shopDomain,
      state.token,
      `mutation PostbusCancel($id: ID!) {
        appSubscriptionCancel(id: $id) { userErrors { message } }
      }`,
      { id: state.subscription.id }
    );
    const reason = data.appSubscriptionCancel.userErrors[0]?.message;
    if (reason) throw new AppError(ERROR_CODES.VALIDATION_ERROR, `Shopify couldn't cancel this plan: ${reason}`);
  }
  await markShopifyPlanCancelled(ctx.organizationId, "cancelled_in_shopify_app");
  return billingPage(ctx.organizationId, { ...state, subscription: null });
}

export async function handleShopifyBilling(
  request: Request,
  path: string,
  ctx: TenantContext,
  shop: Pick<ShopifyAppContext, "organizationId">
) {
  if (request.method === "POST" && !ctx.permissions.includes("org.billing")) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Only the workspace owner can change the plan.");
  }
  const state = await readShopifyBilling(shop.organizationId);
  if (path === "billing/shopify/subscribe") return subscribe(request, ctx, state);
  if (path === "billing/shopify/cancel") return cancel(ctx, state);
  return billingPage(shop.organizationId, state);
}
