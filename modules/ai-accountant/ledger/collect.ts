/** Works out which ledger entries a period needs. Reads only; posting is in post.ts. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import { fetchAll, fetchAllIn } from "@/lib/supabase/fetch-all";
import type { BooksContext } from "@/modules/ai-accountant/books-context";
import { loadCostBook, loadOrderLines, orderCogsPaise, type OrderLine } from "@/modules/ai-accountant/items";
import {
  codLossReturnedEntry,
  cogsEntry,
  cogsFixEntry,
  gstTotal,
  orderSaleEntry,
  platformPaymentEntry,
  returnFromPosted,
  shipmentChargeEntry,
  taxFixEntry,
  type GstSplit,
  type PostingEntry,
  type PostingLine,
} from "@/modules/ai-accountant/ledger/posting-rules";
import { collectShortfalls, loadCodDecisions, loadShortfalls, remittanceOf, type CodDecision } from "@/modules/ai-accountant/ledger/cod-decisions";
import { loadPostedLines, loadSourceEntries, type BookEntry } from "@/modules/ai-accountant/ledger/entries";
import { paiseFromNumeric } from "@/modules/ai-accountant/money";
import { chargesGst, loadRates, loadStates, orderGst, type RateFor } from "@/modules/ai-accountant/order-gst";
import { istDate, istDayEndExclusiveUtc, istDayStartUtc } from "@/modules/ai-accountant/period";

export const NOT_DISPATCHED = new Set(["DRAFT", "VALIDATING", "QUEUED", "BOOKING", "FAILED", "CANCELLED", "RECOVERY_REQUIRED"]);
const COST_EVENT = /^cogs(?:_fix_(\d+))?$/;
export const TAX_EVENT = /^tax_fix_(\d+)$/;

type Numeric = string | number | null;
type Period = { from: string; to: string };
/** `failed` counts the records no entry could be made for. */
export type Collected = { entries: PostingEntry[]; failed: number };

/** One log line for many problems. Messages must not name customers. */
export function logProblems(event: string, organizationId: string, messages: string[]) {
  if (messages.length) logError(event, { organizationId, count: messages.length, first: messages.slice(0, 3) });
}

function entryList(organizationId: string) {
  const entries: PostingEntry[] = [];
  const problems: string[] = [];
  return {
    /** A record that breaks a posting rule is counted and left out; the rest carry on. */
    add(make: () => PostingEntry[]) {
      try {
        entries.push(...make());
      } catch (error) {
        problems.push(error instanceof Error ? error.message : "unknown");
      }
    },
    finish(): Collected {
      logProblems("ai_accountant.entry_rule_failed", organizationId, problems);
      return { entries, failed: problems.length };
    },
  };
}

export type OrderAmounts = {
  id: string;
  order_number: string | null;
  total_amount: Numeric;
  shipping_amount: Numeric;
  tax_amount: Numeric;
  shipping_address_id: string | null;
};

function loadOrderAmounts(supabase: SupabaseClient, organizationId: string, orderIds: string[]) {
  return fetchAllIn<OrderAmounts>(orderIds, (ids, from, to) =>
    supabase
      .from("orders")
      .select("id, order_number, total_amount, shipping_amount, tax_amount, shipping_address_id")
      .eq("organization_id", organizationId)
      .in("id", ids)
      .order("id")
      .range(from, to)
  );
}

/** Output GST of a sale, by the same rules as the GST drafts. */
export function saleGst(ctx: BooksContext, rateFor: RateFor, order: OrderAmounts, lines: OrderLine[], soldOn: string, placeOfSupply: string | null) {
  return orderGst(ctx, {
    order: {
      id: order.id,
      orderNumber: order.order_number ?? order.id,
      date: soldOn,
      totalPaise: paiseFromNumeric(order.total_amount),
      shippingPaise: paiseFromNumeric(order.shipping_amount),
      customerGstin: null,
    },
    soldOn,
    channelTaxPaise: paiseFromNumeric(order.tax_amount),
    lines,
    rateFor,
    placeOfSupply,
    isReturn: false,
  });
}

/** Sales with their product cost, and postage, recognised at booking. */
async function collectSales(supabase: SupabaseClient, organizationId: string, ctx: BooksContext, period: Period) {
  const shipments = await fetchAll<{
    id: string;
    order_id: string;
    barcode: string | null;
    tracking_number: string | null;
    tariff_amount: Numeric;
    cod_amount: Numeric;
    payment_mode: string | null;
    status: string;
    booked_at: string;
    shipping_address_id: string | null;
  }>((from, to) =>
    supabase
      .from("shipments")
      .select("id, order_id, barcode, tracking_number, tariff_amount, cod_amount, payment_mode, status, booked_at, shipping_address_id")
      .eq("organization_id", organizationId)
      .gte("booked_at", istDayStartUtc(period.from))
      .lt("booked_at", istDayEndExclusiveUtc(period.to))
      .order("booked_at")
      .order("id")
      .range(from, to)
  );
  const dispatched = shipments.filter((row) => !NOT_DISPATCHED.has(row.status));
  const orderIds = dispatched.map((row) => row.order_id);
  const [orderRows, itemLines, costBook, books, rateFor] = await Promise.all([
    loadOrderAmounts(supabase, organizationId, orderIds),
    loadOrderLines(supabase, organizationId, orderIds),
    loadCostBook(supabase, organizationId),
    loadSourceEntries(supabase, organizationId, "order", orderIds),
    loadRates(supabase, organizationId, ctx),
  ]);
  const orders = new Map(orderRows.map((row) => [row.id, row]));
  const states = await loadStates(
    supabase,
    organizationId,
    dispatched.map((row) => row.shipping_address_id ?? orders.get(row.order_id)?.shipping_address_id)
  );

  const list = entryList(organizationId);
  const seenOrders = new Set<string>();
  for (const shipment of dispatched) {
    const date = istDate(shipment.booked_at);
    const tariffPaise = paiseFromNumeric(shipment.tariff_amount);
    if (tariffPaise > 0) {
      const reference = shipment.barcode ?? shipment.tracking_number ?? shipment.id;
      list.add(() => [shipmentChargeEntry({ shipmentId: shipment.id, reference, entryDate: date, tariffPaise })]);
    }
    const order = orders.get(shipment.order_id);
    if (!order || seenOrders.has(order.id)) continue;
    seenOrders.add(order.id);
    const totalPaise = paiseFromNumeric(order.total_amount);
    if (totalPaise <= 0) continue;
    list.add(() => {
      const shippingPaise = paiseFromNumeric(order.shipping_amount);
      const addressId = shipment.shipping_address_id ?? order.shipping_address_id;
      const orderNumber = order.order_number ?? order.id;
      const { gst, source } = saleGst(ctx, rateFor, order, itemLines.get(order.id) ?? [], date, addressId ? states.get(addressId) ?? null : null);
      const sale = orderSaleEntry({
        orderId: order.id,
        orderNumber,
        entryDate: date,
        totalPaise,
        shippingPaise,
        codPaise: String(shipment.payment_mode).toUpperCase() === "COD" ? paiseFromNumeric(shipment.cod_amount) : 0,
        gst,
        source,
      });
      const posted = books.get(order.id) ?? [];
      const postedSale = posted.find((entry) => entry.event === "sale");
      // A cost first known after the order came back, or after its sale was reversed, would never be taken out again.
      if (postedSale?.reversed || posted.some((entry) => entry.event === "rto")) return [sale];
      // A second parcel in a later month must not move the cost away from the month of the sale.
      const entryDate = postedSale?.date ?? date;
      const cogsPaise = orderCogsPaise(itemLines.get(order.id) ?? [], costBook, entryDate);
      return cogsPaise ? [sale, cogsEntry({ orderId: order.id, orderNumber, entryDate, cogsPaise })] : [sale];
    });
  }
  return list.finish();
}

function collectCodRemittances(organizationId: string, decisions: CodDecision[]) {
  const list = entryList(organizationId);
  for (const row of decisions) {
    list.add(() => {
      const remittance = remittanceOf(row);
      return remittance ? [remittance] : [];
    });
  }
  return list.finish();
}

/** PostBus payments: subscription, add-ons and AI credits. */
async function collectPayments(supabase: SupabaseClient, organizationId: string, ctx: BooksContext, period: Period) {
  const payments = await fetchAll<{
    id: string;
    amount_paise: Numeric;
    payment_purpose: string | null;
    paid_at: string | null;
    created_at: string;
  }>((from, to) =>
    supabase
      .from("payments")
      .select("id, amount_paise, payment_purpose, paid_at, created_at")
      .eq("organization_id", organizationId)
      .eq("status", "CAPTURED")
      .gte("created_at", istDayStartUtc(period.from))
      .lt("created_at", istDayEndExclusiveUtc(period.to))
      .order("id")
      .range(from, to)
  );
  const invoices = await fetchAllIn<{ payment_id: string; cgst_paise: Numeric; sgst_paise: Numeric; igst_paise: Numeric }>(
    ctx.gstRegistered ? payments.map((row) => row.id) : [],
    (ids, from, to) =>
      supabase
        .from("subscription_tax_invoices")
        .select("payment_id, cgst_paise, sgst_paise, igst_paise")
        .eq("organization_id", organizationId)
        .in("payment_id", ids)
        .order("id")
        .range(from, to)
  );
  const inputTax = new Map<string, GstSplit>(
    invoices.map((row) => [
      row.payment_id,
      { cgstPaise: Number(row.cgst_paise ?? 0), sgstPaise: Number(row.sgst_paise ?? 0), igstPaise: Number(row.igst_paise ?? 0) },
    ])
  );
  const list = entryList(organizationId);
  for (const payment of payments) {
    const amountPaise = Number(payment.amount_paise ?? 0);
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) continue;
    list.add(() => [
      platformPaymentEntry({
        paymentId: payment.id,
        entryDate: istDate(payment.paid_at ?? payment.created_at),
        amountPaise,
        purpose: payment.payment_purpose ?? "subscription",
        itc: inputTax.get(payment.id),
      }),
    ]);
  }
  return list.finish();
}

/** Sales, postage, first product costs, COD remittances and PostBus payments of a period. Throws when a read fails. */
export async function collectEntries(
  supabase: SupabaseClient,
  organizationId: string,
  ctx: BooksContext,
  period: Period
): Promise<Collected> {
  const parts = [
    await collectSales(supabase, organizationId, ctx, period),
    collectCodRemittances(organizationId, await loadCodDecisions(supabase, organizationId, period)),
    await collectPayments(supabase, organizationId, ctx, period),
  ];
  return { entries: parts.flatMap((part) => part.entries), failed: parts.reduce((sum, part) => sum + part.failed, 0) };
}

export type Parcel = {
  id: string;
  order_id: string;
  status: string;
  booked_at: string | null;
  rto_initiated_at: string | null;
  updated_at: string;
  shipping_address_id: string | null;
};

/** The parcels that were really sent, first booked first. An order is sold on the day of the first. */
export function sentParcels(parcels: Parcel[]) {
  const bookedAt = (parcel: Parcel) => new Date(parcel.booked_at!).getTime();
  return parcels
    .filter((parcel) => parcel.booked_at && !NOT_DISPATCHED.has(parcel.status))
    .sort((a, b) => bookedAt(a) - bookedAt(b) || (a.id < b.id ? -1 : 1));
}

/**
 * The IST day an order's last parcel came back; null while any sent parcel is not returned.
 * A scan dated before the sale still counts, on the day of the sale.
 */
export function returnDate(parcels: Parcel[], soldOn: string): string | null {
  const sent = sentParcels(parcels);
  if (!sent.length || sent.some((parcel) => parcel.status !== "RTO")) return null;
  return [soldOn, ...sent.map((parcel) => istDate(parcel.rto_initiated_at ?? parcel.updated_at))].sort().at(-1)!;
}

/**
 * All parcels of every order booked in the period, and of every order with a parcel that came back
 * or last changed as a return in it. The last search finds returns whose scan reached us late.
 * `alsoOrderIds` adds orders the caller knows of.
 */
export async function loadPeriodParcels(supabase: SupabaseClient, organizationId: string, period: Period, alsoOrderIds: string[] = []) {
  const fromUtc = istDayStartUtc(period.from);
  const toUtc = istDayEndExclusiveUtc(period.to);
  const shipments = () => supabase.from("shipments").select("order_id").eq("organization_id", organizationId);
  const [booked, returned, changed] = await Promise.all([
    fetchAll<{ order_id: string }>((from, to) =>
      shipments().gte("booked_at", fromUtc).lt("booked_at", toUtc).order("id").range(from, to)
    ),
    fetchAll<{ order_id: string }>((from, to) =>
      shipments().eq("status", "RTO").gte("rto_initiated_at", fromUtc).lt("rto_initiated_at", toUtc).order("id").range(from, to)
    ),
    fetchAll<{ order_id: string }>((from, to) =>
      shipments().eq("status", "RTO").gte("updated_at", fromUtc).lt("updated_at", toUtc).order("id").range(from, to)
    ),
  ]);
  const orderIds = [...new Set([...[...booked, ...returned, ...changed].map((row) => row.order_id), ...alsoOrderIds])];
  const rows = await fetchAllIn<Parcel>(orderIds, (ids, from, to) =>
    supabase
      .from("shipments")
      .select("id, order_id, status, booked_at, rto_initiated_at, updated_at, shipping_address_id")
      .eq("organization_id", organizationId)
      .in("order_id", ids)
      .order("id")
      .range(from, to)
  );
  const parcels = new Map<string, Parcel[]>();
  for (const row of rows) {
    const list = parcels.get(row.order_id) ?? [];
    list.push(row);
    parcels.set(row.order_id, list);
  }
  return { bookedIds: new Set(booked.map((row) => row.order_id)), orderIds, parcels };
}

/** Number of the next correction after the ones already posted. */
function nextFix(event: RegExp, entries: BookEntry[]) {
  return Math.max(0, ...entries.map((entry) => Number(event.exec(entry.event)?.[1] ?? 0))) + 1;
}

/**
 * Returns that came back or last changed in the period, corrections of the cost and of missing GST
 * for orders booked in it, and COD that India Post will not pay. All are worked out from what is posted, so call this after the
 * period's sales are in. Throws when a read fails. With `retax` GST by the seller's older rates is
 * brought to the current ones too.
 */
export async function collectCorrections(
  supabase: SupabaseClient,
  organizationId: string,
  ctx: BooksContext,
  period: Period,
  { retax = false }: { retax?: boolean } = {}
): Promise<Collected> {
  const { bookedIds, orderIds, parcels } = await loadPeriodParcels(supabase, organizationId, period);
  const books = await loadSourceEntries(supabase, organizationId, "order", orderIds);

  type Posted = { orderId: string; sale: BookEntry; costs: BookEntry[]; taxes: BookEntry[] };
  const returns: Array<Posted & { date: string }> = [];
  const costed: Array<Posted & { date: string }> = [];
  /** Orders that may still need GST, or that of the seller's rates in place of the store's. One that is coming back needs it first, so that both months are right. */
  const taxable: Posted[] = [];
  for (const orderId of orderIds) {
    const posted = books.get(orderId) ?? [];
    const sale = posted.find((entry) => entry.event === "sale");
    // Not in the books, taken out by hand, or already returned.
    if (!sale || sale.reversed || posted.some((entry) => entry.event === "rto")) continue;
    const costs = posted.filter((entry) => COST_EVENT.test(entry.event));
    const taxes = posted.filter((entry) => TAX_EVENT.test(entry.event));
    const order = { orderId, sale, costs, taxes };
    const date = returnDate(parcels.get(orderId) ?? [], sale.date);
    // It may be earlier than the period, when the scan reached us late. A later one waits for its own period.
    const returning = date !== null && date <= period.to;
    if (returning) returns.push({ ...order, date });
    // Tax the seller reversed by hand stays out.
    if ((returning || bookedIds.has(orderId)) && chargesGst(ctx, sale.date) && !taxes.some((entry) => entry.reversed)) taxable.push(order);
    if (date) continue;
    const cogs = costs.find((entry) => entry.event === "cogs");
    // A cost the seller reversed by hand stays out.
    if (cogs && bookedIds.has(orderId) && !costs.some((entry) => entry.reversed)) costed.push({ ...order, date: cogs.date });
  }

  const [itemLines, costBook, orderRows, rateFor] = await Promise.all([
    loadOrderLines(supabase, organizationId, [...costed, ...taxable].map((order) => order.orderId)),
    loadCostBook(supabase, organizationId),
    loadOrderAmounts(supabase, organizationId, [...returns, ...costed, ...taxable].map((order) => order.orderId)),
    loadRates(supabase, organizationId, ctx),
  ]);
  const orders = new Map(orderRows.map((row) => [row.id, row]));
  const orderNumber = (orderId: string) => orders.get(orderId)?.order_number ?? orderId;
  const addressOf = (orderId: string) => sentParcels(parcels.get(orderId) ?? [])[0]?.shipping_address_id ?? orders.get(orderId)?.shipping_address_id;
  const states = await loadStates(supabase, organizationId, taxable.map((order) => addressOf(order.orderId)));
  const toTax = taxable.flatMap((posted) => {
    const order = orders.get(posted.orderId);
    if (!order) return [];
    const { gst, source } = saleGst(ctx, rateFor, order, itemLines.get(posted.orderId) ?? [], posted.sale.date, states.get(addressOf(posted.orderId) ?? "") ?? null);
    // A rate of 0% counts too: it may replace other tax, and the sale is marked with it.
    return gstTotal(gst) > 0 || source === "rates" ? [{ ...posted, gst, source, shippingPaise: paiseFromNumeric(order.shipping_amount) }] : [];
  });

  const postedLines = await loadPostedLines(supabase, organizationId, [
    ...new Set([
      ...[...returns, ...toTax].flatMap((order) => [order.sale.id, ...order.taxes.map((entry) => entry.id)]),
      ...[...returns, ...costed].flatMap((order) => order.costs.map((entry) => entry.id)),
    ]),
  ]);
  const [losses, shortfalls] = await Promise.all([
    loadShortfalls(supabase, organizationId, returns.map((order) => order.orderId)),
    loadCodDecisions(supabase, organizationId, period).then((decisions) =>
      collectShortfalls(supabase, organizationId, decisions, new Set(returns.map((order) => order.orderId)))
    ),
  ]);
  const linesOf = (entries: BookEntry[]) => entries.filter((entry) => !entry.reversed).flatMap((entry) => postedLines.get(entry.id) ?? []);
  const costInBooks = (costs: BookEntry[]) =>
    linesOf(costs)
      .filter((line) => line.accountKey === "cogs")
      .reduce((sum, line) => sum + line.debitPaise - line.creditPaise, 0);

  const list = entryList(organizationId);
  list.add(() => shortfalls);
  const addedTax = new Map<string, PostingLine[]>();
  for (const { orderId, sale, taxes, gst, source, shippingPaise } of toTax) {
    list.add(() => {
      const fix = taxFixEntry({ orderId, orderNumber: orderNumber(orderId), entryDate: sale.date, lines: linesOf([sale, ...taxes]), gst, source, shippingPaise, fixNumber: nextFix(TAX_EVENT, taxes), retax });
      if (fix) addedTax.set(orderId, fix.lines);
      return fix ? [fix] : [];
    });
  }
  for (const { orderId, sale, costs, taxes, date } of returns) {
    list.add(() => {
      const lines = [...linesOf([sale, ...taxes]), ...(addedTax.get(orderId) ?? [])];
      const entry = returnFromPosted({ orderId, orderNumber: orderNumber(orderId), lines }, date);
      const cogsPaise = costInBooks(costs);
      const lossPaise = losses.get(orderId) ?? 0;
      return [
        ...(cogsPaise ? [cogsEntry({ orderId, orderNumber: orderNumber(orderId), entryDate: date, cogsPaise, returned: true })] : []),
        // The return takes the whole sale back, so the part India Post did not pay is no longer lost.
        ...(lossPaise > 0 ? [codLossReturnedEntry({ orderId, orderNumber: orderNumber(orderId), entryDate: date, amountPaise: lossPaise })] : []),
        entry,
      ];
    });
  }
  for (const { orderId, costs, date } of costed) {
    const expectedPaise = orderCogsPaise(itemLines.get(orderId) ?? [], costBook, date);
    if (expectedPaise === null) continue;
    list.add(() => {
      const fix = cogsFixEntry({
        orderId,
        orderNumber: orderNumber(orderId),
        entryDate: date,
        postedPaise: costInBooks(costs),
        expectedPaise,
        fixNumber: nextFix(COST_EVENT, costs),
      });
      return fix ? [fix] : [];
    });
  }
  return list.finish();
}
