import type { SupabaseClient } from "@supabase/supabase-js";
import { classifyProviderError, type ClassifiedError } from "@/lib/jobs/retry";

const BOOKING_FAILURE_EXEMPT_QUEUES = new Set([
  "invoice-generation",
  "label-generation",
  "tracking-sync",
  "wati-notify",
  "vachat-notify",
  "support-ingest",
  "shopify-address-correction",
  "manifest-email",
  "manifest-whatsapp",
]);

/** Label and invoice failures must not change the India Post booking outcome. */
export function shouldApplyBookingFailureUpdate(queue: string) {
  return !BOOKING_FAILURE_EXEMPT_QUEUES.has(queue);
}

/**
 * Ambiguous CEPT outcomes must never become claimable FAILED.
 * Timeout / abort / unrecognized 409 stay in RECOVERY_REQUIRED (track-only).
 * Failures tagged before the booking POST are not ambiguous.
 */
export function isAmbiguousCeptOutcome(classified: Pick<ClassifiedError, "code">) {
  if (classified.code === "PRE_POST_TRANSIENT") return false;
  return classified.code === "ETIMEDOUT" || classified.code === "CEPT_UNKNOWN";
}

/**
 * Temporary failures that can only happen before the booking POST in the code paths that call
 * tagPrePostBookingError: the per-workspace booking lock, the session, and the network.
 */
const PRE_POST_TRANSIENT_CODES = new Set([
  "TEMPORARY_PROVIDER_FAILURE",
  "LOCK_RPC_TIMEOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "RATE_LIMITED",
  "HTTP_429",
]);

/**
 * A temporary failure before CEPT was called must not become RECOVERY_REQUIRED. Tagging it
 * PRE_POST_TRANSIENT also records a "never submitted" code on the shipment, so the next run
 * may use the barcode this run claimed instead of sending it to review.
 */
const CARRIED_ERROR_FIELDS = ["status", "statusCode", "bookingPhase", "ceptNotCalled", "retryAfterMs", "shipmentIds"] as const;

/**
 * DOMException.code is a getter. Object.assign onto that error throws
 * "Cannot set property code of #<DOMException> which has only a getter"
 * and that TypeError replaces the real booking failure.
 * Always return a fresh Error with own writable fields.
 */
export function stampCaughtError(
  error: unknown,
  fields: Record<string, unknown>,
  fallbackMessage = "Provider request failed."
) {
  const base = error instanceof Error ? error : new Error(fallbackMessage);
  const next = new Error(base.message || fallbackMessage);
  if (base.name && base.name !== "Error") next.name = base.name;
  const source = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const merged: Record<string, unknown> = {};
  for (const key of CARRIED_ERROR_FIELDS) {
    if (source[key] !== undefined) merged[key] = source[key];
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) merged[key] = value;
  }
  for (const [key, value] of Object.entries(merged)) {
    Object.defineProperty(next, key, { value, enumerable: true, writable: true, configurable: true });
  }
  return next;
}

export function tagPrePostBookingError(error: unknown) {
  const classified = classifyProviderError(error);
  const serverError = (classified.httpStatus ?? 0) >= 500;
  const transient = PRE_POST_TRANSIENT_CODES.has(classified.code) && classified.httpStatus !== 409;
  if (classified.code !== "ETIMEDOUT" && !serverError && !transient) return error;
  return stampCaughtError(error, {
    code: "PRE_POST_TRANSIENT",
    bookingPhase: "PRE_POST",
    ...(classified.httpStatus ? { status: classified.httpStatus } : {}),
  }, classified.message);
}

/**
 * Codes that mean "outcome unknown" even when this run did not POST (an earlier run did, or
 * the barcode has no proof). They must keep their recovery handling.
 */
const UNKNOWN_WITHOUT_POST_CODES = new Set(["CEPT_UNKNOWN", "ETIMEDOUT", "BOOKING_REVIEW_REQUIRED"]);

/** Marks an error raised before the booking POST was sent. */
export function markCeptNotCalled(error: unknown) {
  if (error && typeof error === "object") (error as { ceptNotCalled?: boolean }).ceptNotCalled = true;
}

/** True when this run never sent the booking POST and the error does not carry an older unknown outcome. */
export function failedBeforeCeptCall(error: unknown) {
  const anyError = error as { ceptNotCalled?: boolean; code?: string; bookingPhase?: string } | null;
  if (!anyError?.ceptNotCalled) return false;
  if (anyError.bookingPhase === "POST_SUBMIT") return false;
  return !UNKNOWN_WITHOUT_POST_CODES.has(String(anyError.code ?? "").toUpperCase());
}

export function bookingFailureShipmentUpdate(classified: ClassifiedError, retryable: boolean) {
  if (isAmbiguousCeptOutcome(classified)) {
    return {
      status: "RECOVERY_REQUIRED" as const,
      allowedStatuses: ["QUEUED", "VALIDATING", "DRAFT", "FAILED", "BOOKING", "RECOVERY_REQUIRED"] as const,
    };
  }
  if (retryable && classified.code === "TEMPORARY_PROVIDER_FAILURE" && classified.httpStatus === 409) {
    return {
      status: "RECOVERY_REQUIRED" as const,
      allowedStatuses: ["QUEUED", "VALIDATING", "DRAFT", "FAILED", "BOOKING", "RECOVERY_REQUIRED"] as const,
    };
  }
  if (retryable) {
    return {
      status: "QUEUED" as const,
      allowedStatuses: ["QUEUED", "VALIDATING", "DRAFT", "BOOKING"] as const,
    };
  }
  return {
    status: "FAILED" as const,
    allowedStatuses: ["QUEUED", "VALIDATING", "DRAFT", "FAILED", "BOOKING"] as const,
  };
}

/** Failed rows with these codes were saved without a booking_failed webhook. */
const UNREPORTED_FAILURE_CODES = new Set(["PRE_POST_TRANSIENT", "BILLING_LIMIT"]);

/** Send booking_failed for shipments whose job ended as Failed. */
async function reportFinalBookingFailures(
  supabase: SupabaseClient,
  organizationId: string,
  errorCode: string,
  rows: Array<{ id: string; order_id?: string | null }>
) {
  if (!rows.length) return;
  try {
    const { publishBookingFailed } = await import("@/modules/webhooks/publish");
    for (const row of rows) {
      await publishBookingFailed(supabase, { organizationId, shipmentId: row.id, orderId: row.order_id, errorCode });
    }
  } catch {
    // The failure is already saved. Webhook fan-out must not break it.
  }
}

/** Save a failed booking job's outcome on its shipments. */
export async function saveBookingFailureOnShipments(
  supabase: SupabaseClient,
  input: { organizationId: string; shipmentIds: string[]; classified: ClassifiedError; retryable: boolean }
) {
  const patch = bookingFailureShipmentUpdate(input.classified, input.retryable);
  // The booking run already sent the webhook for a permanent failure. Read which ones before the update
  // below replaces their code.
  const reported = new Set<string>();
  if (patch.status === "FAILED") {
    const { data } = await supabase
      .from("shipments")
      .select("id, last_error_code")
      .eq("organization_id", input.organizationId)
      .in("id", input.shipmentIds)
      .eq("status", "FAILED");
    for (const row of (data ?? []) as Array<{ id: string; last_error_code?: string | null }>) {
      if (!UNREPORTED_FAILURE_CODES.has(row.last_error_code ?? "")) reported.add(row.id);
    }
  }
  const { data: saved } = await supabase
    .from("shipments")
    .update({
      status: patch.status,
      last_error: input.classified.message,
      last_error_code: input.classified.code,
    })
    .eq("organization_id", input.organizationId)
    .in("id", input.shipmentIds)
    .is("booked_at", null)
    .in("status", [...patch.allowedStatuses])
    .select("id, order_id");
  if (patch.status === "FAILED") {
    const rows = ((saved ?? []) as Array<{ id: string; order_id?: string | null }>).filter((row) => !reported.has(row.id));
    await reportFinalBookingFailures(supabase, input.organizationId, input.classified.code, rows);
  }
  if (patch.status !== "QUEUED") return;
  // The booking run writes Failed as soon as a pre-booking check cannot run, before the job schedules its
  // retry. Only that temporary code goes back to Queued: a real failure in the same batch stays Failed.
  await supabase
    .from("shipments")
    .update({ status: "QUEUED" })
    .eq("organization_id", input.organizationId)
    .in("id", input.shipmentIds)
    .is("booked_at", null)
    .eq("status", "FAILED")
    .eq("last_error_code", "PRE_POST_TRANSIENT");
}
