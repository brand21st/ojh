import { z } from "zod";
import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { TenantContext } from "@/lib/api/context";
import { getRazorpayConfig } from "@/modules/razorpay/config";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import {
  applyFullTrialAccess,
  cancelSubscription,
  changePlan,
  getLiveSubscription,
  listActivePlans,
  mapPlan,
  resumeSubscription,
  startCheckout,
  verifyCheckout,
} from "@/modules/billing/subscriptions";
import { autopayEnabled, confirmAutopay, startAutopay, stopOrganizationAutopay } from "@/modules/billing/autopay";
import { autopayIsOn } from "@/modules/billing/autopay-state";
import { paysByHand } from "@/modules/billing/pays-by-hand";
import { planEndsSoon } from "@/modules/billing/plan-ending";
import { getQuotaSnapshot, subscriptionCoverageEnded } from "@/modules/billing/usage";
import { NEW_TRIAL_DAYS } from "@/modules/billing/trial-policy";
import { gstInclusiveLabelEnabled } from "@/modules/billing/inclusive-tax";
import { getOrganizationBillingProfile, listSubscriptionTaxInvoices, saveOrganizationBillingProfile, subscriptionInvoicePdf } from "@/modules/billing/subscription-invoice-access";

const subscribeSchema = z.object({
  planId: z.string().uuid(),
  billingCycle: z.enum(["monthly", "yearly"]),
});

const changePlanSchema = z.object({
  planId: z.string().uuid(),
  billingCycle: z.enum(["monthly", "yearly"]).optional(),
});

const verifySchema = z.object({
  razorpayPaymentId: z.string().min(1),
  razorpayOrderId: z.string().min(1),
  razorpaySignature: z.string().min(1),
  razorpaySubscriptionId: z.string().min(1).optional(),
});

const autopayVerifySchema = z.object({
  razorpayPaymentId: z.string().min(1),
  razorpaySubscriptionId: z.string().min(1),
  razorpaySignature: z.string().min(1),
});

/** A plan charged by Shopify must never be paid a second time, or half-cancelled, from the website. */
const SELF_SERVE_PLAN_KEYS = new Set([
  "POST billing/subscribe",
  "POST billing/autopay",
  "POST billing/change-plan",
  "POST billing/cancel",
  "POST billing/resume",
]);

function clientIp(request: NextRequest) {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
}

function writeClient() {
  if (!hasAdminClient()) {
    throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Billing writes require the service role.");
  }
  return createAdminClient();
}

export async function handleBillingRoutes(
  request: NextRequest,
  supabase: SupabaseClient,
  ctx: TenantContext | null,
  key: string
) {
  if (key === "GET billing/plans") {
    const razorpay = await getRazorpayConfig();
    return { plans: await listActivePlans(supabase), configured: Boolean(razorpay.keyId && razorpay.keySecret), gstInclusiveLabel: gstInclusiveLabelEnabled() };
  }

  if (!ctx) return null;

  if (key === "GET billing" || key === "GET billing/subscription") {
    const subscription = await getLiveSubscription(supabase, ctx.organizationId);
    const usage = await getQuotaSnapshot(supabase, ctx.organizationId);
    const plan = subscription?.plans
      ? Array.isArray(subscription.plans)
        ? subscription.plans[0]
        : subscription.plans
      : null;
    const razorpay = await getRazorpayConfig();
    const catalog = await listActivePlans(supabase);
    const byHand = !subscription?.shopify_subscription_id && !autopayIsOn(subscription) && (await paysByHand(supabase, ctx.organizationId));
    const mapped = plan ? mapPlan(plan) : null;
    const coverageEnded = subscription ? subscriptionCoverageEnded(subscription) : false;
    const trialLive = mapped && subscription?.status === "TRIAL" && !coverageEnded;
    const trialPlan = trialLive ? applyFullTrialAccess(mapped, catalog, NEW_TRIAL_DAYS) : mapped;
    const trialLimit = trialLive && trialPlan ? trialPlan.monthlyOrderLimit : usage.orderLimit;
    const remaining =
      trialLimit == null ? usage.remaining : Math.max(0, trialLimit - usage.ordersUsed);
    return {
      configurationRequired: !razorpay.keyId || !razorpay.keySecret,
      configured: Boolean(razorpay.keyId && razorpay.keySecret),
      keyId: razorpay.keyId || null,
      plan: trialPlan,
      subscription: subscription
        ? {
            id: subscription.id,
            status: subscription.status,
            billingCycle: subscription.billing_cycle,
            amountPaise: Number(subscription.amount_paise),
            orderLimit: trialLimit ?? subscription.order_limit,
            startedAt: subscription.started_at,
            currentPeriodStart: subscription.current_period_start,
            currentPeriodEnd: subscription.current_period_end,
            renewsAt: coverageEnded ? null : subscription.renews_at,
            expiresAt: subscription.expires_at,
            cancelAtPeriodEnd: subscription.cancel_at_period_end,
            trialStart: subscription.trial_start,
            trialEnd: subscription.trial_end,
            razorpaySubscriptionId: subscription.razorpay_subscription_id,
            coverageEnded,
          }
        : null,
      autopay: {
        available: autopayEnabled() && Boolean(razorpay.keyId && razorpay.keySecret) && !subscription?.shopify_subscription_id && !byHand,
        byHand,
        canPayNext: byHand && subscription?.status === "ACTIVE" && planEndsSoon(subscription.current_period_end, Date.now()),
        on: autopayIsOn(subscription),
        status: subscription?.autopay_status ?? null,
        planName: catalog.find((item) => item.id === subscription?.autopay_plan_id)?.name ?? null,
        amountPaise: subscription?.autopay_amount_paise == null ? null : Number(subscription.autopay_amount_paise),
        startAt: subscription?.autopay_start_at ?? null,
      },
      usage: {
        metric: "orders",
        quantity: usage.ordersUsed,
        limit: trialLimit,
        remaining,
        periodStart: usage.periodStart,
        periodEnd: usage.periodEnd,
      },
    };
  }

  if (key === "GET billing/usage") {
    return getQuotaSnapshot(supabase, ctx.organizationId);
  }

  if (key === "GET billing/payments") {
    // Billing lists SaaS payments only: wallet recharges are on the Wallet page, and so are
    // AI credit purchases once the wallet is on.
    const { walletEnabled } = await import("@/modules/wallet/constants");
    const hidden = walletEnabled() ? ["wallet_recharge", "ai_credits"] : ["wallet_recharge"];
    const { data } = await supabase
      .from("payments")
      .select("*, plans(name, slug)")
      .eq("organization_id", ctx.organizationId)
      .not("payment_purpose", "in", `(${hidden.join(",")})`)
      .order("created_at", { ascending: false })
      .limit(50);
    return { payments: data ?? [] };
  }

  if (key === "GET billing/invoices") {
    const { data } = await supabase
      .from("invoices")
      .select("*")
      .eq("organization_id", ctx.organizationId)
      .order("created_at", { ascending: false })
      .limit(50);
    return { invoices: data ?? [] };
  }

  if (key === "GET billing/tax-invoices") return listSubscriptionTaxInvoices(writeClient(), ctx.organizationId, request.nextUrl.searchParams);
  if (key === "GET billing/profile") return getOrganizationBillingProfile(writeClient(), ctx.organizationId);
  if (key.startsWith("GET billing/tax-invoices/") && key.endsWith("/pdf")) {
    const paymentId = key.slice("GET billing/tax-invoices/".length, -4);
    if (!z.string().uuid().safeParse(paymentId).success) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Payment id is invalid.");
    return subscriptionInvoicePdf(writeClient(), ctx.organizationId, paymentId);
  }
  if (key === "PATCH billing/profile") {
    const body = z.object({ legalName: z.string().trim().min(2).max(160), address: z.string().trim().min(4).max(400), gstin: z.string().trim().max(15).default("") }).parse(await request.json());
    return saveOrganizationBillingProfile(writeClient(), ctx.organizationId, body);
  }

  if (key === "POST billing/ai-credits/checkout") {
    const { startAiCreditsCheckout } = await import("@/modules/ai-credits/service");
    const body = z
      .object({
        packageId: z.string().min(1).optional(),
        credits: z.number().int().optional(),
      })
      .parse(await request.json().catch(() => ({})));
    return startAiCreditsCheckout(writeClient(), {
      organizationId: ctx.organizationId,
      organizationName: ctx.organizationName,
      email: ctx.email,
      userId: ctx.userId,
      packageId: body.packageId,
      credits: body.credits,
    });
  }

  if (SELF_SERVE_PLAN_KEYS.has(key)) {
    const live = await getLiveSubscription(supabase, ctx.organizationId);
    if (live?.shopify_subscription_id && !subscriptionCoverageEnded(live)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "This plan is paid through Shopify. Change or cancel it on the Billing page of the PostBus app in Shopify."
      );
    }
  }

  if (key === "POST billing/subscribe") {
    const body = subscribeSchema.parse(await request.json());
    return startCheckout(writeClient(), {
      organizationId: ctx.organizationId,
      organizationName: ctx.organizationName,
      email: ctx.email,
      userId: ctx.userId,
      planId: body.planId,
      billingCycle: body.billingCycle,
      ip: clientIp(request),
    });
  }

  if (key === "POST billing/autopay") {
    const body = z.object({ planId: z.string().uuid() }).parse(await request.json());
    return startAutopay(writeClient(), {
      organizationId: ctx.organizationId,
      organizationName: ctx.organizationName,
      email: ctx.email,
      userId: ctx.userId,
      planId: body.planId,
      ip: clientIp(request),
    });
  }

  if (key === "POST billing/autopay/verify") {
    const body = autopayVerifySchema.parse(await request.json());
    return confirmAutopay(writeClient(), {
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      paymentId: body.razorpayPaymentId,
      razorpaySubscriptionId: body.razorpaySubscriptionId,
      signature: body.razorpaySignature,
      ip: clientIp(request),
    });
  }

  // Works even with the switch off, so a customer can always stop being charged.
  if (key === "POST billing/autopay/stop") {
    return stopOrganizationAutopay(writeClient(), { organizationId: ctx.organizationId, actor: ctx.userId });
  }

  if (key === "POST billing/verify") {
    const body = verifySchema.parse(await request.json());
    return verifyCheckout(writeClient(), {
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      paymentId: body.razorpayPaymentId,
      razorpayOrderId: body.razorpayOrderId,
      razorpaySubscriptionId: body.razorpaySubscriptionId,
      signature: body.razorpaySignature,
      ip: clientIp(request),
    });
  }

  if (key === "POST billing/change-plan") {
    const body = changePlanSchema.parse(await request.json());
    return changePlan(writeClient(), {
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      planId: body.planId,
      billingCycle: body.billingCycle,
      ip: clientIp(request),
    });
  }

  if (key === "POST billing/cancel") {
    const body = await request.json().catch(() => ({}));
    return cancelSubscription(writeClient(), {
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      immediate: Boolean(body.immediate),
      ip: clientIp(request),
    });
  }

  if (key === "POST billing/resume") {
    return resumeSubscription(writeClient(), {
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      ip: clientIp(request),
    });
  }

  if (key.startsWith("GET billing") || key.startsWith("POST billing")) {
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Not found.");
  }

  return null;
}
