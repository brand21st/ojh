import type { SupabaseClient } from "@supabase/supabase-js";
import { logInfo } from "@/lib/logger";
import { insertOnce } from "@/lib/supabase/insert-once";
import { mapIndiaPostEventToShipmentUpdate, planTrackingUpdate, type TrackingWhatsAppEvent } from "@/modules/india-post/event-mapper";
import {
  civilIndiaPostDate,
  classifyRequestedArticles,
  normalizeTrackingDetail,
} from "@/modules/india-post/tracking-response";

export type TrackingNotifyNotice = {
  event: TrackingWhatsAppEvent;
  eventCode: string;
  occurredAt: string;
};

export const TRACKING_POLL_STATUSES = [
  "BOOKED",
  "LABEL_READY",
  "MANIFEST_READY",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "NDR",
  "RTO",
] as const;

export type ShipmentTrackingSnapshot = {
  id: string;
  organizationId: string;
  orderId: string | null;
  status: string;
  operationalStatus: string | null;
  lastEventAt: string | null;
  ndrAttemptCount: number;
  rtoInitiatedAt: string | null;
};

export type ApplyTrackingResult = {
  inserted: boolean;
  duplicate: boolean;
  statusUpdated: boolean;
  orderStatus: "IN_TRANSIT" | "DELIVERED" | null;
  shipmentStatus: string | null;
  operationalStatus: string | null;
  snapshot: ShipmentTrackingSnapshot;
  whatsappEvents: TrackingWhatsAppEvent[];
};

export type BulkTrackingEvent = {
  event?: string;
  office?: string;
  officeid?: string;
  date?: string;
  time?: string;
  event_code?: string;
  event_date?: string;
  event_time?: string;
  event_description?: string;
  event_office_name?: string;
  remarks?: string;
  rts?: boolean;
};

export type BulkTrackingArticle = {
  article_number?: string;
  booking_details?: { article_number?: string; delivery_confirmed_on?: string | null };
  tracking_details?: BulkTrackingEvent[];
  del_status?: { del_status?: string };
};

export type TrackingIngestSource = "bulk" | "webhook" | "public" | "event_download";

type TrackingEventInput = {
  eventCode: string;
  eventDescription: string | null;
  officeName: string | null;
  officeId: string | null;
  occurredAt: string;
  raw: Record<string, unknown>;
  nonDeliveryReason: string | null;
  rts?: boolean | null;
  mapText?: string | null;
};

export function trackingEventRaw(raw: Record<string, unknown>, source: TrackingIngestSource) {
  const meta =
    raw._meta && typeof raw._meta === "object" && !Array.isArray(raw._meta)
      ? (raw._meta as Record<string, unknown>)
      : {};
  return { ...raw, _meta: { ...meta, source } };
}

export function snapshotFromShipmentRow(
  row: {
    id: string;
    organization_id?: string | null;
    order_id?: string | null;
    status?: string | null;
    operational_status?: string | null;
    last_event_at?: string | null;
    ndr_attempt_count?: number | null;
    rto_initiated_at?: string | null;
  },
  organizationId?: string
): ShipmentTrackingSnapshot {
  return {
    id: row.id,
    organizationId: organizationId || row.organization_id || "",
    orderId: row.order_id ?? null,
    status: row.status || "BOOKED",
    operationalStatus: row.operational_status ?? null,
    lastEventAt: row.last_event_at ?? null,
    ndrAttemptCount: row.ndr_attempt_count ?? 0,
    rtoInitiatedAt: row.rto_initiated_at ?? null,
  };
}

function clockToHms(time: string) {
  if (/^\d{2}:\d{2}:\d{2}$/.test(time)) return time;
  if (/^\d{2}:\d{2}$/.test(time)) return `${time}:00`;
  return time;
}

export function bulkEventOccurredAt(event: BulkTrackingEvent | Record<string, unknown>) {
  const normalized = normalizeTrackingDetail(event as Record<string, unknown>);
  const date = String(normalized.date ?? "").trim();
  const time = String(normalized.time ?? "").trim();
  const midnightIso = /^\d{4}-\d{2}-\d{2}T00:00:00(\.000)?(Z|[+-]00:00)?$/.test(date);
  if (/^\d{4}-\d{2}-\d{2}T/.test(date) && (!midnightIso || !time)) {
    const parsed = new Date(date);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  const civil = midnightIso ? date.slice(0, 10) : civilIndiaPostDate(date);
  if (civil && time && (midnightIso || !date.includes("T"))) {
    const parsed = new Date(`${civil}T${clockToHms(time)}+05:30`);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  if (date) {
    const parsed = new Date(date);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

export function isTrackingPollStatus(status: string) {
  return (TRACKING_POLL_STATUSES as readonly string[]).includes(status);
}

export function matchingBulkTrackingArticle(articles: BulkTrackingArticle[] | undefined, barcode: string) {
  const wanted = String(barcode ?? "").trim();
  if (!wanted || !articles?.length) return null;
  const row = classifyRequestedArticles(articles, [wanted]).rows[0];
  if (!row || row.classification === "UNMATCHED" || row.classification === "AMBIGUOUS") return null;
  return row.article ?? null;
}

function bulkEventDescription(event: { event?: string; event_description?: string; remarks?: string }) {
  const text = String(event.event ?? event.event_description ?? "").trim();
  const remarks = String(event.remarks ?? "").trim();
  if (text && remarks) return `${text} — ${remarks}`;
  return text || remarks || null;
}

function latestArticleTimestamp(article: BulkTrackingArticle, fallback: string | null) {
  const times = (article.tracking_details ?? [])
    .map((event) => bulkEventOccurredAt(event))
    .filter((value): value is string => Boolean(value));
  const confirmed = article.booking_details?.delivery_confirmed_on;
  if (confirmed) {
    const parsed = new Date(confirmed);
    if (!Number.isNaN(parsed.getTime())) times.push(parsed.toISOString());
  }
  times.sort();
  return times.at(-1) ?? fallback;
}

function isReturnOperational(value: string | null) {
  return value === "RTO" || value === "RTO_IN_TRANSIT" || value === "RTO_DELIVERED";
}

export async function applyIndiaPostTracking(
  supabase: SupabaseClient,
  snapshot: ShipmentTrackingSnapshot,
  event: TrackingEventInput
): Promise<ApplyTrackingResult> {
  if (!snapshot.organizationId || !snapshot.id) {
    throw Object.assign(new Error("Tracking event is missing tenant ownership."), { code: "VALIDATION_ERROR" });
  }
  const mapped = mapIndiaPostEventToShipmentUpdate({
    eventCode: event.eventCode,
    eventDescription: event.mapText ?? event.eventDescription,
    nonDeliveryReason: event.nonDeliveryReason,
    rts: event.rts,
  });
  const storedDescription = event.eventDescription;
  const { error: eventError } = await insertOnce(supabase, "tracking_events", {
    organization_id: snapshot.organizationId,
    shipment_id: snapshot.id,
    event_code: mapped.eventCode,
    event_description: storedDescription,
    office_name: event.officeName,
    office_id: event.officeId,
    occurred_at: event.occurredAt,
    raw: event.raw,
    classification: mapped.classification,
  }, "organization_id,shipment_id,event_code,occurred_at");
  if (eventError && eventError.code !== "23505") {
    throw Object.assign(new Error(eventError.message), { code: "TEMPORARY_PROVIDER_FAILURE" });
  }

  const duplicate = eventError?.code === "23505";
  if (duplicate) {
    logInfo("india_post.tracking.duplicate_event", {
      organizationId: snapshot.organizationId,
      shipmentId: snapshot.id,
      eventCode: mapped.eventCode,
    });
  }
  const plan = planTrackingUpdate({
    currentStatus: snapshot.status,
    currentOperational: snapshot.operationalStatus,
    returnStarted: Boolean(snapshot.rtoInitiatedAt) || isReturnOperational(snapshot.operationalStatus),
    lastEventAt: snapshot.lastEventAt,
    eventAt: event.occurredAt,
    mapped,
  });

  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { last_tracked_at: now };
  if (plan.updateLastScan) {
    patch.last_event_code = mapped.eventCode;
    patch.last_event_description = storedDescription;
    patch.last_scan_office = event.officeName;
    patch.last_event_at = event.occurredAt;
  }
  if (plan.applyStatus && plan.shipmentStatus && plan.operationalStatus) {
    patch.status = plan.shipmentStatus;
    patch.operational_status = plan.operationalStatus;
    if (plan.operationalStatus === "NDR" && !duplicate) {
      patch.ndr_reason = mapped.ndrReason;
      patch.ndr_last_attempt_at = event.occurredAt;
      patch.ndr_attempt_count = snapshot.ndrAttemptCount + 1;
    }
    if (isReturnOperational(plan.operationalStatus)) {
      patch.rto_reason = mapped.rtoReason;
      if (!snapshot.rtoInitiatedAt) patch.rto_initiated_at = event.occurredAt;
    }
    if (plan.operationalStatus === "DELIVERED") {
      patch.delivered_at = event.occurredAt;
    }
  }

  const { error: updateError } = await supabase
    .from("shipments")
    .update(patch)
    .eq("id", snapshot.id)
    .eq("organization_id", snapshot.organizationId);
  if (updateError) {
    throw Object.assign(new Error(updateError.message), { code: "TEMPORARY_PROVIDER_FAILURE" });
  }

  if (plan.applyStatus && plan.orderStatus && snapshot.orderId) {
    const { error: orderError } = await supabase
      .from("orders")
      .update({ status: plan.orderStatus })
      .eq("id", snapshot.orderId)
      .eq("organization_id", snapshot.organizationId);
    if (orderError) {
      throw Object.assign(new Error(orderError.message), { code: "TEMPORARY_PROVIDER_FAILURE" });
    }
  }

  const next: ShipmentTrackingSnapshot = {
    ...snapshot,
    status: plan.applyStatus && plan.shipmentStatus ? plan.shipmentStatus : snapshot.status,
    operationalStatus:
      plan.applyStatus && plan.operationalStatus ? plan.operationalStatus : snapshot.operationalStatus,
    lastEventAt: plan.updateLastScan ? event.occurredAt : snapshot.lastEventAt,
    ndrAttemptCount:
      plan.applyStatus && plan.operationalStatus === "NDR" && !duplicate
        ? snapshot.ndrAttemptCount + 1
        : snapshot.ndrAttemptCount,
    rtoInitiatedAt:
      plan.applyStatus && isReturnOperational(plan.operationalStatus) && !snapshot.rtoInitiatedAt
        ? event.occurredAt
        : snapshot.rtoInitiatedAt,
  };

  const result: ApplyTrackingResult = {
    inserted: !duplicate,
    duplicate,
    statusUpdated: Boolean(plan.applyStatus),
    orderStatus: plan.applyStatus ? plan.orderStatus : null,
    shipmentStatus: next.status,
    operationalStatus: next.operationalStatus,
    snapshot: next,
    whatsappEvents: duplicate ? [] : plan.whatsappEvents,
  };
  await publishAppliedTracking(supabase, snapshot, result, event);
  return result;
}

async function publishAppliedTracking(
  supabase: SupabaseClient,
  snapshot: ShipmentTrackingSnapshot,
  result: ApplyTrackingResult,
  event: TrackingEventInput
) {
  try {
    const { publishTrackingResult } = await import("@/modules/webhooks/publish");
    await publishTrackingResult(supabase, {
      organizationId: snapshot.organizationId,
      shipmentId: snapshot.id,
      orderId: snapshot.orderId,
      inserted: result.inserted,
      previousStatus: snapshot.status,
      nextStatus: result.shipmentStatus ?? snapshot.status,
      previousOperational: snapshot.operationalStatus,
      nextOperational: result.operationalStatus,
      eventCode: event.eventCode,
      occurredAt: event.occurredAt,
    });
  } catch {
    // Webhook fan-out must not break tracking ingestion.
  }
}

export async function ingestBulkTrackingArticle(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    shipment: ShipmentTrackingSnapshot;
    article: BulkTrackingArticle;
    source?: TrackingIngestSource;
  }
) {
  const details = [...(input.article.tracking_details ?? [])]
    .map((event) => normalizeTrackingDetail(event as Record<string, unknown>) as BulkTrackingEvent)
    .sort((left, right) => {
    const leftAt = bulkEventOccurredAt(left) ?? "";
    const rightAt = bulkEventOccurredAt(right) ?? "";
    const time = leftAt.localeCompare(rightAt);
    if (time !== 0) return time;
    return String(left.event_code ?? left.event ?? "").localeCompare(String(right.event_code ?? right.event ?? ""));
  });
  let snapshot = input.shipment;
  let orderStatus: "IN_TRANSIT" | "DELIVERED" | null = null;
  const whatsappEvents: TrackingWhatsAppEvent[] = [];
  const notices: TrackingNotifyNotice[] = [];
  let eventsInserted = 0;
  let eventsDuplicate = 0;
  let eventsSkippedUntimed = 0;

  for (const event of details) {
    const occurredAt = bulkEventOccurredAt(event);
    if (!occurredAt) {
      eventsSkippedUntimed += 1;
      continue;
    }
    const result = await applyIndiaPostTracking(supabase, snapshot, {
      eventCode: event.event_code || event.event || "EVENT",
      eventDescription: bulkEventDescription(event),
      officeName: event.office ?? null,
      officeId: event.officeid ? String(event.officeid) : null,
      occurredAt,
      raw: trackingEventRaw(event as Record<string, unknown>, input.source ?? "bulk"),
      nonDeliveryReason: null,
      rts: event.rts === true ? true : event.rts === false ? false : null,
      mapText: event.event ?? event.event_code ?? null,
    });
    snapshot = result.snapshot;
    if (result.inserted) eventsInserted += 1;
    if (result.duplicate) eventsDuplicate += 1;
    if (result.orderStatus) orderStatus = result.orderStatus;
    for (const notify of result.whatsappEvents) {
      if (!whatsappEvents.includes(notify)) whatsappEvents.push(notify);
      notices.push({ event: notify, eventCode: event.event_code || event.event || "EVENT", occurredAt });
    }
  }
  if (eventsSkippedUntimed > 0) {
    logInfo("india_post.tracking.missing_event_time", {
      organizationId: input.organizationId,
      shipmentId: snapshot.id,
      skipped: eventsSkippedUntimed,
    });
  }

  const deliveredFlag = input.article.del_status?.del_status?.toLowerCase() === "delivered";
  const returnish = isReturnOperational(snapshot.operationalStatus) || snapshot.status === "RTO";
  const deliveredAt = latestArticleTimestamp(input.article, snapshot.lastEventAt);
  if (
    deliveredFlag &&
    deliveredAt &&
    !returnish &&
    snapshot.operationalStatus !== "DELIVERED" &&
    snapshot.status !== "DELIVERED"
  ) {
    const result = await applyIndiaPostTracking(supabase, snapshot, {
      eventCode: "ITEM_DELIVERED",
      eventDescription: "Delivered",
      officeName: null,
      officeId: null,
      occurredAt: deliveredAt,
      raw: trackingEventRaw({ del_status: input.article.del_status ?? null }, input.source ?? "bulk"),
      nonDeliveryReason: null,
    });
    snapshot = result.snapshot;
    if (result.inserted) eventsInserted += 1;
    if (result.duplicate) eventsDuplicate += 1;
    if (result.orderStatus) orderStatus = result.orderStatus;
    for (const notify of result.whatsappEvents) {
      if (!whatsappEvents.includes(notify)) whatsappEvents.push(notify);
      notices.push({ event: notify, eventCode: "ITEM_DELIVERED", occurredAt: deliveredAt });
    }
  }

  const persisted = eventsInserted + eventsDuplicate > 0;
  if (!persisted) {
    // Attempt clock only. This is not evidence that India Post returned scans.
    await supabase
      .from("shipments")
      .update({ last_tracked_at: new Date().toISOString() })
      .eq("id", snapshot.id)
      .eq("organization_id", input.organizationId);
  }

  return {
    snapshot,
    orderStatus,
    whatsappEvents,
    notices,
    eventsInserted,
    eventsDuplicate,
    eventsSkippedUntimed,
    historyEmpty: details.length === 0,
  };
}
