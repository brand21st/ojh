import type { SupabaseClient } from "@supabase/supabase-js";
import { logError, logInfo } from "@/lib/logger";
import { enqueueShipmentBookingJob, loadActiveShipmentBookingJob } from "@/modules/jobs/shipment-booking-job";
import { readCeptForceResubmitConsumedAt, readCeptSubmitIntentAt } from "@/modules/india-post/booking-intent";
import { shipmentBarcode } from "@/modules/india-post/booking-idempotency";
import { loadBulkArticleResult } from "@/modules/india-post/bulk-membership";
import {
  bulkMembershipRetryDecision,
  evaluateBookingRetryEligibility,
  PARKED_RETRY_MS,
  shipmentMayAllocateFirstBarcode,
  shipmentNeedsSameBarcodeRecovery,
} from "@/modules/india-post/booking-retry-eligibility";

export const BOOKING_RECOVERY_BATCH = 20;
/** All workspaces: Failed / Recovery Required with no article number, per cron tick. */
export const FIRST_BARCODE_RECOVERY_BATCH = 100;
/**
 * Failures a blind retry cannot fix: bad order data, a lapsed plan, a missing contract, a used-up
 * barcode series, an order Shopify will not let us fulfil, or one booked on another shipment. Temporary faults in those same steps
 * are saved as PRE_POST_TRANSIENT, so they still retry.
 * The merchant's own edit, Book or Force book re-queues these rows, so the cron leaves them Failed.
 */
export const FIRST_BARCODE_NO_RETRY_CODES = [
  "VALIDATION_ERROR",
  "INVALID_CONTRACT",
  "INVALID_BARCODE",
  "SHOPIFY_FULFILLMENT_BLOCKED",
  "ORDER_ALREADY_BOOKED",
] as const;
/**
 * How long the cron waits before it re-queues a failed booking again, by how many booking jobs the
 * shipment had in the last day. The last wait repeats. Every failure waits, whatever its code: a refused
 * login or an India Post outage would otherwise start a new job every minute for as long as it lasts.
 * A merchant's Book or Force book does not wait.
 */
export const FIRST_BARCODE_REQUEUE_WAITS_MS = [5, 15, 30, 60, 120].map((minutes) => minutes * 60 * 1000);
const REQUEUE_HISTORY_MS = 24 * 60 * 60 * 1000;
/** Rows read per tick. More than the batch, so shipments that are waiting do not hide ones that are due. */
const FIRST_BARCODE_SCAN_LIMIT = 500;
const REQUEUE_LOOKUP_CONCURRENCY = 10;
const ORPHAN_MIN_AGE_MS = 2 * 60 * 1000;

let recoveryInFlight: Promise<BookingRecoveryResult> | null = null;

export type BookingRecoveryResult = {
  enabled: boolean;
  recovered: number;
  skipped: number;
};

/** Dangerous automatic requeue. Off unless BOOKING_AUTO_RECOVERY=true. */
export function bookingAutoRecoveryEnabled() {
  return (process.env.BOOKING_AUTO_RECOVERY || "").trim().toLowerCase() === "true";
}

/** Off unless explicitly enabled. Historical rows must not be force-retried by default. */
export function bookingForceRetryEnabled() {
  return (process.env.BOOKING_FORCE_RETRY_ENABLED || "").trim().toLowerCase() === "true";
}

type OrphanRow = {
  id: string;
  organization_id: string;
  barcode?: string | null;
  tracking_number?: string | null;
  provider_ref?: string | null;
  booked_at?: string | null;
  metadata?: unknown;
  last_error_code?: string | null;
  created_by?: string | null;
};

/**
 * Requeue shipments that are still QUEUED, have no barcode, no submit intent,
 * and no active booking job. A job that ran out of attempts leaves the shipment Failed, so Queued
 * with only finished jobs means the enqueue was lost. Never touches RECOVERY_REQUIRED or rows that may have been posted.
 */
export async function runBookingAutoRecovery(supabase: SupabaseClient): Promise<BookingRecoveryResult> {
  if (!bookingAutoRecoveryEnabled()) return { enabled: false, recovered: 0, skipped: 0 };
  if (recoveryInFlight) return recoveryInFlight;
  recoveryInFlight = recoverSafeOrphans(supabase).finally(() => {
    recoveryInFlight = null;
  });
  return recoveryInFlight;
}

async function recoverSafeOrphans(supabase: SupabaseClient): Promise<BookingRecoveryResult> {
  const cutoff = new Date(Date.now() - ORPHAN_MIN_AGE_MS).toISOString();
  const { data, error } = await supabase
    .from("shipments")
    .select("id, organization_id, barcode, tracking_number, provider_ref, booked_at, metadata, last_error_code, created_by")
    .eq("status", "QUEUED")
    .is("booked_at", null)
    .is("barcode", null)
    .is("tracking_number", null)
    .is("provider_ref", null)
    .lt("updated_at", cutoff)
    .order("updated_at", { ascending: true })
    .limit(BOOKING_RECOVERY_BATCH);
  if (error) throw new Error(error.message);

  let recovered = 0;
  let skipped = 0;
  for (const row of (data ?? []) as OrphanRow[]) {
    if (row.booked_at || shipmentBarcode(row.barcode) || shipmentBarcode(row.tracking_number) || row.provider_ref) {
      skipped += 1;
      continue;
    }
    if (readCeptSubmitIntentAt(row.metadata)) {
      skipped += 1;
      continue;
    }
    const decision = evaluateBookingRetryEligibility({ shipment: { ...row, status: "QUEUED" } });
    if (!decision.eligible) {
      skipped += 1;
      continue;
    }
    try {
      // Finished jobs do not count: nearly every stranded row has one. Active ones are indexed.
      const active = await loadActiveShipmentBookingJob(supabase, {
        organizationId: row.organization_id,
        entityId: row.id,
      });
      const owned =
        active?.id ||
        bulkMembershipRetryDecision(row.id, await loadBulkArticleResult(supabase, row.organization_id, row.id));
      if (owned) {
        skipped += 1;
        continue;
      }
    } catch (lookupError) {
      skipped += 1;
      logError("booking.recovery_lookup_failed", {
        shipmentId: row.id,
        message: lookupError instanceof Error ? lookupError.message : "lookup failed",
      });
      continue;
    }
    try {
      await enqueueShipmentBookingJob(supabase, {
        organizationId: row.organization_id,
        jobType: "shipment-booking",
        entityType: "shipment",
        entityId: row.id,
        userId: row.created_by ?? undefined,
      });
      recovered += 1;
      logInfo("booking.orphan_requeued", { organizationId: row.organization_id, shipmentId: row.id });
    } catch (enqueueError) {
      skipped += 1;
      logError("booking.orphan_requeue_failed", {
        shipmentId: row.id,
        message: enqueueError instanceof Error ? enqueueError.message : "enqueue failed",
      });
    }
  }
  return { enabled: true, recovered, skipped };
}

/** Same window as Force book, so an automatic resubmit cannot stack. */
const SAME_BARCODE_RESUBMIT_COOLDOWN_MS = 10 * 60 * 1000;

type RecoveryRow = {
  id: string;
  organization_id: string;
  status?: string | null;
  barcode?: string | null;
  tracking_number?: string | null;
  provider_ref?: string | null;
  booked_at?: string | null;
  last_error?: string | null;
  last_error_code?: string | null;
  metadata?: unknown;
  created_by?: string | null;
};

export function firstBarcodeRetryIsPointless(row: { last_error_code?: string | null }) {
  const code = (row.last_error_code ?? "").trim().toUpperCase();
  return (FIRST_BARCODE_NO_RETRY_CODES as readonly string[]).includes(code);
}

/** False while the wait after the shipment's last booking job is still running. */
async function firstBarcodeRequeueIsDue(supabase: SupabaseClient, row: RecoveryRow, now: number) {
  const { data, error } = await supabase
    .from("background_jobs")
    .select("created_at, updated_at")
    .eq("organization_id", row.organization_id)
    .eq("job_type", "shipment-booking")
    .eq("entity_type", "shipment")
    .eq("entity_id", row.id)
    .gte("created_at", new Date(now - REQUEUE_HISTORY_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(FIRST_BARCODE_REQUEUE_WAITS_MS.length);
  if (error) throw new Error(error.message);
  const jobs = (data ?? []) as Array<{ created_at: string; updated_at?: string | null }>;
  if (!jobs.length) return true;
  // updated_at is when the job ended. One job can spend an hour on its own retries.
  const lastEnded = Date.parse(jobs[0].updated_at || jobs[0].created_at);
  return now - lastEnded >= FIRST_BARCODE_REQUEUE_WAITS_MS[jobs.length - 1];
}

async function dueFirstBarcodeRows(supabase: SupabaseClient, rows: RecoveryRow[]) {
  const now = Date.now();
  const due: RecoveryRow[] = [];
  for (let start = 0; start < rows.length && due.length < FIRST_BARCODE_RECOVERY_BATCH; start += REQUEUE_LOOKUP_CONCURRENCY) {
    const group = rows.slice(start, start + REQUEUE_LOOKUP_CONCURRENCY);
    const checks = await Promise.all(
      group.map((row) =>
        firstBarcodeRequeueIsDue(supabase, row, now).catch((lookupError) => {
          logError("booking.first_barcode_lookup_failed", {
            shipmentId: row.id,
            message: lookupError instanceof Error ? lookupError.message : "lookup failed",
          });
          return false;
        })
      )
    );
    due.push(...group.filter((_, index) => checks[index]));
  }
  return due.slice(0, FIRST_BARCODE_RECOVERY_BATCH);
}

/**
 * Every workspace: Failed / Recovery Required rows with no article number.
 * The booking run allocates a barcode and submits. Not a second POST of an unknown article.
 */
async function enqueueFirstBarcodeRecovery(supabase: SupabaseClient) {
  const { data, error } = await supabase
    .from("shipments")
    .select("id, organization_id, status, barcode, tracking_number, provider_ref, booked_at, last_error, last_error_code, metadata, created_by")
    .is("booked_at", null)
    .is("barcode", null)
    .is("tracking_number", null)
    .is("provider_ref", null)
    .in("status", ["FAILED", "RECOVERY_REQUIRED"])
    // Filtered in SQL so these rows never fill the oldest-first batch ahead of retryable ones.
    .or(`last_error_code.is.null,last_error_code.not.in.(${FIRST_BARCODE_NO_RETRY_CODES.join(",")})`)
    .order("updated_at", { ascending: true })
    .limit(FIRST_BARCODE_SCAN_LIMIT);
  if (error) throw new Error(error.message);

  const candidates = ((data ?? []) as RecoveryRow[]).filter(
    (row) => shipmentMayAllocateFirstBarcode(row) && !firstBarcodeRetryIsPointless(row)
  );
  let queued = 0;
  for (const row of await dueFirstBarcodeRows(supabase, candidates)) {
    try {
      await supabase
        .from("shipments")
        .update({ status: "QUEUED", last_error: null, last_error_code: null })
        .eq("id", row.id)
        .eq("organization_id", row.organization_id)
        .in("status", ["FAILED", "RECOVERY_REQUIRED"])
        .is("booked_at", null)
        .is("barcode", null)
        .is("tracking_number", null)
        .is("provider_ref", null);
      await enqueueShipmentBookingJob(supabase, {
        organizationId: row.organization_id,
        jobType: "shipment-booking",
        entityType: "shipment",
        entityId: row.id,
        userId: row.created_by ?? undefined,
      });
      queued += 1;
      logInfo("booking.first_barcode_requeued", {
        organizationId: row.organization_id,
        shipmentId: row.id,
      });
    } catch (enqueueError) {
      // No job will run, so do not leave the shipment showing Queued.
      const { error: restoreError } = await supabase
        .from("shipments")
        .update({
          status: row.status,
          last_error: row.last_error ?? null,
          last_error_code: row.last_error_code ?? null,
        })
        .eq("id", row.id)
        .eq("organization_id", row.organization_id)
        .eq("status", "QUEUED")
        .is("booked_at", null)
        .is("barcode", null)
        .is("tracking_number", null)
        .is("provider_ref", null);
      if (restoreError) {
        logError("booking.first_barcode_restore_failed", { shipmentId: row.id, message: restoreError.message });
      }
      logError("booking.first_barcode_requeue_failed", {
        shipmentId: row.id,
        message: enqueueError instanceof Error ? enqueueError.message : "enqueue failed",
      });
    }
  }
  return queued;
}

/**
 * Queue booking jobs for unconfirmed barcodes, and for every workspace's
 * Recovery Required / Failed rows that never stored an article number.
 */
const PARKED_FORCE_MESSAGE =
  "India Post booking did not finish. Force book checks tracking, then submits this barcode again.";

/**
 * A job dated far ahead never runs, and a QUEUED shipment under it shows Booking… forever.
 * An article number becomes Recovery Required so Force book is the next step. A row that was
 * never sent is made due again.
 */
export async function releaseParkedBookingShipments(supabase: SupabaseClient) {
  const parkedAfter = new Date(Date.now() + PARKED_RETRY_MS).toISOString();
  const { data, error } = await supabase
    .from("background_jobs")
    .select("id, entity_id, organization_id, last_error")
    .eq("job_type", "shipment-booking")
    .eq("entity_type", "shipment")
    .in("status", ["RETRYING", "QUEUED", "PENDING"])
    .gt("next_attempt_at", parkedAfter)
    .limit(100);
  if (error) throw new Error(error.message);
  const jobs = (data ?? []) as Array<{ id: string; entity_id: string | null; organization_id: string; last_error?: string | null }>;
  const shipmentIds = jobs.map((job) => job.entity_id).filter((id): id is string => Boolean(id));
  if (!shipmentIds.length) return { released: 0, forceReady: 0 };

  const { data: shipments, error: shipmentError } = await supabase
    .from("shipments")
    .select("id, organization_id, status, barcode, tracking_number, provider_ref, booked_at, metadata, last_error, last_error_code")
    .in("id", shipmentIds)
    .in("status", ["QUEUED", "BOOKING", "VALIDATING"])
    .is("booked_at", null);
  if (shipmentError) throw new Error(shipmentError.message);
  const byId = new Map(((shipments ?? []) as RecoveryRow[]).map((row) => [row.id, row]));

  let released = 0;
  let forceReady = 0;
  for (const job of jobs) {
    const row = job.entity_id ? byId.get(job.entity_id) : undefined;
    if (!row) continue;
    const sent = Boolean(
      shipmentBarcode(row.barcode) ||
        shipmentBarcode(row.tracking_number) ||
        row.provider_ref ||
        readCeptSubmitIntentAt(row.metadata)
    );
    if (sent) {
      const { error: shipError } = await supabase
        .from("shipments")
        .update({
          status: "RECOVERY_REQUIRED",
          last_error: row.last_error || job.last_error || PARKED_FORCE_MESSAGE,
          last_error_code: row.last_error_code || "CEPT_UNKNOWN",
        })
        .eq("id", row.id)
        .eq("organization_id", row.organization_id)
        .in("status", ["QUEUED", "BOOKING", "VALIDATING"])
        .is("booked_at", null);
      if (shipError) continue;
      await supabase
        .from("background_jobs")
        .update({ status: "FAILED", next_attempt_at: null })
        .eq("id", job.id)
        .in("status", ["RETRYING", "QUEUED", "PENDING"]);
      forceReady += 1;
      continue;
    }
    const { error: jobError } = await supabase
      .from("background_jobs")
      .update({ status: "QUEUED", next_attempt_at: null, locked_at: null })
      .eq("id", job.id)
      .in("status", ["RETRYING", "QUEUED", "PENDING"]);
    if (!jobError) released += 1;
  }
  if (released || forceReady) {
    logInfo("booking.parked_released", { released, forceReady });
  }
  return { released, forceReady };
}

export async function enqueueSameBarcodeRecovery(supabase: SupabaseClient) {
  const firstBarcodeQueued = await enqueueFirstBarcodeRecovery(supabase);
  const { data, error } = await supabase
    .from("shipments")
    .select("id, organization_id, status, barcode, tracking_number, provider_ref, booked_at, last_error, last_error_code, metadata, created_by")
    .is("booked_at", null)
    .in("status", ["FAILED", "RECOVERY_REQUIRED", "BOOKING"])
    .order("updated_at", { ascending: true })
    .limit(BOOKING_RECOVERY_BATCH);
  if (error) throw new Error(error.message);

  let queued = firstBarcodeQueued;
  for (const row of (data ?? []) as RecoveryRow[]) {
    if (shipmentMayAllocateFirstBarcode(row)) continue;
    if (!shipmentNeedsSameBarcodeRecovery(row)) continue;
    const consumed = Date.parse(readCeptForceResubmitConsumedAt(row.metadata) ?? "");
    if (Number.isFinite(consumed) && Date.now() - consumed < SAME_BARCODE_RESUBMIT_COOLDOWN_MS) continue;
    try {
      await enqueueShipmentBookingJob(supabase, {
        organizationId: row.organization_id,
        jobType: "shipment-booking",
        entityType: "shipment",
        entityId: row.id,
        userId: row.created_by ?? undefined,
      });
      queued += 1;
    } catch (enqueueError) {
      logError("booking.same_barcode_requeue_failed", {
        shipmentId: row.id,
        message: enqueueError instanceof Error ? enqueueError.message : "enqueue failed",
      });
    }
  }
  return { queued };
}

async function shipmentCount(
  supabase: SupabaseClient,
  status: string,
  staleBefore?: string
) {
  let query = supabase
    .from("shipments")
    .select("id", { count: "exact", head: true })
    .eq("status", status)
    .is("booked_at", null);
  if (staleBefore) query = query.lt("updated_at", staleBefore);
  const { count, error } = await query;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

export async function loadBookingQueueHealth(supabase: SupabaseClient) {
  const staleBefore = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const [queued, processing, recoveryRequired, failed, staleQueued, overdue] = await Promise.all([
    shipmentCount(supabase, "QUEUED"),
    shipmentCount(supabase, "BOOKING"),
    shipmentCount(supabase, "RECOVERY_REQUIRED"),
    shipmentCount(supabase, "FAILED"),
    shipmentCount(supabase, "QUEUED", staleBefore),
    supabase.rpc("count_overdue_background_jobs"),
  ]);

  const { count: retrying, error: retryError } = await supabase
    .from("background_jobs")
    .select("id", { count: "exact", head: true })
    .eq("job_type", "shipment-booking")
    .eq("status", "RETRYING");
  if (retryError) throw new Error(retryError.message);

  return {
    queued,
    processing,
    staleQueued,
    retryScheduled: retrying ?? 0,
    recoveryRequired,
    failed,
    overdueJobs: Number(overdue.data ?? 0),
    autoRecoveryEnabled: bookingAutoRecoveryEnabled(),
    forceRetryEnabled: bookingForceRetryEnabled(),
    jobRunner: (process.env.JOB_RUNNER || "database").trim().toLowerCase() || "database",
  };
}
