/** Reads what is already posted. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll, fetchAllIn } from "@/lib/supabase/fetch-all";
import type { GstComponent, PostingLine } from "@/modules/ai-accountant/ledger/posting-rules";

export type BookEntry = { id: string; event: string; date: string; reversed: boolean };

/** What the books already hold for each source, by its id. */
export async function loadSourceEntries(supabase: SupabaseClient, organizationId: string, sourceType: string, sourceIds: string[]) {
  const [rows, reversals] = await Promise.all([
    fetchAllIn<{ id: string; source_id: string; source_event: string | null; entry_date: string }>(sourceIds, (ids, from, to) =>
      supabase
        .from("journal_entries")
        .select("id, source_id, source_event, entry_date")
        .eq("organization_id", organizationId)
        .eq("source_type", sourceType)
        .in("source_id", ids)
        .order("id")
        .range(from, to)
    ),
    fetchAll<{ reversal_of: string }>((from, to) =>
      supabase
        .from("journal_entries")
        .select("reversal_of")
        .eq("organization_id", organizationId)
        .not("reversal_of", "is", null)
        .order("id")
        .range(from, to)
    ),
  ]);
  const reversed = new Set(reversals.map((row) => row.reversal_of));
  const books = new Map<string, BookEntry[]>();
  for (const row of rows) {
    const list = books.get(row.source_id) ?? [];
    list.push({ id: row.id, event: row.source_event ?? "", date: row.entry_date, reversed: reversed.has(row.id) });
    books.set(row.source_id, list);
  }
  return books;
}

/** The lines of posted entries, by entry id. */
export async function loadPostedLines(supabase: SupabaseClient, organizationId: string, entryIds: string[]) {
  type Account = { system_key: string | null };
  const rows = await fetchAllIn<{
    entry_id: string;
    debit_paise: string | number;
    credit_paise: string | number;
    memo: string | null;
    party: string | null;
    gst_component: GstComponent | null;
    ledger_accounts: Account | Account[] | null;
  }>(entryIds, (ids, from, to) =>
    supabase
      .from("journal_lines")
      .select("entry_id, debit_paise, credit_paise, memo, party, gst_component, ledger_accounts(system_key)")
      .eq("organization_id", organizationId)
      .in("entry_id", ids)
      .order("id")
      .range(from, to)
  );
  const lines = new Map<string, PostingLine[]>();
  for (const row of rows) {
    const account = Array.isArray(row.ledger_accounts) ? row.ledger_accounts[0] : row.ledger_accounts;
    const list = lines.get(row.entry_id) ?? [];
    list.push({
      // An account without a key is refused by the database rather than guessed.
      accountKey: account?.system_key ?? "",
      debitPaise: Number(row.debit_paise),
      creditPaise: Number(row.credit_paise),
      memo: row.memo,
      party: row.party,
      gstComponent: row.gst_component,
    });
    lines.set(row.entry_id, list);
  }
  return lines;
}
