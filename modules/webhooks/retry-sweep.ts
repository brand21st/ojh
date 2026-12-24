import type { SupabaseClient } from "@supabase/supabase-js";
import { logError, logInfo } from "@/lib/logger";
import { createBackgroundJob } from "@/modules/jobs/service";
import { isMerchantWebhooksOpenForOrg } from "@/modules/merchant-api/flags";

/** Workspaces handled per run. The rest wait for the next minute, oldest due first. */
export const MAX_SWEEP_WORKSPACES = 25;
const PAGE_SIZE = 200;
const MAX_PAGES = 5;
const ACTIVE_JOB_STATUSES = ["PENDING", "QUEUED", "RUNNING", "RETRYING"];

type DueRow = { organization_id: string; webhook_endpoints?: { mode?: string | null } | null };

/** Endpoints with no mode are live. A closed one must not be queued: its rows stay due forever. */
function isDeliveryOpen(row: DueRow) {
  return row.webhook_endpoints?.mode !== "test" && isMerchantWebhooksOpenForOrg(row.organization_id);
}

async function dueWorkspaces(admin: SupabaseClient, now: Date) {
  const open = new Set<string>();
  const seen = new Set<string>();
  // Each page skips workspaces already seen, so one large backlog cannot hide the others.
  for (let page = 0; page < MAX_PAGES && open.size < MAX_SWEEP_WORKSPACES; page += 1) {
    let query = admin
      .from("webhook_deliveries")
      .select("organization_id, webhook_endpoints(*)")
      .in("status", ["PENDING", "RETRYING"])
      .or(`next_attempt_at.is.null,next_attempt_at.lte.${now.toISOString()}`);
    if (seen.size) query = query.not("organization_id", "in", `(${[...seen].join(",")})`);
    const { data, error } = await query
      .order("next_attempt_at", { ascending: true, nullsFirst: true })
      .limit(PAGE_SIZE);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as DueRow[];
    for (const row of rows) {
      seen.add(row.organization_id);
      if (open.size < MAX_SWEEP_WORKSPACES && isDeliveryOpen(row)) open.add(row.organization_id);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return [...open];
}

/**
 * Retries are only stored as next_attempt_at, so without this they wait for the workspace's next
 * event. Run from /api/cron/jobs: each workspace with a due delivery gets at most one
 * webhook-processing job, and none while one is active. The job never queues another; if work is
 * left, a later run of this sweep finds it. Overlapping runs are safe because deliverDueWebhooks
 * claims each attempt.
 */
export async function enqueueDueWebhookRetries(admin: SupabaseClient, now = new Date()) {
  const workspaces = await dueWorkspaces(admin, now);
  let enqueued = 0;
  for (const organizationId of workspaces) {
    try {
      const { data: active, error } = await admin
        .from("background_jobs")
        .select("id")
        .eq("organization_id", organizationId)
        .eq("job_type", "webhook-processing")
        .in("status", ACTIVE_JOB_STATUSES)
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (active) continue;
      await createBackgroundJob(admin, {
        organizationId,
        jobType: "webhook-processing",
        entityType: "organization",
        entityId: organizationId,
        progress: { source: "retry_sweep" },
      });
      enqueued += 1;
    } catch (error) {
      logError("webhook.retry_sweep_enqueue_failed", {
        organizationId,
        message: error instanceof Error ? error.message : "enqueue failed",
      });
    }
  }
  if (enqueued) logInfo("webhook.retry_sweep", { due: workspaces.length, enqueued });
  return { due: workspaces.length, enqueued };
}
