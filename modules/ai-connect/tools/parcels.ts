import { z } from "zod";
import { indiaTime } from "@/modules/ai-connect/dates";
import { scrubText } from "@/modules/ai-connect/privacy";
import { defineAiTool, type AiToolContext } from "@/modules/ai-connect/tools/define";
import { orderLink } from "@/modules/ai-connect/tools/orders";
import { isIndiaPostAcceptedStatus } from "@/modules/india-post/booking-status";
import { publicTrackingDto } from "@/modules/merchant-api/dto";
import { ndrListQuery } from "@/modules/ndr-rto/schema";
import { getNdrSummary, listNdrShipments } from "@/modules/ndr-rto/service";
import { getShipment } from "@/modules/shipments/service";
import { resolveOrder } from "@/modules/sidekick/tools/order-resolver";

type Row = Record<string, unknown>;

const TRACKING_NUMBER = /^[A-Z]{2}\d{9}IN$/i;
const MAX_EVENTS = 10;
const NO_UPDATES =
  "PostBus has no tracking updates from India Post for this parcel yet. This does not mean the parcel has not moved.";

/** A tracking number is reserved before India Post accepts the parcel, so having one proves nothing. */
const isBooked = (shipment: Row) => Boolean(shipment.booked_at) || isIndiaPostAcceptedStatus(shipment.status as string | null);

const timeOf = (value: unknown) => Date.parse(String(value)) || 0;

async function shipmentIdByTrackingNumber({ db, tenant }: AiToolContext, trackingNumber: string) {
  const { data, error } = await db
    .from("shipments")
    .select("id")
    .eq("organization_id", tenant.organizationId)
    .eq("barcode", trackingNumber.toUpperCase())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not look up the tracking number: ${error.message}`);
  return data ? String(data.id) : null;
}

export const trackParcelTool = defineAiTool({
  name: "track_parcel",
  title: "Track a parcel",
  description: "Where a parcel is, by order number or India Post tracking number, with up to 10 of the latest updates.",
  input: z.object({
    order_or_tracking_number: z.string().min(1).max(80).describe("For example 1099, SHOP-1099 or CK123456789IN"),
  }),
  gate: { method: "GET", path: "shipments/id", area: "shipments" },
  run: async (ctx, args) => {
    const wanted = args.order_or_tracking_number.trim();
    let shipmentId: string | null;
    if (TRACKING_NUMBER.test(wanted)) {
      shipmentId = await shipmentIdByTrackingNumber(ctx, wanted);
      if (!shipmentId) return { found: false, reason: "No parcel with this tracking number." };
    } else {
      const found = await resolveOrder({ supabase: ctx.db, tenant: ctx.tenant, fillImages: false }, wanted);
      if (!("order" in found)) {
        return { found: false, reason: found.error, ...("matches" in found ? { matches: found.matches } : {}) };
      }
      // The order's newest parcel that is not cancelled.
      const parcel = found.order.shipment as Row | null;
      if (!parcel || !isBooked(parcel)) {
        return { found: true, booked: false, order_number: found.order.order_number, status: found.order.status };
      }
      shipmentId = String(parcel.id);
    }

    const shipment = (await getShipment(ctx.db, ctx.tenant, shipmentId)) as Row;
    const order_number = (shipment.orders as Row | null)?.order_number ?? null;
    if (!isBooked(shipment)) return { found: true, booked: false, order_number, status: shipment.status };

    const tracking = publicTrackingDto(shipment);
    const events = [...tracking.events].sort((a, b) => timeOf(b.occurred_at) - timeOf(a.occurred_at)).slice(0, MAX_EVENTS);
    return {
      found: true,
      booked: true,
      order_number,
      tracking_number: tracking.awb,
      status: tracking.status,
      delivered: tracking.delivered,
      has_updates: events.length > 0,
      last_update_at: indiaTime(shipment.last_event_at ?? events[0]?.occurred_at),
      ...(events.length ? {} : { note: NO_UPDATES }),
      events: events.map((event) => ({
        description: scrubText(event.event_description),
        office: scrubText(event.office_name, 100),
        occurred_at: indiaTime(event.occurred_at),
      })),
      tracking_url: tracking.tracking_url,
      link: orderLink(shipment.order_id),
    };
  },
});

const BUCKETS = {
  failed_delivery: ["NDR"],
  returning: ["RTO", "RTO_IN_TRANSIT"],
  returned: ["RTO_DELIVERED"],
} as const;

export const listDeliveryProblemsTool = defineAiTool({
  name: "list_delivery_problems",
  title: "List delivery problems",
  description:
    "Parcels India Post could not deliver (failed_delivery), is sending back (returning), or has sent back (returned), newest first, with counts. " +
    "`parcels_without_updates` have no tracking updates yet, so a problem with one of them would not show here.",
  input: z.object({
    type: z.enum(["failed_delivery", "returning", "returned"]),
    limit: z.number().int().min(1).max(25).default(10),
  }),
  gate: { method: "GET", path: "ndr-rto", area: "delivery problems" },
  run: async ({ db, tenant }, { type, limit }) => {
    const [summary, ...pages] = await Promise.all([
      getNdrSummary(db, tenant),
      ...BUCKETS[type].map((bucket) => listNdrShipments(db, tenant, ndrListQuery.parse({ bucket, pageSize: limit }))),
    ]);
    const parcels = pages
      .flatMap((page) => page.items as Row[])
      .sort((a, b) => timeOf(b.lastEventAt) - timeOf(a.lastEventAt))
      .slice(0, limit);
    return {
      type,
      total: pages.reduce((sum, page) => sum + page.total, 0),
      counts: {
        failed_delivery: summary.ndr,
        returning: summary.rto + summary.rtoInTransit,
        returned: summary.rtoDelivered,
        parcels_without_updates: summary.unclassifiedTracked,
      },
      parcels: parcels.map((row) => ({
        order_number: row.order_number ?? null,
        tracking_number: row.barcode ?? null,
        customer: {
          name: scrubText((row.customer as Row | null)?.name, 100),
          city: scrubText(row.shippingCity, 100),
          pincode: scrubText(row.shippingPincode, 12),
        },
        reason: scrubText(type === "failed_delivery" ? row.ndrReason : (row.rtoReason ?? row.ndrReason)),
        attempts: row.ndrAttemptCount ?? null,
        last_update: scrubText(row.lastEventDescription),
        last_office: scrubText(row.lastScanOffice, 100),
        last_update_at: indiaTime(row.lastEventAt),
        link: orderLink(row.order_id),
      })),
    };
  },
});
