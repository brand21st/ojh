/** What a decided row of a payment report puts in the books. Reads only; posting is in post.ts. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll, fetchAllIn } from "@/lib/supabase/fetch-all";
import { loadPostedLines, loadSourceEntries, type BookEntry } from "@/modules/ai-accountant/ledger/entries";
import { codRemittanceEntry, codShortfallEntry, type PostingEntry, type PostingLine } from "@/modules/ai-accountant/ledger/posting-rules";
import { paiseFromNumeric } from "@/modules/ai-accountant/money";
import { istDate, istDayEndExclusiveUtc, istDayStartUtc } from "@/modules/ai-accountant/period";

const COD_DECIDED = ["RECONCILED", "WRITTEN_OFF"];

type Numeric = string | number | null;
export type CodDecision = { rowId: string; orderId: string | null; status: string; expectedPaise: number | null; entryDate: string; article: string; reportedPaise: number; netPaise: number; commissionPaise: number };

type ReconRow = { id: string; report_row_id: string; order_id: string | null; status: string; expected_cod: Numeric; created_at: string };
type ReportRow = { id: string; article_barcode: string; delivered_on: string | null; cod_amount: Numeric; commission_amount: Numeric; net_amount: Numeric };
export const RECON_COLUMNS = "id, report_row_id, order_id, status, expected_cod, created_at";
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

/** Rows that came in during the period or were decided in it. A decision can come months after its report. */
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
  const rows = await fetchAllIn<ReportRow>([...recons.keys()], (ids, from, to) =>
    supabase.from("cod_report_rows").select(REPORT_ROW_COLUMNS).eq("organization_id", organizationId).in("id", ids).order("id").range(from, to)
  );
  return rows.map((row) => toDecision(recons.get(row.id)!, row));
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
