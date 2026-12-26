import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { ensureChartOfAccounts } from "@/modules/ai-accountant/chart";
import { loadBooksContext } from "@/modules/ai-accountant/books-context";
import { fetchAll, fetchAllIn } from "@/lib/supabase/fetch-all";
import { collectCorrections, collectEntries, logProblems, TAX_EVENT, type Collected } from "@/modules/ai-accountant/ledger/collect";
import { assertBalanced, type PostingEntry, type PostingLine } from "@/modules/ai-accountant/ledger/posting-rules";
import { istDate } from "@/modules/ai-accountant/period";

const POST_BATCH = 200;

function toRpcLines(lines: PostingLine[]) {
  return lines.map((line) => ({
    account_key: line.accountKey,
    debit_paise: line.debitPaise,
    credit_paise: line.creditPaise,
    memo: line.memo ?? null,
    party: line.party ?? null,
    gst_component: line.gstComponent ?? null,
  }));
}

function toRpcEntry(entry: PostingEntry) {
  return {
    memo: entry.memo,
    source_type: entry.sourceType,
    source_id: entry.sourceId,
    source_event: entry.sourceEvent,
    entry_date: entry.entryDate,
  };
}

export async function postEntry(
  supabase: SupabaseClient,
  organizationId: string,
  entry: PostingEntry,
  options?: { createdBy?: string | null; reversalOf?: string | null }
): Promise<string> {
  const checked = assertBalanced(entry);
  const { data, error } = await supabase.rpc("accounting_post_entry", {
    p_org: organizationId,
    p_entry: {
      ...toRpcEntry(checked),
      created_by: options?.createdBy ?? null,
      reversal_of: options?.reversalOf ?? null,
    },
    p_lines: toRpcLines(checked.lines),
  });
  if (error) {
    logError("ai_accountant.post_entry_failed", {
      organizationId,
      sourceType: checked.sourceType,
      sourceEvent: checked.sourceEvent,
      message: error.message,
    });
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not post the journal entry.");
  }
  return String(data);
}

async function existingSourceKeys(supabase: SupabaseClient, organizationId: string, entries: PostingEntry[]) {
  const idsByType = new Map<string, string[]>();
  for (const entry of entries) {
    const ids = idsByType.get(entry.sourceType) ?? [];
    ids.push(entry.sourceId);
    idsByType.set(entry.sourceType, ids);
  }
  const keys = new Set<string>();
  for (const [sourceType, sourceIds] of idsByType) {
    const rows = await fetchAllIn<{ source_id: string; source_event: string | null }>(sourceIds, (ids, from, to) =>
      supabase
        .from("journal_entries")
        .select("source_id, source_event")
        .eq("organization_id", organizationId)
        .eq("source_type", sourceType)
        .in("source_id", ids)
        .order("id")
        .range(from, to)
    );
    for (const row of rows) keys.add(`${sourceType}:${row.source_id}:${row.source_event}`);
  }
  return keys;
}

export type SyncResult = { posted: number; skipped: number; failed: number; bySource: Record<string, number> };

/** Posts what is not in the books yet. An entry the database refuses counts as failed and does not stop the rest. */
export async function postEntries(
  supabase: SupabaseClient,
  organizationId: string,
  entries: PostingEntry[]
): Promise<SyncResult & { failedSourceIds: Set<string> }> {
  const result = { posted: 0, skipped: 0, failed: 0, bySource: {} as Record<string, number>, failedSourceIds: new Set<string>() };
  // The database answers an already-posted entry with its id, so new entries are told apart here.
  const known = await existingSourceKeys(supabase, organizationId, entries);
  const fresh: PostingEntry[] = [];
  for (const entry of entries) {
    const key = `${entry.sourceType}:${entry.sourceId}:${entry.sourceEvent}`;
    if (known.has(key)) {
      result.skipped += 1;
      continue;
    }
    known.add(key);
    fresh.push(entry);
  }

  const problems: string[] = [];
  for (let start = 0; start < fresh.length; start += POST_BATCH) {
    const batch = fresh.slice(start, start + POST_BATCH);
    const { data, error } = await supabase.rpc("accounting_post_entries", {
      p_org: organizationId,
      p_entries: batch.map((entry) => ({ entry: toRpcEntry(entry), lines: toRpcLines(entry.lines) })),
    });
    if (error) throw new Error(error.message, { cause: error });
    const answers = new Map(
      ((data ?? []) as Array<{ idx: number; entry_id: string | null; error: string | null }>).map((row) => [row.idx, row])
    );
    batch.forEach((entry, idx) => {
      const answer = answers.get(idx);
      if (answer?.entry_id) {
        result.posted += 1;
        result.bySource[entry.sourceType] = (result.bySource[entry.sourceType] ?? 0) + 1;
        return;
      }
      result.failed += 1;
      result.failedSourceIds.add(entry.sourceId);
      problems.push(`${entry.sourceType}:${entry.sourceEvent} ${answer?.error ?? "no answer from the database"}`);
    });
  }
  logProblems("ai_accountant.post_entries_failed", organizationId, problems);
  return result;
}

/**
 * Brings the books up to date for a date range: sales, postage, product costs, COD remittances and
 * PostBus payments, then returns and corrections of cost and GST worked out from what was really posted.
 * Safe to repeat: each source posts at most once. Throws when a read or a whole batch fails.
 * `retax`: the seller asked to use the current GST rates for past orders.
 */
export async function syncLedger(
  supabase: SupabaseClient,
  organizationId: string,
  period: { from: string; to: string },
  options: { retax?: boolean } = {}
): Promise<SyncResult> {
  await ensureChartOfAccounts(supabase, organizationId);
  const ctx = await loadBooksContext(supabase, organizationId);
  const range = { from: ctx.booksStartDate && ctx.booksStartDate > period.from ? ctx.booksStartDate : period.from, to: period.to };
  const total: SyncResult = { posted: 0, skipped: 0, failed: 0, bySource: {} };

  /** Posts the `last` event only for orders whose other entries were not refused. */
  const post = async ({ entries, failed }: Collected, isLast: (entry: PostingEntry) => boolean) => {
    const first = await postEntries(supabase, organizationId, entries.filter((entry) => !isLast(entry)));
    const last = entries.filter(isLast);
    const ready = last.filter((entry) => !first.failedSourceIds.has(entry.sourceId));
    const second = await postEntries(supabase, organizationId, ready);
    total.failed += failed + last.length - ready.length;
    for (const part of [first, second]) {
      total.posted += part.posted;
      total.skipped += part.skipped;
      total.failed += part.failed;
      for (const [source, count] of Object.entries(part.bySource)) total.bySource[source] = (total.bySource[source] ?? 0) + count;
    }
  };

  // No product cost without its sale.
  await post(await collectEntries(supabase, organizationId, ctx, range), (entry) => entry.sourceEvent === "cogs");
  // The return goes last: once it is in the books the order is never looked at again, so its stock must be back first.
  await post(await collectCorrections(supabase, organizationId, ctx, range, options), (entry) => entry.sourceEvent === "rto");
  return total;
}

export const manualEntrySchema = z.object({
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  memo: z.string().trim().min(1).max(240),
  lines: z
    .array(
      z.object({
        accountCode: z.string().trim().min(1).max(20),
        debitPaise: z.number().int().min(0).default(0),
        creditPaise: z.number().int().min(0).default(0),
        memo: z.string().trim().max(240).optional(),
        party: z.string().trim().max(120).optional(),
      })
    )
    .min(2)
    .max(50),
});

/** Manual journal entry by account code (opening balances, adjustments). */
export async function postManualEntry(
  supabase: SupabaseClient,
  organizationId: string,
  raw: unknown,
  userId: string
) {
  const body = manualEntrySchema.parse(raw);
  await ensureChartOfAccounts(supabase, organizationId);
  const entry = assertBalanced({
    sourceType: "manual",
    sourceId: randomUUID(),
    sourceEvent: "manual",
    entryDate: body.entryDate,
    memo: body.memo,
    lines: body.lines.map((line) => ({
      accountKey: line.accountCode,
      debitPaise: line.debitPaise,
      creditPaise: line.creditPaise,
      memo: line.memo ?? null,
      party: line.party ?? null,
    })),
  });
  const { data, error } = await supabase.rpc("accounting_post_entry", {
    p_org: organizationId,
    p_entry: {
      memo: entry.memo,
      source_type: entry.sourceType,
      source_id: entry.sourceId,
      source_event: entry.sourceEvent,
      entry_date: entry.entryDate,
      created_by: userId,
    },
    p_lines: entry.lines.map((line) => ({
      account_code: line.accountKey,
      debit_paise: line.debitPaise,
      credit_paise: line.creditPaise,
      memo: line.memo,
      party: line.party,
    })),
  });
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not post the journal entry. Check the account codes.");
  return { entryId: String(data) };
}

function assertRead(error: { message: string } | null) {
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not read the journal. Please try again.");
}

/** The GST added to or corrected on a sale is part of it, so it is reversed with it. The day is that of the sale's reversal. */
async function reverseTaxFixes(supabase: SupabaseClient, organizationId: string, sale: { id: string; source_id: string }, userId: string, entryDate: string) {
  const { data: fixes, error } = await supabase
    .from("journal_entries")
    .select("id, source_event")
    .eq("organization_id", organizationId)
    .eq("source_type", "order")
    .eq("source_id", sale.source_id);
  assertRead(error);
  const ids = (fixes ?? []).filter((row) => TAX_EVENT.test(row.source_event ?? "")).map((row) => row.id as string);
  if (!ids.length) return;
  const { data: reversals, error: reversalsError } = await supabase
    .from("journal_entries")
    .select("reversal_of, entry_date")
    .eq("organization_id", organizationId)
    .in("reversal_of", [sale.id, ...ids]);
  assertRead(reversalsError);
  const done = new Map((reversals ?? []).map((row) => [row.reversal_of as string, row.entry_date as string]));
  for (const id of ids) if (!done.has(id)) await reverseEntry(supabase, organizationId, id, userId, done.get(sale.id) ?? entryDate);
}

/** Posts a mirror entry, dated today unless told otherwise. The original stays posted; reports net to zero. */
export async function reverseEntry(supabase: SupabaseClient, organizationId: string, entryId: string, userId: string, entryDate = istDate()) {
  const { data: entry, error: entryError } = await supabase
    .from("journal_entries")
    .select("id, memo, status, source_type, source_id, source_event")
    .eq("organization_id", organizationId)
    .eq("id", entryId)
    .maybeSingle();
  assertRead(entryError);
  if (!entry) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Journal entry not found.");
  if (entry.source_type === "reversal") throw new AppError(ERROR_CODES.CONFLICT, "A reversal cannot be reversed.");
  // Before the sale: if one fails, the sale can still be reversed again.
  if (entry.source_type === "order" && entry.source_event === "sale") await reverseTaxFixes(supabase, organizationId, entry, userId, entryDate);
  const { data: lines, error: linesError } = await supabase
    .from("journal_lines")
    .select("debit_paise, credit_paise, memo, party, gst_component, ledger_accounts(code)")
    .eq("organization_id", organizationId)
    .eq("entry_id", entryId);
  assertRead(linesError);
  const { data, error } = await supabase.rpc("accounting_post_entry", {
    p_org: organizationId,
    p_entry: {
      memo: `Reversal: ${entry.memo ?? entryId}`,
      source_type: "reversal",
      source_id: entryId,
      source_event: "reverse",
      entry_date: entryDate,
      created_by: userId,
      reversal_of: entryId,
    },
    p_lines: (lines ?? []).map((line) => {
      const account = line.ledger_accounts as unknown as { code: string } | { code: string }[] | null;
      return {
        account_code: Array.isArray(account) ? account[0]?.code : account?.code,
        debit_paise: Number(line.credit_paise),
        credit_paise: Number(line.debit_paise),
        memo: line.memo,
        party: line.party,
        gst_component: line.gst_component,
      };
    }),
  });
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not reverse the journal entry.");
  return { entryId: String(data) };
}

const JOURNAL_COLUMNS =
  "id, entry_number, entry_date, memo, source_type, source_id, source_event, reversal_of, status, journal_lines(id, debit_paise, credit_paise, memo, party, gst_component, ledger_accounts(code, name, type))";

export type JournalLine = {
  debit_paise: number;
  credit_paise: number;
  memo: string | null;
  party: string | null;
  gst_component: string | null;
  ledger_accounts: { code: string; name: string } | Array<{ code: string; name: string }> | null;
};
export type JournalEntry = { entry_number: number; entry_date: string; memo: string | null; source_type: string | null; journal_lines: JournalLine[] | null };

/** Every entry of a period with its lines, oldest first. */
export async function listAllJournal(supabase: SupabaseClient, organizationId: string, period: { from: string; to: string }) {
  // Read by number: entries posted meanwhile come last, so they cannot shift the pages.
  const entries = await fetchAll<JournalEntry>((from, to) =>
    supabase
      .from("journal_entries")
      .select(JOURNAL_COLUMNS)
      .eq("organization_id", organizationId)
      .gte("entry_date", period.from)
      .lte("entry_date", period.to)
      .order("entry_number")
      .range(from, to)
  );
  return entries.sort((a, b) => (a.entry_date === b.entry_date ? 0 : a.entry_date < b.entry_date ? -1 : 1));
}

export async function listJournal(
  supabase: SupabaseClient,
  organizationId: string,
  input: { from: string; to: string; page?: number; pageSize?: number; sourceType?: string | null }
) {
  const pageSize = Math.min(Math.max(input.pageSize ?? 50, 1), 200);
  const page = Math.max(input.page ?? 1, 1);
  let query = supabase
    .from("journal_entries")
    .select(JOURNAL_COLUMNS, { count: "exact" })
    .eq("organization_id", organizationId)
    .gte("entry_date", input.from)
    .lte("entry_date", input.to)
    .order("entry_date", { ascending: false })
    .order("entry_number", { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1);
  if (input.sourceType) query = query.eq("source_type", input.sourceType);
  const { data, count, error } = await query;
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load the journal.");
  return { entries: data ?? [], total: count ?? 0, page, pageSize };
}

/**
 * Reverses every not-yet-reversed entry for a source, on the day of that entry (used when an expense
 * is edited or deleted). It then leaves nothing behind in its own month and nothing in this one.
 */
export async function reverseSourceEntries(
  supabase: SupabaseClient,
  organizationId: string,
  sourceType: string,
  sourceId: string,
  userId: string
) {
  const { data: entries, error: entriesError } = await supabase
    .from("journal_entries")
    .select("id, entry_date")
    .eq("organization_id", organizationId)
    .eq("source_type", sourceType)
    .eq("source_id", sourceId);
  assertRead(entriesError);
  const ids = (entries ?? []).map((row) => row.id as string);
  if (!ids.length) return 0;
  const { data: reversed, error: reversedError } = await supabase
    .from("journal_entries")
    .select("reversal_of")
    .eq("organization_id", organizationId)
    .in("reversal_of", ids);
  assertRead(reversedError);
  const done = new Set((reversed ?? []).map((row) => row.reversal_of as string));
  let count = 0;
  for (const { id, entry_date } of entries ?? []) {
    if (done.has(id)) continue;
    await reverseEntry(supabase, organizationId, id, userId, entry_date);
    count += 1;
  }
  return count;
}
