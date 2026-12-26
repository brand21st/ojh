/** What a decided row of a payment report puts in the books. Reads only; posting is in post.ts. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll, fetchAllIn } from "@/lib/supabase/fetch-all";
import { loadPostedLines, loadSourceEntries, type BookEntry } from "@/modules/ai-accountant/ledger/entries";
import { codRemittanceEntry, codShortfallEntry, type PostingEntry, type PostingLine } from "@/modules/ai-accountant/ledger/posting-rules";
import { paiseFromNumeric } from "@/modules/ai-accountant/money";
import { istDate, istDayEndExclusiveUtc, istDayStartUtc } from "@/modules/ai-accountant/period";

const COD_DECIDED = ["RECONCILED", "WRITTEN_OFF"];
const DUPLICATE = "duplicate_remittance";

type Numeric = string | number | null;
export type CodDecision = { rowId: string; orderId: string | null; status: string; expectedPaise: number | null; entryDate: string; article: string; reportedPaise: number; netPaise: number; commissionPaise: number };

type RowOfParcel = { report_row_id: string; shipment_id: string | null; reason: string | null };
type ReconRow = RowOfParcel & { id: string; order_id: string | null; status: string; expected_cod: Numeric; created_at: string };
type ReportRow = { id: string; article_barcode: string; delivered_on: string | null; cod_amount: Numeric; commission_amount: Numeric; net_amount: Numeric };
export const RECON_COLUMNS = "id, report_row_id, shipment_id, order_id, status, reason, expected_cod, created_at";
export const REPORT_ROW_COLUMNS = "id, article_barcode, delivered_on, cod_amount, commission_amount, net_amount";

export function toDecision(recon: ReconRow, row: ReportRow, status = recon.status): CodDecision {
  return {
    rowId: row.id,
    orderId: recon.order_id,
    status,
    expectedPaise: recon.expected_cod === null || recon.expected_cod === undefined ? null : paiseFromNumeric(recon.expected_cod),
    entryDate: row.delivered_on ?? istDate(recon.created_at),
    article: row.article_barcode,
    reportedPaise: paiseFromNumeric(row.cod_amount),
    netPaise: paiseFromNumeric(row.net_amount),
    commissionPaise: paiseFromNumeric(row.commission_amount),
  };
}

/**
 * The rows, of those given, that report a payment already recorded for their parcel; by report row
 * id. Writing one off puts nothing in the books. The payment is recorded when it is posted, or will
 * be by the next update: for an accepted row always, of two written-off rows for the one decided
 * first. A payment the seller reversed by hand is not recorded.
 */
export async function findDuplicateRows(supabase: SupabaseClient, organizationId: string, rows: RowOfParcel[]): Promise<Set<string>> {
  const duplicates = new Set(rows.filter((row) => row.reason === DUPLICATE).map((row) => row.report_row_id));
  const open = rows.filter((row) => row.shipment_id && !duplicates.has(row.report_row_id));
  type Decided = RowOfParcel & { shipment_id: string; status: string; created_at: string; resolved_at: string | null };
  const decided = await fetchAllIn<Decided>(open.map((row) => row.shipment_id!), (ids, from, to) =>
    supabase
      .from("cod_reconciliations")
      .select("report_row_id, shipment_id, status, reason, created_at, resolved_at")
      .eq("organization_id", organizationId)
      .in("status", COD_DECIDED)
      .in("shipment_id", ids)
      .order("id")
      .range(from, to)
  );
  const byParcel = new Map<string, Decided[]>();
  for (const row of decided) byParcel.set(row.shipment_id, [...(byParcel.get(row.shipment_id) ?? []), row]);
  const shared = open.filter((row) => byParcel.get(row.shipment_id!)?.some((other) => other.report_row_id !== row.report_row_id));
  if (!shared.length) return duplicates;
  const rowIds = [...new Set(shared.flatMap((row) => byParcel.get(row.shipment_id!)!.map((other) => other.report_row_id)))];
  const [entries, amounts] = await Promise.all([
    loadSourceEntries(supabase, organizationId, "cod_report_row", rowIds),
    fetchAllIn<Pick<ReportRow, "id" | "net_amount" | "commission_amount">>(rowIds, (ids, from, to) =>
      supabase.from("cod_report_rows").select("id, net_amount, commission_amount").eq("organization_id", organizationId).in("id", ids).order("id").range(from, to)
    ),
  ]);
  const pays = new Set(
    amounts
      .filter((row) => paidPaise({ netPaise: paiseFromNumeric(row.net_amount), commissionPaise: paiseFromNumeric(row.commission_amount) }))
      .map((row) => row.id)
  );
  const remittance = (rowId: string) => entries.get(rowId)?.find((entry) => entry.event === "remittance");
  const isPosted = (rowId: string) => remittance(rowId)?.reversed === false;
  const decidedAt = (row: Decided) => new Date(row.resolved_at ?? row.created_at).getTime();
  const isBefore = (a: Decided, b: Decided) => decidedAt(a) - decidedAt(b) < 0 || (decidedAt(a) === decidedAt(b) && a.report_row_id < b.report_row_id);
  for (const { report_row_id: rowId, shipment_id: shipmentId } of shared) {
    if (isPosted(rowId)) continue;
    const parcel = byParcel.get(shipmentId!)!;
    // Undefined while the row has no decision: every decided one came before it.
    const own = parcel.find((row) => row.report_row_id === rowId);
    const recorded = parcel.some((other) => {
      if (other.report_row_id === rowId) return false;
      if (remittance(other.report_row_id)) return isPosted(other.report_row_id);
      if (!pays.has(other.report_row_id)) return false;
      return other.status === "RECONCILED" || (other.reason !== DUPLICATE && (!own || isBefore(other, own)));
    });
    if (recorded) duplicates.add(rowId);
  }
  return duplicates;
}

/** The rows without the written-off ones that report a payment already recorded. */
async function withoutIgnored<T extends RowOfParcel & { status: string }>(supabase: SupabaseClient, organizationId: string, rows: T[]): Promise<T[]> {
  const writtenOff = rows.filter((row) => row.status === "WRITTEN_OFF");
  if (!writtenOff.length) return rows;
  const duplicates = await findDuplicateRows(supabase, organizationId, writtenOff);
  return rows.filter((row) => row.status !== "WRITTEN_OFF" || !duplicates.has(row.report_row_id));
}

/** The decisions of these rows that put something in the books. */
async function toDecisions(supabase: SupabaseClient, organizationId: string, recons: ReconRow[]): Promise<CodDecision[]> {
  const kept = new Map((await withoutIgnored(supabase, organizationId, recons)).map((row) => [row.report_row_id, row]));
  const rows = await fetchAllIn<ReportRow>([...kept.keys()], (ids, from, to) =>
    supabase.from("cod_report_rows").select(REPORT_ROW_COLUMNS).eq("organization_id", organizationId).in("id", ids).order("id").range(from, to)
  );
  return rows.map((row) => toDecision(kept.get(row.id)!, row));
}

/**
 * Rows that came in during the period or were decided in it. A decision can come months after its
 * report. Written-off duplicates are left out.
 */
export async function loadCodDecisions(supabase: SupabaseClient, organizationId: string, period: { from: string; to: string }): Promise<CodDecision[]> {
  const inPeriod = (column: "created_at" | "resolved_at") =>
    fetchAll<ReconRow>((from, to) =>
      supabase
        .from("cod_reconciliations")
        .select(RECON_COLUMNS)
        .eq("organization_id", organizationId)
        .in("status", COD_DECIDED)
        .gte(column, istDayStartUtc(period.from))
        .lt(column, istDayEndExclusiveUtc(period.to))
        .order("id")
        .range(from, to)
    );
  const recons = new Map([...(await inPeriod("created_at")), ...(await inPeriod("resolved_at"))].map((row) => [row.report_row_id, row]));
  return toDecisions(supabase, organizationId, [...recons.values()]);
}

/** Fees India Post kept of the payments of some parcels. */
export async function codCommission(supabase: SupabaseClient, organizationId: string, shipmentIds: string[]): Promise<number> {
  const recons = await fetchAllIn<ReconRow>(shipmentIds, (ids, from, to) =>
    supabase.from("cod_reconciliations").select(RECON_COLUMNS).eq("organization_id", organizationId).in("status", COD_DECIDED).in("shipment_id", ids).order("id").range(from, to)
  );
  const decisions = await toDecisions(supabase, organizationId, recons);
  return decisions.filter(paidPaise).reduce((sum, row) => sum + row.commissionPaise, 0);
}

/** What India Post paid for a parcel, with the fee it kept. */
const paidPaise = (row: Pick<CodDecision, "netPaise" | "commissionPaise">) =>
  row.netPaise + row.commissionPaise > 0 ? Math.max(0, row.netPaise) + row.commissionPaise : 0;

/** Null when nothing was paid. */
export function remittanceOf(row: Pick<CodDecision, "rowId" | "article" | "entryDate" | "netPaise" | "commissionPaise">): PostingEntry | null {
  if (!paidPaise(row)) return null;
  return codRemittanceEntry({ reportRowId: row.rowId, article: row.article, entryDate: row.entryDate, netPaise: Math.max(0, row.netPaise), commissionPaise: row.commissionPaise });
}

/** Net debit of an account over some lines. */
const debitOf = (lines: PostingLine[], key: string) =>
  lines.filter((line) => line.accountKey === key).reduce((sum, line) => sum + line.debitPaise - line.creditPaise, 0);

/** The report rows of some orders, by order id, with their entries in the books. */
async function loadCodOfOrders(supabase: SupabaseClient, organizationId: string, orderIds: string[]) {
  const recons = await fetchAllIn<{ report_row_id: string; order_id: string }>(orderIds, (ids, from, to) =>
    supabase.from("cod_reconciliations").select("report_row_id, order_id").eq("organization_id", organizationId).in("order_id", ids).order("id").range(from, to)
  );
  if (!recons.length) return [];
  const entries = await loadSourceEntries(supabase, organizationId, "cod_report_row", recons.map((row) => row.report_row_id));
  const kept = (rowId: string): BookEntry[] => (entries.get(rowId) ?? []).filter((entry) => !entry.reversed);
  return recons.map((row) => ({ orderId: row.order_id, rowId: row.report_row_id, entries: kept(row.report_row_id) }));
}

/**
 * The COD India Post will not pay, for decided rows. Never more than the books still expect for the
 * order, so a parcel in two reports is not lost twice. An order whose sale is not in the books, was
 * taken out by hand or came back has none; `returning` are the orders this update is about to return.
 */
export async function collectShortfalls(supabase: SupabaseClient, organizationId: string, decisions: CodDecision[], returning: Set<string> = new Set()): Promise<PostingEntry[]> {
  const short = decisions.flatMap((row) => {
    if (!row.orderId || row.expectedPaise === null || returning.has(row.orderId)) return [];
    const shortPaise = row.expectedPaise - (row.status === "RECONCILED" ? row.reportedPaise : paidPaise(row));
    return shortPaise > 0 ? [{ ...row, orderId: row.orderId, shortPaise }] : [];
  });
  if (!short.length) return [];
  const orderIds = [...new Set(short.map((row) => row.orderId))];
  const [books, cod] = await Promise.all([loadSourceEntries(supabase, organizationId, "order", orderIds), loadCodOfOrders(supabase, organizationId, orderIds)]);
  const sales = new Map(
    orderIds.flatMap((orderId) => {
      const posted = books.get(orderId) ?? [];
      const sale = posted.find((entry) => entry.event === "sale" && !entry.reversed);
      return sale && !posted.some((entry) => entry.event === "rto") ? [[orderId, sale.id] as const] : [];
    })
  );
  const lines = await loadPostedLines(supabase, organizationId, [...sales.values(), ...cod.flatMap((row) => row.entries.map((entry) => entry.id))]);
  const expected = new Map([...sales].map(([orderId, saleId]) => [orderId, debitOf(lines.get(saleId) ?? [], "cod_receivable")]));
  const inBooks = new Set<string>();
  for (const { orderId, rowId, entries } of cod) {
    for (const entry of entries) {
      inBooks.add(rowId);
      if (expected.has(orderId)) expected.set(orderId, expected.get(orderId)! + debitOf(lines.get(entry.id) ?? [], "cod_receivable"));
    }
  }
  // What a row pays itself is taken off first, whether or not it is in the books yet.
  for (const row of short) if (!inBooks.has(row.rowId) && expected.has(row.orderId)) expected.set(row.orderId, expected.get(row.orderId)! - paidPaise(row));
  return short.flatMap((row) => {
    const amountPaise = Math.min(row.shortPaise, expected.get(row.orderId) ?? 0);
    if (amountPaise <= 0) return [];
    expected.set(row.orderId, expected.get(row.orderId)! - amountPaise);
    return [codShortfallEntry({ reportRowId: row.rowId, article: row.article, entryDate: row.entryDate, amountPaise })];
  });
}

/** Losses in the books for orders that are coming back, by order id. */
export async function loadShortfalls(supabase: SupabaseClient, organizationId: string, orderIds: string[]) {
  const losses = (await loadCodOfOrders(supabase, organizationId, orderIds)).flatMap((row) =>
    row.entries.filter((entry) => entry.event === "shortfall").map((entry) => ({ orderId: row.orderId, id: entry.id }))
  );
  const lines = await loadPostedLines(supabase, organizationId, losses.map((loss) => loss.id));
  const byOrder = new Map<string, number>();
  for (const { orderId, id } of losses) byOrder.set(orderId, (byOrder.get(orderId) ?? 0) + debitOf(lines.get(id) ?? [], "cod_shortfall"));
  return byOrder;
}
