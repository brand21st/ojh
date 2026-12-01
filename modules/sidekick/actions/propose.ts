import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { can, type TenantContext } from "@/lib/api/context";
import { AppError } from "@/lib/api/errors";
import { commercePendingBookingBlocked } from "@/lib/dashboard/records";
import { QUEUE_ACTION_MAX_ITEMS } from "@/modules/booking-queue/actions";
import { assertBookingQueueEnabled, listQueueItems } from "@/modules/booking-queue/service";
import { evaluateOwnedBookingRetry, FORCE_BOOK_ROLES, FORCE_RETRY_BATCH_MAX } from "@/modules/india-post/booking-force-retry";
import { bookingForceRetryEnabled } from "@/modules/india-post/booking-recovery";
import { updateOrderAddressSchema } from "@/modules/orders/schema";
import { OPEN_WEIGHT_SHIPMENT_STATUSES } from "@/modules/orders/service";
import { createPendingAction, type ActionPreview } from "@/modules/sidekick/actions/store";
import { sidekickTool, type SidekickCtx } from "@/modules/sidekick/context";
import { routePlanRefusal } from "@/modules/sidekick/gates";
import { queueItemForOrder, resolveOrder } from "@/modules/sidekick/tools/order-resolver";
import { walletEnabled } from "@/modules/wallet/constants";
import { loadRechargeLimits } from "@/modules/wallet/recharge";
import { quoteRecharge, validateRechargeAmount } from "@/modules/wallet/recharge-quote";

/**
 * Propose-only action tools. Each one checks permission, reads what it needs through the
 * merchant's own client, and stores a pending action for the Confirm/Cancel card. None of them
 * changes merchant data: the only write is the sidekick_pending_actions row (service role).
 * One accepted exception: listQueueItems (book ready orders) first runs syncIfPossible, the same
 * service-role queue/shipment reconciliation the Booking queue page triggers on every load.
 * Business refusals come back as { error }, never as a throw.
 */

type Row = Record<string, unknown>;

const RETRY_MAX_ORDERS = 50;
const FIX_FIRST = "Fix the order details first";
const TOO_MANY = "Too many at once — ask again for the rest";
/**
 * Error codes that mean "fix the order before retrying". Source: the local-validation and
 * contract entries of NEVER_SUBMITTED_CODES in modules/india-post/booking-retry-eligibility.ts
 * (raised before India Post is called). The eligibility check allows a requeue for these, but a
 * retry without changing the order fails the same way, so Sidekick skips them.
 */
export const RETRY_FIX_FIRST_CODES: ReadonlySet<string> = new Set([
  "VALIDATION_ERROR",
  "INVALID_CONTRACT",
  "INVALID_PINCODE",
  "INVALID_ADDRESS",
  "INVALID_WEIGHT",
  "INVALID_DIMENSIONS",
  "MISSING_MANDATORY_FIELD",
]);
const ADDRESS_LOCKED = "Address is locked after India Post booking.";
const QUEUE_PAGE_SIZE = 100;
const PREVIEW_ITEMS_MAX = 50;

function str(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const s = String(value).trim();
  return s ? s : undefined;
}

function orderLabel(order: Row, fallback: string) {
  return str(order.orderNumber) ?? str(order.order_number) ?? fallback;
}

function rupees(paise: number) {
  return `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Permission gates shared by the proposal (here) and the confirm step (execute.ts), so a
 * confirmation is re-checked against the confirming user's permissions as of now.
 * Each returns a merchant-readable refusal, or null when allowed.
 */
export function retryBookingsRefusal(tenant: TenantContext): string | null {
  if (!FORCE_BOOK_ROLES.has(String(tenant.role ?? "").toUpperCase())) {
    return "Only the owner or an admin can retry bookings.";
  }
  // The role alone is not enough: an owner/admin can have permissions switched off. Same gates
  // as the Orders page (orders.write) and POST shipments/retry-booking (shipments.write).
  if (!can(tenant, "orders.write") || !can(tenant, "shipments.write")) {
    return "You do not have permission to retry bookings.";
  }
  if (!bookingForceRetryEnabled()) return "Retry booking is turned off for this workspace.";
  return null;
}

export function bookReadyOrdersRefusal(tenant: TenantContext): string | null {
  // POST booking-queue/dispatch requires shipments.write (lib/api/v1-permissions.ts), so the card
  // is only offered to someone whose confirm would be allowed.
  if (!can(tenant, "orders.write") || !can(tenant, "shipments.write")) return "You do not have permission to book orders.";
  try {
    assertBookingQueueEnabled(tenant);
  } catch (error) {
    if (error instanceof AppError) return error.message;
    throw error;
  }
  return null;
}

/**
 * The plan gate dispatchTenantRoutes applies to POST booking-queue/dispatch (lockedFeatureForApi ->
 * bulk), with the same upgrade message. Shared with the confirm step.
 */
export function bookReadyOrdersPlanRefusal(supabase: SupabaseClient, tenant: TenantContext) {
  return routePlanRefusal(supabase, tenant, "POST", "booking-queue/dispatch");
}

export function fixOrderAddressRefusal(tenant: TenantContext): string | null {
  return can(tenant, "orders.write") ? null : "You do not have permission to edit orders.";
}

export function walletRechargeRefusal(tenant: TenantContext): string | null {
  if (!walletEnabled()) return "The wallet is not available for this workspace.";
  if (!can(tenant, "org.billing")) return "Only members with billing access can recharge the wallet.";
  return null;
}

async function proposeRetryBookings(ctx: SidekickCtx, inputs: string[]) {
  const refusal = retryBookingsRefusal(ctx.tenant);
  if (refusal) return { error: refusal };

  const org = ctx.tenant.organizationId;
  const items: ActionPreview["items"] = [];
  const skipped: ActionPreview["skipped"] = [];
  const shipmentIds: string[] = [];
  const orderIds: string[] = [];
  const seen = new Set<string>();

  for (const input of [...new Set(inputs.map((value) => value.trim()))]) {
    const resolved = await resolveOrder(ctx, input);
    if ("error" in resolved) {
      skipped.push({ label: input, reason: resolved.error });
      continue;
    }
    const order = resolved.order;
    const label = orderLabel(order, input);
    const shipment = (order.shipment as Row | null) ?? null;
    const shipmentId = str(shipment?.id);
    if (!shipmentId) {
      skipped.push({ label, reason: "This order has no India Post shipment to retry." });
      continue;
    }
    if (seen.has(shipmentId)) continue;
    seen.add(shipmentId);
    if (commercePendingBookingBlocked(order)) {
      skipped.push({ label, reason: "Payment must be confirmed as Prepaid or COD before booking." });
      continue;
    }
    const decision = await evaluateOwnedBookingRetry(ctx.supabase, org, shipmentId);
    if (!decision.eligible) {
      skipped.push({ label, reason: decision.reason });
      continue;
    }
    if (RETRY_FIX_FIRST_CODES.has(String(shipment?.last_error_code ?? "").toUpperCase())) {
      skipped.push({ label, reason: FIX_FIRST });
      continue;
    }
    // Contract with the executor: forceRetryBookingBatch handles at most FORCE_RETRY_BATCH_MAX
    // shipments and silently drops the rest, so the overflow is skipped here, visibly.
    if (shipmentIds.length >= FORCE_RETRY_BATCH_MAX) {
      skipped.push({ label, reason: TOO_MANY });
      continue;
    }
    items.push({ label, detail: decision.reason });
    shipmentIds.push(shipmentId);
    orderIds.push(String(order.id));
  }

  if (!items.length) return { error: "None of these orders can be retried.", skipped };
  return createPendingAction(
    ctx,
    "retry_bookings",
    { shipmentIds, orderIds },
    {
      title: `Retry India Post booking for ${items.length} order${items.length === 1 ? "" : "s"}`,
      items,
      skipped,
      confirmLabel: "Retry booking",
    }
  );
}

type ReadyChoice = { id: string; label: string; pincode: string | null };

/** Every READY_FOR_BOOKING item, newest first, deduped by item id, up to the dispatch limit. */
async function allReadyItems(ctx: SidekickCtx): Promise<ReadyChoice[]> {
  const byId = new Map<string, ReadyChoice>();
  for (let page = 1; byId.size < QUEUE_ACTION_MAX_ITEMS; page += 1) {
    const result = await listQueueItems(ctx.supabase, ctx.tenant, { page, pageSize: QUEUE_PAGE_SIZE, states: ["READY_FOR_BOOKING"] });
    for (const item of result.items) {
      if (!byId.has(item.id)) byId.set(item.id, { id: item.id, label: item.orderNumber ?? item.orderId, pincode: item.pincode });
    }
    if (result.items.length < QUEUE_PAGE_SIZE || page * QUEUE_PAGE_SIZE >= result.total) break;
  }
  return [...byId.values()].slice(0, QUEUE_ACTION_MAX_ITEMS);
}

/** The named orders' own queue items: ready ones are chosen, the rest skipped with their state. */
async function namedReadyItems(ctx: SidekickCtx, inputs: string[], skipped: ActionPreview["skipped"]) {
  const chosen = new Map<string, ReadyChoice>();
  const seen = new Set<string>();
  for (const input of [...new Set(inputs.map((value) => value.trim()))]) {
    const resolved = await resolveOrder(ctx, input);
    if ("error" in resolved) {
      skipped.push({ label: input, reason: resolved.error });
      continue;
    }
    const order = resolved.order;
    const orderId = String(order.id);
    if (seen.has(orderId)) continue;
    seen.add(orderId);
    const label = orderLabel(order, input);
    const queued = await queueItemForOrder(ctx, orderId);
    const state = str(queued?.state);
    const itemId = str(queued?.id);
    if (state === "READY_FOR_BOOKING" && itemId) {
      const address = (order.shippingAddress as Row | null) ?? null;
      if (!chosen.has(itemId)) chosen.set(itemId, { id: itemId, label, pincode: str(address?.pincode) ?? null });
      continue;
    }
    skipped.push({ label, reason: state ? `Not ready to book (${state})` : "Not in the booking queue" });
  }
  return [...chosen.values()];
}

/**
 * Proposes booking approved queue items. Task 6 runs it with
 * dispatchItems(supabase, tenant, { itemIds, idempotencyKey: `sidekick-${actionId}` }), the same
 * path as the Booking queue page's Book button (POST booking-queue/dispatch); dispatchItems
 * books only items still READY_FOR_BOOKING at that moment.
 */
async function proposeBookReadyOrders(ctx: SidekickCtx, inputs: string[] | undefined) {
  const refusal = bookReadyOrdersRefusal(ctx.tenant) ?? (await bookReadyOrdersPlanRefusal(ctx.supabase, ctx.tenant));
  if (refusal) return { error: refusal };

  const skipped: ActionPreview["skipped"] = [];
  const chosen = inputs?.length ? await namedReadyItems(ctx, inputs, skipped) : await allReadyItems(ctx);
  if (!chosen.length) return { error: "No orders are ready to book.", skipped };
  const items: ActionPreview["items"] = chosen.slice(0, PREVIEW_ITEMS_MAX).map((item) => ({
    label: item.label,
    ...(item.pincode ? { detail: `Pincode ${item.pincode}` } : {}),
  }));
  if (chosen.length > PREVIEW_ITEMS_MAX) items.push({ label: `and ${chosen.length - PREVIEW_ITEMS_MAX} more` });
  return createPendingAction(
    ctx,
    "book_ready_orders",
    { itemIds: chosen.map((item) => item.id) },
    {
      title: `Book ${chosen.length} ready order${chosen.length === 1 ? "" : "s"} with India Post`,
      items,
      skipped,
      confirmLabel: "Book now",
    }
  );
}

const ADDRESS_FIELDS = [
  ["line1", "Address line 1"],
  ["line2", "Address line 2"],
  ["city", "City"],
  ["state", "State"],
  ["pincode", "Pincode"],
] as const;

type AddressChange = { pincode?: string; city?: string; state?: string; line1?: string; line2?: string };

async function proposeFixOrderAddress(ctx: SidekickCtx, input: string, change: AddressChange) {
  const refusal = fixOrderAddressRefusal(ctx.tenant);
  if (refusal) return { error: refusal };
  const resolved = await resolveOrder(ctx, input);
  if ("error" in resolved) return resolved;
  const order = resolved.order;
  const label = orderLabel(order, input);

  const shipments = (Array.isArray(order.shipments) ? order.shipments : []) as Row[];
  if (shipments.some((row) => !OPEN_WEIGHT_SHIPMENT_STATUSES.has(String(row.status ?? "").toUpperCase()))) {
    return { error: ADDRESS_LOCKED };
  }

  const current = (order.shippingAddress as Row | null) ?? {};
  const merged = {
    name: str(current.name),
    phone: str(current.phone),
    line1: change.line1 ?? str(current.line1),
    line2: change.line2 ?? str(current.line2),
    line3: str(current.line3),
    city: change.city ?? str(current.city),
    state: change.state ?? str(current.state),
    pincode: change.pincode ?? str(current.pincode),
    country: str(current.country) ?? "IN",
  };
  const parsed = updateOrderAddressSchema.safeParse(merged);
  if (!parsed.success) {
    return { error: `The new address is not complete: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` };
  }

  const items = ADDRESS_FIELDS.flatMap(([key, name]) => {
    const before = str(current[key]) ?? "";
    const after = parsed.data[key] ?? "";
    return change[key] !== undefined && before !== after ? [{ label: name, detail: `${before || "(empty)"} → ${after || "(empty)"}` }] : [];
  });
  if (!items.length) return { error: "That is already the delivery address on this order." };

  const fingerprint = str(current.address_validation_fingerprint);
  return createPendingAction(
    ctx,
    "fix_order_address",
    {
      orderId: String(order.id),
      address: parsed.data,
      ...(fingerprint && fingerprint.length >= 16 && fingerprint.length <= 128 ? { expectedFingerprint: fingerprint } : {}),
    },
    { title: `Update the delivery address for ${label}`, items, skipped: [], confirmLabel: "Update address" }
  );
}

async function proposeWalletRecharge(ctx: SidekickCtx, amountRupees: number) {
  const refusal = walletRechargeRefusal(ctx.tenant);
  if (refusal) return { error: refusal };
  const limits = await loadRechargeLimits(ctx.admin);
  const checked = validateRechargeAmount(amountRupees * 100, limits);
  if (!checked.ok) return { error: checked.message };
  const quote = quoteRecharge(checked.amountPaise, limits.gstRateBps, limits.placeOfSupply);
  const gstPercent = (limits.gstRateBps / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  return createPendingAction(
    ctx,
    "wallet_recharge",
    { amountPaise: checked.amountPaise },
    {
      title: `Recharge the wallet with ${rupees(quote.amountPaise)}`,
      items: [
        { label: "You pay", detail: rupees(quote.amountPaise) },
        { label: `GST (${gstPercent}%)`, detail: rupees(quote.taxPaise) },
        { label: "Wallet credit", detail: rupees(quote.taxablePaise) },
      ],
      skipped: [],
      confirmLabel: "Continue to payment",
    }
  );
}

const orderArg = z.string().trim().min(1).max(100);
const addressChangeSchema = z
  .object({
    order: orderArg,
    pincode: z.string().trim().regex(/^\d{6}$/, "Pincode must be 6 digits").optional(),
    city: z.string().trim().min(2).max(100).optional(),
    state: z.string().trim().min(2).max(100).optional(),
    line1: z.string().trim().min(3).max(200).optional(),
    line2: z.string().trim().max(200).optional(),
  })
  .refine((v) => [v.pincode, v.city, v.state, v.line1, v.line2].some((value) => value !== undefined), {
    message: "Give at least one address field to change.",
  });

export const ACTION_TOOLS = {
  propose_retry_bookings: sidekickTool({
    description:
      "Propose retrying India Post booking for failed orders (ids or visible numbers). Owner/admin only; at most 25 are retried per confirmation, extra ones are listed as skipped. Shows which orders will be retried and which are skipped and why; the merchant must confirm.",
    schema: z.object({ orders: z.array(orderArg).min(1).max(RETRY_MAX_ORDERS) }),
    parameters: {
      type: "object",
      properties: { orders: { type: "array", items: { type: "string" }, minItems: 1, maxItems: RETRY_MAX_ORDERS } },
      required: ["orders"],
      additionalProperties: false,
    },
    run: (ctx, args) => proposeRetryBookings(ctx, args.orders),
  }),
  propose_book_ready_orders: sidekickTool({
    description:
      "Propose booking orders that are ready in the Bulk Excel Booking queue with India Post. Without orders, proposes every ready order; with orders (ids or visible numbers), only those, and says why others are skipped. The merchant must confirm.",
    schema: z.object({ orders: z.array(orderArg).min(1).max(RETRY_MAX_ORDERS).optional() }),
    parameters: {
      type: "object",
      properties: { orders: { type: "array", items: { type: "string" }, minItems: 1, maxItems: RETRY_MAX_ORDERS } },
      additionalProperties: false,
    },
    run: (ctx, args) => proposeBookReadyOrders(ctx, args.orders),
  }),
  propose_fix_order_address: sidekickTool({
    description:
      "Propose correcting an order's delivery address before booking (pincode, city, state, line1, line2). Shows old → new; the merchant must confirm.",
    schema: addressChangeSchema,
    parameters: {
      type: "object",
      properties: {
        order: { type: "string", description: "Order id or visible order number" },
        pincode: { type: "string", pattern: "^\\d{6}$" },
        city: { type: "string" },
        state: { type: "string" },
        line1: { type: "string" },
        line2: { type: "string" },
      },
      required: ["order"],
      additionalProperties: false,
    },
    run: (ctx, args) => proposeFixOrderAddress(ctx, args.order, args),
  }),
  propose_wallet_recharge: sidekickTool({
    description:
      "Propose a wallet recharge of a whole rupee amount (100 to 100000), GST included. Shows the GST split and wallet credit; the merchant must confirm and then pay.",
    schema: z.object({ amountRupees: z.number().int().min(100).max(100000) }),
    parameters: {
      type: "object",
      properties: { amountRupees: { type: "integer", minimum: 100, maximum: 100000 } },
      required: ["amountRupees"],
      additionalProperties: false,
    },
    run: (ctx, args) => proposeWalletRecharge(ctx, args.amountRupees),
  }),
  create_support_ticket: sidekickTool({
    description:
      "Propose a support ticket for the PostBus team with a short summary of the problem (10 to 1000 characters). The merchant must confirm.",
    schema: z.object({ summary: z.string().trim().min(10).max(1000) }),
    parameters: {
      type: "object",
      properties: { summary: { type: "string", minLength: 10, maxLength: 1000 } },
      required: ["summary"],
      additionalProperties: false,
    },
    run: (ctx, args) =>
      createPendingAction(
        ctx,
        "create_ticket",
        // The page the merchant was on, so the PostBus team sees where the problem was.
        { summary: args.summary, page: ctx.page },
        {
          title: "Create a support ticket",
          items: [{ label: "Summary", detail: args.summary }],
          skipped: [],
          confirmLabel: "Create ticket",
        }
      ),
  }),
};
