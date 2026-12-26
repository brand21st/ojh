import { formatNumber } from "@/lib/format";

type Gst = { registered: boolean | null; payablePaise: number | null; ordersLeftOut: number };

/** The line under the GST amount: what is still needed for it, or how complete it is. `gstin` is undefined while loading. */
export function gstHint(gst: Gst, gstin: string | null | undefined) {
  if (gst.registered === null) return "GST registration not confirmed";
  if (!gst.registered) return "Not registered for GST";
  if (gst.payablePaise === null) return gstin === null ? "Add your GSTIN" : "Worked out in the next update";
  if (!gst.ordersLeftOut) return "Estimate from the last update";
  return `${formatNumber(gst.ordersLeftOut)} ${gst.ordersLeftOut === 1 ? "order is" : "orders are"} left out of this estimate`;
}
