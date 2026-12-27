import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { BILLING_NOTICE, insertBillingNotification } from "@/lib/notifications/billing";
import { writeBillingAudit, writeSubscriptionHistory } from "@/modules/billing/audit";
import { autopayEnabled, autopayIsOn } from "@/modules/billing/autopay-state";
import {
  activateSubscription,
  getLiveSubscription,
  loadPlan,
  SUBSCRIPTION_WITH_PLAN,
  unixToDateOrNull,
  type PlanRow,
  type SubscriptionRow,
} from "@/modules/billing/subscriptions";
import { paysByHand } from "@/modules/billing/pays-by-hand";
import { subscriptionCoverageEnded } from "@/modules/billing/usage";
import {
  cancelRazorpaySubscription,
  createRazorpayPlan,
  createRazorpaySubscription,
  fetchRazorpayPayment,
  fetchRazorpaySubscription,
  listRazorpaySubscriptionInvoices,
  type RazorpayEntity,
} from "@/modules/razorpay/client";
import { getRazorpayConfig } from "@/modules/razorpay/config";
import { verifyCheckoutSignature } from "@/modules/razorpay/signature";

/** Ten years of monthly charges; Razorpay needs a fixed count. */
const AUTOPAY_MONTHS = 120;
/** A start this close is treated as "now", so checkout cannot outlast it. */
const MIN_LEAD_MS = 30 * 60_000;
/** Above this, banks ask the customer to approve every charge, which is not autopay. */
const AUTOPAY_MAX_PAISE = 1_500_000;

/** Razorpay can report "created" for a moment after checkout closes. */
const CONFIRM_RETRIES = 3;
const CONFIRM_RETRY_MS = 1_000;

const FINISHED = ["cancelled", "completed", "expired"];

export { autopayEnabled };

async function ensureMonthlyPlanId(supabase: SupabaseClient, plan: PlanRow) {
  if (plan.razorpay_monthly_plan_id) return plan.razorpay_monthly_plan_id;
  const created = await createRazorpayPlan({
    period: "monthly",
    name: `${plan.name} monthly`,
    amountPaise: Number(plan.monthly_price_paise),
    description: plan.description,
  });
  const id = String(created.id);
  await supabase.from("plans").update({ razorpay_monthly_plan_id: id }).eq("id", plan.id);
  return id;
}

async function latestSubscription(supabase: SupabaseClient, organizationId: string) {
  const live = await getLiveSubscription(supabase, organizationId);
  if (live) return live;
  const { data } = await supabase
    .from("subscriptions")
    .select(SUBSCRIPTION_WITH_PLAN)
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data as SubscriptionRow | null;
}

async function loadByAutopayId(supabase: SupabaseClient, id: string) {
  const { data } = await supabase
    .from("subscriptions")
    .select(SUBSCRIPTION_WITH_PLAN)
    .eq("autopay_subscription_id", id)
    .maybeSingle();
  return data as SubscriptionRow | null;
}

export async function startAutopay(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    organizationName: string;
    email?: string | null;
    userId: string;
    planId: string;
    ip?: string | null;
  }
) {
  if (!autopayEnabled()) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Monthly payments are not available yet.");
  const razorpay = await getRazorpayConfig();
  if (!razorpay.keyId || !razorpay.keySecret) {
    throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Billing is not configured yet.");
  }
  const plan = await loadPlan(supabase, input.planId);
  const amount = Number(plan.monthly_price_paise);
  if (!Number.isFinite(amount) || amount < 100 || amount > AUTOPAY_MAX_PAISE) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Monthly payments are not available for this plan.");
  }

  let row = await latestSubscription(supabase, input.organizationId);
  if (autopayIsOn(row)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Monthly payments are already on. Stop them first to choose another plan.");
  }
  if (await paysByHand(supabase, input.organizationId)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Your plan is paid one period at a time. Reload Billing to pay for the next one.");
  }
  if (row?.status === "PAUSED") {
    throw new AppError(ERROR_CODES.FORBIDDEN, "This subscription was paused by PostBus support. Contact support to resume it.");
  }

  const live = row && row.status !== "EXPIRED" && row.status !== "CANCELLED" && !subscriptionCoverageEnded(row) ? row : null;
  const coveredUntil = live ? new Date(live.current_period_end ?? live.trial_end ?? 0).getTime() : 0;
  const startAt = coveredUntil > Date.now() + MIN_LEAD_MS ? new Date(coveredUntil) : null;

  const payload = (id: string) => ({
    keyId: razorpay.keyId,
    razorpaySubscriptionId: id,
    amountPaise: amount,
    startAt: startAt?.toISOString() ?? null,
    plan: { id: plan.id, name: plan.name },
    name: "PostBus",
    description: startAt
      ? `${plan.name} autopay. First payment on ${startAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}`
      : `${plan.name} autopay, monthly`,
    prefill: { email: input.email ?? "", name: input.organizationName },
  });

  const previousId = row?.autopay_subscription_id ?? null;
  if (row && previousId) {
    const remote = await fetchRazorpaySubscription(previousId);
    const status = String(remote.status ?? "");
    if (status === "authenticated" || status === "active") {
      await markAutopayApproved(supabase, row, status);
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Monthly payments are already on. Reload the page to see it.");
    }
    const sameStart = startAt
      ? unixToDateOrNull(remote.start_at)?.getTime() === Math.floor(startAt.getTime() / 1000) * 1000
      : !unixToDateOrNull(remote.start_at);
    if (status === "created" && row.autopay_plan_id === plan.id && Number(row.autopay_amount_paise) === amount && sameStart) {
      return payload(previousId);
    }
    // Two approvable subscriptions for one workspace would mean two charges a month.
    if (!FINISHED.includes(status)) await cancelRazorpaySubscription(previousId, false);
  }

  if (!row) {
    // Not live until paid, same as one-time checkout.
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("subscriptions")
      .insert({
        organization_id: input.organizationId,
        plan_id: plan.id,
        billing_cycle: "monthly",
        amount_paise: amount,
        order_limit: plan.monthly_order_limit,
        status: "EXPIRED",
        current_period_start: now,
        current_period_end: now,
      })
      .select("*")
      .single();
    if (error || !data) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error?.message || "Could not start monthly payments.");
    row = data as SubscriptionRow;
  }

  const remote = await createRazorpaySubscription({
    planId: await ensureMonthlyPlanId(supabase, plan),
    totalCount: AUTOPAY_MONTHS,
    startAt,
    notes: { organization_id: input.organizationId, subscription_id: row.id, plan_id: plan.id },
  });
  const id = String(remote.id);
  let claim = supabase
    .from("subscriptions")
    .update({
      autopay_subscription_id: id,
      autopay_status: "created",
      autopay_plan_id: plan.id,
      autopay_amount_paise: amount,
      autopay_start_at: (startAt ?? new Date()).toISOString(),
    })
    .eq("id", row.id);
  claim = previousId ? claim.eq("autopay_subscription_id", previousId) : claim.is("autopay_subscription_id", null);
  const { data: claimed, error: claimError } = await claim.select("id");
  if (claimError || !claimed?.length) {
    // Another tab got there first, or the save failed: this one must never be approved.
    await cancelRazorpaySubscription(id, false).catch(() => null);
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not start monthly payments. Reload the page and try again.");
  }
  await writeBillingAudit(supabase, {
    actorId: input.userId,
    actorType: "USER",
    action: "autopay.started",
    targetType: "subscription",
    targetId: row.id,
    organizationId: input.organizationId,
    ip: input.ip,
    metadata: { planId: plan.id, razorpaySubscriptionId: id, startAt: startAt?.toISOString() ?? null },
  });
  return payload(id);
}

/** The customer approved the mandate. Safe to call from checkout and the webhook at the same time. */
async function markAutopayApproved(supabase: SupabaseClient, row: SubscriptionRow, status: "authenticated" | "active") {
  const { data } = await supabase
    .from("subscriptions")
    .update({ autopay_status: status, cancel_at_period_end: false, cancelled_at: null })
    .eq("autopay_subscription_id", row.autopay_subscription_id as string)
    .eq("autopay_status", "created")
    .select("id");
  if (!data?.length) return;
  await writeSubscriptionHistory(supabase, {
    organizationId: row.organization_id,
    subscriptionId: row.id,
    fromStatus: row.status,
    toStatus: row.status,
    toPlanId: row.autopay_plan_id,
    reason: "autopay_on",
    actor: "SYSTEM",
  });
  await insertBillingNotification(supabase, {
    organizationId: row.organization_id,
    ...BILLING_NOTICE.autopayOn,
    entityId: row.id,
  });
}

/** Razorpay collected a month: put the workspace on the autopay plan for that period. */
async function applyAutopayCharge(
  supabase: SupabaseClient,
  row: SubscriptionRow,
  charge: {
    paymentId: string;
    amountPaise: number;
    method?: string | null;
    orderId?: string | null;
    invoiceId?: string | null;
    periodStart?: Date | null;
    periodEnd?: Date | null;
    reason: string;
  }
) {
  const { data: seen } = await supabase
    .from("payments")
    .select("id, status")
    .eq("razorpay_payment_id", charge.paymentId)
    .maybeSingle();
  if (seen && seen.status !== "FAILED" && seen.status !== "PENDING") return;
  if (charge.amountPaise !== Number(row.autopay_amount_paise)) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Paid amount does not match the plan.");
  }
  const renewal = Boolean(row.razorpay_subscription_id);
  const { data: plan } = await supabase
    .from("plans")
    .select("monthly_order_limit")
    .eq("id", row.autopay_plan_id as string)
    .maybeSingle();
  await supabase
    .from("subscriptions")
    .update({
      plan_id: row.autopay_plan_id,
      billing_cycle: "monthly",
      amount_paise: charge.amountPaise,
      order_limit: plan?.monthly_order_limit ?? row.order_limit,
      pending_plan_id: null,
      pending_billing_cycle: null,
      razorpay_subscription_id: row.autopay_subscription_id,
      autopay_status: "active",
    })
    .eq("id", row.id);
  const fresh = (await loadByAutopayId(supabase, row.autopay_subscription_id as string)) ?? row;
  await activateSubscription(supabase, {
    subscription: fresh,
    paymentId: charge.paymentId,
    amountPaise: charge.amountPaise,
    method: charge.method,
    razorpayOrderId: charge.orderId,
    razorpayInvoiceId: charge.invoiceId,
    periodStart: charge.periodStart ?? undefined,
    periodEnd: charge.periodEnd ?? undefined,
    actor: "WEBHOOK",
    reason: charge.reason,
  });
  await insertBillingNotification(supabase, {
    organizationId: row.organization_id,
    ...(renewal ? BILLING_NOTICE.renewal : BILLING_NOTICE.paymentSuccess),
    entityId: row.id,
  });
}

/** Called by the browser after Razorpay Checkout. The webhook does the same work if this never arrives. */
export async function confirmAutopay(
  supabase: SupabaseClient,
  input: { organizationId: string; userId: string; paymentId: string; razorpaySubscriptionId: string; signature: string; ip?: string | null }
) {
  const razorpay = await getRazorpayConfig();
  if (!razorpay.keySecret) throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Billing is not configured yet.");
  const row = await loadByAutopayId(supabase, input.razorpaySubscriptionId);
  if (!row || row.organization_id !== input.organizationId) {
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Payment request not found.");
  }
  // Razorpay signs some subscription approvals in a way its documented formula does not match, even with
  // the right key (seen 2026-12-25 for UPI and card). Then only what Razorpay itself reports counts.
  const signed = verifyCheckoutSignature({
    paymentId: input.paymentId,
    subscriptionId: input.razorpaySubscriptionId,
    signature: input.signature,
    secret: razorpay.keySecret,
  });
  let remote = await fetchRazorpaySubscription(input.razorpaySubscriptionId);
  for (let tries = 0; !signed && remote.status === "created" && tries < CONFIRM_RETRIES; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, CONFIRM_RETRY_MS));
    remote = await fetchRazorpaySubscription(input.razorpaySubscriptionId);
  }
  const status = String(remote.status ?? "");
  if (FINISHED.includes(status) || status === "halted") {
    throw new AppError(ERROR_CODES.PROVIDER_ERROR, "The payment was not approved. Please try again.");
  }
  if (!signed && status !== "authenticated" && status !== "active") {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Razorpay has not confirmed the payment setup yet. Reload the page in a minute to check.");
  }
  await markAutopayApproved(supabase, row, status === "active" ? "active" : "authenticated");

  // A later start only runs a small refundable check. With no lead time, checkout takes the first month.
  const dueNow = new Date(row.autopay_start_at ?? 0).getTime() <= Date.now();
  let charged = false;
  // Unsigned, the payment must be one Razorpay lists under this subscription, not just any payment id.
  const ours =
    dueNow &&
    (signed ||
      (await listRazorpaySubscriptionInvoices(input.razorpaySubscriptionId)).some(
        (invoice) => invoice.status === "paid" && invoice.payment_id === input.paymentId
      ));
  if (ours) {
    const payment = await fetchRazorpayPayment(input.paymentId);
    if (payment.status === "captured" && Number(payment.amount) === Number(row.autopay_amount_paise)) {
      await applyAutopayCharge(supabase, row, {
        paymentId: input.paymentId,
        amountPaise: Number(payment.amount),
        method: payment.method ? String(payment.method) : null,
        orderId: payment.order_id ? String(payment.order_id) : null,
        invoiceId: payment.invoice_id ? String(payment.invoice_id) : null,
        periodStart: unixToDateOrNull(remote.current_start),
        periodEnd: unixToDateOrNull(remote.current_end),
        reason: "autopay_checkout_verified",
      });
      charged = true;
    }
  }
  await writeBillingAudit(supabase, {
    actorId: input.userId,
    actorType: "USER",
    action: "autopay.approved",
    targetType: "subscription",
    targetId: row.id,
    organizationId: input.organizationId,
    ip: input.ip,
    metadata: { razorpaySubscriptionId: input.razorpaySubscriptionId, paymentId: input.paymentId, charged },
  });
  return { approved: true, charged, startAt: row.autopay_start_at };
}

/** Forget the mandate locally. The plan stays until the paid or trial period ends. */
async function clearAutopay(supabase: SupabaseClient, row: SubscriptionRow, reason: string, actor: string) {
  const { data } = await supabase
    .from("subscriptions")
    .update({
      autopay_subscription_id: null,
      autopay_status: null,
      autopay_plan_id: null,
      autopay_amount_paise: null,
      autopay_start_at: null,
      razorpay_subscription_id: null,
    })
    .eq("id", row.id)
    .eq("autopay_subscription_id", row.autopay_subscription_id as string)
    .select("id");
  // Nothing to announce when it was never approved, or another call already cleared it.
  if (!data?.length || row.autopay_status === "created") return;
  await writeSubscriptionHistory(supabase, {
    organizationId: row.organization_id,
    subscriptionId: row.id,
    fromStatus: row.status,
    toStatus: row.status,
    reason,
    actor,
  });
  await insertBillingNotification(supabase, {
    organizationId: row.organization_id,
    ...BILLING_NOTICE.autopayOff,
    entityId: row.id,
  });
}

/** Cancel at Razorpay first. If that fails nothing changes here, so we never claim autopay is off while it still charges. */
export async function stopAutopay(supabase: SupabaseClient, row: SubscriptionRow, actor: string, reason = "autopay_off") {
  const id = row.autopay_subscription_id;
  if (!id) return false;
  try {
    await cancelRazorpaySubscription(id, false);
  } catch (error) {
    const remote = await fetchRazorpaySubscription(id).catch(() => null);
    if (!FINISHED.includes(String(remote?.status ?? ""))) throw error;
  }
  await clearAutopay(supabase, row, reason, actor);
  return true;
}

export async function stopOrganizationAutopay(
  supabase: SupabaseClient,
  input: { organizationId: string; actor: string; reason?: string }
) {
  const { data, error } = await supabase
    .from("subscriptions")
    .select(SUBSCRIPTION_WITH_PLAN)
    .eq("organization_id", input.organizationId)
    .not("autopay_subscription_id", "is", null);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not check monthly payments. Try again.");
  let stopped = 0;
  for (const row of (data ?? []) as SubscriptionRow[]) {
    if (await stopAutopay(supabase, row, input.actor, input.reason)) stopped += 1;
  }
  return { stopped };
}

export async function handleAutopayEvent(
  supabase: SupabaseClient,
  row: SubscriptionRow,
  input: { event: string; subscription: RazorpayEntity; payment: RazorpayEntity; invoice: RazorpayEntity }
) {
  const { event } = input;
  const collecting = Boolean(row.razorpay_subscription_id);
  const move = async (autopayStatus: string, status: string | null) => {
    await supabase
      .from("subscriptions")
      .update({ autopay_status: autopayStatus, ...(status && collecting ? { status } : {}) })
      .eq("id", row.id);
    if (status && collecting && status !== row.status) {
      await writeSubscriptionHistory(supabase, {
        organizationId: row.organization_id,
        subscriptionId: row.id,
        fromStatus: row.status,
        toStatus: status,
        reason: event,
        actor: "WEBHOOK",
      });
    }
  };

  if (event === "subscription.authenticated") return markAutopayApproved(supabase, row, "authenticated");

  if (event === "subscription.activated" || event === "subscription.charged" || event === "invoice.paid") {
    await markAutopayApproved(supabase, row, "active");
    const paymentId = input.payment.id ?? input.invoice.payment_id;
    const amount = Number(input.payment.amount ?? input.invoice.amount);
    // "activated" can come without a payment; "charged" follows with it.
    if (!paymentId || !Number.isFinite(amount)) return;
    let period = input.subscription;
    if (!unixToDateOrNull(period.current_start) || !unixToDateOrNull(period.current_end)) {
      period = await fetchRazorpaySubscription(row.autopay_subscription_id as string);
    }
    return applyAutopayCharge(supabase, row, {
      paymentId: String(paymentId),
      amountPaise: amount,
      method: input.payment.method ? String(input.payment.method) : null,
      orderId: input.payment.order_id ? String(input.payment.order_id) : null,
      invoiceId: String(input.invoice.id ?? input.payment.invoice_id ?? "") || null,
      periodStart: unixToDateOrNull(period.current_start),
      periodEnd: unixToDateOrNull(period.current_end),
      reason: event,
    });
  }

  if (event === "subscription.pending" || event === "subscription.halted") {
    const halted = event === "subscription.halted";
    await move(halted ? "halted" : "pending", halted ? "PAYMENT_FAILED" : "PAST_DUE");
    return insertBillingNotification(supabase, {
      organizationId: row.organization_id,
      ...(halted ? BILLING_NOTICE.autopayStopped : BILLING_NOTICE.autopayRetrying),
      entityId: row.id,
    });
  }
  if (event === "subscription.paused") return move("paused", "PAUSED");
  if (event === "subscription.resumed") return move(collecting ? "active" : "authenticated", "ACTIVE");
  if (event === "subscription.cancelled" || event === "subscription.completed" || event === "subscription.expired") {
    return clearAutopay(supabase, row, event, "WEBHOOK");
  }
}

/** Billing sweep: catch up on anything a missed webhook would have told us. */
export async function syncAutopay(supabase: SupabaseClient, row: SubscriptionRow) {
  const id = row.autopay_subscription_id;
  if (!id) return;
  const remote = await fetchRazorpaySubscription(id);
  const status = String(remote.status ?? "");
  const send = (event: string, invoice: RazorpayEntity = {}) =>
    handleAutopayEvent(supabase, row, { event, subscription: remote, payment: {}, invoice });
  if (FINISHED.includes(status)) return send("subscription.cancelled");
  if (status === "authenticated") return send("subscription.authenticated");
  if ((status === "halted" || status === "pending") && row.autopay_status !== status) return send(`subscription.${status}`);
  if (status !== "active") return;
  const remoteEnd = unixToDateOrNull(remote.current_end)?.getTime() ?? 0;
  const storedEnd = row.current_period_end ? new Date(row.current_period_end).getTime() : 0;
  if (row.razorpay_subscription_id && remoteEnd <= storedEnd) return;
  const invoices = await listRazorpaySubscriptionInvoices(id);
  const paid = invoices
    .filter((invoice) => invoice.status === "paid" && invoice.payment_id)
    .sort((a, b) => Number(b.paid_at ?? 0) - Number(a.paid_at ?? 0))[0];
  if (paid) return send("invoice.paid", paid);
  logError("billing.autopay_active_without_payment", { subscriptionId: row.id });
}
