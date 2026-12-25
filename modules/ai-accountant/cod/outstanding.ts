import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";

const BUCKETS = ["0-15", "16-30", "30+"] as const;

/** Statuses a seller still has to decide on: the amount or the parcel does not match. */
export const COD_NEEDS_REVIEW = ["NEEDS_REVIEW", "UNMATCHED"];

/**
 * COD not matched to an uploaded India Post payment report, by days since booking. The money may
 * already be in the bank. Every age group is returned, oldest last.
 */
export async function codOutstanding(supabase: SupabaseClient, organizationId: string, today: string) {
  const { data, error } = await supabase.rpc("accounting_cod_outstanding", { p_org: organizationId, p_today: today });
  if (error || !data) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load the COD still with India Post.");
  const rows = data as Array<{ bucket: string; parcels: number; amount_paise: number | string }>;
  const buckets = BUCKETS.map((bucket) => {
    const row = rows.find((candidate) => candidate.bucket === bucket);
    return { bucket, parcels: Number(row?.parcels ?? 0), amountPaise: Number(row?.amount_paise ?? 0) };
  });
  return {
    totalPaise: buckets.reduce((sum, row) => sum + row.amountPaise, 0),
    parcels: buckets.reduce((sum, row) => sum + row.parcels, 0),
    over30Paise: buckets[2]!.amountPaise,
    buckets,
  };
}

export async function countReconciliations(supabase: SupabaseClient, organizationId: string, statuses: string[]) {
  const { count, error } = await supabase
    .from("cod_reconciliations")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .in("status", statuses);
  if (error || count === null) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not count the COD payments.");
  return count;
}
