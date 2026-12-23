import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { insertOnce } from "@/lib/supabase/insert-once";

/** Longer than a slow import. After this a delivery still marked processing is treated as dead. */
const STALE_CLAIM_MS = 10 * 60 * 1000;

type Claim = { organizationId: string; key: string };

/**
 * Take ownership of one Shopify delivery. Returns false when it was already handled.
 * A delivery that another request is still working on is refused, not accepted: Shopify stops
 * retrying after a 2xx, so accepting it would lose the order if that request then failed.
 */
export async function claimShopifyWebhook(
  admin: SupabaseClient,
  input: Claim & { requestHash: string }
): Promise<boolean> {
  const { error } = await insertOnce(admin, "idempotency_keys", {
    organization_id: input.organizationId,
    key: input.key,
    request_hash: input.requestHash,
    processing_state: "processing",
  }, "organization_id,key");
  if (!error) return true;
  if (error.code !== "23505") throw new Error(error.message);

  const { data: existing, error: readError } = await admin
    .from("idempotency_keys")
    .select("processing_state, created_at")
    .eq("organization_id", input.organizationId)
    .eq("key", input.key)
    .maybeSingle();
  if (readError) throw new Error(readError.message);
  if (existing?.processing_state === "completed") return false;

  if (existing && Date.now() - Date.parse(existing.created_at) > STALE_CLAIM_MS) {
    // Matching created_at lets only one retry take over.
    const { data: taken, error: takeError } = await admin
      .from("idempotency_keys")
      .update({ processing_state: "processing", created_at: new Date().toISOString() })
      .eq("organization_id", input.organizationId)
      .eq("key", input.key)
      .eq("processing_state", existing.processing_state)
      .eq("created_at", existing.created_at)
      .select("id")
      .maybeSingle();
    if (takeError) throw new Error(takeError.message);
    if (taken) return true;
  }
  throw new AppError(ERROR_CODES.CONFLICT, "This Shopify delivery is still being processed. Retry later.");
}

export async function completeShopifyWebhook(admin: SupabaseClient, input: Claim) {
  const { error } = await admin
    .from("idempotency_keys")
    .update({ processing_state: "completed" })
    .eq("organization_id", input.organizationId)
    .eq("key", input.key);
  if (error) logError("shopify.webhook_complete_failed", { key: input.key, message: error.message });
}

/** Lets Shopify's next retry run. If this fails too, the claim goes stale and a later retry takes over. */
export async function releaseShopifyWebhook(admin: SupabaseClient, input: Claim) {
  const { error } = await admin
    .from("idempotency_keys")
    .delete()
    .eq("organization_id", input.organizationId)
    .eq("key", input.key);
  if (error) logError("shopify.webhook_release_failed", { key: input.key, message: error.message });
}
