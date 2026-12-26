/** The GST of an order, worked out once for both the ledger and the GST drafts. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll, fetchAllIn } from "@/lib/supabase/fetch-all";
import type { BooksContext } from "@/modules/ai-accountant/books-context";
import { computeGst, stateCodeFromName } from "@/modules/ai-accountant/gst";
import type { SupplyLine } from "@/modules/ai-accountant/gst-returns";
import { itemKey, type OrderLine } from "@/modules/ai-accountant/items";
import { splitTax, ZERO_GST, type GstSplit } from "@/modules/ai-accountant/ledger/posting-rules";

/** Largest-remainder allocation of a total across weights (integers). */
export function allocate(totalPaise: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? totalPaise : 0));
  const raw = weights.map((w) => (totalPaise * w) / sum);
  const out = raw.map(Math.floor);
  let rest = totalPaise - out.reduce((a, b) => a + b, 0);
  const order = raw.map((value, index) => ({ index, frac: value - Math.floor(value) })).sort((a, b) => b.frac - a.frac);
  for (const { index } of order) {
    if (rest <= 0) break;
    out[index]! += 1;
    rest -= 1;
  }
  return out;
}

export type RateInfo = { rateBps: number; hsn: string | null };
export type RateFor = (line: OrderLine) => RateInfo | null;

type SupplyInput = {
  order: { id: string; orderNumber: string; date: string; totalPaise: number; shippingPaise: number; customerGstin: string | null };
  lines: OrderLine[];
  rateFor: RateFor;
  merchantState: string;
  placeOfSupply: string | null;
  inclusive: boolean;
  isReturn: boolean;
};

/** Turns one order into GST supply lines; goods value is scaled to the order total. */
export function orderSupplyLines(input: SupplyInput): { lines: SupplyLine[]; missing: "place_of_supply" | "tax_rate" | null } {
  if (!input.placeOfSupply) return { lines: [], missing: "place_of_supply" };
  const rates = input.lines.map((line) => input.rateFor(line));
  if (!input.lines.length || rates.some((rate) => !rate)) return { lines: [], missing: "tax_rate" };
  const goodsPaise = Math.max(0, input.order.totalPaise - input.order.shippingPaise);
  const shares = allocate(goodsPaise, input.lines.map((line) => line.unitPricePaise * line.quantity));
  const principal = rates.reduce((best, rate) => (rate!.rateBps > best!.rateBps ? rate : best), rates[0])!;
  const parts: Array<{ amount: number; rate: RateInfo }> = shares.map((amount, i) => ({ amount, rate: rates[i]! }));
  // Shipping billed with goods is a composite supply taxed at the principal supply's rate.
  if (input.order.shippingPaise > 0) parts.push({ amount: input.order.shippingPaise, rate: principal });
  const out: SupplyLine[] = [];
  for (const part of parts) {
    if (part.amount <= 0) continue;
    const gst = computeGst({
      amountPaise: part.amount,
      inclusive: input.inclusive,
      rateBps: part.rate.rateBps,
      merchantState: input.merchantState,
      placeOfSupplyState: input.placeOfSupply,
    });
    out.push({
      orderId: input.order.id,
      orderNumber: input.order.orderNumber,
      date: input.order.date,
      placeOfSupply: input.placeOfSupply,
      customerGstin: input.order.customerGstin,
      hsn: part.rate.hsn,
      rateBps: part.rate.rateBps,
      taxablePaise: gst.taxablePaise,
      cgstPaise: gst.cgstPaise,
      sgstPaise: gst.sgstPaise,
      igstPaise: gst.igstPaise,
      isReturn: input.isReturn,
    });
  }
  return { lines: out, missing: null };
}

/** Whether a sale of this day carries GST at all. */
export function chargesGst(ctx: Pick<BooksContext, "gstRegistered" | "gstRegisteredFrom">, soldOn: string) {
  return ctx.gstRegistered && (!ctx.gstRegisteredFrom || soldOn >= ctx.gstRegisteredFrom);
}

export type OrderGst = {
  /** What the books hold for the order. */
  gst: GstSplit;
  /** Whose figure `gst` is: worked out from the seller's rates, or the store's own. Null when the sale carries no GST at all. */
  source: "rates" | "store" | null;
  /** What the drafts hold. Empty when something is missing. */
  supplies: SupplyLine[];
  missing: "place_of_supply" | "tax_rate" | null;
};

/**
 * The seller's own rates come first, 0% included. Without a rate for every line the books take the
 * channel's tax. The drafts leave out an order without a rate or a delivery state; the books still
 * hold its tax, as interstate when the state is unknown.
 */
export function orderGst(
  ctx: Pick<BooksContext, "gstRegistered" | "gstRegisteredFrom" | "merchantState" | "taxInclusive">,
  input: Pick<SupplyInput, "order" | "lines" | "rateFor" | "placeOfSupply" | "isReturn"> & { soldOn: string; channelTaxPaise: number }
): OrderGst {
  const { order, lines, rateFor, placeOfSupply, isReturn } = input;
  if (!chargesGst(ctx, input.soldOn)) return { gst: ZERO_GST, source: null, supplies: [], missing: null };
  const rated = orderSupplyLines({
    order,
    lines,
    rateFor,
    merchantState: ctx.merchantState ?? "unknown",
    // Any state but the seller's own.
    placeOfSupply: placeOfSupply ?? "none",
    inclusive: ctx.taxInclusive,
    isReturn,
  });
  if (rated.missing) {
    return { gst: splitTax(Math.max(0, input.channelTaxPaise), ctx.merchantState, placeOfSupply), source: "store", supplies: [], missing: placeOfSupply ? "tax_rate" : "place_of_supply" };
  }
  const sum = (part: keyof GstSplit) => rated.lines.reduce((total, line) => total + line[part], 0);
  return {
    gst: { cgstPaise: sum("cgstPaise"), sgstPaise: sum("sgstPaise"), igstPaise: sum("igstPaise") },
    source: "rates",
    supplies: placeOfSupply ? rated.lines : [],
    missing: placeOfSupply ? null : "place_of_supply",
  };
}

/** Rate and HSN of an order line: the item's own, then the seller's defaults. Null without a rate. */
export async function loadRates(
  supabase: SupabaseClient,
  organizationId: string,
  defaults: Pick<BooksContext, "defaultRateBps" | "defaultHsn">
): Promise<RateFor> {
  const items = await fetchAll<{ item_key: string; hsn_sac: string | null; rate_bps: number | null }>((from, to) =>
    supabase
      .from("accounting_items")
      .select("item_key, hsn_sac, rate_bps")
      .eq("organization_id", organizationId)
      .order("item_key")
      .range(from, to)
  );
  const byKey = new Map(items.map((row) => [row.item_key, row]));
  return (line) => {
    const item = byKey.get(itemKey(line));
    const rateBps = item?.rate_bps ?? defaults.defaultRateBps;
    return rateBps === null ? null : { rateBps, hsn: item?.hsn_sac ?? defaults.defaultHsn };
  };
}

/** GST state codes of addresses, by address id. Null for a state that is not recognised. */
export async function loadStates(supabase: SupabaseClient, organizationId: string, addressIds: Array<string | null | undefined>) {
  const rows = await fetchAllIn<{ id: string; state: string | null }>(
    addressIds.filter((id): id is string => Boolean(id)),
    (ids, from, to) => supabase.from("addresses").select("id, state").eq("organization_id", organizationId).in("id", ids).order("id").range(from, to)
  );
  return new Map(rows.map((row) => [row.id, stateCodeFromName(row.state)]));
}
