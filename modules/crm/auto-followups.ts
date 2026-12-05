import type { createAdminClient } from "@/lib/supabase/admin";
import { runAutoFollowups } from "@/modules/crm/admin";
import { loadCrmOnboardingSummary } from "@/modules/crm/onboarding";

const AUTO_FOLLOWUP_INTERVAL_MS = 15 * 60 * 1000;
let lastRunAt = 0;

/**
 * Runs the follow-up rules (create due ones, close stale ones) at most every 15 minutes per process,
 * then rebuilds the Sales onboarding summary so the dashboard never waits on a cold scan.
 */
export async function runAutoFollowupsThrottled(supabase: ReturnType<typeof createAdminClient>, now = Date.now()) {
  if (now - lastRunAt < AUTO_FOLLOWUP_INTERVAL_MS) return null;
  lastRunAt = now;
  const result = await runAutoFollowups(supabase, new Date(now));
  try {
    await loadCrmOnboardingSummary(supabase, new Date(now), { refresh: true });
  } catch {
    // Warming is best effort; the dashboard builds the summary itself if needed.
  }
  return result;
}
