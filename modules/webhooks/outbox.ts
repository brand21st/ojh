import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { isMerchantWebhookModeOpen } from "@/modules/merchant-api/flags";
import { buildPostBusTrackingUrl } from "@/modules/tracking-pages/host";
import { createBackgroundJob } from "@/modules/jobs/service";
import { buildWebhookEnvelope, type MerchantWebhookEvent, type WebhookEventData } from "@/modules/webhooks/catalog";

export function publicEventId() {
  return `evt_${randomUUID()}`;
}

type WebhookResourceType = "order" | "shipment" | "webhook_endpoint";

function resourceTable(resourceType: WebhookResourceType, mode: "live" | "test") {
  if (resourceType === "webhook_endpoint") return "webhook_endpoints";
  if (mode === "test") return "merchant_sandbox_objects";
  return resourceType === "order" ? "orders" : "shipments";
}

/**
 * `supabase` may be a signed-in user's client. Users cannot insert into webhook_events (that would
 * let a browser forge events), so the row is written with the service client. The record is first
 * read through the caller's own client: a user who cannot see it in this workspace writes nothing.
 */
export async function recordWebhookEvent(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    /** Test events come from the sandbox and only reach test endpoints. */
    mode?: "live" | "test";
    type: MerchantWebhookEvent | "webhook.test";
    resourceType: WebhookResourceType;
    resourceId: string;
    dedupeKey: string;
    data: WebhookEventData;
  }
) {
  const mode = input.mode ?? "live";
  if (!isMerchantWebhookModeOpen(input.organizationId, mode)) return { recorded: false as const };
  const id = publicEventId();
  const createdAt = new Date().toISOString();
  const payload = buildWebhookEnvelope({ id, type: input.type, createdAt, data: input.data, mode });
  try {
    const { data: owned, error: ownedError } = await supabase
      .from(resourceTable(input.resourceType, mode))
      .select("id")
      .eq("id", input.resourceId)
      .eq("organization_id", input.organizationId)
      .maybeSingle();
    if (ownedError) throw new Error(ownedError.message);
    if (!owned) {
      logError("webhook.outbox_record_not_in_workspace", { type: input.type, resourceId: input.resourceId });
      return { recorded: false as const };
    }
    const writer = hasAdminClient() ? createAdminClient() : supabase;
    const { error } = await writer.from("webhook_events").insert({
      id: id.slice(4),
      organization_id: input.organizationId,
      event_type: input.type,
      resource_type: input.resourceType,
      resource_id: input.resourceId,
      dedupe_key: input.dedupeKey,
      payload,
      status: "PENDING",
    });
    if (error) {
      if (error.code === "23505") return { recorded: false as const, duplicate: true };
      logError("webhook.outbox_insert_failed", { message: error.message, type: input.type });
      return { recorded: false as const };
    }
    try {
      await createBackgroundJob(writer, {
        organizationId: input.organizationId,
        jobType: "webhook-processing",
        entityType: "webhook_event",
        entityId: id.slice(4),
        progress: { event: input.type },
      });
    } catch (error) {
      logError("webhook.job_enqueue_failed", {
        message: error instanceof Error ? error.message : "enqueue failed",
        type: input.type,
      });
    }
    return { recorded: true as const, id };
  } catch (error) {
    logError("webhook.outbox_insert_failed", {
      message: error instanceof Error ? error.message : "insert failed",
      type: input.type,
    });
    return { recorded: false as const };
  }
}

export function trackingUrlForAwb(awb?: string | null) {
  return awb ? buildPostBusTrackingUrl(awb) : null;
}
