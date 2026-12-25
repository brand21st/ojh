import type { SupabaseClient } from "@supabase/supabase-js";

type InsertOnceResult = {
  data: { id: string } | null;
  error: { code?: string; message: string } | null;
};

/**
 * Insert a row that may already exist, where that is an expected outcome (a repeated scan, a
 * redelivered webhook). A plain insert makes Postgres log an error every time; this skips the row
 * instead. A skipped row is reported as code 23505, the same as a plain insert would.
 *
 * `onConflict` must name the columns of one unique index. A clash on any other still errors.
 */
export async function insertOnce(
  supabase: SupabaseClient,
  table: string,
  row: Record<string, unknown>,
  onConflict: string
): Promise<InsertOnceResult> {
  const { data, error } = await supabase
    .from(table)
    .upsert(row, { onConflict, ignoreDuplicates: true })
    .select("id");
  if (error) return { data: null, error };
  const inserted = (data as Array<{ id: string }> | null)?.[0];
  if (!inserted) return { data: null, error: { code: "23505", message: `duplicate row in ${table} (${onConflict})` } };
  return { data: inserted, error: null };
}
