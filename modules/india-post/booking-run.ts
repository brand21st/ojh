import type { SupabaseClient } from "@supabase/supabase-js";
import { allocateNextBarcode } from "@/modules/india-post/allocate-barcode";
import { barcodeForSelectedService } from "@/modules/india-post/barcode";
import { mapShipmentToArticle } from "@/modules/india-post/article-mapper";
import { assertValidatedArticle, validateIndiaPostArticle } from "@/modules/india-post/article-validator";
import { applyWorkspaceParcelDefaults, parcelDefaultsFromConnection } from "@/modules/india-post/parcel-defaults";
import { indiaPostBookingTransport } from "@/modules/india-post/booking-batch";
import { serializeIndiaPostBookingArticle } from "@/modules/india-post/booking-payload";
import {
  classifyMultiArticleOutcome,
  splitIndiaPostBookingResult,
  type IndiaPostBookingResponse,
} from "@/modules/india-post/booking-apply";
import { indiaPostBookingServiceCode, indiaPostMobile } from "@/modules/india-post/endpoints";
import type { StoredShippingFields } from "@/modules/shopify/shipping-contact";
import { isAiAddressCheckEnabled } from "@/modules/automation/service";
import {
  gateAddressForBooking,
  isIndiaPostAddressError,
  recordProviderAddressRejection,
} from "@/modules/orders/prebooking-validation";
import {
  BOOKING_CLAIMABLE_STATUSES,
  barcodeLogRef,
  isAuthoritativeIndiaPostBooking,
  isIndiaPostDuplicateArticleMessage,
  shipmentBarcode,
  trackingAllowsSameBarcodeResubmit,
  trackingHasArticle,
} from "@/modules/india-post/booking-idempotency";
import { cachedOfficeLookup, resolveIndiaPostOrigin } from "@/modules/india-post/origin";
import { indiaPostFromRow } from "@/modules/india-post/provider";
import { persistIndiaPostTokens } from "@/modules/india-post/session";
import { organizationLabelSender } from "@/modules/organizations/label-sender";
import { DEFAULT_INDIA_POST_SERVICE } from "@/types/domain";
import { shopifyPendingBookingBlocked } from "@/lib/dashboard/records";
import { markShopifyAllocationsBooked } from "@/modules/shopify/allocations";
import { confirmHistoryForBookedShipment } from "@/modules/autopack/history";
import {
  loadBlockingShipments,
  ORDER_ALREADY_BOOKED,
  siblingBookedMessage,
  type SiblingShipment,
} from "@/modules/india-post/sibling-booking";
import { databaseFunctionMissing } from "@/modules/shipments/create-once";
import { revalidateShopifyBooking } from "@/modules/shopify/booking-guard";
import { indiaPostBookingLockTtlSeconds, withIndiaPostBookingLock } from "@/modules/india-post/booking-lock";
import { indiaPostBookingTimeoutMs } from "@/modules/india-post/http";
import { classifyProviderError, GETTER_TIMEOUT_MESSAGE, isDatabaseInfraError, isReadOnlyCodeGetterError } from "@/lib/jobs/retry";
import { markCeptNotCalled, stampCaughtError, tagPrePostBookingError } from "@/modules/india-post/booking-failure-state";
import { existingBarcodeMayBeSubmitted, shipmentNeedsSameBarcodeRecovery } from "@/modules/india-post/booking-retry-eligibility";
import { trustedFirstBarcodeProof } from "@/modules/india-post/booking-provenance";
import {
  metadataConsumingCeptForceResubmit,
  metadataWithCeptForceResubmit,
  metadataWithCeptSubmitIntent,
  readCeptForceResubmitAt,
  readCeptForceResubmitConsumedAt,
  readCeptSubmitIntentAt,
} from "@/modules/india-post/booking-intent";
import { FORCE_BOOK_COOLDOWN_MS } from "@/modules/india-post/booking-force-retry";
import { logInfo, logError } from "@/lib/logger";

type Admin = SupabaseClient;

/** This job lost the claim to another job; it posted nothing and must not write any status. */
export const BOOKING_CLAIM_LOST = "BOOKING_CLAIM_LOST";

export function isBookingClaimLost(error: unknown) {
  return (error as { code?: string } | null)?.code === BOOKING_CLAIM_LOST;
}

function isRetryableCeptUncertainty(error: unknown) {
  const anyError = error as { name?: string; code?: string; message?: string };
  return (
    anyError?.name === "AbortError" ||
    anyError?.name === "TimeoutError" ||
    anyError?.code === "ABORT_ERR" ||
    anyError?.code === "ETIMEDOUT" ||
    /timeout|network|econn|fetch failed/i.test(String(anyError?.message ?? ""))
  );
}

export async function markShipmentBookingFailed(
  supabase: Admin,
  shipmentId: string,
  message: string,
  code = "VALIDATION_ERROR",
  organizationId?: string,
  /** The job decides whether this failure is final, and sends the webhook then. */
  options: { retryable?: boolean } = {}
) {
  let query = supabase
    .from("shipments")
    .update({ status: "FAILED", last_error: message, last_error_code: code })
    .eq("id", shipmentId)
    .is("booked_at", null)
    .in("status", [...BOOKING_CLAIMABLE_STATUSES, "BOOKING"]);
  if (organizationId) query = query.eq("organization_id", organizationId);
  const { data } = await query.select("id, organization_id, order_id, last_error_code").maybeSingle();
  if (data?.organization_id && !options.retryable) {
    try {
      const { publishBookingFailed } = await import("@/modules/webhooks/publish");
      await publishBookingFailed(supabase, {
        organizationId: data.organization_id,
        shipmentId: data.id,
        orderId: data.order_id,
        errorCode: data.last_error_code ?? code,
      });
    } catch {
      // Webhook fan-out must not break booking failure persistence.
    }
  }
}

export async function persistBookedShipment(
  supabase: Admin,
  input: {
    organizationId: string;
    shipmentId: string;
    orderId?: string | null;
    barcode: string;
    articleId: string;
    tariff?: number | null;
    batchId?: string | null;
    correlationId?: string | null;
    bookedAt?: string | null;
    persistDefaults?: { dims: boolean; weight: boolean };
    payload?: Record<string, string | number>;
  }
) {
  const bookedAt = input.bookedAt || new Date().toISOString();
  const { data, error } = await supabase
    .from("shipments")
    .update({
      status: "BOOKED",
      tracking_number: input.articleId,
      barcode: input.articleId || input.barcode,
      tariff_amount: input.tariff ?? null,
      provider_ref: input.batchId ?? null,
      correlation_id: input.correlationId ?? null,
      booked_at: bookedAt,
      last_error: null,
      last_error_code: null,
      ...(input.persistDefaults?.dims && input.payload
        ? {
            length_cm: input.payload.length,
            width_cm: input.payload.breadth_diameter,
            height_cm: input.payload.height,
          }
        : {}),
      ...(input.persistDefaults?.weight && input.payload
        ? { weight_grams: input.payload.physical_weight }
        : {}),
      // Groups the shipment onto the right per-office pickup manifest.
      ...(input.payload?.pickup_dropoff_office_id
        ? { booking_office_id: String(input.payload.pickup_dropoff_office_id) }
        : {}),
    })
    .eq("id", input.shipmentId)
    .eq("organization_id", input.organizationId)
    .in("status", ["BOOKING", "RECOVERY_REQUIRED", "FAILED", "QUEUED", "VALIDATING", "DRAFT", "BOOKED"])
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!data) {
    logInfo("booking.persistence_conflict", {
      organizationId: input.organizationId,
      shipmentId: input.shipmentId,
      barcodeRef: barcodeLogRef(input.barcode),
    });
    return false;
  }
  await markShopifyAllocationsBooked(supabase, {
    organizationId: input.organizationId,
    shipmentId: input.shipmentId,
    articleId: input.articleId,
  }).catch(() => undefined);
  // AutoPack: a typed box that India Post accepted becomes "confirmed" (booked with, not measured).
  await confirmHistoryForBookedShipment(supabase, {
    organizationId: input.organizationId,
    shipmentId: input.shipmentId,
    box: input.payload
      ? {
          lengthCm: Number(input.payload.length),
          widthCm: Number(input.payload.breadth_diameter),
          heightCm: Number(input.payload.height),
        }
      : null,
  }).catch(() => undefined);
  if (input.orderId) {
    await supabase.from("orders").update({ status: "BOOKED" }).eq("id", input.orderId);
    try {
      // Stock commits only after a successful BOOKED persist. CANCEL / RTO / RETURN
      // must not auto-restock until a dedicated reversal is added (ORDER_RELEASE / RTO_RETURN).
      const { data: committed } = await supabase.rpc("commit_order_inventory", { p_order_id: input.orderId });
      if (Number((committed as { committed?: number } | null)?.committed ?? 0) > 0) {
        // Storefront / manual orders took stock in PostBus: tell any live-synced store.
        const { data: lines } = await supabase
          .from("order_line_items")
          .select("product_id")
          .eq("order_id", input.orderId)
          .not("product_id", "is", null);
        const { queueStockPush } = await import("@/modules/products/store-sync");
        queueStockPush(
          input.organizationId,
          (lines ?? []).map((line) => String(line.product_id))
        );
      }
    } catch (error) {
      logInfo("booking.inventory_commit_skipped", {
        organizationId: input.organizationId,
        orderId: input.orderId,
        message: error instanceof Error ? error.message : "commit_order_inventory failed",
      });
    }
  }
  logInfo("booking.persistence_success", {
    organizationId: input.organizationId,
    shipmentId: input.shipmentId,
    barcodeRef: barcodeLogRef(input.barcode),
  });
  try {
    const { publishShipmentBooked } = await import("@/modules/webhooks/publish");
    await publishShipmentBooked(supabase, {
      organizationId: input.organizationId,
      shipmentId: input.shipmentId,
      orderId: input.orderId,
      awb: input.articleId || input.barcode,
    });
  } catch {
    // Webhook fan-out must not break a successful BOOKED persist.
  }
  return true;
}

/** The response does not prove the article either way; track it before posting the same barcode again. */
async function markShipmentRecoveryRequired(supabase: Admin, organizationId: string, shipmentId: string, reason: string) {
  await supabase
    .from("shipments")
    .update({ status: "RECOVERY_REQUIRED", last_error: reason, last_error_code: "CEPT_UNKNOWN" })
    .eq("id", shipmentId)
    .eq("organization_id", organizationId)
    .is("booked_at", null);
}

/**
 * India Post accepted the article. If PostBus cannot record it (the row moved to a status the
 * save does not cover, e.g. CANCELLED), the booking must not count as saved and must not be
 * lost: it is flagged on the row for support and reported as needing recovery.
 */
async function persistOrFlagBooked(supabase: Admin, input: Parameters<typeof persistBookedShipment>[1]) {
  if (await persistBookedShipment(supabase, input)) return true;
  const row = await reloadShipmentForSubmit(supabase, input.shipmentId, input.organizationId);
  if (row?.booked_at) return true;
  logError("booking.booked_not_saved", {
    organizationId: input.organizationId,
    shipmentId: input.shipmentId,
    barcodeRef: barcodeLogRef(input.barcode),
  });
  await supabase
    .from("shipments")
    .update({
      last_error: `India Post accepted article ${input.articleId || input.barcode}, but PostBus could not save the booking. Contact support before booking it again.`,
      last_error_code: "BOOKED_NOT_SAVED",
    })
    .eq("id", input.shipmentId)
    .eq("organization_id", input.organizationId)
    .is("booked_at", null);
  return false;
}

async function reloadShipmentForSubmit(supabase: Admin, shipmentId: string, organizationId: string) {
  try {
    const byId = supabase
      .from("shipments")
      .select("id, organization_id, barcode, booked_at, metadata, status, last_error_code, tracking_number, provider_ref, created_at")
      .eq("id", shipmentId);
    if (typeof byId.maybeSingle !== "function") return null;
    const { data, error } = await byId.maybeSingle();
    if (error || !data) return null;
    if (data.organization_id && String(data.organization_id) !== organizationId) return data;
    return data;
  } catch {
    return null;
  }
}

type ClaimedShipment = { id: string; barcode: string | null; status: string; booked_at: string | null };

/** `sibling` is set when another shipment of the order is, or may be, at India Post. */
async function claimShipmentForBooking(
  supabase: Admin,
  input: { organizationId: string; shipmentId: string; barcode?: string | null }
): Promise<{ claimed: ClaimedShipment | null; sibling?: SiblingShipment }> {
  const barcode = shipmentBarcode(input.barcode) || null;
  // Checks the order's other shipments and claims this one under a per-order lock.
  const locked = await supabase.rpc("claim_order_shipment_booking", {
    p_organization_id: input.organizationId,
    p_shipment_id: input.shipmentId,
    p_barcode: barcode,
  });
  if (locked.error && !databaseFunctionMissing(locked.error)) throw locked.error;
  const result = locked.data as { claimed?: boolean; shipment?: ClaimedShipment; sibling?: SiblingShipment } | null;
  if (!locked.error && result) {
    return { claimed: (result.claimed && result.shipment) || null, sibling: result.sibling };
  }

  // The migration is not applied yet: claim this row alone.
  const patch: Record<string, unknown> = { status: "BOOKING" };
  if (barcode) patch.barcode = barcode;
  const { data, error } = await supabase
    .from("shipments")
    .update(patch)
    .eq("id", input.shipmentId)
    .eq("organization_id", input.organizationId)
    .in("status", [...BOOKING_CLAIMABLE_STATUSES])
    .is("booked_at", null)
    .select("id, barcode, status, booked_at")
    .maybeSingle();
  if (error) throw error;
  return { claimed: data as ClaimedShipment | null };
}

export function assertShipmentsClassified(input: {
  requestedIds: string[];
  bookedIds: string[];
  failedIds: string[];
  /** Posted articles already moved to RECOVERY_REQUIRED; classified, but not as booked or failed. */
  recoveryIds?: string[];
  /** Shipments another job claimed first. That job reports them; this one must not touch them. */
  skippedIds?: string[];
  preparedIds: string[];
}) {
  const done = new Set([
    ...input.bookedIds,
    ...input.failedIds,
    ...(input.recoveryIds ?? []),
    ...(input.skippedIds ?? []),
  ]);
  const unresolved = input.requestedIds.filter((id) => !done.has(id));
  if (!unresolved.length) return;
  const prepared = new Set(input.preparedIds);
  const posted = unresolved.filter((id) => prepared.has(id));
  if (posted.length) {
    throw Object.assign(new Error("India Post booking result is unknown. The article was not submitted again."), {
      code: "CEPT_UNKNOWN",
      shipmentIds: posted,
    });
  }
  throw Object.assign(new Error("Shipment was not classified for booking."), {
    code: "PRE_POST_TRANSIENT",
    bookingPhase: "PRE_POST",
    shipmentIds: unresolved,
  });
}

type BookingRunInput = {
  organizationId: string;
  shipmentIds: string[];
  jobId?: string;
};

/**
 * Books the shipments with India Post. Any error thrown before the booking POST was sent is
 * marked ceptNotCalled, so callers (the bulk worker) can tell "never sent" from "outcome unknown".
 */
export async function runIndiaPostBooking(supabase: Admin, input: BookingRunInput) {
  const track = { submissionOpened: false };
  try {
    return await runIndiaPostBookingAttempt(supabase, input, track);
  } catch (error) {
    if (isReadOnlyCodeGetterError(error)) {
      const submitted = track.submissionOpened;
      throw stampCaughtError(
        error,
        {
          code: submitted ? "CEPT_UNKNOWN" : "PRE_POST_TRANSIENT",
          bookingPhase: submitted ? "POST_SUBMIT" : "PRE_POST",
          submitted,
        },
        GETTER_TIMEOUT_MESSAGE
      );
    }
    if (!track.submissionOpened) markCeptNotCalled(error);
    throw error;
  }
}

async function runIndiaPostBookingAttempt(
  supabase: Admin,
  input: BookingRunInput,
  track: { submissionOpened: boolean }
) {
  const { data: connection } = await supabase
    .from("india_post_connections")
    .select("*")
    .eq("organization_id", input.organizationId)
    .maybeSingle();
  if (!connection || connection.status === "NOT_CONNECTED") {
    throw Object.assign(new Error("India Post is not connected."), { code: "PERMANENT_AUTH_ERROR" });
  }

  const { data: shipments } = await supabase
    .from("shipments")
    .select("*, orders(*), customers(*), addresses:shipping_address_id(*)")
    .eq("organization_id", input.organizationId)
    .in("id", input.shipmentIds);
  if (!shipments?.length) {
    throw Object.assign(new Error("Shipment not found."), { code: "VALIDATION_ERROR" });
  }

  const alreadyBooked = shipments.filter((row) => isAuthoritativeIndiaPostBooking(row));
  const forceResubmit = (row: (typeof shipments)[number]) => Boolean(readCeptForceResubmitAt(row.metadata));
  const awaitsProof = (row: (typeof shipments)[number]) => shipmentNeedsSameBarcodeRecovery(row);
  const unknown = shipments.filter(awaitsProof);
  const pending = shipments.filter((row) => !isAuthoritativeIndiaPostBooking(row) && (!awaitsProof(row) || forceResubmit(row)));
  const bookedIds: string[] = alreadyBooked.map((row) => row.id);
  const failedIds: string[] = [];

  for (const row of alreadyBooked) {
    logInfo("booking.already_booked", {
      organizationId: input.organizationId,
      shipmentId: row.id,
      jobId: input.jobId,
      barcodeRef: barcodeLogRef(row.barcode || row.tracking_number),
      status: row.status,
    });
    if (String(row.status).toUpperCase() === "FAILED" && row.booked_at) {
      await persistBookedShipment(supabase, {
        organizationId: input.organizationId,
        shipmentId: row.id,
        orderId: row.order_id,
        barcode: shipmentBarcode(row.barcode || row.tracking_number),
        articleId: shipmentBarcode(row.tracking_number || row.barcode),
        bookedAt: row.booked_at,
      });
    }
  }

  if (!pending.length && !unknown.length) {
    return { booked: bookedIds.length, failed: 0, bookedIds, failedIds, prepared: [], result: null };
  }

  const { data: pickup } = await supabase
    .from("pickup_locations")
    .select("*")
    .eq("organization_id", input.organizationId)
    .order("is_default", { ascending: false })
    .limit(1)
    .maybeSingle();
  const { data: org } = await supabase
    .from("organizations")
    .select("name, phone, line1, line2, city, state, pincode")
    .eq("id", input.organizationId)
    .maybeSingle();
  const { data: shop } = await supabase
    .from("shopify_stores")
    .select("shop_name")
    .eq("organization_id", input.organizationId)
    .maybeSingle();
  const senderIdentity = organizationLabelSender(org, pickup, shop?.shop_name);

  const { data: contracts } = await supabase
    .from("india_post_contracts")
    .select("service_code, contract_id")
    .eq("organization_id", input.organizationId)
    .eq("is_active", true);
  const contractByService = new Map(
    (contracts ?? []).map((row) => [String(row.service_code), String(row.contract_id)])
  );

  const provider = indiaPostFromRow(connection);
  const offices = cachedOfficeLookup(provider);

  for (const row of unknown) {
    const barcode = shipmentBarcode(row.barcode);
    logInfo("booking.cept_unknown", {
      organizationId: input.organizationId,
      shipmentId: row.id,
      jobId: input.jobId,
      barcodeRef: barcodeLogRef(barcode),
      lastErrorCode: row.last_error_code ?? null,
    });
    let recovered = false;
    let tracked: unknown = null;
    let trackingOk = false;
    if (typeof provider.trackShipment === "function" && barcode) {
      try {
        tracked = await provider.trackShipment([barcode]);
        trackingOk = true;
        if (trackingHasArticle(tracked, barcode)) {
          recovered = await persistBookedShipment(supabase, {
            organizationId: input.organizationId,
            shipmentId: row.id,
            orderId: row.order_id,
            barcode,
            articleId: barcode,
            bookedAt: row.booked_at,
          });
        }
      } catch {
        recovered = false;
        trackingOk = false;
      }
    }
    if (recovered) {
      bookedIds.push(row.id);
      continue;
    }
    const trackingResult = !trackingOk ? "UNAVAILABLE" : trackingAllowsSameBarcodeResubmit(tracked) ? "MISS" : "INCONCLUSIVE";
    logInfo("booking.recovery_required", {
      INDIA_POST_ENV: connection.environment === "PRODUCTION" ? "PRODUCTION" : "UAT",
      organizationId: input.organizationId,
      shipmentId: row.id,
      jobId: input.jobId,
      connectionId: String(connection.id ?? ""),
      reason: trackingResult,
      tracking_result: trackingResult,
    });
    if (!trackingOk || !barcode) {
      throw stampCaughtError(
        new Error("India Post tracking is unavailable. Booking will check this barcode again."),
        { code: "TRACKING_UNAVAILABLE", bookingPhase: "PRE_POST" }
      );
    }
    if (!trackingAllowsSameBarcodeResubmit(tracked)) {
      await supabase
        .from("shipments")
        .update({
          status: "RECOVERY_REQUIRED",
          last_error: "Booking outcome could not be confirmed. Tracking did not show this barcode.",
          last_error_code: "CEPT_UNKNOWN",
        })
        .eq("id", row.id)
        .eq("organization_id", input.organizationId)
        .is("booked_at", null);
      throw stampCaughtError(
        new Error("Booking outcome could not be confirmed. The article was not submitted again."),
        { code: "CEPT_UNKNOWN", bookingPhase: "POST_SUBMIT", shipmentIds: [row.id] }
      );
    }
    const consumedAt = Date.parse(readCeptForceResubmitConsumedAt(row.metadata) ?? "");
    if (Number.isFinite(consumedAt) && Date.now() - consumedAt < FORCE_BOOK_COOLDOWN_MS) {
      const minutes = Math.max(1, Math.ceil((FORCE_BOOK_COOLDOWN_MS - (Date.now() - consumedAt)) / 60_000));
      throw stampCaughtError(
        new Error(`This barcode was just submitted. Tracking will be checked again in ${minutes} min.`),
        { code: "TRACKING_UNAVAILABLE", bookingPhase: "PRE_POST", shipmentIds: [row.id] }
      );
    }
    const at = new Date().toISOString();
    const metadata = metadataWithCeptForceResubmit(row.metadata, at);
    await supabase
      .from("shipments")
      .update({
        status: "QUEUED",
        metadata,
        last_error: null,
        last_error_code: null,
      })
      .eq("id", row.id)
      .eq("organization_id", input.organizationId)
      .is("booked_at", null);
    row.metadata = metadata;
    row.status = "QUEUED";
    pending.push(row);
    logInfo("booking.auto_force_resubmit", {
      organizationId: input.organizationId,
      shipmentId: row.id,
      jobId: input.jobId,
      barcodeRef: barcodeLogRef(barcode),
    });
  }

  if (!pending.length) {
    return { booked: bookedIds.length, failed: failedIds.length, bookedIds, failedIds, prepared: [], result: null };
  }

  let session: Awaited<ReturnType<typeof provider.ensureSession>>;
  try {
    session = await provider.ensureSession();
  } catch (error) {
    throw tagPrePostBookingError(error);
  }
  if (!session.reused && session.tokens) {
    await persistIndiaPostTokens(supabase, connection, session.tokens);
  }

  const aiAddressCheck = await isAiAddressCheckEnabled(supabase, input.organizationId);

  const prepared: Array<{
    shipment: (typeof pending)[number];
    barcode: string;
    payload: Record<string, string | number>;
    persistDefaults: { dims: boolean; weight: boolean };
    allocatedThisRun: boolean;
    provenFirstBarcode: boolean;
  }> = [];
  const reviewIds: string[] = [];
  const claimLostIds: string[] = [];
  const blockingByOrder = await loadBlockingShipments(supabase, {
    organizationId: input.organizationId,
    orderIds: pending.map((row) => String(row.order_id ?? "")),
  }).catch((error) => {
    throw tagPrePostBookingError(stampCaughtError(error, { code: "PRE_POST_TRANSIENT" }));
  });
  const failAsAlreadyBooked = async (shipmentId: string, sibling: SiblingShipment) => {
    await markShipmentBookingFailed(
      supabase,
      shipmentId,
      siblingBookedMessage(sibling),
      ORDER_ALREADY_BOOKED,
      input.organizationId
    );
    failedIds.push(shipmentId);
    logInfo("booking.order_already_booked", {
      organizationId: input.organizationId,
      shipmentId,
      siblingId: sibling.id,
      jobId: input.jobId,
    });
  };

  for (const shipment of pending) {
    const orderId = String(shipment.order_id ?? "");
    const sibling =
      blockingByOrder.get(orderId)?.find((row) => row.id !== shipment.id) ??
      prepared.find((item) => String(item.shipment.order_id ?? "") === orderId)?.shipment;
    if (sibling) {
      await failAsAlreadyBooked(shipment.id, sibling);
      continue;
    }
    const requestedService = (shipment.service_code as string) || DEFAULT_INDIA_POST_SERVICE;
    const loadedBarcode = shipmentBarcode(shipment.barcode);
    const provenFirstBarcode = Boolean(loadedBarcode) && trustedFirstBarcodeProof(shipment);
    if (loadedBarcode && !existingBarcodeMayBeSubmitted(shipment) && !provenFirstBarcode) {
      await supabase
        .from("shipments")
        .update({
          status: "RECOVERY_REQUIRED",
          last_error: "Booking outcome could not be confirmed. Use Force book to check tracking and submit this barcode again.",
          last_error_code: "BOOKING_REVIEW_REQUIRED",
        })
        .eq("id", shipment.id)
        .eq("organization_id", input.organizationId)
        .is("booked_at", null);
      reviewIds.push(shipment.id);
      logInfo("booking.historical_blocked", {
        organizationId: input.organizationId,
        shipmentId: shipment.id,
        jobId: input.jobId,
        barcodeRef: barcodeLogRef(loadedBarcode),
      });
      continue;
    }
    let barcode = barcodeForSelectedService(loadedBarcode, requestedService);
    let allocatedThisRun = false;
    const serviceCode = indiaPostBookingServiceCode(requestedService, barcode);
    const contractId = contractByService.get(serviceCode) || connection.contract_id;
    if (!contractId) {
      const message = `No India Post contract is set for ${serviceCode}. Add it on the India Post integration page.`;
      await markShipmentBookingFailed(supabase, shipment.id, message, "INVALID_CONTRACT", input.organizationId);
      throw Object.assign(new Error(message), { code: "INVALID_CONTRACT" });
    }
    const skipShopifyRevalidation = Boolean(readCeptForceResubmitAt(shipment.metadata));
    if (!skipShopifyRevalidation) {
      const shopifyGuard = await revalidateShopifyBooking(supabase, {
        organizationId: input.organizationId,
        shipment: {
          id: shipment.id,
          order_id: shipment.order_id,
          barcode: shipment.barcode,
          tracking_number: shipment.tracking_number,
          booked_at: shipment.booked_at,
          status: shipment.status,
          orders: shipment.orders as {
            id?: string | null;
            source?: string | null;
            source_order_id?: string | null;
          } | null,
        },
      });
      if (!shopifyGuard.ok) {
        const message = shopifyGuard.reason || "Shopify fulfillment is not currently permitted.";
        const code = shopifyGuard.retryable ? "PRE_POST_TRANSIENT" : "SHOPIFY_FULFILLMENT_BLOCKED";
        // Other shipments in a bulk job still go out, and the job then ends without retrying this one.
        const jobRetries = Boolean(shopifyGuard.retryable) && input.shipmentIds.length === 1;
        await markShipmentBookingFailed(supabase, shipment.id, message, code, input.organizationId, { retryable: jobRetries });
        failedIds.push(shipment.id);
        if (jobRetries) throw tagPrePostBookingError(Object.assign(new Error(message), { code }));
        continue;
      }

      const linkedOrder = shipment.orders as {
        source?: string | null;
        payment_status?: string | null;
        paymentStatus?: string | null;
      } | null;
      if (shopifyPendingBookingBlocked(linkedOrder ?? {})) {
        const message = "Shopify payment is pending. Confirm Prepaid or COD before India Post booking.";
        await markShipmentBookingFailed(supabase, shipment.id, message, "VALIDATION_ERROR", input.organizationId);
        failedIds.push(shipment.id);
        continue;
      }
    }

    const rawAddress = shipment.addresses as StoredShippingFields | null;
    const bookingOrder = shipment.orders as { source?: string | null } | null;
    let addressGate: Awaited<ReturnType<typeof gateAddressForBooking>>;
    try {
      addressGate = await gateAddressForBooking(supabase, {
        organizationId: input.organizationId,
        address: rawAddress,
        searchPostOffices: (pin) => provider.searchPostOffices(pin),
        allowAi: aiAddressCheck,
        orderSource: bookingOrder?.source ?? null,
      });
    } catch (error) {
      if (!isDatabaseInfraError(error)) throw error;
      // Nothing was sent to India Post yet, so the job retries on its own.
      const detail = error instanceof Error ? error.message : String(error);
      const message = `Address check could not run (${detail}). Booking will retry automatically.`;
      await markShipmentBookingFailed(supabase, shipment.id, message, "PRE_POST_TRANSIENT", input.organizationId, { retryable: true });
      failedIds.push(shipment.id);
      throw Object.assign(new Error(message), { code: "PRE_POST_TRANSIENT", bookingPhase: "PRE_POST" });
    }
    const address = addressGate.address;
    if (!addressGate.ok) {
      const code = addressGate.retryable ? "PRE_POST_TRANSIENT" : "VALIDATION_ERROR";
      await markShipmentBookingFailed(supabase, shipment.id, addressGate.message, code, input.organizationId, {
        retryable: addressGate.retryable,
      });
      failedIds.push(shipment.id);
      if (addressGate.retryable) {
        throw tagPrePostBookingError(Object.assign(new Error(addressGate.message), { code }));
      }
      continue;
    }

    const destPincode = address?.pincode ?? "";
    let origin;
    try {
      origin = await resolveIndiaPostOrigin(
        offices,
        connection,
        {
          ...pickup,
          pincode: senderIdentity.pincode || pickup?.pincode,
          city: senderIdentity.city || pickup?.city,
          state: senderIdentity.state || pickup?.state,
        },
        destPincode
      );
    } catch (error) {
      const classified = classifyProviderError(error);
      const message = classified.message || "India Post origin could not be resolved.";
      const code = classified.retryable ? "PRE_POST_TRANSIENT" : classified.code || "VALIDATION_ERROR";
      await markShipmentBookingFailed(supabase, shipment.id, message, code, input.organizationId, {
        retryable: classified.retryable,
      });
      failedIds.push(shipment.id);
      if (classified.retryable || code === "PRE_POST_TRANSIENT") {
        throw tagPrePostBookingError(stampCaughtError(error, { code }, message));
      }
      continue;
    }

    const articleDraft = () =>
      applyWorkspaceParcelDefaults(
        mapShipmentToArticle({
          orderId: shipment.order_id,
          orderNumber: (shipment.orders as { order_number?: string } | null)?.order_number,
          shipmentId: shipment.id,
          serviceCode,
          customerId: String(connection.bulk_customer_id ?? ""),
          contractId: String(contractId),
          officeId: origin.officeId,
          originPin: origin.pincode,
          weightGrams: Number(shipment.weight_grams) || 0,
          lengthCm: Number(shipment.length_cm) || 0,
          widthCm: Number(shipment.width_cm) || 0,
          heightCm: Number(shipment.height_cm) || 0,
          senderName: senderIdentity.name,
          senderCompany: org?.name || pickup?.name || senderIdentity.name,
          senderLine1: senderIdentity.line1,
          senderLine2: senderIdentity.line2,
          senderCity: senderIdentity.city || origin.city,
          senderState: senderIdentity.state || origin.state,
          senderPin: origin.pincode,
          senderMobile: indiaPostMobile(senderIdentity.phone) || "",
          receiverName: address?.name ?? "",
          receiverCompany: address?.company_name || address?.name || "",
          receiverLine1: address?.line1 ?? "",
          receiverLine2: address?.line2 ?? "",
          receiverLine3: address?.line3 ?? "",
          receiverCity: address?.city ?? "",
          receiverState: address?.state ?? "",
          receiverPin: address?.pincode ?? "",
          receiverMobile: indiaPostMobile(address?.phone) || "",
          paymentMode: shipment.payment_mode,
          codAmount: Number(shipment.cod_amount) || 0,
          strictWeight: true,
          strictDimensions: true,
        }),
        parcelDefaultsFromConnection(connection)
      );
    let previewIssues = validateIndiaPostArticle(articleDraft());
    const addressLengthFailure = previewIssues.some(
      (issue) => /_add(?:ress)?_line_\d/i.test(issue.field) || /must be between 3 and \d+ characters/i.test(issue.error)
    );
    if (addressLengthFailure && address) {
      try {
        const { refreshAddressPrebooking } = await import("@/modules/orders/prebooking-validation");
        const repaired = await refreshAddressPrebooking(supabase, {
          organizationId: input.organizationId,
          address,
          searchPostOffices: (pin) => provider.searchPostOffices(pin),
          allowAi: aiAddressCheck,
          force: true,
          forceAi: aiAddressCheck,
        });
        address.line1 = repaired.line1;
        address.line2 = repaired.line2;
        address.line3 = repaired.line3;
        address.city = repaired.city;
        address.state = repaired.state;
        previewIssues = validateIndiaPostArticle(articleDraft());
      } catch (error) {
        if (isDatabaseInfraError(error)) {
          const detail = error instanceof Error ? error.message : String(error);
          const message = `Address check could not run (${detail}). Booking will retry automatically.`;
          await markShipmentBookingFailed(supabase, shipment.id, message, "PRE_POST_TRANSIENT", input.organizationId, { retryable: true });
          if (!failedIds.includes(shipment.id)) failedIds.push(shipment.id);
          throw tagPrePostBookingError(Object.assign(new Error(message), { code: "PRE_POST_TRANSIENT" }));
        }
        logInfo("booking.address_repair_skipped", {
          organizationId: input.organizationId,
          shipmentId: shipment.id,
          reason: error instanceof Error ? error.name : "unknown",
        });
      }
    }
    if (previewIssues.length) {
      const message = previewIssues.map((issue) => issue.error).filter(Boolean).join(" ") || "Validation failed.";
      await markShipmentBookingFailed(supabase, shipment.id, message, "VALIDATION_ERROR", input.organizationId);
      if (!failedIds.includes(shipment.id)) failedIds.push(shipment.id);
      if (pending.length === 1) {
        throw tagPrePostBookingError(Object.assign(new Error(message), { code: "VALIDATION_ERROR" }));
      }
      continue;
    }

    if (!barcode) {
      barcode = await allocateNextBarcode(supabase, {
        organizationId: input.organizationId,
        serviceCode,
        environment: connection.environment,
        paymentMode: shipment.payment_mode,
      });
      allocatedThisRun = true;
    }

    const { claimed, sibling: claimedSibling } = await claimShipmentForBooking(supabase, {
      organizationId: input.organizationId,
      shipmentId: shipment.id,
      barcode,
    });
    logInfo("booking.claimed", {
      organizationId: input.organizationId,
      shipmentId: shipment.id,
      jobId: input.jobId,
      barcodeRef: barcodeLogRef(barcode),
      claimed: Boolean(claimed),
    });
    if (claimedSibling) {
      await failAsAlreadyBooked(shipment.id, claimedSibling);
      continue;
    }
    if (!claimed) {
      logInfo("booking.guard", {
        organizationId: input.organizationId,
        shipmentId: shipment.id,
        jobId: input.jobId,
        barcodeRef: barcodeLogRef(barcode),
      });
      claimLostIds.push(shipment.id);
      continue;
    }
    barcode = shipmentBarcode(claimed.barcode) || barcode;

    try {
      const senderMobile = indiaPostMobile(senderIdentity.phone);
      const receiverMobile = indiaPostMobile(address?.phone);
      const missingDims = !(
        Number(shipment.length_cm) > 0 &&
        Number(shipment.width_cm) > 0 &&
        Number(shipment.height_cm) > 0
      );
      const missingWeight = !(Number(shipment.weight_grams) > 0);
      const draft = applyWorkspaceParcelDefaults(
        mapShipmentToArticle({
        orderId: shipment.order_id,
        orderNumber: (shipment.orders as { order_number?: string } | null)?.order_number,
        shipmentId: shipment.id,
        serviceCode,
        customerId: String(connection.bulk_customer_id ?? ""),
        contractId: String(contractId),
        barcode,
        officeId: origin.officeId,
        originPin: origin.pincode,
        weightGrams: Number(shipment.weight_grams) || 0,
        lengthCm: Number(shipment.length_cm) || 0,
        widthCm: Number(shipment.width_cm) || 0,
        heightCm: Number(shipment.height_cm) || 0,
        senderName: senderIdentity.name,
        senderCompany: org?.name || pickup?.name || senderIdentity.name,
        senderLine1: senderIdentity.line1,
        senderLine2: senderIdentity.line2,
        senderCity: senderIdentity.city || origin.city,
        senderState: senderIdentity.state || origin.state,
        senderPin: origin.pincode,
        senderMobile: senderMobile || "",
        receiverName: address?.name ?? "",
        receiverCompany: address?.company_name || address?.name || "",
        receiverLine1: address?.line1 ?? "",
        receiverLine2: address?.line2 ?? "",
        receiverLine3: address?.line3 ?? "",
        receiverCity: address?.city ?? "",
        receiverState: address?.state ?? "",
        receiverPin: destPincode,
        receiverMobile: receiverMobile || "",
        paymentMode: shipment.payment_mode,
        codAmount: Number(shipment.cod_amount) || 0,
        strictWeight: true,
        strictDimensions: true,
      }),
        parcelDefaultsFromConnection(connection)
      );
      const validated = assertValidatedArticle(draft);
      prepared.push({
        shipment,
        barcode,
        payload: serializeIndiaPostBookingArticle(validated),
        persistDefaults: { dims: missingDims, weight: missingWeight },
        allocatedThisRun,
        provenFirstBarcode,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Validation failed.";
      const code = String((error as { code?: string })?.code || "VALIDATION_ERROR");
      await markShipmentBookingFailed(supabase, shipment.id, message, code, input.organizationId);
      if (!failedIds.includes(shipment.id)) failedIds.push(shipment.id);
      if (pending.length === 1) throw tagPrePostBookingError(Object.assign(new Error(message), { code }));
    }
  }

  if (!prepared.length) {
    if (claimLostIds.length && !reviewIds.length && !failedIds.length && !bookedIds.length) {
      // Another job owns every shipment here. Reporting a failure would overwrite its BOOKING row.
      throw Object.assign(new Error("Another booking job claimed this shipment first. Nothing was submitted."), {
        code: BOOKING_CLAIM_LOST,
      });
    }
    if (reviewIds.length) {
      throw Object.assign(new Error("Booking needs review before it can be submitted. The article was not submitted again."), {
        code: "BOOKING_REVIEW_REQUIRED",
        shipmentIds: reviewIds,
      });
    }
    if (bookedIds.length || failedIds.length) {
      assertShipmentsClassified({
        requestedIds: input.shipmentIds,
        bookedIds,
        failedIds,
        skippedIds: claimLostIds,
        preparedIds: prepared.map((item) => item.shipment.id),
      });
      return { booked: bookedIds.length, failed: failedIds.length, bookedIds, failedIds, prepared, result: null };
    }
    throw Object.assign(new Error("No articles passed validation."), { code: "VALIDATION_ERROR" });
  }

  for (const item of prepared) {
    const orderData = item.shipment.orders as { id?: string; source?: string } | null;
    logInfo("india_post.booking.dispatch", {
      source: String(orderData?.source || "UNKNOWN").toUpperCase(),
      orderId: item.shipment.order_id,
      shipmentId: item.shipment.id,
      weightGrams: item.payload.physical_weight,
      lengthCm: item.payload.length,
      widthCm: item.payload.breadth_diameter,
      heightCm: item.payload.height,
      breadthDiameter: item.payload.breadth_diameter,
      shapeOfArticle: item.payload.shape_of_article,
      serviceCode: item.shipment.service_code,
    });
  }

  const transport = indiaPostBookingTransport(prepared.length);
  const articles = prepared.map((item) => item.payload);
  const { timed } = await import("@/lib/jobs/timing");
  const indiaPostEnv = connection.environment === "PRODUCTION" ? "PRODUCTION" : "UAT";
  logInfo("booking.cept_call", {
    INDIA_POST_ENV: indiaPostEnv,
    organizationId: input.organizationId,
    jobId: input.jobId,
    connectionId: connection.id,
    articleCount: articles.length,
    transport,
    shipmentId: prepared[0]?.shipment.id,
    orderId: prepared[0]?.shipment.order_id,
  });
  let result: IndiaPostBookingResponse | null = null;
  let submissionOpened = false;
  try {
    result = (await withIndiaPostBookingLock(
      supabase,
      {
        organizationId: input.organizationId,
        jobId: input.jobId,
        shipmentId: prepared[0]?.shipment.id,
        connectionId: String(connection.id ?? ""),
        ttlSeconds: indiaPostBookingLockTtlSeconds(indiaPostBookingTimeoutMs(articles.length, transport), articles.length),
      },
      async () => {
        const intentAt = new Date().toISOString();
        for (const item of prepared) {
          const reloaded = await reloadShipmentForSubmit(supabase, item.shipment.id, input.organizationId);
          if (reloaded) {
            if (String(reloaded.organization_id ?? "") && String(reloaded.organization_id) !== input.organizationId) {
              throw Object.assign(new Error("Shipment is outside this organization."), { code: "BOOKING_REVIEW_REQUIRED" });
            }
            if (reloaded.booked_at || isAuthoritativeIndiaPostBooking(reloaded)) {
              throw Object.assign(new Error("This shipment is already booked with India Post."), { code: "CEPT_UNKNOWN", bookingPhase: "POST_SUBMIT" });
            }
            if (readCeptSubmitIntentAt(reloaded.metadata) && !readCeptForceResubmitAt(reloaded.metadata)) {
              throw Object.assign(new Error("Booking outcome could not be confirmed. The article was not submitted again."), {
                code: "CEPT_UNKNOWN",
                bookingPhase: "POST_SUBMIT",
                shipmentIds: [item.shipment.id],
              });
            }
            const currentBarcode = shipmentBarcode(reloaded.barcode);
            if (currentBarcode && currentBarcode !== item.barcode) {
              throw Object.assign(new Error("Booking needs review before it can be submitted."), {
                code: "BOOKING_REVIEW_REQUIRED",
                shipmentIds: [item.shipment.id],
              });
            }
            if (!item.allocatedThisRun && !existingBarcodeMayBeSubmitted(reloaded) && !trustedFirstBarcodeProof(reloaded)) {
              throw Object.assign(new Error("Booking needs review before it can be submitted."), {
                code: "BOOKING_REVIEW_REQUIRED",
                shipmentIds: [item.shipment.id],
              });
            }
          } else if (!item.allocatedThisRun && !item.provenFirstBarcode) {
            throw Object.assign(new Error("Booking needs review before it can be submitted."), {
              code: "BOOKING_REVIEW_REQUIRED",
              shipmentIds: [item.shipment.id],
            });
          }
          const currentMetadata = reloaded?.metadata ?? item.shipment.metadata;
          const forceAt = readCeptForceResubmitAt(currentMetadata);
          // A force permission is used up by this POST; see metadataConsumingCeptForceResubmit.
          const nextMetadata = metadataConsumingCeptForceResubmit(
            metadataWithCeptSubmitIntent(currentMetadata, intentAt),
            intentAt
          );
          const claim = supabase
            .from("shipments")
            .update({ metadata: nextMetadata })
            .eq("id", item.shipment.id)
            .eq("organization_id", input.organizationId)
            .is("booked_at", null);
          const { data: intentSaved, error: intentError } = await (forceAt
            ? claim.filter("metadata->>ceptForceResubmitAt", "eq", forceAt)
            : claim.filter("metadata->>ceptSubmitIntentAt", "is", null)
          )
            .select("id")
            .maybeSingle();
          if (intentError) {
            throw Object.assign(new Error(intentError.message), { code: "PRE_POST_TRANSIENT", bookingPhase: "PRE_POST" });
          }
          if (!intentSaved) {
            const blocked = reloaded ? await reloadShipmentForSubmit(supabase, item.shipment.id, input.organizationId) : null;
            if (blocked?.booked_at || readCeptSubmitIntentAt(blocked?.metadata) || isAuthoritativeIndiaPostBooking(blocked ?? {})) {
              throw Object.assign(new Error("Booking outcome could not be confirmed. The article was not submitted again."), {
                code: "CEPT_UNKNOWN",
                bookingPhase: "POST_SUBMIT",
                shipmentIds: [item.shipment.id],
              });
            }
            throw Object.assign(new Error("Booking intent was not stored. The provider was not called."), {
              code: "PRE_POST_TRANSIENT",
              bookingPhase: "PRE_POST",
            });
          }
          item.shipment.metadata = nextMetadata;
        }
        submissionOpened = true;
        track.submissionOpened = true;
        return timed(
          "india_post.book",
          {
            organizationId: input.organizationId,
            jobId: input.jobId,
            connectionId: connection.id,
            articleCount: articles.length,
            transport,
            shipmentId: prepared[0]?.shipment.id,
          },
          () =>
            transport === "file"
              ? provider.bookShipmentFile(articles)
              : provider.bookShipment({ articles })
        );
      }
    )) as IndiaPostBookingResponse;
  } catch (error) {
    if (!submissionOpened) throw tagPrePostBookingError(error);
    const message = error instanceof Error ? error.message : "India Post booking failed.";
    const classified = classifyProviderError(error);
    logError("booking.cept_failed", {
      INDIA_POST_ENV: indiaPostEnv,
      organizationId: input.organizationId,
      jobId: input.jobId,
      connectionId: connection.id,
      shipmentId: prepared[0]?.shipment.id,
      orderId: prepared[0]?.shipment.order_id,
      provider: "india-post",
      provider_status: classified.httpStatus ?? (error as { status?: number }).status,
      provider_error_code: classified.code,
      provider_message: message,
      barcodeRef: barcodeLogRef(prepared[0]?.barcode),
      httpStatus: classified.httpStatus ?? (error as { status?: number }).status,
      errorCode: classified.code,
      retryable: classified.retryable,
      outcome: classified.code,
      message,
    });
    if (isIndiaPostDuplicateArticleMessage(message)) {
      logInfo("booking.duplicate_response", {
        organizationId: input.organizationId,
        jobId: input.jobId,
        shipmentId: prepared[0]?.shipment.id,
        barcodeRef: barcodeLogRef(prepared[0]?.barcode),
      });
      // A request-level duplicate message proves only the articles it names. A single-article
      // POST names its own article; in a larger POST, unnamed articles stay unproven.
      const named = message.toUpperCase();
      const duplicateRecoveryIds: string[] = [];
      for (const item of prepared) {
        const proven = prepared.length === 1 || named.includes(item.barcode.toUpperCase());
        if (!proven) {
          duplicateRecoveryIds.push(item.shipment.id);
          await markShipmentRecoveryRequired(
            supabase,
            input.organizationId,
            item.shipment.id,
            "India Post reported a duplicate for this request without naming this article."
          );
          continue;
        }
        const saved = await persistOrFlagBooked(supabase, {
          organizationId: input.organizationId,
          shipmentId: item.shipment.id,
          orderId: item.shipment.order_id,
          barcode: item.barcode,
          articleId: item.barcode,
          persistDefaults: item.persistDefaults,
          payload: item.payload,
        });
        (saved ? bookedIds : duplicateRecoveryIds).push(item.shipment.id);
      }
      logInfo("booking.cept_success", {
        organizationId: input.organizationId,
        duplicate: true,
        booked: bookedIds.length,
        recovery: duplicateRecoveryIds.length,
      });
      assertShipmentsClassified({
        requestedIds: input.shipmentIds,
        bookedIds,
        failedIds,
        recoveryIds: duplicateRecoveryIds,
        skippedIds: claimLostIds,
        preparedIds: prepared.map((item) => item.shipment.id),
      });
      return {
        booked: bookedIds.length,
        failed: failedIds.length,
        bookedIds,
        failedIds,
        recoveryIds: duplicateRecoveryIds,
        prepared,
        result: null,
      };
    }
    const networkFailure =
      /timeout|econn|network|temporar|fetch failed/i.test(message) ||
      classified.code === "ETIMEDOUT" ||
      classified.code === "ECONNRESET" ||
      classified.code === "ECONNREFUSED";
    if (error instanceof DOMException || isRetryableCeptUncertainty(error) || classified.code === "ETIMEDOUT" || networkFailure || (classified.httpStatus ?? 0) >= 500 || /^HTTP_5\d\d$/.test(classified.code)) {
      logError("booking.cept_unknown", {
        organizationId: input.organizationId,
        jobId: input.jobId,
        shipmentId: prepared.map((item) => item.shipment.id),
        message,
        outcome: "CEPT_UNKNOWN",
      });
      throw Object.assign(
        new Error("India Post booking outcome is unknown after the request was sent. The article was not submitted again."),
        {
          code: "CEPT_UNKNOWN",
          bookingPhase: "POST_SUBMIT",
          status: classified.httpStatus,
          shipmentIds: prepared.map((item) => item.shipment.id),
        }
      );
    }
    if (classified.code === "CEPT_UNKNOWN") {
      throw Object.assign(new Error(message), {
        code: "CEPT_UNKNOWN",
        bookingPhase: "POST_SUBMIT",
        status: classified.httpStatus ?? 409,
        shipmentIds: prepared.map((item) => item.shipment.id),
      });
    }
    throw stampCaughtError(
      error,
      {
        code: classified.code,
        shipmentIds: prepared.map((item) => item.shipment.id),
      },
      message
    );
  }

  const split = splitIndiaPostBookingResult(result);
  // An article the response does not account for is unknown, even in a single-article POST
  // (empty or non-JSON body, missing barcode_no). It must not be marked rejected, because a
  // later retry would POST it again.
  const outcome = classifyMultiArticleOutcome(prepared.map((item) => item.barcode), result);
  const recoveryIds: string[] = [];
  logInfo("booking.cept_success", {
    organizationId: input.organizationId,
    jobId: input.jobId,
    valid: split.valid.size,
    failed: split.failed.size,
    recovery: outcome.recovery.size,
  });

  await Promise.all(
    prepared.map(async (item) => {
      const key = item.barcode.toUpperCase();
      if (outcome.recovery.has(key)) {
        recoveryIds.push(item.shipment.id);
        logError("booking.recovery_required", {
          INDIA_POST_ENV: indiaPostEnv,
          organizationId: input.organizationId,
          shipmentId: item.shipment.id,
          jobId: input.jobId,
          connectionId: connection.id,
          reason: "CEPT_UNKNOWN",
          barcodeRef: barcodeLogRef(item.barcode),
          message: outcome.recoveryReason,
        });
        await markShipmentRecoveryRequired(
          supabase,
          input.organizationId,
          item.shipment.id,
          outcome.recoveryReason ?? "India Post response did not confirm this article."
        );
        return;
      }
      const ok = split.valid.get(key);
      if (ok) {
        if (ok.duplicate) {
          logInfo("booking.duplicate_response", {
            organizationId: input.organizationId,
            shipmentId: item.shipment.id,
            barcodeRef: barcodeLogRef(item.barcode),
          });
        }
        const saved = await persistOrFlagBooked(supabase, {
          organizationId: input.organizationId,
          shipmentId: item.shipment.id,
          orderId: item.shipment.order_id,
          barcode: item.barcode,
          articleId: ok.articleId,
          tariff: ok.tariff,
          batchId: split.batchId,
          correlationId: split.correlationId,
          persistDefaults: item.persistDefaults,
          payload: item.payload,
        });
        (saved ? bookedIds : recoveryIds).push(item.shipment.id);
        return;
      }
      const message = split.failed.get(key) || "Booking rejected.";
      if (isIndiaPostDuplicateArticleMessage(message)) {
        const saved = await persistOrFlagBooked(supabase, {
          organizationId: input.organizationId,
          shipmentId: item.shipment.id,
          orderId: item.shipment.order_id,
          barcode: item.barcode,
          articleId: item.barcode,
          persistDefaults: item.persistDefaults,
          payload: item.payload,
        });
        (saved ? bookedIds : recoveryIds).push(item.shipment.id);
        return;
      }
      failedIds.push(item.shipment.id);
      await markShipmentBookingFailed(supabase, item.shipment.id, message, "INDIA_POST_VALIDATION", input.organizationId);
      const rejectedAddressId = (item.shipment.addresses as { id?: string | null } | null)?.id;
      if (rejectedAddressId && isIndiaPostAddressError(message)) {
        await recordProviderAddressRejection(supabase, input.organizationId, rejectedAddressId, message);
      }
      if (prepared.length === 1) {
        throw Object.assign(new Error(message), { code: "VALIDATION_ERROR" });
      }
    })
  );

  for (const id of reviewIds) {
    if (!failedIds.includes(id) && !bookedIds.includes(id)) failedIds.push(id);
  }
  assertShipmentsClassified({
    requestedIds: input.shipmentIds,
    bookedIds,
    failedIds,
    recoveryIds,
    skippedIds: claimLostIds,
    preparedIds: prepared.map((item) => item.shipment.id),
  });
  return { booked: bookedIds.length, failed: failedIds.length, bookedIds, failedIds, recoveryIds, prepared, result };
}
