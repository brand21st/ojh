import type { SupabaseClient } from "@supabase/supabase-js";
import { can, type TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { dispatchItems, revalidateItems } from "@/modules/booking-queue/actions";
import { evaluateOwnedBookingRetry, FORCE_RETRY_BATCH_MAX, forceRetryBookingBatch } from "@/modules/india-post/booking-force-retry";
import { updateOrderShippingAddress } from "@/modules/orders/service";
import {
  bookReadyOrdersPlanRefusal,
  bookReadyOrdersRefusal,
  fixOrderAddressRefusal,
  RETRY_FIX_FIRST_CODES,
  retryBookingsRefusal,
  walletRechargeRefusal,
} from "@/modules/sidekick/actions/propose";
import type { ActionKind, ActionPreview } from "@/modules/sidekick/actions/store";
import type { SidekickCtx } from "@/modules/sidekick/context";
import { routePlanRefusal } from "@/modules/sidekick/gates";
import type { ActionMessageContent, ActionResult, AssistantMessageContent } from "@/modules/sidekick/messages";
import { queueItemForOrder } from "@/modules/sidekick/tools/order-resolver";

/**
 * Confirm / cancel for Sidekick pending actions. The row is claimed with a compare-and-set
 * (pending -> running) so an action runs at most once, only for the user and org it was proposed
 * to, and every executor re-checks the confirming user's permissions and the current state first.
 * Merchant data changes go through the same services as the dashboard, with the user-scoped
 * client; sidekick_* rows are written with the service role (authenticated is select-only).
 */

export type { ActionResult };
export type ClientEffect = { openRecharge: { amountPaise: number } };
export type ConfirmOutcome = {
  status: "done" | "failed" | "running";
  result: ActionResult;
  clientEffect?: ClientEffect;
};

type Clients = { supabase: SupabaseClient; admin: SupabaseClient };
type Row = Record<string, unknown>;
type ActionRow = {
  id: string;
  organization_id: string;
  user_id: string;
  thread_id: string;
  kind: ActionKind;
  payload: Row | null;
  preview: ActionPreview | null;
  status: string;
  result: ActionResult | null;
  expires_at: string;
  decided_at: string | null;
};
type Executed = {
  status: "done" | "failed";
  result: ActionResult;
  clientEffect?: ClientEffect;
};

/** A run that has been 'running' this long is treated as dead. */
/**
 * How long a row may stay 'running' before a re-confirm reports it failed. A stale row is only
 * reported failed, never re-executed. Booking kinds get longer because a large batch can take a
 * while; what guards a retry from running twice is not this timer but the conditional requeue
 * claim in scheduleForceRetryBooking and its "retry already scheduled" check (and, for dispatch,
 * the idempotency key).
 */
export const STUCK_RUNNING_MS: Record<ActionKind, number> = {
  retry_bookings: 30 * 60 * 1000,
  book_ready_orders: 30 * 60 * 1000,
  fix_order_address: 5 * 60 * 1000,
  wallet_recharge: 5 * 60 * 1000,
  create_ticket: 5 * 60 * 1000,
};
const DEFAULT_STUCK_MS = 5 * 60 * 1000;
const EXPIRED = "This suggestion expired. Ask Sidekick again.";
const CANCELLED = "This suggestion was cancelled.";
const IN_PROGRESS = "Already in progress";
const STUCK = "This did not finish. Check the orders before asking Sidekick again.";
const GENERIC_FAILURE = "Something went wrong. Nothing more will run for this suggestion; ask Sidekick again.";
const ADDRESS_CHANGED = "The address changed since Sidekick suggested this";
const FIX_FIRST = "Fix the order details first";
const PREVIEW_LABELS_MAX = 50;
const BULK_SKIPPED = "Bulk booking isn't on your plan, so the booking queue did not check this order again.";
/** Queue states revalidateItems accepts (it reports the rest as skipped). */
const REVALIDATE_STATES = new Set(["INVALID", "EXCLUDED", "WAITING_APPROVAL", "READY_FOR_BOOKING"]);

function nowIso() {
  return new Date().toISOString();
}

function str(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const s = String(value).trim();
  return s ? s : undefined;
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function errorMessage(error: unknown) {
  return error instanceof AppError ? error.message : GENERIC_FAILURE;
}

function refused(message: string): Executed {
  return { status: "failed", result: { message, applied: [], skipped: [] } };
}

/** Label for the i-th id, from the card the merchant confirmed (items follow the payload order). */
function labelAt(preview: ActionPreview | null, index: number, fallback: string) {
  if (index >= PREVIEW_LABELS_MAX) return fallback;
  return str(preview?.items?.[index]?.label) ?? fallback;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v ?? "").trim()).filter(Boolean) : [];
}

async function loadAction(admin: SupabaseClient, tenant: TenantContext, actionId: string): Promise<ActionRow> {
  const { data, error } = await admin
    .from("sidekick_pending_actions")
    .select("*")
    .eq("id", actionId)
    .eq("organization_id", tenant.organizationId)
    .eq("user_id", tenant.userId)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (!data) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Suggestion not found.");
  return data as ActionRow;
}

async function appendMessage(
  admin: SupabaseClient,
  row: ActionRow,
  ...[role, content]: ["action", ActionMessageContent] | ["assistant", AssistantMessageContent]
) {
  // Best effort: the action's own row is the record; a missing chat line must not fail the action.
  try {
    const { error } = await admin.from("sidekick_messages").insert({
      organization_id: row.organization_id,
      thread_id: row.thread_id,
      role,
      content,
    });
    if (error) logError("sidekick.message_insert_failed", { actionId: row.id, role, message: error.message });
  } catch (error) {
    logError("sidekick.message_insert_failed", { actionId: row.id, role, message: error instanceof Error ? error.message : "unknown" });
  }
}

function actionMessage(admin: SupabaseClient, row: ActionRow, status: ActionMessageContent["status"], result: ActionResult | null) {
  return appendMessage(admin, row, "action", {
    actionId: row.id,
    kind: row.kind,
    status,
    result,
  });
}

/** Moves a row out of `from` (compare-and-set). Returns false if someone else moved it first. */
async function transition(
  admin: SupabaseClient,
  tenant: TenantContext,
  actionId: string,
  from: string,
  patch: Row,
  extra?: { column: string; value: unknown },
) {
  let query = admin
    .from("sidekick_pending_actions")
    .update(patch)
    .eq("id", actionId)
    .eq("organization_id", tenant.organizationId)
    .eq("user_id", tenant.userId)
    .eq("status", from);
  if (extra) query = query.eq(extra.column, extra.value);
  const { data, error } = await query.select("id").maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  return Boolean(data);
}

// ---------------------------------------------------------------- executors

async function runRetryBookings(clients: Clients, tenant: TenantContext, row: ActionRow): Promise<Executed> {
  const refusal = retryBookingsRefusal(tenant);
  if (refusal) return refused(refusal);
  const ids = stringList(row.payload?.shipmentIds);
  const labels = new Map(ids.map((id, i) => [id, labelAt(row.preview, i, id)]));
  const label = (id: string) => labels.get(id) ?? id;
  const applied: string[] = [];
  const skipped: ActionResult["skipped"] = [];

  // Current error codes, for the "fix the order first" rule the proposal applied.
  const { data: rows, error } = ids.length
    ? await clients.supabase.from("shipments").select("id, last_error_code").eq("organization_id", tenant.organizationId).in("id", ids)
    : { data: [], error: null };
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  const errorCode = new Map(((rows ?? []) as Row[]).map((r) => [String(r.id), String(r.last_error_code ?? "").toUpperCase()]));

  const eligible: string[] = [];
  for (const id of ids) {
    const decision = await evaluateOwnedBookingRetry(clients.supabase, tenant.organizationId, id);
    if (!decision.eligible) {
      skipped.push({ label: label(id), reason: decision.reason });
      continue;
    }
    if (RETRY_FIX_FIRST_CODES.has(errorCode.get(id) ?? "")) {
      skipped.push({ label: label(id), reason: FIX_FIRST });
      continue;
    }
    eligible.push(id);
  }

  // Same function as POST shipments/retry-booking; it handles at most FORCE_RETRY_BATCH_MAX ids.
  for (let start = 0; start < eligible.length; start += FORCE_RETRY_BATCH_MAX) {
    const chunk = eligible.slice(start, start + FORCE_RETRY_BATCH_MAX);
    try {
      const summary = await forceRetryBookingBatch(clients.supabase, tenant, chunk);
      const seen = new Set<string>();
      for (const entry of summary.results ?? []) {
        seen.add(entry.shipmentId);
        if (entry.action === "SAFE_TO_REQUEUE") applied.push(label(entry.shipmentId));
        else
          skipped.push({
            label: label(entry.shipmentId),
            reason: entry.message,
          });
      }
      for (const id of chunk) {
        if (!seen.has(id))
          skipped.push({
            label: label(id),
            reason: "Shipment could not be retried.",
          });
      }
    } catch (chunkError) {
      const reason = errorMessage(chunkError);
      for (const id of chunk) skipped.push({ label: label(id), reason });
    }
  }

  return {
    status: applied.length ? "done" : "failed",
    result: {
      message: applied.length ? `Retry scheduled for ${plural(applied.length, "order")}.` : "None of these orders could be retried.",
      applied,
      skipped,
    },
  };
}

async function runBookReadyOrders(clients: Clients, tenant: TenantContext, row: ActionRow): Promise<Executed> {
  const refusal = bookReadyOrdersRefusal(tenant) ?? (await bookReadyOrdersPlanRefusal(clients.supabase, tenant));
  if (refusal) return refused(refusal);
  const itemIds = stringList(row.payload?.itemIds);
  const labels = new Map(itemIds.map((id, i) => [id, labelAt(row.preview, i, id)]));
  const label = (id: string) => labels.get(id) ?? id;
  const outcome = await dispatchItems(clients.supabase, tenant, {
    itemIds,
    idempotencyKey: `sidekick-${row.id}`,
  });
  const applied = outcome.dispatched.map((entry) => label(String(entry.itemId)));
  const skipped = outcome.skipped.map((entry) => ({
    label: label(String(entry.itemId)),
    reason: entry.reason,
  }));
  return {
    status: applied.length ? "done" : "failed",
    result: {
      message: applied.length ? `Booking started for ${plural(applied.length, "order")}.` : "None of these orders could be booked.",
      applied,
      skipped,
    },
  };
}

async function runFixOrderAddress(clients: Clients, tenant: TenantContext, row: ActionRow): Promise<Executed> {
  const refusal = fixOrderAddressRefusal(tenant);
  if (refusal) return refused(refusal);
  const orderId = str(row.payload?.orderId);
  const address = (row.payload?.address ?? null) as Row | null;
  if (!orderId || !address) return refused("This suggestion is incomplete. Ask Sidekick again.");
  const label = String(row.preview?.title ?? "").replace(/^Update the delivery address for /, "") || orderId;
  const expectedFingerprint = str(row.payload?.expectedFingerprint);

  try {
    await updateOrderShippingAddress(clients.supabase, tenant, orderId, {
      ...(address as Parameters<typeof updateOrderShippingAddress>[3]),
      ...(expectedFingerprint ? { expectedFingerprint } : {}),
    });
  } catch (error) {
    if (error instanceof AppError && (error.code === ERROR_CODES.CONFLICT || error.code === ERROR_CODES.RESOURCE_NOT_FOUND)) {
      const reason = /address was changed/i.test(error.message) ? ADDRESS_CHANGED : error.message;
      return {
        status: "failed",
        result: {
          message: "The address was not changed.",
          applied: [],
          skipped: [{ label, reason }],
        },
      };
    }
    throw error;
  }

  // Put the order's queue item through validation again, as the Booking queue page's "Check
  // again" does (POST booking-queue/revalidate, shipments.write). The address is already saved,
  // so a failure here is logged, not reported as a failed action.
  let message = "Delivery address updated.";
  try {
    const ctx: SidekickCtx = {
      supabase: clients.supabase,
      admin: clients.admin,
      tenant,
      threadId: row.thread_id,
      page: { path: "/dashboard" },
    };
    const item = await queueItemForOrder(ctx, orderId);
    const itemId = str(item?.id);
    if (itemId && REVALIDATE_STATES.has(String(item?.state ?? "")) && can(tenant, "shipments.write")) {
      // POST booking-queue/revalidate is behind the bulk plan feature, like the page's button.
      if (await routePlanRefusal(clients.supabase, tenant, "POST", "booking-queue/revalidate")) {
        message = `Delivery address updated. ${BULK_SKIPPED}`;
      } else {
        await revalidateItems(clients.supabase, tenant, [itemId]);
        message = "Delivery address updated. The booking queue is checking this order again.";
      }
    }
  } catch (error) {
    logError("sidekick.revalidate_failed", {
      actionId: row.id,
      message: error instanceof Error ? error.message : "unknown",
    });
  }
  return { status: "done", result: { message, applied: [label], skipped: [] } };
}

function runWalletRecharge(tenant: TenantContext, row: ActionRow): Executed {
  const refusal = walletRechargeRefusal(tenant);
  if (refusal) return refused(refusal);
  const amountPaise = Number(row.payload?.amountPaise);
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) return refused("This suggestion is incomplete. Ask Sidekick again.");
  return {
    status: "done",
    result: {
      message: "Opening the wallet recharge.",
      applied: [],
      skipped: [],
    },
    clientEffect: { openRecharge: { amountPaise } },
  };
}

async function existingTicketNumber(admin: SupabaseClient, row: ActionRow) {
  const { data, error } = await admin
    .from("sidekick_tickets")
    .select("public_number")
    .eq("organization_id", row.organization_id)
    .eq("thread_id", row.thread_id)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  return str((data as Row | null)?.public_number) ?? null;
}

function ticketResult(number: string, created: boolean): Executed {
  return {
    status: "done",
    result: {
      message: created
        ? `Ticket ${number} created. The PostBus team will reply here.`
        : `This conversation already has ticket ${number}. The PostBus team will reply here.`,
      applied: [number],
      skipped: [],
    },
  };
}

async function runCreateTicket(clients: Clients, tenant: TenantContext, row: ActionRow): Promise<Executed> {
  // thread_id is unique on sidekick_tickets: one ticket per conversation.
  const existing = await existingTicketNumber(clients.admin, row);
  if (existing) return ticketResult(existing, false);

  const { data: number, error: numberError } = await clients.admin.rpc("next_sidekick_ticket_number");
  if (numberError || !str(number)) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not create the ticket. Try again.");
  const publicNumber = String(number);
  const { error } = await clients.admin.from("sidekick_tickets").insert({
    organization_id: tenant.organizationId,
    thread_id: row.thread_id,
    public_number: publicNumber,
    status: "open",
    summary: String(row.payload?.summary ?? ""),
    page_context: row.payload?.page ?? null,
    created_by: tenant.userId,
  });
  if (error) {
    if ((error as { code?: string }).code === "23505") {
      const raced = await existingTicketNumber(clients.admin, row);
      if (raced) return ticketResult(raced, false);
    }
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not create the ticket. Try again.");
  }
  const outcome = ticketResult(publicNumber, true);
  await appendMessage(clients.admin, row, "assistant", {
    text: outcome.result.message,
  });
  return outcome;
}

async function execute(clients: Clients, tenant: TenantContext, row: ActionRow): Promise<Executed> {
  switch (row.kind) {
    case "retry_bookings":
      return runRetryBookings(clients, tenant, row);
    case "book_ready_orders":
      return runBookReadyOrders(clients, tenant, row);
    case "fix_order_address":
      return runFixOrderAddress(clients, tenant, row);
    case "wallet_recharge":
      return runWalletRecharge(tenant, row);
    case "create_ticket":
      return runCreateTicket(clients, tenant, row);
    default:
      return refused("Sidekick cannot run this suggestion.");
  }
}

function replayEffect(row: ActionRow): ClientEffect | undefined {
  const amountPaise = Number(row.payload?.amountPaise);
  return row.kind === "wallet_recharge" && row.status === "done" && Number.isInteger(amountPaise) && amountPaise > 0
    ? { openRecharge: { amountPaise } }
    : undefined;
}

/** What a confirm returns when this request did not win the claim. */
async function settled(clients: Clients, tenant: TenantContext, actionId: string): Promise<ConfirmOutcome> {
  const row = await loadAction(clients.admin, tenant, actionId);
  if (row.status === "done" || row.status === "failed") {
    const result = row.result ?? {
      message: row.status === "done" ? "Done." : GENERIC_FAILURE,
      applied: [],
      skipped: [],
    };
    const effect = replayEffect(row);
    return {
      status: row.status,
      result,
      ...(effect ? { clientEffect: effect } : {}),
    };
  }
  if (row.status === "cancelled") throw new AppError(ERROR_CODES.VALIDATION_ERROR, CANCELLED);
  if (row.status === "expired") throw new AppError(ERROR_CODES.VALIDATION_ERROR, EXPIRED);
  if (row.status === "running") {
    const started = Date.parse(String(row.decided_at ?? ""));
    if (Number.isFinite(started) && Date.now() - started > (STUCK_RUNNING_MS[row.kind] ?? DEFAULT_STUCK_MS)) {
      const result: ActionResult = { message: STUCK, applied: [], skipped: [] };
      const moved = await transition(
        clients.admin,
        tenant,
        actionId,
        "running",
        { status: "failed", result },
        { column: "decided_at", value: row.decided_at },
      );
      if (moved) {
        await actionMessage(clients.admin, row, "failed", result);
        return { status: "failed", result };
      }
      return settled(clients, tenant, actionId);
    }
    return {
      status: "running",
      result: { message: IN_PROGRESS, applied: [], skipped: [] },
    };
  }
  // Still pending, so the claim failed on expiry.
  await expireIfDue(clients.admin, tenant, row);
  throw new AppError(ERROR_CODES.CONFLICT, "This suggestion changed while confirming. Try again.");
}

/** A pending row past expires_at is marked 'expired' and refused with the expired error. */
async function expireIfDue(admin: SupabaseClient, tenant: TenantContext, row: ActionRow) {
  if (row.status !== "pending" || Date.parse(row.expires_at) > Date.now()) return;
  await transition(admin, tenant, row.id, "pending", { status: "expired", decided_at: nowIso() });
  throw new AppError(ERROR_CODES.VALIDATION_ERROR, EXPIRED);
}

/**
 * Stores the outcome (running -> done/failed). One retry on a database error; if it still fails
 * the outcome is logged and returned anyway, because the work has already happened.
 */
async function storeOutcome(admin: SupabaseClient, tenant: TenantContext, row: ActionRow, outcome: Executed) {
  const patch = { status: outcome.status, result: outcome.result };
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      // Only this request holds the claim; the status filter keeps a stuck-run sweep from being overwritten.
      const stored = await transition(admin, tenant, row.id, "running", patch);
      if (!stored) logError("sidekick.action_result_not_stored", { actionId: row.id, status: outcome.status });
      return;
    } catch (error) {
      logError("sidekick.action_result_write_failed", {
        actionId: row.id,
        status: outcome.status,
        attempt,
        message: error instanceof Error ? error.message : "unknown",
      });
    }
  }
}

/**
 * Runs a pending action the merchant confirmed. `tenant` is the current request's context, so
 * permissions are re-checked as of now. Idempotent: a second confirm returns the stored result.
 */
export async function confirmAction(clients: Clients, tenant: TenantContext, actionId: string): Promise<ConfirmOutcome> {
  const { data: claimed, error } = await clients.admin
    .from("sidekick_pending_actions")
    .update({ status: "running", decided_at: nowIso() })
    .eq("id", actionId)
    .eq("organization_id", tenant.organizationId)
    .eq("user_id", tenant.userId)
    .eq("status", "pending")
    .gt("expires_at", nowIso())
    .select("*")
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (!claimed) return settled(clients, tenant, actionId);

  const row = claimed as ActionRow;
  let outcome: Executed;
  try {
    outcome = await execute(clients, tenant, row);
  } catch (runError) {
    logError("sidekick.action_failed", {
      actionId: row.id,
      kind: row.kind,
      message: runError instanceof Error ? runError.message : "unknown",
    });
    outcome = refused(errorMessage(runError));
  }

  await storeOutcome(clients.admin, tenant, row, outcome);
  await actionMessage(clients.admin, row, outcome.status, outcome.result);
  return outcome;
}

/** Cancels a pending action. Cancelling an already-cancelled action is a no-op. */
export async function cancelAction(clients: Clients, tenant: TenantContext, actionId: string): Promise<{ status: "cancelled" }> {
  const { data: cancelled, error } = await clients.admin
    .from("sidekick_pending_actions")
    .update({ status: "cancelled", decided_at: nowIso() })
    .eq("id", actionId)
    .eq("organization_id", tenant.organizationId)
    .eq("user_id", tenant.userId)
    .eq("status", "pending")
    .gt("expires_at", nowIso())
    .select("*")
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (cancelled) {
    await actionMessage(clients.admin, cancelled as ActionRow, "cancelled", null);
    return { status: "cancelled" };
  }
  const row = await loadAction(clients.admin, tenant, actionId);
  if (row.status === "cancelled") return { status: "cancelled" };
  await expireIfDue(clients.admin, tenant, row);
  if (row.status === "running") throw new AppError(ERROR_CODES.VALIDATION_ERROR, "This is already running and cannot be cancelled.");
  if (row.status === "expired") throw new AppError(ERROR_CODES.VALIDATION_ERROR, EXPIRED);
  throw new AppError(ERROR_CODES.VALIDATION_ERROR, "This suggestion has already been confirmed.");
}
