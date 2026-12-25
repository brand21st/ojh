import { isReadOnlyCodeGetterError } from "@/lib/jobs/retry";
import { isIndiaPostAcceptedStatus } from "@/modules/india-post/booking-status";
import { isAuthoritativeIndiaPostBooking, isIndiaPostBookingUnknown, shipmentBarcode } from "@/modules/india-post/booking-idempotency";
import { readCeptForceResubmitAt, readCeptSubmitIntentAt } from "@/modules/india-post/booking-intent";

const SAME_BARCODE_RECOVERY_CODES = new Set([
  "CEPT_UNKNOWN",
  "ETIMEDOUT",
  "BOOKING_REVIEW_REQUIRED",
  "TRACKING_UNAVAILABLE",
]);

/**
 * A barcode that may already be at India Post. Tracking runs before another POST.
 * A force-resubmit flag means that check already allowed the same barcode through.
 */
export function shipmentNeedsSameBarcodeRecovery(row: {
  status?: string | null;
  barcode?: string | null;
  tracking_number?: string | null;
  booked_at?: string | null;
  last_error?: string | null;
  last_error_code?: string | null;
  metadata?: unknown;
}) {
  if (isAuthoritativeIndiaPostBooking(row) || readCeptForceResubmitAt(row.metadata)) return false;
  const barcode = shipmentBarcode(row.barcode || row.tracking_number);
  if (!barcode) return false;
  if (isIndiaPostBookingUnknown(row) || readCeptSubmitIntentAt(row.metadata)) return true;
  if (isReadOnlyCodeGetterError({ message: row.last_error })) return true;
  return SAME_BARCODE_RECOVERY_CODES.has(String(row.last_error_code ?? "").toUpperCase());
}

/** Matches claim_background_jobs stale RUNNING recovery. */
export const STALE_BOOKING_LOCK_MS = 15 * 60 * 1000;
/**
 * A retry scheduled further out than this is parked, not waiting. The orders page must offer
 * Force book instead of showing Booking… until that date.
 */
export const PARKED_RETRY_MS = 24 * 60 * 60 * 1000;

export const BOOKING_RETRY_ACTIONS = [
  "SAFE_TO_REQUEUE",
  "ALREADY_BOOKED",
  "BOOKING_IN_PROGRESS",
  "RETRY_ALREADY_SCHEDULED",
  "BOOKING_OUTCOME_UNKNOWN",
  "MANUAL_REVIEW_REQUIRED",
  "INVALID_SHIPMENT",
  "MAX_ATTEMPTS_EXCEEDED",
] as const;

export type BookingRetryAction = (typeof BOOKING_RETRY_ACTIONS)[number];

export type BookingRetryShipment = {
  id?: string | null;
  status?: string | null;
  booked_at?: string | null;
  bookedAt?: string | null;
  barcode?: string | null;
  tracking_number?: string | null;
  trackingNumber?: string | null;
  provider_ref?: string | null;
  providerRef?: string | null;
  last_error_code?: string | null;
  lastErrorCode?: string | null;
  metadata?: unknown;
  updated_at?: string | null;
  updatedAt?: string | null;
};

export type BookingRetryJob = {
  id?: string | null;
  status?: string | null;
  attempt_count?: number | null;
  attemptCount?: number | null;
  max_attempts?: number | null;
  maxAttempts?: number | null;
  next_attempt_at?: string | null;
  nextAttemptAt?: string | null;
  locked_at?: string | null;
  lockedAt?: string | null;
} | null;

export type BookingRetryDecision = {
  eligible: boolean;
  action: BookingRetryAction;
  reason: string;
  shipmentId: string;
  existingJobId?: string;
  requiresManualReview: boolean;
  nextAttemptAt?: string | null;
};

const AMBIGUOUS_CODES = new Set([
  "ETIMEDOUT",
  "CEPT_UNKNOWN",
  "HTTP_500",
  "HTTP_502",
  "HTTP_503",
  "HTTP_504",
]);

/**
 * Codes that are written only when this process knows CEPT was not called.
 * An empty code is not in this set: a missing error is not proof of non-submission.
 * Local validation failures are included because they are raised before the booking POST
 * and only count when barcode, tracking, provider reference, and submit intent are all absent.
 */
export const NEVER_SUBMITTED_CODES = new Set([
  "PRE_POST_TRANSIENT",
  "BULK_NOT_SUBMITTED",
  "QUEUE_UNAVAILABLE",
  "ECONNRESET",
  "ENOTFOUND",
  "ECONNREFUSED",
  "INVALID_PINCODE",
  "INVALID_ADDRESS",
  "INVALID_WEIGHT",
  "INVALID_DIMENSIONS",
  "MISSING_MANDATORY_FIELD",
  "INVALID_BARCODE",
  "INVALID_CONTRACT",
  "PERMANENT_AUTH_ERROR",
  "VALIDATION_ERROR",
  "SHOPIFY_FULFILLMENT_BLOCKED",
  "ORDER_ALREADY_BOOKED",
  "BILLING_LIMIT",
]);

const SAFE_STATUSES = new Set(["DRAFT", "VALIDATING", "QUEUED", "FAILED"]);

const REASONS: Record<BookingRetryAction, string> = {
  SAFE_TO_REQUEUE: "Booking can be retried.",
  ALREADY_BOOKED: "This shipment is already booked with India Post.",
  BOOKING_IN_PROGRESS: "Booking in progress.",
  RETRY_ALREADY_SCHEDULED: "Booking retry is scheduled.",
  BOOKING_OUTCOME_UNKNOWN:
    "Booking outcome could not be confirmed. Force book checks tracking, then submits this barcode if India Post does not have it.",
  MANUAL_REVIEW_REQUIRED: "Booking needs review before it can be retried.",
  INVALID_SHIPMENT: "Shipment could not be retried.",
  MAX_ATTEMPTS_EXCEEDED: "Booking has reached the maximum number of attempts.",
};

function decision(
  action: BookingRetryAction,
  shipmentId: string,
  extra?: { existingJobId?: string; nextAttemptAt?: string | null }
): BookingRetryDecision {
  return {
    eligible: action === "SAFE_TO_REQUEUE",
    action,
    reason: REASONS[action],
    shipmentId,
    requiresManualReview: action === "BOOKING_OUTCOME_UNKNOWN" || action === "MANUAL_REVIEW_REQUIRED",
    ...extra,
  };
}

/**
 * A shipment inside an active multi-article batch is owned by that batch's job. A separate
 * single-article retry would POST it a second time, so membership decides before anything else.
 */
export function bulkMembershipRetryDecision(
  shipmentId: string,
  articleResult: string | null | undefined
): BookingRetryDecision | null {
  const result = String(articleResult ?? "").toUpperCase();
  if (result === "SUCCEEDED") return decision("ALREADY_BOOKED", shipmentId);
  if (result === "PENDING") return decision("BOOKING_IN_PROGRESS", shipmentId);
  if (result === "SUBMITTED" || result === "RECOVERY_REQUIRED") return decision("BOOKING_OUTCOME_UNKNOWN", shipmentId);
  return null;
}

function statusOf(shipment: BookingRetryShipment) {
  return String(shipment.status ?? "").toUpperCase();
}

function errorCodeOf(shipment: BookingRetryShipment) {
  return String(shipment.lastErrorCode ?? shipment.last_error_code ?? "").toUpperCase();
}

function jobStatus(job: BookingRetryJob) {
  return String(job?.status ?? "").toUpperCase();
}

function attempts(job: NonNullable<BookingRetryJob>) {
  return {
    count: job.attemptCount ?? job.attempt_count ?? 0,
    max: job.maxAttempts ?? job.max_attempts ?? 5,
  };
}

function lockAgeMs(job: NonNullable<BookingRetryJob>, now: number) {
  const locked = job.lockedAt ?? job.locked_at;
  const ms = locked ? Date.parse(locked) : Number.NaN;
  if (!Number.isFinite(ms)) return 0;
  return now - ms;
}

function nextAttemptMs(job: NonNullable<BookingRetryJob>) {
  const value = job.nextAttemptAt ?? job.next_attempt_at;
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** True when the next attempt is so far ahead that the worker will not pick the job up. */
export function bookingJobIsParked(job: BookingRetryJob, now = Date.now()) {
  if (!job?.id) return false;
  const state = jobStatus(job);
  if (state !== "RETRYING" && state !== "QUEUED" && state !== "PENDING") return false;
  const due = nextAttemptMs(job);
  return due != null && due - now >= PARKED_RETRY_MS;
}

/**
 * An existing barcode may be submitted only when this process has already recorded
 * that the previous failure happened before CEPT was called.
 * An empty error code is not that record.
 */
export function existingBarcodeMayBeSubmitted(shipment: BookingRetryShipment) {
  if (readCeptForceResubmitAt(shipment.metadata) && shipmentBarcode(shipment.barcode || shipment.trackingNumber || shipment.tracking_number)) {
    return true;
  }
  if (readCeptSubmitIntentAt(shipment.metadata)) return false;
  if (shipment.bookedAt ?? shipment.booked_at) return false;
  if (shipmentBarcode(shipment.trackingNumber ?? shipment.tracking_number)) return false;
  if (String(shipment.providerRef ?? shipment.provider_ref ?? "").trim()) return false;
  const code = errorCodeOf(shipment);
  return NEVER_SUBMITTED_CODES.has(code);
}

/**
 * May a not-yet-booked shipment be put back in the booking queue? Never when a POST may have
 * happened (submit intent, tracking number, booking reference). A barcode is allowed only when
 * PostBus recorded it as never sent, or wrote it at creation with a signed proof; the booking run
 * verifies that proof again before posting.
 */
function statusMayBeRequeued(shipment: BookingRetryShipment) {
  const status = statusOf(shipment);
  if (SAFE_STATUSES.has(status)) return true;
  return status === "RECOVERY_REQUIRED" && shipmentMayAllocateFirstBarcode(shipment);
}

export function shipmentMayBeRequeuedForBooking(shipment: BookingRetryShipment) {
  if (shipment.bookedAt ?? shipment.booked_at) return false;
  if (!statusMayBeRequeued(shipment)) return false;
  if (readCeptSubmitIntentAt(shipment.metadata)) return false;
  if (shipmentBarcode(shipment.trackingNumber ?? shipment.tracking_number)) return false;
  if (String(shipment.providerRef ?? shipment.provider_ref ?? "").trim()) return false;
  if (!shipmentBarcode(shipment.barcode)) return true;
  if (NEVER_SUBMITTED_CODES.has(errorCodeOf(shipment))) return true;
  const metadata = shipment.metadata;
  return Boolean(
    metadata && typeof metadata === "object" && !Array.isArray(metadata) && "bookingBarcodeProof" in metadata
  );
}

function hasSubmissionArtifact(shipment: BookingRetryShipment) {
  return Boolean(
    shipmentBarcode(shipment.barcode) ||
      shipmentBarcode(shipment.trackingNumber ?? shipment.tracking_number) ||
      String(shipment.providerRef ?? shipment.provider_ref ?? "").trim() ||
      readCeptSubmitIntentAt(shipment.metadata)
  );
}

/**
 * Nothing was stored that could already be an India Post article, so the run may
 * allocate a barcode and POST. Recovery Required without a barcode is this case.
 */
export function shipmentMayAllocateFirstBarcode(shipment: BookingRetryShipment) {
  if (shipment.bookedAt ?? shipment.booked_at) return false;
  const status = statusOf(shipment);
  if (status === "BOOKING" || status === "CANCELLED" || status === "LABEL_PENDING" || status === "LABEL_READY") {
    return false;
  }
  return !hasSubmissionArtifact(shipment);
}

/**
 * True when this row must not be submitted again.
 * A missing ceptSubmitIntentAt is not evidence that CEPT never received the article.
 */
export function shipmentOutcomeIsUncertain(
  shipment: BookingRetryShipment,
  job?: BookingRetryJob
) {
  if (readCeptForceResubmitAt(shipment.metadata)) return false;
  if (!hasSubmissionArtifact(shipment)) return false;
  const status = statusOf(shipment);
  if (status === "RECOVERY_REQUIRED") return true;
  // A barcode alone is not evidence of a POST when PostBus recorded that CEPT was never called.
  // This is the same rule the booking run applies before it reuses a barcode.
  if (!existingBarcodeMayBeSubmitted(shipment)) return true;
  const code = errorCodeOf(shipment);
  if (AMBIGUOUS_CODES.has(code)) return true;
  if (code && !NEVER_SUBMITTED_CODES.has(code)) return true;
  if (!code && job?.id && attempts(job).count > 0) return true;
  return false;
}

export function evaluateBookingRetryEligibility(
  input: { shipment?: BookingRetryShipment | null; job?: BookingRetryJob },
  now = Date.now()
): BookingRetryDecision {
  const shipment = input.shipment;
  const shipmentId = String(shipment?.id ?? "");
  if (!shipment?.id) return decision("INVALID_SHIPMENT", shipmentId);

  const bookedAt = shipment.bookedAt ?? shipment.booked_at;
  const status = statusOf(shipment);
  if (
    bookedAt ||
    isAuthoritativeIndiaPostBooking({
      status,
      booked_at: bookedAt,
      barcode: shipment.barcode,
      tracking_number: shipment.trackingNumber ?? shipment.tracking_number,
    }) ||
    isIndiaPostAcceptedStatus(status) ||
    status === "LABEL_PENDING" ||
    status === "LABEL_READY"
  ) {
    return decision("ALREADY_BOOKED", shipmentId);
  }

  if (shipmentOutcomeIsUncertain(shipment, input.job)) {
    return decision("BOOKING_OUTCOME_UNKNOWN", shipmentId, {
      existingJobId: input.job?.id ?? undefined,
    });
  }

  const forceResubmit = Boolean(readCeptForceResubmitAt(shipment.metadata));

  const job = input.job;
  if (job?.id) {
    const state = jobStatus(job);
    const { count, max } = attempts(job);
    if (state === "FAILED" && count >= max) {
      return decision("MAX_ATTEMPTS_EXCEEDED", shipmentId, { existingJobId: job.id });
    }
    if (state === "RUNNING") {
      const stale = lockAgeMs(job, now) >= STALE_BOOKING_LOCK_MS;
      if (!stale) {
        return decision("BOOKING_IN_PROGRESS", shipmentId, { existingJobId: job.id });
      }
    }
    if (state === "RETRYING" && !bookingJobIsParked(job, now)) {
      const due = nextAttemptMs(job);
      if (due != null && due > now) {
        return decision("RETRY_ALREADY_SCHEDULED", shipmentId, {
          existingJobId: job.id,
          nextAttemptAt: job.nextAttemptAt ?? job.next_attempt_at,
        });
      }
    }
    if (state === "SUCCEEDED" && !forceResubmit) {
      const recordedPrePostFailure =
        shipmentMayAllocateFirstBarcode(shipment) &&
        (status === "FAILED" || status === "RECOVERY_REQUIRED");
      if (!recordedPrePostFailure) {
        return decision("MANUAL_REVIEW_REQUIRED", shipmentId, { existingJobId: job.id });
      }
    }
  }

  if (status === "BOOKING") {
    // A live RUNNING lock already returned above. A dead BOOKING row that never stored an
    // article can be booked again. Anything that might already be at India Post stays unknown.
    if (hasSubmissionArtifact(shipment) && !existingBarcodeMayBeSubmitted(shipment)) {
      return decision("BOOKING_OUTCOME_UNKNOWN", shipmentId, { existingJobId: job?.id ?? undefined });
    }
    return decision("SAFE_TO_REQUEUE", shipmentId, { existingJobId: job?.id ?? undefined });
  }

  if (forceResubmit && (SAFE_STATUSES.has(status) || status === "RECOVERY_REQUIRED")) {
    return decision("SAFE_TO_REQUEUE", shipmentId, { existingJobId: job?.id ?? undefined });
  }

  if (!statusMayBeRequeued(shipment)) {
    return decision("MANUAL_REVIEW_REQUIRED", shipmentId, { existingJobId: job?.id ?? undefined });
  }

  return decision("SAFE_TO_REQUEUE", shipmentId, { existingJobId: job?.id ?? undefined });
}

export type BulkRetryBucket = "eligible" | "alreadyProcessing" | "needsReview" | "failedValidation";

/**
 * A Direct Book click may start this job now. It does not allocate a barcode or POST again;
 * the booking run still claims the shipment. A future retry and a fresh RUNNING lock are left alone.
 */
export function directBookJobToRun<T extends { id?: string | null; status?: string | null; next_attempt_at?: string | null; nextAttemptAt?: string | null }>(
  decision: Pick<BookingRetryDecision, "action">,
  job: T | null | undefined,
  now = Date.now()
): T | null {
  if (decision.action !== "BOOKING_IN_PROGRESS" && decision.action !== "RETRY_ALREADY_SCHEDULED") return null;
  if (!job?.id) return null;
  const state = String(job.status ?? "").toUpperCase();
  if (state === "QUEUED" || state === "PENDING") return job;
  if (state !== "RETRYING") return null;
  const raw = job.nextAttemptAt ?? job.next_attempt_at;
  const due = raw ? Date.parse(String(raw)) : Number.NaN;
  if (Number.isFinite(due) && due > now) return null;
  return job;
}

export function bulkRetryBucket(action: BookingRetryAction): BulkRetryBucket {
  if (action === "SAFE_TO_REQUEUE") return "eligible";
  if (action === "BOOKING_IN_PROGRESS" || action === "RETRY_ALREADY_SCHEDULED") return "alreadyProcessing";
  if (action === "BOOKING_OUTCOME_UNKNOWN" || action === "MANUAL_REVIEW_REQUIRED") return "needsReview";
  return "failedValidation";
}

const STUCK_QUEUE_MS = 10 * 60 * 1000;

/** Merchant-facing label. This is not a database status. */
export function bookingQueueLabel(
  shipment: BookingRetryShipment,
  now = Date.now()
): "Queued" | "Processing" | "Retry Scheduled" | "Stuck" | "Needs Review" | "Booked" | "Failed" {
  const decisionNow = evaluateBookingRetryEligibility({ shipment }, now);
  if (decisionNow.action === "ALREADY_BOOKED") return "Booked";
  if (decisionNow.requiresManualReview || decisionNow.action === "BOOKING_OUTCOME_UNKNOWN") return "Needs Review";
  if (decisionNow.action === "BOOKING_IN_PROGRESS") return "Processing";
  if (decisionNow.action === "RETRY_ALREADY_SCHEDULED") return "Retry Scheduled";
  const status = statusOf(shipment);
  if (status === "FAILED") return "Failed";
  if (status === "BOOKING") return "Processing";
  if (errorCodeOf(shipment) === "PRE_POST_TRANSIENT") return "Retry Scheduled";
  const updated = Date.parse(String(shipment.updatedAt ?? shipment.updated_at ?? ""));
  if (status === "QUEUED" && Number.isFinite(updated) && now - updated >= STUCK_QUEUE_MS) return "Stuck";
  if (status === "QUEUED" || status === "DRAFT" || status === "VALIDATING") return "Queued";
  return "Needs Review";
}

export function bookingQueueMessage(action: BookingRetryAction) {
  return REASONS[action];
}
