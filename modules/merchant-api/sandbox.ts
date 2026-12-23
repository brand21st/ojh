import { randomInt } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { z } from "zod";
import { labelPdfFileResponse } from "@/lib/labels/pdf-response";
import type { MerchantApiKeyContext } from "@/modules/merchant-api/auth";
import { decodeCursor, encodeCursor } from "@/modules/merchant-api/dto";
import { MerchantApiError, MERCHANT_ERROR_CODES } from "@/modules/merchant-api/errors";
import {
  merchantBookOrderSchema,
  merchantCreateOrderSchema,
  merchantOrderListQuery,
  merchantPatchOrderSchema,
  merchantShipmentListQuery,
  sandboxAdvanceSchema,
  type SANDBOX_ADVANCE_STATUSES,
  toAddressInput,
  toCreateOrderInput,
} from "@/modules/merchant-api/schema";
import { trackingStageEvents, type MerchantWebhookEvent, type WebhookEventData } from "@/modules/webhooks/catalog";
import { recordWebhookEvent } from "@/modules/webhooks/outbox";

/**
 * Test mode. Same request and response shapes as the live handlers, but every row lives in
 * merchant_sandbox_objects. Nothing here may touch orders, shipments, or India Post.
 */

const TABLE = "merchant_sandbox_objects";
export const SANDBOX_MAX_ORDERS = 500;
/** Orders shipped to this PIN code fail to book, so integrations can test the failure path. */
export const SANDBOX_FAIL_PINCODE = "999999";

type AdvanceStatus = (typeof SANDBOX_ADVANCE_STATUSES)[number];

const TRACKING_TEXT: Record<"BOOKED" | AdvanceStatus, string> = {
  BOOKED: "Item booked",
  IN_TRANSIT: "Item dispatched",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Item delivered",
  NDR: "Delivery attempted, addressee not available",
  RTO: "Item returned to sender",
};

type Row = {
  id: string;
  organization_id: string;
  kind: "order" | "shipment";
  parent_id: string | null;
  external_id: string | null;
  status: string;
  data: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};
type TrackingEvent = {
  event_code: string;
  event_description: string;
  office_name: string;
  occurred_at: string;
  classification: string;
};

function notFound(what: string) {
  return new MerchantApiError(MERCHANT_ERROR_CODES.RESOURCE_NOT_FOUND, `${what} not found in test mode.`);
}

function storageError() {
  return new MerchantApiError(MERCHANT_ERROR_CODES.INTERNAL_ERROR, "Test data could not be saved.");
}

async function emit(
  supabase: SupabaseClient,
  row: Row,
  type: MerchantWebhookEvent,
  data: WebhookEventData,
  suffix = ""
) {
  await recordWebhookEvent(supabase, {
    organizationId: row.organization_id,
    mode: "test",
    type,
    resourceType: row.kind,
    resourceId: row.id,
    dedupeKey: `test:${type}:${row.id}${suffix}`,
    data,
  });
}

async function load(supabase: SupabaseClient, ctx: MerchantApiKeyContext, kind: Row["kind"], id: string) {
  const { data, error } = await supabase
    .from(TABLE)
    .select("*")
    .eq("organization_id", ctx.organizationId)
    .eq("kind", kind)
    .eq("id", id)
    .maybeSingle();
  if (error) throw storageError();
  if (!data) throw notFound(kind === "order" ? "Order" : "Shipment");
  return data as Row;
}

async function shipmentsFor(supabase: SupabaseClient, ctx: MerchantApiKeyContext, orderIds: string[]) {
  if (!orderIds.length) return [];
  const { data, error } = await supabase
    .from(TABLE)
    .select("*")
    .eq("organization_id", ctx.organizationId)
    .eq("kind", "shipment")
    .in("parent_id", orderIds)
    .order("created_at", { ascending: true });
  if (error) throw storageError();
  return (data ?? []) as Row[];
}

function orderDto(row: Row, shipments: Row[]) {
  return {
    ...row.data,
    id: row.id,
    external_order_id: row.external_id,
    status: row.status,
    shipments: shipments
      .filter((shipment) => shipment.parent_id === row.id)
      .map((shipment) => ({
        id: shipment.id,
        status: shipment.status,
        barcode: shipment.data.barcode ?? null,
        tracking_number: shipment.data.barcode ?? null,
      })),
    test: true,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function shipmentDto(row: Row) {
  const { events, ...data } = row.data as Record<string, unknown> & { events?: TrackingEvent[] };
  const last = events?.at(-1);
  return {
    ...data,
    id: row.id,
    order_id: row.parent_id,
    status: row.status,
    barcode: data.barcode ?? null,
    tracking_number: data.barcode ?? null,
    // A test barcode does not exist at India Post, so there is no public page to link to.
    tracking_url: null,
    last_event_at: last?.occurred_at ?? null,
    last_event_description: last?.event_description ?? null,
    test: true,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function createMerchantOrder(supabase: SupabaseClient, ctx: MerchantApiKeyContext, raw: unknown) {
  const body = merchantCreateOrderSchema.parse(raw);
  // Run the live order validation too, so a payload that passes here also passes with a live key.
  toCreateOrderInput(body);

  if (body.external_order_id) {
    const existing = await findByExternalId(supabase, ctx, body.external_order_id);
    if (existing) return { duplicate: true, order: orderDto(existing, await shipmentsFor(supabase, ctx, [existing.id])) };
  }

  const { count } = await supabase
    .from(TABLE)
    .select("id", { count: "exact", head: true })
    .eq("organization_id", ctx.organizationId)
    .eq("kind", "order");
  if ((count ?? 0) >= SANDBOX_MAX_ORDERS) {
    throw new MerchantApiError(
      MERCHANT_ERROR_CODES.VALIDATION_ERROR,
      `Test mode keeps up to ${SANDBOX_MAX_ORDERS} orders. Clear test data with DELETE /sandbox/data.`
    );
  }

  const total = body.line_items.reduce((sum, item) => sum + (item.unit_price ?? 0) * item.quantity, 0);
  const paid = body.payment_status === "PAID" ? total : (body.amount_paid ?? 0);
  const address = { country: "IN", ...body.shipping_address };
  const { data, error } = await supabase
    .from(TABLE)
    .insert({
      organization_id: ctx.organizationId,
      kind: "order",
      external_id: body.external_order_id ?? null,
      status: "READY",
      data: {
        order_number: `TEST-${randomInt(100_000, 1_000_000)}`,
        source: "API",
        payment_status: body.payment_status ?? "PENDING",
        fulfillment_status: null,
        total_amount: total,
        amount_paid: paid,
        cod_amount: body.payment_status === "COD" ? Math.max(0, total - paid) : null,
        india_post_service: body.india_post_service ?? null,
        parcel_weight_mode: "auto",
        parcel_weight_grams: null,
        customer: { name: body.customer.name, phone: body.customer.phone, email: body.customer.email || null },
        shipping_address: address,
        billing_address: body.billing_address ?? address,
        line_items: body.line_items.map((item) => ({
          id: crypto.randomUUID(),
          title: item.title ?? null,
          sku: item.sku ?? null,
          quantity: item.quantity,
          unit_price: item.unit_price ?? null,
          weight_grams: item.weight_grams ?? null,
        })),
      },
    })
    .select("*")
    .single();
  if (error?.code === "23505" && body.external_order_id) {
    const winner = await findByExternalId(supabase, ctx, body.external_order_id);
    if (winner) return { duplicate: true, order: orderDto(winner, await shipmentsFor(supabase, ctx, [winner.id])) };
  }
  if (error || !data) throw storageError();
  const row = data as Row;
  await emit(supabase, row, "order.created", {
    order_id: row.id,
    order_number: String(row.data.order_number),
    external_order_id: row.external_id,
    status: row.status,
  });
  return { duplicate: false, order: orderDto(row, []) };
}

async function findByExternalId(supabase: SupabaseClient, ctx: MerchantApiKeyContext, externalId: string) {
  const { data } = await supabase
    .from(TABLE)
    .select("*")
    .eq("organization_id", ctx.organizationId)
    .eq("kind", "order")
    .eq("external_id", externalId)
    .maybeSingle();
  return (data as Row | null) ?? null;
}

export async function getMerchantOrder(supabase: SupabaseClient, ctx: MerchantApiKeyContext, orderId: string) {
  const row = await load(supabase, ctx, "order", orderId);
  return orderDto(row, await shipmentsFor(supabase, ctx, [row.id]));
}

async function listRows(
  supabase: SupabaseClient,
  ctx: MerchantApiKeyContext,
  kind: Row["kind"],
  query: { status?: string; updated_since?: string; limit: number; cursor?: string; order_id?: string }
) {
  let builder = supabase
    .from(TABLE)
    .select("*")
    .eq("organization_id", ctx.organizationId)
    .eq("kind", kind)
    .order("updated_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(query.limit + 1);
  if (query.status) builder = builder.eq("status", query.status);
  if (query.order_id) builder = builder.eq("parent_id", query.order_id);
  if (query.updated_since) builder = builder.gte("updated_at", query.updated_since);
  const cursor = decodeCursor(query.cursor);
  if (cursor) {
    if (!/^[0-9T:.+Z-]+$/.test(cursor.u) || !z.string().uuid().safeParse(cursor.i).success) {
      throw new MerchantApiError(MERCHANT_ERROR_CODES.VALIDATION_ERROR, "Invalid cursor.");
    }
    builder = builder.or(`updated_at.gt.${cursor.u},and(updated_at.eq.${cursor.u},id.gt.${cursor.i})`);
  }
  const { data, error } = await builder;
  if (error) throw storageError();
  const rows = (data ?? []) as Row[];
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return { page, next_cursor: rows.length > query.limit && last ? encodeCursor(last.updated_at, last.id) : null };
}

export async function listMerchantOrders(supabase: SupabaseClient, ctx: MerchantApiKeyContext, search: URLSearchParams) {
  const query = merchantOrderListQuery.parse(Object.fromEntries(search));
  const { page, next_cursor } = await listRows(supabase, ctx, "order", query);
  const shipments = await shipmentsFor(supabase, ctx, page.map((row) => row.id));
  return { items: page.map((row) => orderDto(row, shipments)), next_cursor };
}

export async function patchMerchantOrder(
  supabase: SupabaseClient,
  ctx: MerchantApiKeyContext,
  orderId: string,
  raw: unknown
) {
  const body = merchantPatchOrderSchema.parse(raw);
  // Same rule as live mode: weights need both the mode and the line items.
  if (Boolean(body.parcel_weight_mode) !== Boolean(body.line_items)) {
    throw new MerchantApiError(
      MERCHANT_ERROR_CODES.VALIDATION_ERROR,
      "Weight updates require parcel_weight_mode and line_items."
    );
  }
  const row = await load(supabase, ctx, "order", orderId);
  if (row.status !== "READY" && row.status !== "FAILED") {
    throw new MerchantApiError(MERCHANT_ERROR_CODES.BOOKING_NOT_ALLOWED, "This order is already booked.");
  }
  const data = { ...row.data };
  if (body.shipping_address) {
    toAddressInput(body.shipping_address);
    data.shipping_address = { country: "IN", ...body.shipping_address };
  }
  if (body.line_items && body.parcel_weight_mode) {
    const weights = new Map(body.line_items.map((item) => [item.id, item.weight_grams]));
    const lines = data.line_items as Array<{ id: string; weight_grams: number | null }>;
    data.line_items = lines.map((line) => ({ ...line, weight_grams: weights.get(line.id) ?? line.weight_grams }));
    data.parcel_weight_mode = body.parcel_weight_mode;
    data.parcel_weight_grams = body.parcel_weight_grams ?? null;
  }
  const { error } = await supabase
    .from(TABLE)
    .update({ data, updated_at: new Date().toISOString() })
    .eq("organization_id", ctx.organizationId)
    .eq("id", row.id);
  if (error) throw storageError();
  return getMerchantOrder(supabase, ctx, orderId);
}

/**
 * The response says QUEUED, exactly like live mode, but the simulated India Post result is stored
 * before this returns. The next read or webhook shows BOOKED (or FAILED for SANDBOX_FAIL_PINCODE).
 */
export async function bookMerchantOrder(
  supabase: SupabaseClient,
  ctx: MerchantApiKeyContext,
  orderId: string,
  raw: unknown
) {
  const body = merchantBookOrderSchema.parse(raw ?? {});
  const order = await load(supabase, ctx, "order", orderId);
  const active = (await shipmentsFor(supabase, ctx, [order.id])).find((row) => row.status !== "FAILED");
  if (active) return alreadyBooked(order.id, active);

  const pincode = (order.data.shipping_address as { pincode?: string } | undefined)?.pincode;
  const fails = pincode === SANDBOX_FAIL_PINCODE;
  const now = new Date().toISOString();
  const barcode = fails ? null : `TT${randomInt(100_000_000, 1_000_000_000)}IN`;
  const status = fails ? "FAILED" : "BOOKED";
  const { data, error } = await supabase
    .from(TABLE)
    .insert({
      organization_id: ctx.organizationId,
      kind: "shipment",
      parent_id: order.id,
      status,
      data: {
        order_number: order.data.order_number,
        barcode,
        service_code: body.service_code ?? order.data.india_post_service ?? "SP_INLAND_PARCEL",
        payment_mode: order.data.payment_status === "COD" ? "COD" : "PREPAID",
        cod_amount: order.data.cod_amount ?? null,
        weight_grams: body.weight_grams ?? order.data.parcel_weight_grams ?? 500,
        length_cm: body.length_cm ?? null,
        width_cm: body.width_cm ?? null,
        height_cm: body.height_cm ?? null,
        booked_at: fails ? null : now,
        delivered_at: null,
        events: fails ? [] : [trackingEvent("BOOKED", now)],
      },
    })
    .select("*")
    .single();
  if (error?.code === "23505") {
    const winner = (await shipmentsFor(supabase, ctx, [order.id])).find((row) => row.status !== "FAILED");
    if (winner) return alreadyBooked(order.id, winner);
  }
  if (error || !data) throw storageError();
  const shipment = data as Row;
  await setOrderStatus(supabase, ctx, order.id, status);

  const base = { shipment_id: shipment.id, order_id: order.id, order_number: String(order.data.order_number) };
  await emit(supabase, shipment, "shipment.booking_requested", { ...base, status: "QUEUED" });
  if (fails) {
    await emit(supabase, shipment, "shipment.booking_failed", { ...base, status, error_code: "VALIDATION_ERROR" });
  } else {
    await emit(supabase, shipment, "shipment.booked", { ...base, awb: barcode, status, previous_status: "BOOKING" });
  }
  return {
    accepted: true,
    state: "queued",
    queued: 1,
    skipped: [] as string[],
    shipments: [{ ...shipmentDto(shipment), status: "QUEUED", barcode: null, tracking_number: null, booked_at: null, last_event_at: null, last_event_description: null }],
  };
}

function alreadyBooked(orderId: string, shipment: Row) {
  return { accepted: true, state: "booked", queued: 0, skipped: [orderId], shipments: [shipmentDto(shipment)] };
}

function trackingEvent(status: "BOOKED" | AdvanceStatus, occurredAt: string): TrackingEvent {
  return {
    event_code: `TEST_${status}`,
    event_description: TRACKING_TEXT[status],
    office_name: "Test Post Office",
    occurred_at: occurredAt,
    classification: status,
  };
}

async function setOrderStatus(supabase: SupabaseClient, ctx: MerchantApiKeyContext, orderId: string, status: string) {
  const { error } = await supabase
    .from(TABLE)
    .update({ status, updated_at: new Date().toISOString() })
    .eq("organization_id", ctx.organizationId)
    .eq("id", orderId);
  if (error) throw storageError();
}

export async function listMerchantShipments(
  supabase: SupabaseClient,
  ctx: MerchantApiKeyContext,
  search: URLSearchParams
) {
  const query = merchantShipmentListQuery.parse(Object.fromEntries(search));
  const { page, next_cursor } = await listRows(supabase, ctx, "shipment", query);
  return { items: page.map(shipmentDto), next_cursor };
}

export async function getMerchantShipment(supabase: SupabaseClient, ctx: MerchantApiKeyContext, shipmentId: string) {
  return shipmentDto(await load(supabase, ctx, "shipment", shipmentId));
}

export async function getMerchantTracking(supabase: SupabaseClient, ctx: MerchantApiKeyContext, shipmentId: string) {
  const row = await load(supabase, ctx, "shipment", shipmentId);
  const events = (row.data.events ?? []) as TrackingEvent[];
  return {
    shipment_id: row.id,
    awb: row.data.barcode ?? null,
    status: row.status,
    tracking_url: null,
    delivered: row.status === "DELIVERED",
    last_updated_at: events.at(-1)?.occurred_at ?? row.updated_at,
    events,
    test: true,
  };
}

/** Moves a test shipment to its next tracking status and sends the matching test webhooks. */
export async function advanceSandboxShipment(
  supabase: SupabaseClient,
  ctx: MerchantApiKeyContext,
  shipmentId: string,
  raw: unknown
) {
  const { status } = sandboxAdvanceSchema.parse(raw);
  const row = await load(supabase, ctx, "shipment", shipmentId);
  if (["FAILED", "DELIVERED", "RTO"].includes(row.status)) {
    throw new MerchantApiError(
      MERCHANT_ERROR_CODES.BOOKING_NOT_ALLOWED,
      `A ${row.status} test shipment cannot change status. Book a new test order.`
    );
  }
  const now = new Date().toISOString();
  const events = [...((row.data.events ?? []) as TrackingEvent[]), trackingEvent(status, now)];
  const { data, error } = await supabase
    .from(TABLE)
    .update({
      status,
      data: { ...row.data, events, delivered_at: status === "DELIVERED" ? now : null },
      updated_at: now,
    })
    .eq("organization_id", ctx.organizationId)
    .eq("id", row.id)
    // Lose cleanly if another request advanced this shipment first.
    .eq("updated_at", row.updated_at)
    .select("*")
    .maybeSingle();
  if (error) throw storageError();
  if (!data) {
    throw new MerchantApiError(MERCHANT_ERROR_CODES.BOOKING_NOT_ALLOWED, "This shipment just changed. Try again.");
  }
  const updated = data as Row;
  await setOrderStatus(supabase, ctx, String(row.parent_id), status === "DELIVERED" ? "DELIVERED" : "IN_TRANSIT");
  const stages = trackingStageEvents({
    inserted: true,
    previousStatus: row.status,
    nextStatus: status,
    previousOperational: row.status,
    nextOperational: status,
  });
  for (const stage of stages) {
    await emit(
      supabase,
      updated,
      stage.type,
      {
        shipment_id: row.id,
        order_id: row.parent_id,
        order_number: String(row.data.order_number),
        awb: row.data.barcode as string | null,
        status: stage.status,
        previous_status: row.status,
      },
      `:${events.length}`
    );
  }
  return getMerchantTracking(supabase, ctx, shipmentId);
}

export async function getMerchantLabel(supabase: SupabaseClient, ctx: MerchantApiKeyContext, shipmentId: string) {
  const row = await load(supabase, ctx, "shipment", shipmentId);
  if (!row.data.barcode) {
    throw new MerchantApiError(MERCHANT_ERROR_CODES.RESOURCE_NOT_FOUND, "Label file not found.");
  }
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([288, 432]);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText("TEST LABEL", { x: 24, y: 380, size: 26, font: bold, color: rgb(0.78, 0.1, 0.15) });
  page.drawText("Not valid for posting", { x: 24, y: 358, size: 12, font: regular });
  page.drawText(String(row.data.barcode), { x: 24, y: 300, size: 18, font: bold });
  page.drawText(`Order ${String(row.data.order_number)}`, { x: 24, y: 276, size: 12, font: regular });
  page.drawText("Created with the PostBus API in test mode", { x: 24, y: 30, size: 9, font: regular });
  return labelPdfFileResponse(await pdf.save(), `test-label-${row.id}.pdf`, "attachment");
}

export async function clearSandboxData(supabase: SupabaseClient, ctx: MerchantApiKeyContext) {
  // Shipments go with their orders through the parent_id cascade.
  const { data, error } = await supabase
    .from(TABLE)
    .delete()
    .eq("organization_id", ctx.organizationId)
    .eq("kind", "order")
    .select("id");
  if (error) throw storageError();
  return { cleared_orders: data?.length ?? 0 };
}
