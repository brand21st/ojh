import type { createAdminClient } from "@/lib/supabase/admin";
import { runAutoFollowups } from "@/modules/crm/admin";

const AUTO_FOLLOWUP_INTERVAL_MS = 15 * 60 * 1000;
let lastRunAt = 0;

/** Runs the follow-up rules at most every 15 minutes per process. */
export async function runAutoFollowupsThrottled(supabase: ReturnType<typeof createAdminClient>, now = Date.now()) {
  if (now - lastRunAt < AUTO_FOLLOWUP_INTERVAL_MS) return null;
  lastRunAt = now;
  return runAutoFollowups(supabase, new Date(now));
}
