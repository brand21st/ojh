import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { orderListQuery } from "@/modules/orders/schema";
import { listOrders } from "@/modules/orders/service";
import { sidekickTool, type SidekickCtx } from "@/modules/sidekick/context";
import { noAccess, routeAllowed } from "@/modules/sidekick/gates";
import { indianTime } from "@/modules/sidekick/indian-time";
import { resolveOrder } from "@/modules/sidekick/tools/order-resolver";
import { bookingState, parcelShipment } from "@/modules/sidekick/tools/parcel";
import { waitingOrders } from "@/modules/sidekick/tools/waiting";
import { ORDER_STATUSES } from "@/types/domain";

/**
 * Order lists and tracking for Sidekick. Same rules as read.ts: ctx.supabase only (RLS), the
 * organization from ctx.tenant, the permission of the dashboard page each tool stands in for, and
 * never a customer name, phone, email or address line.
 */

type Row = Record<string, unknown>;

const LIMIT_DEFAULT = 10;
const LIMIT_MAX = 20;
const SCANS_MAX = 10;
const ERROR_TEXT_MAX = 300;
const FAILED_STATUSES = ["FAILED", "RECOVERY_REQUIRED"];
const SHIPPED_ORDER_STATUSES = ["SHIPPED", "IN_TRANSIT", "DELIVERED"];
/** An old failed booking no longer matters once its order is booked, shipped or cancelled. */
const SETTLED_ORDER_STATUSES = ["BOOKED", ...SHIPPED_ORDER_STATUSES, "CANCELLED"];

export const NO_SCANS_NOTE =
  "India Post has not sent any scans for this parcel. The parcel may not have been scanned yet, or India Post has not turned on tracking for this Customer ID. This does not mean the parcel was not shipped.";

export const UNCONFIRMED_NOTE =
  "This booking was sent, but PostBus has no confirmed result yet. India Post may already have the parcel. Do not create another order for it: that can book it twice. Open the order to see the next step; if it needs recovery, an owner or admin can use Force book, which checks India Post first.";

export const OUTSIDE_POSTBUS_NOTE =
  "This order is marked shipped, but it was not booked through PostBus, so PostBus has no India Post tracking for it.";

export const WAITING_NOTE =
  "Orders marked Ready. last30Days is the Ready to ship number on the dashboard; total also includes older orders. Say which period each number covers.";

const indianDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "dates must be YYYY-MM-DD")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, "that date does not exist");

const startOf = (date: string) => new Date(`${date}T00:00:00.000+05:30`).toISOString();
const endOf = (date: string) => new Date(`${date}T23:59:59.999+05:30`).toISOString();

const listArgs = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  bookingFailed: z.boolean().optional(),
  from: indianDate.optional(),
  to: indianDate.optional(),
  limit: z.number().int().min(1).max(LIMIT_MAX).optional(),
});

function text(value: unknown): string | null {
  const out = value === null || value === undefined ? "" : String(value).trim();
  return out ? out.slice(0, ERROR_TEXT_MAX) : null;
}

function one(value: unknown): Row {
  return ((Array.isArray(value) ? value[0] : value) as Row | null | undefined) ?? {};
}

const orderLink = (id: string) => `/dashboard/orders/${id}`;

function summary(input: { id: string; number: unknown; status: unknown; createdAt: unknown; shipment: Row; address: Row }) {
  return {
    id: input.id,
    number: text(input.number),
    status: text(input.status),
    shipmentStatus: text(input.shipment.status),
    lastError: text(input.shipment.last_error),
    lastErrorCode: text(input.shipment.last_error_code),
    city: text(input.address.city),
    state: text(input.address.state),
    pincode: text(input.address.pincode),
    createdAt: indianTime(input.createdAt),
    link: orderLink(input.id),
  };
}

/** Read from shipments, so it works whether or not the workspace has the booking queue. */
async function failedBookings(ctx: SidekickCtx, args: z.infer<typeof listArgs>, limit: number) {
  let query = ctx.supabase
    .from("shipments")
    .select(
      "order_id, status, last_error, last_error_code, orders!inner(order_number, status, created_at), addresses!shipping_address_id(city, state, pincode)",
      { count: "exact" }
    )
    .eq("organization_id", ctx.tenant.organizationId)
    .in("status", FAILED_STATUSES)
    .not("orders.status", "in", `(${SETTLED_ORDER_STATUSES.join(",")})`);
  if (args.from) query = query.gte("updated_at", startOf(args.from));
  if (args.to) query = query.lte("updated_at", endOf(args.to));
  const { data, error, count } = await query.order("updated_at", { ascending: false }).limit(limit);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  return {
    total: count ?? 0,
    orders: ((data ?? []) as unknown as Row[]).map((row) => {
      const order = one(row.orders);
      return summary({
        id: String(row.order_id),
        number: order.order_number,
        status: order.status,
        createdAt: order.created_at,
        shipment: row,
        address: one(row.addresses),
      });
    }),
  };
}

async function orderList(ctx: SidekickCtx, args: z.infer<typeof listArgs>) {
  if (!routeAllowed(ctx.tenant, "GET", "orders")) return { error: noAccess("orders") };
  const limit = args.limit ?? LIMIT_DEFAULT;
  if (args.bookingFailed) return failedBookings(ctx, args, limit);
  const result = await listOrders(
    ctx.supabase,
    ctx.tenant,
    orderListQuery.parse({
      page: 1,
      pageSize: limit,
      ...(args.status ? { status: args.status } : {}),
      ...(args.from ? { from: startOf(args.from) } : {}),
      ...(args.to ? { to: endOf(args.to) } : {}),
    })
  );
  return {
    total: result.total,
    orders: (result.items as unknown as Row[]).map((order) =>
      summary({
        id: String(order.id),
        number: order.orderNumber,
        status: order.status,
        createdAt: order.created_at,
        shipment: one(order.shipment),
        address: one(order.shippingAddress),
      })
    ),
  };
}

async function tracking(ctx: SidekickCtx, input: string) {
  if (!routeAllowed(ctx.tenant, "GET", "shipments/id")) return { error: noAccess("shipments") };
  const resolved = await resolveOrder(ctx, input);
  if ("error" in resolved) return resolved;
  const { order } = resolved;
  const shipment = parcelShipment(order) ?? {};
  const barcode = text(shipment.barcode) ?? text(shipment.tracking_number);
  const orderStatus = text(order.status);
  const base = {
    number: text(order.orderNumber ?? order.order_number),
    orderStatus,
    barcode,
    shipmentStatus: text(shipment.status),
    link: orderLink(String(order.id)),
  };
  const booking = bookingState(shipment);
  if (booking === "not_booked") {
    const outside = SHIPPED_ORDER_STATUSES.includes(orderStatus ?? "");
    return { ...base, state: "not_booked" as const, ...(outside ? { note: OUTSIDE_POSTBUS_NOTE } : {}), scans: [] };
  }

  const { data, error } = await ctx.supabase
    .from("tracking_events")
    .select("occurred_at, event_code, event_description, office_name")
    .eq("organization_id", ctx.tenant.organizationId)
    .eq("shipment_id", String(shipment.id))
    .order("occurred_at", { ascending: false })
    .limit(SCANS_MAX);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  const scans = ((data ?? []) as Row[]).map((row) => ({
    at: indianTime(row.occurred_at),
    event: text(row.event_description) ?? text(row.event_code),
    office: text(row.office_name),
  }));
  if (scans.length) return { ...base, state: "scans" as const, scans };
  return booking === "unconfirmed"
    ? { ...base, state: "booking_unconfirmed" as const, note: UNCONFIRMED_NOTE, scans }
    : { ...base, state: "no_scans" as const, note: NO_SCANS_NOTE, scans };
}

const DATE_PARAM = { type: "string", description: "Indian date, YYYY-MM-DD" } as const;

export const ORDER_TOOLS = {
  list_orders: sidekickTool({
    description:
      "The merchant's orders, newest first, with status, last booking error and delivery city (at most 20) and the total count. from/to filter by the date the order was added to PostBus. bookingFailed lists only failed India Post bookings whose order is still not booked, and then from/to is the date of the last booking update and status is ignored.",
    schema: listArgs,
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: [...ORDER_STATUSES] },
        bookingFailed: { type: "boolean" },
        from: DATE_PARAM,
        to: DATE_PARAM,
        limit: { type: "integer", minimum: 1, maximum: LIMIT_MAX },
      },
      additionalProperties: false,
    },
    run: (ctx, args) => orderList(ctx, args),
  }),
  get_waiting_orders: sidekickTool({
    description:
      "How many orders are waiting to be booked (ready to ship, not booked yet): the total for all dates and the last 30 days. Works whether or not the workspace has the booking queue.",
    schema: z.object({}),
    parameters: { type: "object", properties: {}, additionalProperties: false },
    run: async (ctx) =>
      routeAllowed(ctx.tenant, "GET", "orders")
        ? { ...(await waitingOrders(ctx)), note: WAITING_NOTE, link: "/dashboard/orders" }
        : { error: noAccess("orders") },
  }),
  get_tracking: sidekickTool({
    description:
      "India Post tracking for one order by its id or visible number: whether it is booked, its barcode and the latest scans (at most 10). state is not_booked, booking_unconfirmed, no_scans or scans.",
    schema: z.object({ order: z.string().trim().min(1).max(100) }),
    parameters: {
      type: "object",
      properties: { order: { type: "string", description: "Order id or visible order number" } },
      required: ["order"],
      additionalProperties: false,
    },
    run: (ctx, args) => tracking(ctx, args.order),
  }),
};
