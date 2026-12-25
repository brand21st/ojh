import { z } from "zod";
import { sanitizePostgrestValue } from "@/lib/api/filters";
import { dateArg, dayCount, indiaRange, indiaTime, indiaToday, START_AFTER_END } from "@/modules/ai-connect/dates";
import { addressLinesOf, customerSummary, scrubText } from "@/modules/ai-connect/privacy";
import { defineAiTool } from "@/modules/ai-connect/tools/define";
import { aiConnectUrls } from "@/modules/ai-connect/urls";
import { indiaPostDisplayShipmentStatus, indiaPostVisibleShipmentError } from "@/modules/india-post/booking-status";
import { listOrders } from "@/modules/orders/service";
import { resolveOrder } from "@/modules/sidekick/tools/order-resolver";
import { ORDER_STATUSES } from "@/types/domain";

/** Every result names each field it sends. Never spread a row: a new column would leave PostBus unseen. */

type Row = Record<string, unknown>;

const MAX_DAYS = 92;
const limitArg = z.number().int().min(1).max(25).default(10);

export const orderLink = (id: unknown) => `${aiConnectUrls().issuer}/dashboard/orders/${id}`;

function orderSummary(order: Row) {
  const parcel = order.shipment as Row | null;
  return {
    order_number: order.order_number,
    status: order.status,
    payment_status: order.payment_status,
    total_amount: Number(order.total_amount),
    created_at: indiaTime(order.created_at),
    source: order.sourceLabel,
    customer: customerSummary(order),
    parcel: parcel && {
      // A failed tracking lookup can mark a booked parcel FAILED; these two know the difference.
      status: indiaPostDisplayShipmentStatus(parcel),
      tracking_number: parcel.tracking_number ?? null,
      last_error: scrubText(indiaPostVisibleShipmentError(parcel), 300, addressLinesOf(order)),
    },
    link: orderLink(order.id),
  };
}

export const listOrdersTool = defineAiTool({
  name: "list_orders",
  title: "List orders",
  description:
    "Orders in PostBus, newest first, by status, Indian date added to PostBus, or order number. FAILED means the India Post booking failed.",
  input: z.object({
    status: z.enum(ORDER_STATUSES).optional(),
    from: dateArg.optional(),
    to: dateArg.optional(),
    order_number: z.string().max(60).optional().describe("All or part of an order number"),
    page: z.number().int().min(1).max(10_000).default(1),
    limit: limitArg,
  }),
  gate: { method: "GET", path: "orders", area: "orders" },
  run: async ({ db, tenant }, { status, from, to, order_number, page, limit }) => {
    const number = order_number?.trim().replace(/^#+/, "");
    // An unusable number would drop the filter and return every order as if it matched.
    if (number !== undefined && !sanitizePostgrestValue(number)) return { error: "Enter an order number." };
    if (from && to && from > to) return { error: START_AFTER_END };
    const result = await listOrders(
      db,
      tenant,
      {
        page,
        pageSize: limit,
        ...(status ? { status } : {}),
        ...(from ? { from: indiaRange(from, from).from } : {}),
        ...(to ? { to: indiaRange(to, to).to } : {}),
        ...(number ? { q: number } : {}),
      },
      { fillImages: false }
    );
    return {
      page,
      total: result.total,
      has_more: page * limit < result.total,
      orders: result.items.map((item: Row) => orderSummary(item)),
    };
  },
});

export const getOrderTool = defineAiTool({
  name: "get_order",
  title: "Get one order",
  description: "One order by its number, with items, amounts, parcel status and the last booking error.",
  input: z.object({ order: z.string().min(1).max(80).describe("Order number, for example 1099 or SHOP-1099") }),
  gate: { method: "GET", path: "orders/id", area: "orders" },
  run: async ({ db, tenant }, args) => {
    const found = await resolveOrder({ supabase: db, tenant, fillImages: false }, args.order);
    if (!("order" in found)) {
      return { found: false, reason: found.error, ...("matches" in found ? { matches: found.matches } : {}) };
    }
    const { order } = found;
    const summary = orderSummary(order);
    return {
      found: true,
      order: {
        ...summary,
        cod_amount: Number(order.cod_amount ?? 0),
        items: ((order.lineItems ?? []) as Row[]).map((item) => ({ title: scrubText(item.title, 200), quantity: Number(item.quantity) })),
        parcel: summary.parcel && { ...summary.parcel, booked_at: indiaTime((order.shipment as Row).booked_at) },
      },
    };
  },
});

export const listFailedBookingsTool = defineAiTool({
  name: "list_failed_bookings",
  title: "List failed bookings",
  description:
    "Parcels whose India Post booking failed and still need attention, latest change first, with the reason. All dates unless `from` and `to` are given; " +
    "they and `last_changed_at` use the last change to the parcel, which is normally the failure. For today's failures give today's date for both. `total` counts every match, not just this page.",
  input: z.object({
    from: dateArg.optional(),
    to: dateArg.optional(),
    page: z.number().int().min(1).max(10_000).default(1),
    limit: limitArg,
  }),
  gate: { method: "GET", path: "shipments", area: "shipments" },
  run: async ({ db, tenant }, { from, to, page, limit }) => {
    if (from && to && from > to) return { error: START_AFTER_END };
    let query = db
      .from("shipments")
      .select(
        "id, last_error, last_error_code, updated_at, orders!inner(id, order_number, shipping_address:addresses!shipping_address_id(line1, line2, line3))",
        { count: "exact" }
      )
      .eq("organization_id", tenant.organizationId)
      .eq("status", "FAILED")
      .is("booked_at", null)
      // Cancelled orders need nothing, and neither do orders whose newer parcel was booked.
      .not("orders.status", "in", "(CANCELLED,BOOKED,SHIPPED,IN_TRANSIT,DELIVERED)");
    if (from) query = query.gte("updated_at", indiaRange(from, from).from);
    if (to) query = query.lte("updated_at", indiaRange(to, to).to);
    const { data, count, error } = await query
      .order("updated_at", { ascending: false })
      .order("id")
      .range((page - 1) * limit, page * limit - 1);
    if (error?.code === "PGRST103") return { error: "There is no such page." };
    if (error) throw new Error(`Could not read failed bookings: ${error.message}`);
    return {
      page,
      total: count ?? 0,
      has_more: page * limit < (count ?? 0),
      failed_bookings: ((data ?? []) as Row[]).map((row) => {
        const order = ((Array.isArray(row.orders) ? row.orders[0] : row.orders) ?? {}) as Row;
        return {
          order_number: order.order_number ?? null,
          reason: scrubText(row.last_error, 300, addressLinesOf(order)) ?? row.last_error_code ?? null,
          last_changed_at: indiaTime(row.updated_at),
          link: orderLink(order.id),
        };
      }),
    };
  },
});

export const getTotalsTool = defineAiTool({
  name: "get_totals",
  title: "Get totals",
  description:
    "Counts for up to 92 Indian days, today by default. `orders` is orders added in that time and `ready` is how many of them wait for booking. " +
    "The rest count parcels created in that time by where they are now: `booked` (booked, not yet moving), `in_transit`, `delivered`, `failed` (booking failed). " +
    "A delivered parcel is not also counted as booked. Delivery problems, returns and parcels still being prepared are not counted here.",
  input: z.object({ from: dateArg.optional(), to: dateArg.optional() }),
  gate: { method: "GET", path: "dashboard/kpis", area: "the dashboard" },
  run: async ({ db, tenant }, args) => {
    const to = args.to ?? indiaToday();
    const from = args.from ?? to;
    if (from > to) return { error: START_AFTER_END };
    if (dayCount(from, to) > MAX_DAYS) return { error: `Choose ${MAX_DAYS} days or fewer.` };
    const range = indiaRange(from, to);
    const { data, error } = await db.rpc("dashboard_kpi_window", {
      p_organization_id: tenant.organizationId,
      p_from: range.from,
      p_to: range.to,
    });
    const row = (Array.isArray(data) ? data[0] : data) as Row | null | undefined;
    if (error || !row) throw new Error(`Could not read totals: ${error?.message ?? "no row"}`);
    return {
      from,
      to,
      orders: Number(row.orders),
      ready: Number(row.ready),
      booked: Number(row.booked),
      in_transit: Number(row.in_transit),
      delivered: Number(row.delivered),
      failed: Number(row.failed),
    };
  },
});
