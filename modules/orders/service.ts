import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { orIlike } from "@/lib/api/filters";
import { displayOrderSource, STORE_ORDER_COLUMN } from "@/lib/orders/store-order";
import type { OrderStatus } from "@/types/domain";
import type { TenantContext } from "@/lib/api/context";
import type { z } from "zod";
import { extractIndiaMobileDigits } from "@/lib/phone/india-whatsapp";
import type { createOrderSchema, orderListQuery, updateOrderAddressSchema, updateOrderCodSchema, updateOrderWeightsSchema } from "@/modules/orders/schema";
import { parcelServiceCode } from "@/modules/india-post/booking-service";
import { applyManualExtraCodCharge } from "@/modules/orders/extra-cod";
import { paymentStatusFromManualCod, restoreAutoOrderPayment } from "@/modules/orders/cod-amount";
import { isManualCodAmount, roundMoney, settleOrderPayment, shipmentCollectFromOrder } from "@/modules/orders/payment";
import {
  applyShopifyPaymentOverrideStatus,
  mergeShopifyPaymentMetadata,
  shopifyPaymentSnapshotFromMetadata,
} from "@/modules/shopify/payment";
import {
  mapCatalogRows,
  lineDimensionInsert,
  resolveLineFromCatalog,
  resolveManualLine,
  settleResolvedOrderPayment,
  type ResolvedOrderLine,
} from "@/modules/products/order-lines";
import { loadCatalogProducts } from "@/modules/products/service";
import { bookingBoxWeightGrams } from "@/modules/orders/weight";
import { syncOpenShipmentsService } from "@/modules/shipments/service";
import {
  enrichShopifyLineItemImagesFromCache,
  enrichShopifyLineItemImagesInOrders,
} from "@/modules/shopify/orders";
import {
  isAllocatedSequenceNumber,
  isOrderNumberConflict,
  nextPbOrderNumber,
  nextWaPbOrderNumber,
  orderLookup,
  shouldReallocateOnConflict,
} from "@/modules/orders/order-number";
import {
  classifyStoredShippingAddress,
  validationPatchPendingPinCheck,
} from "@/modules/shopify/shipping-contact";
import { storefrontQuoteFromMetadata } from "@/modules/orders/whatsapp-meta";

type CreateInput = z.infer<typeof createOrderSchema> & { status?: OrderStatus };
type OrderActor = Pick<TenantContext, "organizationId"> & { userId?: string | null };
type OrderListQuery = z.infer<typeof orderListQuery>;

export const OPEN_WEIGHT_SHIPMENT_STATUSES = new Set(["DRAFT", "QUEUED", "FAILED", "CANCELLED"]);

// Fingerprint stays off this query until the migration is applied. The other address fields already exist.
const ORDER_LIST_SELECT =
  `storefront_payment:${STORE_ORDER_COLUMN}, ` +
  "id, order_number, source, status, payment_status, total_amount, currency, created_at, source_created_at:metadata->>source_created_at, india_post_service, india_post_estimate_amount, india_post_estimated_at, india_post_estimate_key, parcel_weight_mode, parcel_weight_grams, customers(name, phone), shipping_address:addresses!shipping_address_id(name, phone, line1, line2, line3, city, state, pincode, country, address_validation_status, address_validation_errors), order_line_items(id, title, quantity, weight_grams, image_url, length_cm, width_cm, height_cm, dimension_status), shipments(id, status, barcode, tracking_number, weight_grams, length_cm, width_cm, height_cm, service_code, booked_at, created_at, updated_at, metadata, last_error, last_error_code)";

function wantsOrderCounts(query: OrderListQuery) {
  const value = (query.includeCounts ?? "").toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

function orderDateBoundary(value: string, endOfDay: boolean) {
  if (value.includes("T")) return value;
  return `${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`;
}

function isWhatsAppSource(source?: string | null) {
  return (source ?? "").toUpperCase() === "WHATSAPP";
}

async function nextOrderNumber(supabase: SupabaseClient, organizationId: string, source?: string | null) {
  const whatsapp = isWhatsAppSource(source);
  const rpcName = whatsapp ? "next_wa_pb_order_number" : "next_pb_order_number";
  const valid = whatsapp ? /^WA-PB-\d+$/i : /^PB-\d+$/i;
  const { data, error } = await supabase.rpc(rpcName, {
    p_organization_id: organizationId,
  });
  if (!error && typeof data === "string" && valid.test(data.trim())) {
    return data.trim().toUpperCase();
  }

  const numbers: string[] = [];
  const page = 1000;
  for (let from = 0; from < 50_000; from += page) {
    const query = await supabase
      .from("orders")
      .select("order_number")
      .eq("organization_id", organizationId)
      .range(from, from + page - 1);
    if (query.error) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, query.error.message || error?.message || "Order number failed.");
    }
    const rows = Array.isArray(query.data) ? query.data : query.data ? [query.data] : [];
    for (const row of rows) {
      const value = (row as { order_number?: string }).order_number;
      if (value) numbers.push(value);
    }
    if (rows.length < page) break;
  }
  return whatsapp ? nextWaPbOrderNumber(numbers) : nextPbOrderNumber(numbers);
}

/** Store orders are saved as WHATSAPP, so STORE and WHATSAPP split that source between them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyOrderSourceFilter(builder: any, source: OrderListQuery["source"]) {
  if (!source) return builder;
  if (source === "STORE") return builder.eq("source", "WHATSAPP").not(STORE_ORDER_COLUMN, "is", null);
  if (source === "WHATSAPP") return builder.eq("source", "WHATSAPP").is(STORE_ORDER_COLUMN, null);
  return builder.eq("source", source);
}

type OrderDateRange = "list" | "none" | { from?: string; to?: string };

function applyOrderListFilters(
  // PostgREST filter builders are not exported as a stable public type.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  builder: any,
  ctx: TenantContext,
  query: OrderListQuery,
  dates: OrderDateRange = "list"
) {
  builder = builder.eq("organization_id", ctx.organizationId);
  if (query.status) builder = builder.eq("status", query.status);
  if (query.statuses?.length) builder = builder.in("status", query.statuses);
  builder = applyOrderSourceFilter(builder, query.source);
  if (query.paymentStatus) builder = builder.eq("payment_status", query.paymentStatus);
  if (query.fulfillment === "unfulfilled") builder = builder.in("fulfillment_status", ["UNFULFILLED", "PARTIAL"]);
  const from = dates === "list" ? query.from : dates === "none" ? undefined : dates.from;
  const to = dates === "list" ? query.to : dates === "none" ? undefined : dates.to;
  if (from) builder = builder.gte("created_at", orderDateBoundary(from, false));
  if (to) builder = builder.lte("created_at", orderDateBoundary(to, true));
  if (query.q) {
    const filter = orIlike(["order_number", "source_order_id"], query.q);
    if (filter) builder = builder.or(filter);
  }
  return builder;
}

export function resolveOrderListSort(sort?: OrderListQuery["sort"]) {
  if (sort === "order_number") return { mode: "number" as const, ascending: true };
  if (sort === "-order_number") return { mode: "number" as const, ascending: false };
  if (sort === "created_at") return { mode: "created" as const, ascending: true };
  return { mode: "created" as const, ascending: false };
}

function applyOrderListSort<T extends { order: (column: string, options?: object) => T }>(
  builder: T,
  sort?: OrderListQuery["sort"]
): T {
  const spec = resolveOrderListSort(sort);
  if (spec.mode === "number") {
    return builder
      .order("order_number_sort", { ascending: spec.ascending, nullsFirst: false })
      .order("order_number", { ascending: spec.ascending })
      .order("created_at", { ascending: false });
  }
  return builder.order("created_at", { ascending: spec.ascending });
}

async function countOrders(
  supabase: SupabaseClient,
  ctx: TenantContext,
  query: OrderListQuery,
  dates: OrderDateRange = "list"
) {
  const builder = applyOrderListFilters(
    supabase.from("orders").select("id", { count: "exact", head: true }),
    ctx,
    query,
    dates
  );
  const { count, error } = await builder;
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  return count ?? 0;
}

/** Reads normally also save missing Shopify product images. View-only callers turn that off. */
type OrderReadOptions = { fillImages?: boolean };

export async function listOrders(
  supabase: SupabaseClient,
  ctx: TenantContext,
  query: OrderListQuery,
  { fillImages = true }: OrderReadOptions = {}
) {
  const from = (query.page - 1) * query.pageSize;
  const to = from + query.pageSize - 1;

  const listBuilder = applyOrderListSort(
    applyOrderListFilters(supabase.from("orders").select(ORDER_LIST_SELECT), ctx, query),
    query.sort
  ).range(from, to);

  const includeCounts = wantsOrderCounts(query);
  const [listed, total, all, today, yesterday] = await Promise.all([
    listBuilder,
    countOrders(supabase, ctx, query, "list"),
    includeCounts ? countOrders(supabase, ctx, query, "none") : Promise.resolve(0),
    includeCounts && query.todayFrom && query.todayTo
      ? countOrders(supabase, ctx, query, { from: query.todayFrom, to: query.todayTo })
      : Promise.resolve(0),
    includeCounts && query.yesterdayFrom && query.yesterdayTo
      ? countOrders(supabase, ctx, query, { from: query.yesterdayFrom, to: query.yesterdayTo })
      : Promise.resolve(0),
  ]);

  if (listed.error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, listed.error.message);

  const items = (listed.data ?? []).map(mapOrder);
  if (fillImages) {
    enrichShopifyLineItemImagesFromCache(supabase, ctx.organizationId, items);
    void enrichShopifyLineItemImagesInOrders(supabase, ctx.organizationId, items);
  }

  return {
    items,
    page: query.page,
    pageSize: query.pageSize,
    total,
    ...(includeCounts ? { counts: { all, today, yesterday } } : {}),
  };
}

/** Turn PB-10058 or a blank key into the orders.id uuid before any id filter. */
async function canonicalOrderId(supabase: SupabaseClient, ctx: TenantContext, idOrNumber: string) {
  const lookup = orderLookup(idOrNumber);
  if (!lookup) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");
  if (lookup.column === "id") return lookup.value;
  const { data, error } = await supabase
    .from("orders")
    .select("id")
    .eq("organization_id", ctx.organizationId)
    .eq("order_number", lookup.value)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (!data?.id) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");
  return String(data.id);
}

export async function getOrder(
  supabase: SupabaseClient,
  ctx: TenantContext,
  id: string,
  { fillImages = true }: OrderReadOptions = {}
) {
  const lookup = orderLookup(id);
  if (!lookup) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");
  const { data, error } = await supabase
    .from("orders")
    .select(
      "*, customers(*), shipping_address:addresses!shipping_address_id(*), billing_address:addresses!billing_address_id(*), order_line_items(*), shipments(*), shipping_invoices(id, status, invoice_number, error_message, shipment_id, created_at)"
    )
    .eq("organization_id", ctx.organizationId)
    .eq(lookup.column, lookup.value)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (!data) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");
  const order = mapOrder(data);
  if (fillImages) {
    enrichShopifyLineItemImagesFromCache(supabase, ctx.organizationId, [order]);
    void enrichShopifyLineItemImagesInOrders(supabase, ctx.organizationId, [order]);
  }
  return order;
}

export async function createManualOrder(
  supabase: SupabaseClient,
  ctx: OrderActor,
  input: CreateInput,
  serverResolvedLines?: ResolvedOrderLine[],
  options: { shippingAmount?: number } = {}
) {
  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .insert({
      organization_id: ctx.organizationId,
      name: input.customer.name,
      phone: input.customer.phone,
      email: input.customer.email || null,
    })
    .select()
    .single();
  if (customerError || !customer) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, customerError?.message || "Customer failed.");
  }

  const shipping = await insertAddress(supabase, ctx.organizationId, customer.id, input.shippingAddress);
  const billing =
    input.billingSameAsShipping !== false || !input.billingAddress
      ? shipping
      : await insertAddress(supabase, ctx.organizationId, customer.id, input.billingAddress);

  const productIds = input.lineItems.map((item) => item.productId).filter((id): id is string => Boolean(id));
  const catalog = mapCatalogRows(
    (await loadCatalogProducts(supabase, ctx.organizationId, productIds)) as Array<{
      id: string;
      name: string;
      sku: string;
      price: number | string;
      weight_grams: number;
      active: boolean;
      prepaid_enabled: boolean;
      cod_enabled: boolean;
      cod_advance_percent: number | string | null;
      image_urls?: unknown;
    }>
  );
  const resolvedLines: ResolvedOrderLine[] = serverResolvedLines ?? input.lineItems.map((item) => {
    if (!item.productId) return resolveManualLine(item);
    const product = catalog.get(item.productId);
    if (!product) {
      throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Product not found.");
    }
    return resolveLineFromCatalog(product, item.quantity);
  });
  const subtotal = resolvedLines.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const shippingAmount = roundMoney(options.shippingAmount ?? 0);
  const payment = applyManualExtraCodCharge({
    requestedPaymentStatus: input.paymentStatus,
    settled: settleResolvedOrderPayment({
      lines: resolvedLines,
      paymentStatus: input.paymentStatus,
      amountPaid: input.amountPaid,
      shippingAmount,
    }),
    extraCodCharge: input.extraCodCharge,
  });
  const requestedNumber = input.orderNumber?.trim() || "";
  const keepRequested = Boolean(requestedNumber) && !isAllocatedSequenceNumber(requestedNumber);
  let orderNumber = keepRequested
    ? requestedNumber
    : await nextOrderNumber(supabase, ctx.organizationId, input.source);

  // Later bookings and retries read these from the order, so the seller's own box weight and service live there.
  const boxWeightGrams = input.shipment?.weightGrams;
  const bookingService = parcelServiceCode(input.shipment?.serviceCode);

  const insertOrder = (number: string) =>
    supabase
      .from("orders")
      .insert({
        organization_id: ctx.organizationId,
        source: input.source ?? "MANUAL",
        order_number: number,
        customer_id: customer.id,
        shipping_address_id: shipping.id,
        billing_address_id: billing.id,
        subtotal,
        shipping_amount: shippingAmount,
        total_amount: roundMoney(subtotal + shippingAmount),
        payment_status: payment.paymentStatus,
        amount_paid: payment.amountPaid,
        cod_amount: payment.codAmount,
        extra_cod_charge: payment.extraCodCharge,
        fulfillment_status: "UNFULFILLED",
        status: input.status ?? "READY",
        ...(boxWeightGrams ? { parcel_weight_mode: "manual", parcel_weight_grams: boxWeightGrams } : {}),
        ...(bookingService ? { india_post_service: bookingService } : {}),
        metadata: input.metadata ?? {},
      })
      .select()
      .single();

  let inserted = await insertOrder(orderNumber);
  for (let attempt = 0; attempt < 7; attempt += 1) {
    if (!inserted.error && inserted.data) break;
    if (!isOrderNumberConflict(inserted.error)) break;
    if (!shouldReallocateOnConflict(requestedNumber)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "That order number already exists. Leave it blank or use a different number."
      );
    }
    orderNumber = await nextOrderNumber(supabase, ctx.organizationId, input.source);
    inserted = await insertOrder(orderNumber);
  }

  const { data: order, error: orderError } = inserted;
  if (orderError || !order) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      isOrderNumberConflict(orderError)
        ? "That order number already exists. Leave it blank or use a different number."
        : orderError?.message || "Order failed."
    );
  }

  const { error: itemsError } = await supabase.from("order_line_items").insert(
    resolvedLines.map((item) => ({
      organization_id: ctx.organizationId,
      order_id: order.id,
      product_id: item.productId,
      title: item.title,
      sku: item.sku || null,
      quantity: item.quantity,
      unit_price: item.unitPrice,
      weight_grams: item.weightGrams ?? null,
      image_url: item.imageUrl ?? null,
      ...lineDimensionInsert(item),
    }))
  );
  if (itemsError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, itemsError.message);

  await supabase.from("audit_logs").insert({
    organization_id: ctx.organizationId,
    actor_id: ctx.userId || null,
    action: "order.created",
    entity_type: "order",
    entity_id: order.id,
    after: {
      orderNumber,
      source: input.source ?? "MANUAL",
      paymentStatus: payment.paymentStatus,
      amountPaid: payment.amountPaid,
      codAmount: payment.codAmount,
      extraCodCharge: payment.extraCodCharge,
    },
  });

  try {
    const { scheduleMerchantKnowledgeSync } = await import("@/modules/vachat/knowledge");
    scheduleMerchantKnowledgeSync(supabase, ctx.organizationId);
  } catch {
    // VaChat knowledge is optional; the order should still be created.
  }

  if ((input.source ?? "MANUAL") !== "API") {
    const { publishOrderCreated } = await import("@/modules/webhooks/publish");
    await publishOrderCreated(supabase, {
      organizationId: ctx.organizationId,
      orderId: order.id,
      orderNumber,
      status: input.status ?? "READY",
    });
  }

  return { ...order, createShipment: Boolean(input.createShipment), shipment: input.shipment };
}

function insertAddress(
  supabase: SupabaseClient,
  organizationId: string,
  customerId: string | null,
  address: CreateInput["shippingAddress"]
) {
  const classified = classifyStoredShippingAddress(address);
  return supabase
    .from("addresses")
    .insert({
      organization_id: organizationId,
      customer_id: customerId,
      kind: "shipping",
      name: address.name ?? null,
      phone: address.phone ?? null,
      line1: address.line1,
      line2: address.line2 ?? null,
      line3: address.line3?.trim() || null,
      city: address.city,
      state: address.state,
      pincode: address.pincode,
      country: address.country ?? "IN",
      address_manual_override: true,
      ...validationPatchPendingPinCheck(classified, "manual"),
    })
    .select()
    .single()
    .then(({ data, error }) => {
      if (error || !data) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error?.message || "Address failed.");
      return data;
    });
}

function preferredShipment(shipments: Array<Record<string, unknown>>) {
  const ranked = [...shipments].sort((left, right) =>
    String(right.created_at ?? "").localeCompare(String(left.created_at ?? ""))
  );
  return ranked.find((item) => String(item.status ?? "").toUpperCase() !== "CANCELLED") ?? ranked[0] ?? null;
}

export async function setOrderBookingService(
  supabase: SupabaseClient,
  ctx: TenantContext,
  orderId: string,
  serviceCode: string
) {
  const service = parcelServiceCode(serviceCode);
  if (!service) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose Speed Post parcel or Business Parcel.");
  }
  orderId = await canonicalOrderId(supabase, ctx, orderId);
  const { data, error } = await supabase
    .from("orders")
    .update({ india_post_service: service })
    .eq("organization_id", ctx.organizationId)
    .eq("id", orderId)
    .select("id")
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (!data) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");

  const { data: shipments, error: shipmentError } = await supabase
    .from("shipments")
    .select("id")
    .eq("organization_id", ctx.organizationId)
    .eq("order_id", orderId)
    .in("status", ["DRAFT", "QUEUED", "FAILED"]);
  if (shipmentError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, shipmentError.message);
  await syncOpenShipmentsService(
    supabase,
    ctx.organizationId,
    (shipments ?? []).map((item) => item.id as string),
    service
  );
  return { id: orderId, indiaPostService: service };
}

export async function updateOrderWeights(
  supabase: SupabaseClient,
  ctx: TenantContext,
  orderId: string,
  input: z.infer<typeof updateOrderWeightsSchema>
) {
  orderId = await canonicalOrderId(supabase, ctx, orderId);
  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id")
    .eq("organization_id", ctx.organizationId)
    .eq("id", orderId)
    .maybeSingle();
  if (orderError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, orderError.message);
  if (!order) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");

  const { data: shipments, error: shipmentError } = await supabase
    .from("shipments")
    .select("id, status")
    .eq("organization_id", ctx.organizationId)
    .eq("order_id", orderId);
  if (shipmentError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, shipmentError.message);
  const shipmentRows = (shipments ?? []) as Array<{ id: string; status?: string | null }>;
  const locked = shipmentRows.some((row) => !OPEN_WEIGHT_SHIPMENT_STATUSES.has((row.status ?? "").toUpperCase()));
  if (locked) {
    throw new AppError(ERROR_CODES.CONFLICT, "Weight is locked after India Post booking.");
  }

  const { data: lines, error: lineError } = await supabase
    .from("order_line_items")
    .select("id")
    .eq("organization_id", ctx.organizationId)
    .eq("order_id", orderId);
  if (lineError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, lineError.message);
  const lineIds = new Set((lines ?? []).map((row) => row.id as string));
  for (const item of input.lineItems) {
    if (!lineIds.has(item.id)) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "One of the products is not on this order.");
    }
  }

  for (const item of input.lineItems) {
    const { error } = await supabase
      .from("order_line_items")
      .update({
        weight_grams: item.weightGrams > 0 ? item.weightGrams : null,
        weight_edited: (item.weightMode ?? "manual") === "manual",
      })
      .eq("organization_id", ctx.organizationId)
      .eq("order_id", orderId)
      .eq("id", item.id);
    if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  }

  const parcelWeightGrams = input.parcelWeightMode === "manual" ? input.parcelWeightGrams ?? null : null;
  const { error: weightError } = await supabase
    .from("orders")
    .update({
      parcel_weight_mode: input.parcelWeightMode,
      parcel_weight_grams: parcelWeightGrams,
    })
    .eq("organization_id", ctx.organizationId)
    .eq("id", orderId);
  if (weightError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, weightError.message);

  const boxWeight = bookingBoxWeightGrams({
    parcelWeightMode: input.parcelWeightMode,
    parcelWeightGrams,
    lineItems: input.lineItems,
  });
  const openIds = shipmentRows
    .filter((row) => ["DRAFT", "QUEUED", "FAILED"].includes((row.status ?? "").toUpperCase()))
    .map((row) => row.id);
  if (openIds.length) {
    const { error } = await supabase
      .from("shipments")
      .update({ weight_grams: boxWeight })
      .eq("organization_id", ctx.organizationId)
      .in("id", openIds);
    if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  }

  return getOrder(supabase, ctx, orderId);
}

export async function updateOrderCodAmount(
  supabase: SupabaseClient,
  ctx: TenantContext,
  orderId: string,
  input: z.infer<typeof updateOrderCodSchema>
) {
  orderId = await canonicalOrderId(supabase, ctx, orderId);
  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, source, payment_status, total_amount, amount_paid, cod_amount, metadata")
    .eq("organization_id", ctx.organizationId)
    .eq("id", orderId)
    .maybeSingle();
  if (orderError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, orderError.message);
  if (!order) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");

  const { data: shipments, error: shipmentError } = await supabase
    .from("shipments")
    .select("id, status, booked_at")
    .eq("organization_id", ctx.organizationId)
    .eq("order_id", orderId);
  if (shipmentError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, shipmentError.message);
  const shipmentRows = (shipments ?? []) as Array<{ id: string; status?: string | null; booked_at?: string | null }>;
  const locked = shipmentRows.some((row) => !OPEN_WEIGHT_SHIPMENT_STATUSES.has((row.status ?? "").toUpperCase()));
  if (locked) {
    throw new AppError(ERROR_CODES.CONFLICT, "Remaining COD is locked after India Post booking.");
  }

  const paid = roundMoney(Number(order.amount_paid ?? 0) || 0);
  const settled =
    input.mode === "manual"
      ? {
          paymentStatus: paymentStatusFromManualCod(paid, roundMoney(input.codAmount ?? 0)),
          amountPaid: paid,
          codAmount: roundMoney(input.codAmount ?? 0),
        }
      : restoreAutoOrderPayment(order);

  const { error: updateError } = await supabase
    .from("orders")
    .update({
      cod_amount_mode: input.mode,
      payment_status: settled.paymentStatus,
      amount_paid: settled.amountPaid,
      cod_amount: settled.codAmount,
    })
    .eq("organization_id", ctx.organizationId)
    .eq("id", orderId);
  if (updateError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, updateError.message);

  const collect = shipmentCollectFromOrder({
    payment_status: settled.paymentStatus,
    total_amount: order.total_amount,
    amount_paid: settled.amountPaid,
    cod_amount: settled.codAmount,
  });
  const openIds = shipmentRows
    .filter((row) => OPEN_WEIGHT_SHIPMENT_STATUSES.has((row.status ?? "").toUpperCase()) && !row.booked_at)
    .map((row) => row.id);
  if (openIds.length) {
    const { error } = await supabase
      .from("shipments")
      .update({ payment_mode: collect.payment_mode, cod_amount: collect.cod_amount })
      .eq("organization_id", ctx.organizationId)
      .in("id", openIds)
      .is("booked_at", null);
    if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  }

  return getOrder(supabase, ctx, orderId);
}

export async function updateOrderShippingAddress(
  supabase: SupabaseClient,
  ctx: TenantContext,
  orderId: string,
  input: z.infer<typeof updateOrderAddressSchema>
) {
  orderId = await canonicalOrderId(supabase, ctx, orderId);
  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, customer_id, shipping_address_id")
    .eq("organization_id", ctx.organizationId)
    .eq("id", orderId)
    .maybeSingle();
  if (orderError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, orderError.message);
  if (!order) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");

  const { data: shipments, error: shipmentError } = await supabase
    .from("shipments")
    .select("id, status")
    .eq("organization_id", ctx.organizationId)
    .eq("order_id", orderId);
  if (shipmentError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, shipmentError.message);
  const locked = ((shipments ?? []) as Array<{ status?: string | null }>).some(
    (row) => !OPEN_WEIGHT_SHIPMENT_STATUSES.has((row.status ?? "").toUpperCase())
  );
  if (locked) {
    throw new AppError(ERROR_CODES.CONFLICT, "Address is locked after India Post booking.");
  }

  const phone = input.phone ? extractIndiaMobileDigits(input.phone) ?? input.phone : null;
  const name = input.name?.trim() || null;
  if (order.shipping_address_id && input.expectedFingerprint) {
    const { data: current, error: currentError } = await supabase
      .from("addresses")
      .select("address_validation_fingerprint")
      .eq("id", order.shipping_address_id)
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();
    if (currentError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, currentError.message);
    const storedFingerprint = (current as { address_validation_fingerprint?: string | null } | null)?.address_validation_fingerprint;
    if (storedFingerprint && storedFingerprint !== input.expectedFingerprint) {
      throw new AppError(ERROR_CODES.CONFLICT, "This address was changed. Reload and review it again.");
    }
  }
  const classified = classifyStoredShippingAddress({
    name,
    phone,
    line1: input.line1,
    line2: input.line2,
    line3: input.line3,
    city: input.city,
    state: input.state,
    pincode: input.pincode,
    country: input.country ?? "IN",
  });
  const fields = {
    name,
    phone,
    line1: input.line1,
    line2: input.line2 ?? null,
    line3: input.line3 ?? null,
    city: input.city,
    state: input.state,
    pincode: input.pincode,
    country: input.country ?? "IN",
    address_manual_override: true,
    ...validationPatchPendingPinCheck(classified, "manual"),
  };

  if (order.shipping_address_id) {
    const { error } = await supabase
      .from("addresses")
      .update(fields)
      .eq("id", order.shipping_address_id)
      .eq("organization_id", ctx.organizationId);
    if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  } else {
    const shipping = await insertAddress(
      supabase,
      ctx.organizationId,
      (order.customer_id as string | null) ?? null,
      { ...input, name: name ?? undefined, phone: phone ?? undefined }
    );
    const { error } = await supabase
      .from("orders")
      .update({ shipping_address_id: shipping.id })
      .eq("id", orderId)
      .eq("organization_id", ctx.organizationId);
    if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  }

  if (order.customer_id && (name || phone)) {
    const { error } = await supabase
      .from("customers")
      .update({
        ...(name ? { name } : {}),
        ...(phone ? { phone } : {}),
      })
      .eq("id", order.customer_id)
      .eq("organization_id", ctx.organizationId);
    if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  }

  await supabase.from("audit_logs").insert({
    organization_id: ctx.organizationId,
    actor_id: ctx.userId || null,
    action: "order.shipping_address_updated",
    entity_type: "order",
    entity_id: orderId,
    after: { pincode: input.pincode, city: input.city, state: input.state, phone, name },
  });

  return getOrder(supabase, ctx, orderId);
}

async function editableShippingAddress(supabase: SupabaseClient, ctx: TenantContext, orderId: string) {
  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, customer_id, shipping_address_id")
    .eq("organization_id", ctx.organizationId)
    .eq("id", orderId)
    .maybeSingle();
  if (orderError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, orderError.message);
  if (!order?.shipping_address_id) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "This order has no shipping address.");
  const { data: shipments, error: shipmentError } = await supabase
    .from("shipments")
    .select("id, status")
    .eq("organization_id", ctx.organizationId)
    .eq("order_id", orderId);
  if (shipmentError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, shipmentError.message);
  const locked = ((shipments ?? []) as Array<{ status?: string | null }>).some(
    (row) => !OPEN_WEIGHT_SHIPMENT_STATUSES.has((row.status ?? "").toUpperCase())
  );
  if (locked) throw new AppError(ERROR_CODES.CONFLICT, "Address is locked after India Post booking.");
  const { data: address, error: addressError } = await supabase
    .from("addresses")
    .select("*")
    .eq("id", order.shipping_address_id)
    .eq("organization_id", ctx.organizationId)
    .maybeSingle();
  if (addressError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, addressError.message);
  if (!address) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Shipping address not found.");
  return { order, address: address as Record<string, unknown> };
}

export async function restoreOrderShippingAddress(supabase: SupabaseClient, ctx: TenantContext, orderId: string) {
  orderId = await canonicalOrderId(supabase, ctx, orderId);
  const { address } = await editableShippingAddress(supabase, ctx, orderId);
  const original = address.original_shipping;
  if (!original || typeof original !== "object") {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "No original Shopify address is stored for this order.");
  }
  const source = original as Record<string, unknown>;
  const text = (key: string) => (typeof source[key] === "string" ? source[key] : "");
  const restored = {
    name: text("name") || null,
    phone: text("phone") || null,
    original_phone: text("phone") || null,
    line1: text("address1"),
    line2: text("address2") || null,
    line3: null as string | null,
    city: text("city"),
    state: text("province"),
    pincode: text("zip"),
    country: text("country") || "IN",
  };
  const classified = classifyStoredShippingAddress(restored);
  const { error } = await supabase
    .from("addresses")
    .update({
      ...restored,
      address_manual_override: true,
      ...validationPatchPendingPinCheck(classified, "restore"),
    })
    .eq("id", address.id)
    .eq("organization_id", ctx.organizationId);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  return getOrder(supabase, ctx, orderId);
}

export async function acceptOrderShippingAddress(supabase: SupabaseClient, ctx: TenantContext, orderId: string) {
  orderId = await canonicalOrderId(supabase, ctx, orderId);
  const { address } = await editableShippingAddress(supabase, ctx, orderId);
  const classified = classifyStoredShippingAddress(address);
  if (classified.status !== "READY") {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      classified.status === "INVALID"
        ? "Invalid shipping details still need a correction before they can be accepted."
        : "This address still needs review before it can be accepted for booking."
    );
  }
  let query = supabase
    .from("addresses")
    .update({
      address_manual_override: true,
      ...validationPatchPendingPinCheck(classified, "manual"),
    })
    .eq("id", address.id)
    .eq("organization_id", ctx.organizationId);
  if (address.address_normalized_at) {
    query = query.eq("address_normalized_at", address.address_normalized_at);
  }
  const { data, error } = await query.select("id").maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (!data) throw new AppError(ERROR_CODES.CONFLICT, "This address was changed. Reload and review it again.");
  return getOrder(supabase, ctx, orderId);
}

export async function revalidateOrderShippingAddress(supabase: SupabaseClient, ctx: TenantContext, orderId: string) {
  orderId = await canonicalOrderId(supabase, ctx, orderId);
  const { order, address } = await editableShippingAddress(supabase, ctx, orderId);
  const override = address.address_manual_override === true;
  const unknownProvenance = address.address_manual_override == null;
  if (override || unknownProvenance) {
    const classified = classifyStoredShippingAddress(address);
    const { error } = await supabase
      .from("addresses")
      .update({
        address_manual_override: override ? true : null,
        ...validationPatchPendingPinCheck(classified, "revalidate"),
      })
      .eq("id", address.id)
      .eq("organization_id", ctx.organizationId);
    if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
    return getOrder(supabase, ctx, orderId);
  }

  const original = address.original_shipping;
  const source = original && typeof original === "object" ? (original as Record<string, unknown>) : null;
  const text = (row: Record<string, unknown>, key: string) => (typeof row[key] === "string" ? row[key] : "");
  const { normalizeShopifyShipping, shopifyAddressPersistence } = await import("@/modules/shopify/shipping-contact");
  let contact = normalizeShopifyShipping({
    shipping_address: source
      ? {
          name: text(source, "name"),
          first_name: text(source, "first_name"),
          last_name: text(source, "last_name"),
          phone: text(source, "phone"),
          company: text(source, "company"),
          address1: text(source, "address1"),
          address2: text(source, "address2"),
          city: text(source, "city"),
          province: text(source, "province"),
          zip: text(source, "zip"),
          country: text(source, "country"),
        }
      : {
          name: text(address, "name"),
          phone: text(address, "phone"),
          address1: text(address, "line1"),
          address2: text(address, "line2"),
          city: text(address, "city"),
          province: text(address, "state"),
          zip: text(address, "pincode"),
          country: text(address, "country"),
        },
  });
  if (contact.needsAi) {
    try {
      const { maybeAiNormalizeShipping } = await import("@/modules/shopify/address-ai");
      contact = await maybeAiNormalizeShipping(contact, {
        supabase,
        organizationId: ctx.organizationId,
      });
    } catch {
      // Keep the deterministic result when OpenRouter is unavailable.
    }
  }
  const saved = shopifyAddressPersistence(contact, undefined, new Date().toISOString(), { manualOverride: false });
  const { error } = await supabase
    .from("addresses")
    .update(saved)
    .eq("id", address.id)
    .eq("organization_id", ctx.organizationId)
    .eq("address_manual_override", false);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (order.customer_id && (contact.name || contact.phone)) {
    await supabase
      .from("customers")
      .update({
        ...(contact.name ? { name: contact.name } : {}),
        ...(contact.phone ? { phone: contact.phone } : {}),
      })
      .eq("id", order.customer_id)
      .eq("organization_id", ctx.organizationId);
  }
  return getOrder(supabase, ctx, orderId);
}

function mappedAddress(address: Record<string, unknown> | null) {
  if (!address) return null;
  const phone = typeof address.phone === "string" ? extractIndiaMobileDigits(address.phone) ?? address.phone : address.phone;
  return { ...address, phone };
}

function mapOrder(row: Record<string, unknown>) {
  const customer = row.customers as { name?: string; phone?: string; email?: string } | null;
  const items = (row.order_line_items as Array<Record<string, unknown>> | undefined) ?? [];
  const shipments = (row.shipments as Array<Record<string, unknown>> | undefined) ?? [];
  const invoicesRaw = row.shipping_invoices;
  const invoices = Array.isArray(invoicesRaw)
    ? invoicesRaw
    : invoicesRaw && typeof invoicesRaw === "object"
      ? [invoicesRaw as Record<string, unknown>]
      : [];
  return {
    ...row,
    sourceLabel: displayOrderSource(row),
    orderNumber: row.order_number,
    paymentStatus: row.payment_status,
    fulfillmentStatus: row.fulfillment_status,
    totalAmount: row.total_amount,
    amountPaid: row.amount_paid,
    amount_paid: row.amount_paid,
    codAmount: row.cod_amount,
    cod_amount: row.cod_amount,
    extraCodCharge: row.extra_cod_charge ?? 0,
    extra_cod_charge: row.extra_cod_charge ?? 0,
    codAmountMode: isManualCodAmount(row.cod_amount_mode) ? "manual" : "auto",
    cod_amount_mode: isManualCodAmount(row.cod_amount_mode) ? "manual" : "auto",
    createdAt: row.created_at,
    // When the customer ordered in the source store; null until the order is next imported.
    sourceCreatedAt: row.source_created_at ?? null,
    indiaPostService: row.india_post_service ?? null,
    indiaPostEstimateAmount: row.india_post_estimate_amount ?? null,
    india_post_estimate_amount: row.india_post_estimate_amount ?? null,
    indiaPostEstimatedAt: row.india_post_estimated_at ?? null,
    india_post_estimated_at: row.india_post_estimated_at ?? null,
    indiaPostEstimateKey: row.india_post_estimate_key ?? null,
    india_post_estimate_key: row.india_post_estimate_key ?? null,
    parcelWeightMode: row.parcel_weight_mode ?? "auto",
    parcelWeightGrams: row.parcel_weight_grams ?? null,
    customer: customer
      ? {
          name: customer.name,
          phone: extractIndiaMobileDigits(customer.phone) ?? customer.phone,
          email: customer.email,
        }
      : null,
    customerName: customer?.name ?? null,
    lineItems: items.map((item) => ({
      ...item,
      imageUrl: (item.imageUrl ?? item.image_url) as string | null,
      image_url: (item.image_url ?? item.imageUrl) as string | null,
    })),
    items: items.reduce((sum, item) => sum + Number(item.quantity ?? 0), 0),
    shipment: preferredShipment(shipments),
    invoice: invoices[0]
      ? {
          id: invoices[0].id,
          status: invoices[0].status,
          invoiceNumber: invoices[0].invoice_number,
          invoice_number: invoices[0].invoice_number,
          errorMessage: invoices[0].error_message,
        }
      : null,
    shippingAddress: mappedAddress(
      (row.shipping_address as Record<string, unknown> | null) ??
        (row.addresses as Record<string, unknown> | null) ??
        null
    ),
    billingAddress: mappedAddress((row.billing_address as Record<string, unknown> | null) ?? null),
  };
}

export async function exportOrdersCsv(
  supabase: SupabaseClient,
  ctx: TenantContext,
  query: z.infer<typeof orderListQuery>
) {
  let builder = applyOrderListSort(
    supabase
      .from("orders")
      .select("order_number, source, status, total_amount, payment_status, created_at, customers(name)")
      .eq("organization_id", ctx.organizationId),
    query.sort
  ).limit(5000);
  if (query.status) builder = builder.eq("status", query.status);
  builder = applyOrderSourceFilter(builder, query.source);
  if (query.paymentStatus) builder = builder.eq("payment_status", query.paymentStatus);
  if (query.from) builder = builder.gte("created_at", orderDateBoundary(query.from, false));
  if (query.to) builder = builder.lte("created_at", orderDateBoundary(query.to, true));
  if (query.q) {
    const filter = orIlike(["order_number", "source_order_id"], query.q);
    if (filter) builder = builder.or(filter);
  }
  const { data, error } = await builder;
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  const header = "order_number,source,status,total_amount,payment_status,customer,created_at";
  const lines = (data ?? []).map((row) => {
    const customer = row.customers as { name?: string } | null;
    return [
      row.order_number,
      row.source,
      row.status,
      row.total_amount,
      row.payment_status,
      customer?.name ?? "",
      row.created_at,
    ]
      .map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`)
      .join(",");
  });
  return [header, ...lines].join("\n");
}

export async function confirmWhatsAppOrder(
  supabase: SupabaseClient,
  ctx: TenantContext,
  orderId: string,
  input: {
    paymentType: "PREPAID" | "COD";
    amount: number;
    customerName?: string;
    phone?: string;
    line1?: string;
    line2?: string;
    city?: string;
    state?: string;
    pincode?: string;
    lineItems?: Array<{ title: string; sku?: string; quantity: number; unitPrice: number; weightGrams?: number }>;
  }
) {
  orderId = await canonicalOrderId(supabase, ctx, orderId);
  const { data: order, error } = await supabase
    .from("orders")
    .select("id, source, status, payment_status, customer_id, shipping_address_id, metadata, total_amount, shipping_amount")
    .eq("organization_id", ctx.organizationId)
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (!order) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");
  if (order.source !== "WHATSAPP") {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "This is not a WhatsApp order.");
  }
  if (order.status !== "IMPORTED" || order.payment_status !== "PENDING") {
    throw new AppError(ERROR_CODES.CONFLICT, "This WhatsApp order has already been confirmed.");
  }

  const { data: existingLines, error: linesError } = await supabase
    .from("order_line_items")
    .select("id, product_id, title, sku, quantity, unit_price, weight_grams, image_url")
    .eq("organization_id", ctx.organizationId)
    .eq("order_id", orderId);
  if (linesError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, linesError.message);
  const savedShipping = roundMoney(Number(order.shipping_amount ?? 0));
  // Checkout saves the ordered items on every store order. metadata.storefront alone is not enough:
  // a customer replying YES to a collection link order adds that key too (mergeWhatsappLifecycle).
  const isStoreOrder = savedShipping > 0 || Boolean(storefrontQuoteFromMetadata(order.metadata).items?.length);
  // Store order lines stay even if a product was deleted since.
  const catalogLines = (existingLines ?? []).filter((line) => line.product_id || isStoreOrder);
  const keepCatalog = catalogLines.length > 0;

  const lineItems =
    keepCatalog
      ? catalogLines.map((line) => ({
          title: String(line.title),
          sku: (line.sku as string | null) ?? undefined,
          quantity: Number(line.quantity),
          unitPrice: Number(line.unit_price),
          weightGrams: line.weight_grams == null ? undefined : Number(line.weight_grams),
        }))
      : input.lineItems && input.lineItems.length > 0
        ? input.lineItems
        : [{ title: "WhatsApp order", quantity: 1, unitPrice: input.amount }];

  const subtotal = lineItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  // Lines typed by the merchant are the whole total, so delivery is only added to the saved ones.
  const shippingAmount = keepCatalog ? savedShipping : 0;
  const total = roundMoney(subtotal + shippingAmount);

  const payment =
    input.amount >= total && total > 0
      ? settleOrderPayment({ paymentStatus: "PAID", totalAmount: total })
      : settleOrderPayment({
          paymentStatus: input.amount > 0 ? "PARTIAL" : "COD",
          totalAmount: total,
          amountPaid: input.amount > 0 ? input.amount : undefined,
        });

  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({
      subtotal,
      shipping_amount: shippingAmount,
      total_amount: total,
      payment_status: payment.paymentStatus,
      amount_paid: payment.amountPaid,
      cod_amount: payment.codAmount,
      status: "READY",
    })
    .eq("id", orderId)
    .eq("organization_id", ctx.organizationId)
    .eq("status", "IMPORTED")
    .eq("payment_status", "PENDING")
    .select()
    .maybeSingle();
  if (updateError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, updateError.message);
  if (!updated) throw new AppError(ERROR_CODES.CONFLICT, "This WhatsApp order has already been confirmed.");

  if (!keepCatalog) {
    await supabase.from("order_line_items").delete().eq("order_id", orderId).eq("organization_id", ctx.organizationId);
    const { error: itemsError } = await supabase.from("order_line_items").insert(
      lineItems.map((item) => ({
        organization_id: ctx.organizationId,
        order_id: orderId,
        title: item.title,
        sku: item.sku || null,
        quantity: item.quantity,
        unit_price: item.unitPrice,
        weight_grams: item.weightGrams ?? null,
      }))
    );
    if (itemsError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, itemsError.message);
  }

  if (order.customer_id && (input.customerName || input.phone)) {
    await supabase
      .from("customers")
      .update({
        ...(input.customerName ? { name: input.customerName.trim() } : {}),
        ...(input.phone ? { phone: input.phone } : {}),
      })
      .eq("id", order.customer_id)
      .eq("organization_id", ctx.organizationId);
  }
  if (order.shipping_address_id && (input.line1 || input.city || input.state || input.pincode)) {
    await supabase
      .from("addresses")
      .update({
        ...(input.customerName ? { name: input.customerName.trim() } : {}),
        ...(input.phone ? { phone: input.phone } : {}),
        ...(input.line1 ? { line1: input.line1.trim() } : {}),
        ...(input.line2 !== undefined ? { line2: input.line2?.trim() || null } : {}),
        ...(input.city ? { city: input.city.trim() } : {}),
        ...(input.state ? { state: input.state.trim() } : {}),
        ...(input.pincode ? { pincode: input.pincode.trim() } : {}),
        address_validation_status: null,
        address_validation_fingerprint: null,
        address_review_required: true,
      })
      .eq("id", order.shipping_address_id)
      .eq("organization_id", ctx.organizationId);
  }

  await supabase.from("audit_logs").insert({
    organization_id: ctx.organizationId,
    actor_id: ctx.userId || null,
    action: "order.whatsapp_confirmed",
    entity_type: "order",
    entity_id: orderId,
    after: { paymentType: input.paymentType, amount: input.amount },
  });

  return updated;
}

export async function confirmShopifyPayment(
  supabase: SupabaseClient,
  ctx: TenantContext,
  orderId: string,
  paymentType: "PREPAID" | "COD"
) {
  orderId = await canonicalOrderId(supabase, ctx, orderId);
  const { data: order, error } = await supabase
    .from("orders")
    .select("id, source, payment_status, total_amount, metadata")
    .eq("organization_id", ctx.organizationId)
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (!order) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");
  if (order.source !== "SHOPIFY") {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "This is not a Shopify order.");
  }
  if (String(order.payment_status).toUpperCase() !== "PENDING") {
    throw new AppError(ERROR_CODES.CONFLICT, "This Shopify order is not waiting for payment confirmation.");
  }

  const total = Number(order.total_amount ?? 0);
  const settled = settleOrderPayment({
    paymentStatus: applyShopifyPaymentOverrideStatus(paymentType),
    totalAmount: total,
  });
  const stored = shopifyPaymentSnapshotFromMetadata(order.metadata);
  const override = { kind: paymentType, actorId: ctx.userId || null, at: new Date().toISOString() };
  const metadata = mergeShopifyPaymentMetadata(order.metadata, {
    financialStatus: stored?.financialStatus ?? "pending",
    gateways: stored?.gateways ?? [],
    sourceName: stored?.sourceName ?? null,
    outstanding: stored?.outstanding ?? null,
    updatedAt: stored?.updatedAt ?? new Date().toISOString(),
    reason: `merchant_override:${paymentType.toLowerCase()}`,
    collectionMode: paymentType,
    override,
    bookingConflict: stored?.bookingConflict ?? null,
  });

  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({
      payment_status: settled.paymentStatus,
      amount_paid: settled.amountPaid,
      cod_amount: settled.codAmount,
      metadata,
    })
    .eq("id", orderId)
    .eq("organization_id", ctx.organizationId)
    .eq("source", "SHOPIFY")
    .eq("payment_status", "PENDING")
    .select()
    .maybeSingle();
  if (updateError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, updateError.message);
  if (!updated) throw new AppError(ERROR_CODES.CONFLICT, "This Shopify order is not waiting for payment confirmation.");

  const collect = shipmentCollectFromOrder(updated);
  const { error: shipmentError } = await supabase
    .from("shipments")
    .update({ payment_mode: collect.payment_mode, cod_amount: collect.cod_amount })
    .eq("organization_id", ctx.organizationId)
    .eq("order_id", orderId)
    .in("status", ["DRAFT", "FAILED"])
    .is("booked_at", null);
  if (shipmentError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, shipmentError.message);

  await supabase.from("audit_logs").insert({
    organization_id: ctx.organizationId,
    actor_id: ctx.userId || null,
    action: "order.shopify_payment_confirmed",
    entity_type: "order",
    entity_id: orderId,
    after: {
      paymentType,
      paymentStatus: settled.paymentStatus,
      collectionMode: paymentType,
      capturedPayment: false,
    },
  });

  return getOrder(supabase, ctx, orderId);
}
