import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import { createBackgroundJob } from "@/modules/jobs/service";

type FulfillmentJob = { status: string; created_at: string; progress?: unknown };

function jobProgress(job: FulfillmentJob) {
  return (job.progress && typeof job.progress === "object" ? job.progress : {}) as {
    event?: string;
    fulfilled?: boolean;
    reason?: string;
  };
}

/** True when a waiting or finished job already covers this booking of the shipment. */
async function alreadyCovered(supabase: SupabaseClient, organizationId: string, shipmentId: string) {
  const { data: jobs, error } = await supabase
    .from("background_jobs")
    .select("id, status, created_at, progress")
    .eq("organization_id", organizationId)
    .eq("job_type", "shopify-fulfillment")
    .eq("entity_id", shipmentId)
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) throw new Error(error.message);
  // Stage jobs (processing, in transit, delivered) are a different update.
  const rows = ((jobs ?? []) as FulfillmentJob[]).filter((job) => !jobProgress(job).event);
  if (!rows.length) return false;
  // A RUNNING job does not count: it may have read the barcode before a rebooking changed it.
  if (rows.some((job) => job.status === "QUEUED" || job.status === "RETRYING")) return true;

  const done = rows.filter((job) => {
    const { fulfilled, reason } = jobProgress(job);
    return job.status === "SUCCEEDED" && (fulfilled === true || reason === "not_shopify");
  });
  if (!done.length) return false;
  const { data: shipment, error: shipmentError } = await supabase
    .from("shipments")
    .select("booked_at")
    .eq("organization_id", organizationId)
    .eq("id", shipmentId)
    .maybeSingle();
  if (shipmentError) throw new Error(shipmentError.message);
  const bookedAt = Date.parse(String(shipment?.booked_at ?? ""));
  return !Number.isNaN(bookedAt) && done.some((job) => Date.parse(job.created_at) >= bookedAt);
}

/**
 * Queues the Shopify tracking update for a booked shipment, once per booking. Booking and
 * manifesting both call this. When the earlier jobs cannot be read it queues anyway: the update
 * itself does nothing if Shopify already has the tracking number.
 */
export async function enqueueShipmentFulfillment(
  supabase: SupabaseClient,
  input: { organizationId: string; shipmentId: string }
): Promise<{ queued: boolean }> {
  try {
    if (await alreadyCovered(supabase, input.organizationId, input.shipmentId)) return { queued: false };
  } catch (error) {
    logError("SHOPIFY_FULFILLMENT_DEDUPE_FAILED", {
      ...input,
      message: error instanceof Error ? error.message : "unknown",
    });
  }
  await createBackgroundJob(supabase, {
    organizationId: input.organizationId,
    jobType: "shopify-fulfillment",
    entityType: "shipment",
    entityId: input.shipmentId,
  });
  return { queued: true };
}
