import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { fetchAll, fetchAllIn } from "@/lib/supabase/fetch-all";
import { writeAccountingAudit } from "@/modules/ai-accountant/audit";
import { ensureChartOfAccounts } from "@/modules/ai-accountant/chart";
import { parseCodFile, type CodColumnMap, type CodExtractedRow } from "@/modules/ai-accountant/cod/parse";
import { countReconciliations } from "@/modules/ai-accountant/cod/outstanding";
import { logProblems } from "@/modules/ai-accountant/ledger/collect";
import { collectShortfalls, findDuplicateRows, RECON_COLUMNS, remittanceOf, REPORT_ROW_COLUMNS, toDecision } from "@/modules/ai-accountant/ledger/cod-decisions";
import type { PostingEntry } from "@/modules/ai-accountant/ledger/posting-rules";
import { queueUpdateAfterSave } from "@/modules/ai-accountant/ledger/update-job";
import { postEntries } from "@/modules/ai-accountant/ledger/post";
import { paiseFromNumeric } from "@/modules/ai-accountant/money";
import { istDate } from "@/modules/ai-accountant/period";
import { AI_ACCOUNTANT_BUCKET } from "@/modules/ai-accountant/receipts";

export const MAX_COD_REPORT_BYTES = 15 * 1024 * 1024;
const ROW_BATCH = 500;
/** One insert is all or nothing, so all but the largest reports are either fully decided or not at all. */
const RECONCILIATION_BATCH = 5000;
/** No import runs this long, so one without a result has been cut off. */
const IMPORT_CUT_OFF_MS = 15 * 60_000;

export function sourceHash(bytes: Uint8Array | string) {
  return createHash("sha256").update(typeof bytes === "string" ? bytes : Buffer.from(bytes)).digest("hex");
}

/**
 * The same file always gives a parcel the same row id. Money is posted once per row id, so a row
 * that comes back after a failed import does not post again. A UUID of version 8.
 */
function reportRowId(organizationId: string, fileHash: string, article: string) {
  const bytes = createHash("sha256").update(`${organizationId}:${fileHash}:${article}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

export const columnMapSchema = z
  .object({
    article: z.number().int().min(0).max(200).optional(),
    cod: z.number().int().min(0).max(200).optional(),
    commission: z.number().int().min(0).max(200).optional(),
    net: z.number().int().min(0).max(200).optional(),
    date: z.number().int().min(0).max(200).optional(),
  })
  .strict();

export type ShipmentMatch = { id: string; order_id: string | null; cod_amount: string | number | null; status: string | null; payment_mode?: string | null };

/** Decides a reconciliation status for one remittance row. Pure. */
export function classifyRow(row: CodExtractedRow, shipment: ShipmentMatch | null, alreadyRemitted: boolean) {
  if (!shipment) return { status: "UNMATCHED", reason: "missing_shipment", expectedPaise: null as number | null };
  const expectedPaise = paiseFromNumeric(shipment.cod_amount);
  const status = String(shipment.status ?? "").toUpperCase();
  if (status.includes("CANCEL")) return { status: "UNMATCHED", reason: "cancelled_shipment", expectedPaise };
  if (alreadyRemitted) return { status: "NEEDS_REVIEW", reason: "duplicate_remittance", expectedPaise };
  if (status === "RTO") return { status: "NEEDS_REVIEW", reason: "rto_shipment", expectedPaise };
  if (String(shipment.payment_mode ?? "COD").toUpperCase() !== "COD") return { status: "NEEDS_REVIEW", reason: "prepaid_shipment", expectedPaise };
  if (row.codAmountPaise === expectedPaise) return { status: "RECONCILED", reason: null, expectedPaise };
  return { status: "NEEDS_REVIEW", reason: row.codAmountPaise < expectedPaise ? "short_remittance" : "excess_remittance", expectedPaise };
}

type Remittance = { rowId: string; row: CodExtractedRow; fallbackDate: string };

/** Money of the rows of a new report that match exactly. */
function remittanceEntries(organizationId: string, remittances: Remittance[]) {
  const entries: PostingEntry[] = [];
  const problems: string[] = [];
  for (const { rowId, row, fallbackDate } of remittances) {
    try {
      const entry = remittanceOf({ rowId, article: row.articleBarcode, entryDate: row.deliveredOn ?? fallbackDate, netPaise: row.netAmountPaise, commissionPaise: row.commissionPaise });
      if (entry) entries.push(entry);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : "unknown");
    }
  }
  logProblems("ai_accountant.cod_post_failed", organizationId, problems);
  return entries;
}

/** Best effort: the books update posts whatever is missing for decided rows. True when nothing is. */
async function postCodEntries(supabase: SupabaseClient, organizationId: string, make: () => PostingEntry[] | Promise<PostingEntry[]>): Promise<boolean> {
  const problems: string[] = [];
  let refused = 0;
  try {
    const entries = await make();
    await ensureChartOfAccounts(supabase, organizationId);
    // It logs the entries the database refuses itself.
    refused = (await postEntries(supabase, organizationId, entries)).failed;
  } catch (error) {
    problems.push(error instanceof Error ? error.message : "unknown");
  }
  logProblems("ai_accountant.cod_post_failed", organizationId, problems);
  return !refused && !problems.length;
}

export async function previewCodReport(file: File, columnMap?: CodColumnMap | null) {
  if (file.size > MAX_COD_REPORT_BYTES) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "COD reports must be 15 MB or smaller.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const parsed = await parseCodFile(bytes, file.name, columnMap);
  return { ...parsed, rows: parsed.rows.slice(0, 20), rowCount: parsed.rows.length };
}

function assertDone(error: { message: string } | null) {
  if (error) throw new Error(error.message, { cause: error });
}

const stillImporting = () => new AppError(ERROR_CODES.CONFLICT, "This file is still being imported. Check again in a few minutes.");

/**
 * The report already stored for this file. `complete`: every row is decided, or a person decided
 * one, so it stays. `importing`: it may still be on its way. `replaceable`: nothing was read, or its
 * import was cut off before every row was decided.
 */
async function findStoredReport(supabase: SupabaseClient, organizationId: string, hash: string) {
  const { data: report, error } = await supabase
    .from("cod_reports")
    .select("id, status, row_count, created_at")
    .eq("organization_id", organizationId)
    .eq("source_hash", hash)
    .maybeSingle();
  assertDone(error);
  if (!report) return null;
  const stored = { id: report.id as string, status: report.status as string };
  if (!report.row_count) return { ...stored, state: "replaceable" as const };
  const decisions = () =>
    supabase
      .from("cod_reconciliations")
      .select("id, cod_report_rows!inner(report_id)", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .eq("cod_report_rows.report_id", report.id);
  const [decided, byPerson] = await Promise.all([decisions(), decisions().not("resolved_by", "is", null)]);
  assertDone(decided.error ?? byPerson.error);
  if (decided.count === null || byPerson.count === null) throw new Error("The reconciliations could not be counted.");
  if (decided.count >= report.row_count) return { ...stored, state: "complete" as const };
  if (Date.now() - Date.parse(report.created_at) <= IMPORT_CUT_OFF_MS) return { ...stored, state: "importing" as const };
  return { ...stored, state: byPerson.count ? ("complete" as const) : ("replaceable" as const) };
}

/** Its rows and their reconciliations go with it. */
async function deleteReport(supabase: SupabaseClient, organizationId: string, reportId: string) {
  const { error } = await supabase.from("cod_reports").delete().eq("organization_id", organizationId).eq("id", reportId);
  assertDone(error);
}

type RowMatch = { row: CodExtractedRow; shipment: ShipmentMatch | null } & ReturnType<typeof classifyRow>;

/** Finds the parcel of every row and decides its status. Reads only. */
async function matchRows(supabase: SupabaseClient, organizationId: string, rows: CodExtractedRow[]): Promise<RowMatch[]> {
  const found = await fetchAllIn<ShipmentMatch & { barcode: string | null; tracking_number: string | null }>(
    rows.map((row) => row.articleBarcode),
    (articles, from, to) =>
      supabase
        .from("shipments")
        .select("id, order_id, cod_amount, status, payment_mode, barcode, tracking_number")
        .eq("organization_id", organizationId)
        .or(`barcode.in.(${articles.join(",")}),tracking_number.in.(${articles.join(",")})`)
        .order("id")
        .range(from, to)
  );
  const shipments = new Map<string, ShipmentMatch>();
  for (const row of found) {
    if (row.barcode) shipments.set(row.barcode.toUpperCase(), row);
    if (row.tracking_number) shipments.set(row.tracking_number.toUpperCase(), row);
  }
  const paid = await fetchAllIn<{ shipment_id: string }>(found.map((row) => row.id), (ids, from, to) =>
    supabase
      .from("cod_reconciliations")
      .select("shipment_id")
      .eq("organization_id", organizationId)
      .eq("status", "RECONCILED")
      .in("shipment_id", ids)
      .order("id")
      .range(from, to)
  );
  const remitted = new Set(paid.map((row) => row.shipment_id));
  return rows.map((row) => {
    const shipment = shipments.get(row.articleBarcode) ?? null;
    const result = classifyRow(row, shipment, Boolean(shipment && remitted.has(shipment.id)));
    // The same parcel can be listed under its barcode and its tracking number.
    if (shipment && result.status === "RECONCILED") remitted.add(shipment.id);
    return { row, shipment, ...result };
  });
}

/** Stores the report, its rows and their reconciliations, or nothing at all. */
async function storeReport(
  supabase: SupabaseClient,
  organizationId: string,
  matches: RowMatch[],
  fileHash: string,
  details: Record<string, unknown>
) {
  const rowIdOf = (row: CodExtractedRow) => reportRowId(organizationId, fileHash, row.articleBarcode);
  const { data, error } = await supabase
    .from("cod_reports")
    .insert({
      organization_id: organizationId,
      ...details,
      source_hash: fileHash,
      status: matches.length ? "EXTRACTED" : "NEEDS_REVIEW",
      row_count: matches.length,
      net_amount: matches.reduce((sum, { row }) => sum + row.netAmountPaise, 0) / 100,
    })
    .select("id, created_at")
    .single();
  // Another upload of the same file got here first.
  if (error?.code === "23505") throw stillImporting();
  assertDone(error);
  const report = data as { id: string; created_at: string };
  try {
    for (let i = 0; i < matches.length; i += ROW_BATCH) {
      const { error: rowError } = await supabase
        .from("cod_report_rows")
        .insert(
          matches.slice(i, i + ROW_BATCH).map(({ row }) => ({
            id: rowIdOf(row),
            organization_id: organizationId,
            report_id: report.id,
            article_barcode: row.articleBarcode,
            delivered_on: row.deliveredOn ?? null,
            cod_amount: row.codAmountPaise / 100,
            commission_amount: row.commissionPaise / 100,
            net_amount: row.netAmountPaise / 100,
          }))
        );
      assertDone(rowError);
    }
    const reconciliations = matches.map(({ row, shipment, status, reason, expectedPaise }) => ({
      organization_id: organizationId,
      report_row_id: rowIdOf(row),
      shipment_id: shipment?.id ?? null,
      order_id: shipment?.order_id ?? null,
      status,
      expected_cod: expectedPaise === null ? null : expectedPaise / 100,
      reported_cod: row.codAmountPaise / 100,
      variance: expectedPaise === null ? null : (row.codAmountPaise - expectedPaise) / 100,
      reason,
    }));
    for (let i = 0; i < reconciliations.length; i += RECONCILIATION_BATCH) {
      const { error: reconError } = await supabase.from("cod_reconciliations").insert(reconciliations.slice(i, i + RECONCILIATION_BATCH));
      assertDone(reconError);
    }
    const fallbackDate = istDate(report.created_at);
    const remittances: Remittance[] = matches
      .filter((match) => match.status === "RECONCILED")
      .map(({ row }) => ({ rowId: rowIdOf(row), row, fallbackDate }));
    return { report, remittances };
  } catch (error) {
    await deleteReport(supabase, organizationId, report.id).catch((cleanupError: Error) =>
      logError("ai_accountant.cod_cleanup_failed", { organizationId, reportId: report.id, message: cleanupError.message })
    );
    throw error;
  }
}

export async function ingestCodReport(
  supabase: SupabaseClient,
  input: { organizationId: string; userId: string; file: File; columnMap?: CodColumnMap | null }
) {
  const { organizationId } = input;
  if (input.file.size > MAX_COD_REPORT_BYTES) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "COD reports must be 15 MB or smaller.");
  const bytes = new Uint8Array(await input.file.arrayBuffer());
  const hash = sourceHash(bytes);
  const existing = await findStoredReport(supabase, organizationId, hash);
  if (existing?.state === "importing") throw stillImporting();
  if (existing?.state === "complete") return { reportId: existing.id, duplicate: true, status: existing.status };

  let parsed;
  try {
    parsed = await parseCodFile(bytes, input.file.name, input.columnMap);
  } catch {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not read this file. Upload the India Post COD report as XLSX, CSV or PDF.");
  }
  // One row per article per report; the last occurrence wins.
  const unique = [...new Map(parsed.rows.map((row) => [row.articleBarcode, row])).values()];

  let stored: Awaited<ReturnType<typeof storeReport>>;
  try {
    // It goes before the matching, or its own rows would make every parcel look paid already.
    if (existing) await deleteReport(supabase, organizationId, existing.id);
    const matches = await matchRows(supabase, organizationId, unique);
    stored = await storeReport(supabase, organizationId, matches, hash, {
      file_name: input.file.name.slice(0, 200),
      format: parsed.format,
      column_map: parsed.columnMap,
      created_by: input.userId,
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    logError("ai_accountant.cod_import_failed", { organizationId, message: error instanceof Error ? error.message : "unknown" });
    throw new AppError(ERROR_CODES.JOB_FAILED, "Could not save this COD report. Please upload it again.");
  }
  const { report, remittances } = stored;
  const matched = remittances.length;

  // Money goes last. From here on the report is kept, whatever fails.
  if (matched) await postCodEntries(supabase, organizationId, () => remittanceEntries(organizationId, remittances));
  const { error: totalsError } = await supabase
    .from("cod_reports")
    .update({ matched_count: matched, ...(unique.length && matched === unique.length ? { status: "RECONCILED" } : {}) })
    .eq("organization_id", organizationId)
    .eq("id", report.id);
  if (totalsError) logError("ai_accountant.cod_report_totals_failed", { organizationId, reportId: report.id, message: totalsError.message });

  const { error: uploadError } = await supabase.storage
    .from(AI_ACCOUNTANT_BUCKET)
    .upload(`${organizationId}/cod/${report.id}.${parsed.format.toLowerCase()}`, bytes, {
      upsert: true,
      contentType: "application/octet-stream",
    });
  if (uploadError) logError("ai_accountant.cod_upload_failed", { organizationId, reportId: report.id, message: uploadError.message });

  await writeAccountingAudit(supabase, {
    organizationId,
    actorId: input.userId,
    action: "cod_report.ingested",
    targetType: "cod_report",
    targetId: report.id,
    metadata: { rows: unique.length, matched, format: parsed.format },
  });
  return { reportId: report.id, duplicate: false, format: parsed.format, rows: unique.length, matched, warnings: parsed.warnings };
}

const RECONCILIATION_STATUSES = ["RECONCILED", "NEEDS_REVIEW", "UNMATCHED", "WRITTEN_OFF"];
const RECONCILIATION_COLUMNS =
  "id, report_row_id, status, expected_cod, reported_cod, variance, reason, shipment_id, order_id, resolution_note, created_at, cod_report_rows(article_barcode, delivered_on, commission_amount, net_amount)";

/**
 * The latest 50 reports and 200 rows, and a count of all rows by status. `payment_recorded`: writing
 * the row off ignores it, because its parcel's payment is already recorded.
 */
export async function listCodReports(supabase: SupabaseClient, organizationId: string, statuses?: string[]) {
  let recon = supabase
    .from("cod_reconciliations")
    .select(RECONCILIATION_COLUMNS)
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (statuses?.length) recon = recon.in("status", statuses);
  const [reports, rows, ...counts] = await Promise.all([
    supabase
      .from("cod_reports")
      .select("id, file_name, status, format, row_count, matched_count, net_amount, created_at")
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: false })
      .limit(50),
    recon,
    ...RECONCILIATION_STATUSES.map((status) => countReconciliations(supabase, organizationId, [status])),
  ]);
  assertDone(reports.error ?? rows.error);
  const summary: Record<string, number> = Object.fromEntries(RECONCILIATION_STATUSES.map((status, i) => [status, counts[i]!]));
  const listed = rows.data ?? [];
  const duplicates = await findDuplicateRows(supabase, organizationId, listed.filter((row) => row.status !== "RECONCILED"));
  return { reports: reports.data ?? [], reconciliations: listed.map((row) => ({ ...row, payment_recorded: duplicates.has(row.report_row_id) })), summary };
}

/** Every reconciliation row, newest first. */
export function listAllReconciliations(supabase: SupabaseClient, organizationId: string) {
  return fetchAll<Record<string, unknown>>((from, to) =>
    supabase
      .from("cod_reconciliations")
      .select(RECONCILIATION_COLUMNS)
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: false })
      .order("id")
      .range(from, to)
  );
}

export const resolveSchema = z.object({
  status: z.enum(["RECONCILED", "WRITTEN_OFF", "UNMATCHED"]),
  note: z.string().trim().min(3).max(500),
});

/**
 * Manual decision on a review-queue row. Accepting and writing off post what India Post paid, and
 * what it did not pay as a cost. Writing off a payment that is already recorded posts nothing.
 */
export async function resolveReconciliation(
  supabase: SupabaseClient,
  organizationId: string,
  id: string,
  raw: unknown,
  userId: string
) {
  const body = resolveSchema.parse(raw);
  const { data: recon, error: reconError } = await supabase
    .from("cod_reconciliations")
    .select(RECON_COLUMNS)
    .eq("organization_id", organizationId)
    .eq("id", id)
    .maybeSingle();
  assertDone(reconError);
  if (!recon) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Reconciliation row not found.");
  const { data: row, error: rowError } = await supabase
    .from("cod_report_rows")
    .select(REPORT_ROW_COLUMNS)
    .eq("organization_id", organizationId)
    .eq("id", recon.report_row_id)
    .single();
  assertDone(rowError);
  if (!row) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Reconciliation row not found.");

  // The status is checked in the same write, so of two clicks only one goes on to post.
  const { data: changed, error: updateError } = await supabase
    .from("cod_reconciliations")
    .update({ status: body.status, resolution_note: body.note, resolved_by: userId, resolved_at: new Date().toISOString() })
    .eq("organization_id", organizationId)
    .eq("id", id)
    .neq("status", "RECONCILED")
    // Its money is in the books, so it cannot go back to having no decision.
    .neq("status", body.status === "UNMATCHED" ? "WRITTEN_OFF" : "RECONCILED")
    .select("id");
  if (updateError) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not save your decision. Please try again.");
  if (!changed?.length) throw new AppError(ERROR_CODES.CONFLICT, body.status === "UNMATCHED" ? "This row is already accepted or written off." : "This row is already reconciled.");
  if (body.status !== "UNMATCHED") {
    const decision = toDecision(recon, row, body.status);
    const posted = await postCodEntries(supabase, organizationId, async () => {
      if (body.status === "WRITTEN_OFF" && (await findDuplicateRows(supabase, organizationId, [recon])).size) return [];
      const remittance = remittanceOf(decision);
      return [...(remittance ? [remittance] : []), ...(await collectShortfalls(supabase, organizationId, [decision]))];
    });
    // An update finds the row by the day it was created, which the daily one may no longer reach.
    if (!posted) await queueUpdateAfterSave(supabase, organizationId, { userId, from: istDate(recon.created_at) });
  }
  await writeAccountingAudit(supabase, {
    organizationId,
    actorId: userId,
    action: "cod_reconciliation.resolved",
    targetType: "cod_reconciliation",
    targetId: id,
    metadata: { status: body.status },
  });
  return { id, status: body.status };
}
