import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";

/**
 * The shipment's active bulk-batch result, if any. Fails closed: an unreadable membership must
 * not turn into a second POST. A database without the bulk tables has no bulk members.
 */
export async function loadBulkArticleResult(supabase: SupabaseClient, organizationId: string, shipmentId: string) {
  const { data: member, error: memberError } = await supabase
    .from("india_post_bulk_batch_articles")
    .select("article_result")
    .eq("organization_id", organizationId)
    .eq("shipment_id", shipmentId)
    .in("article_result", ["PENDING", "SUBMITTED", "SUCCEEDED", "RECOVERY_REQUIRED"])
    .limit(1)
    .maybeSingle();
  if (memberError && !/does not exist|PGRST205|42P01/i.test(`${memberError.code ?? ""} ${memberError.message ?? ""}`)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, memberError.message);
  }
  return (member?.article_result as string | undefined) ?? null;
}
