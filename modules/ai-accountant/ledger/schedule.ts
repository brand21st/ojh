import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import { fetchAll, fetchAllIn } from "@/lib/supabase/fetch-all";
import { AI_ACCOUNTANT_SLUG } from "@/modules/addons/constants";
import { accessModeForAddonStatus } from "@/modules/addons/entitlements";
import { gstAnswered } from "@/modules/ai-accountant/books-context";
import { booksStart, createUpdateJob, everFinished, UPDATE_JOB_TYPE } from "@/modules/ai-accountant/ledger/update-job";
import { addDays, istDate } from "@/modules/ai-accountant/period";

const RESYNC_AFTER_MS = 20 * 60 * 60 * 1000;
const LOOKBACK_DAYS = 35;

/**
 * Going back 35 days from the last finished update catches late RTOs and COD remittances and
 * leaves no gap after a long pause. An org that never finished an update gets the full range, also
 * when the old daily sync left a date.
 */
function dailyStart(books: { last_synced_at: string | null; books_start_date: string | null; update_state: unknown } | undefined, today: string) {
  if (!books?.last_synced_at || !everFinished(books.update_state)) return booksStart(books?.books_start_date, today);
  const last = istDate(books.last_synced_at);
  const from = addDays(last < today ? last : today, -LOOKBACK_DAYS);
  return books.books_start_date && books.books_start_date > from ? books.books_start_date : from;
}

/**
 * Queues one update per org with a live AI Accountant add-on whose books were not updated in
 * 20 hours. After a failed update it waits 20 hours. An org that has not said if GST applies has none.
 */
export async function enqueueDueLedgerSyncJobs(supabase: SupabaseClient, now = new Date()) {
  const entitlements = await fetchAll<{ organization_id: string; status: string; current_period_end: string | null }>((from, to) =>
    supabase
      .from("organization_entitlements")
      .select("organization_id, status, current_period_end")
      .eq("addon_slug", AI_ACCOUNTANT_SLUG)
      .order("organization_id")
      .order("id")
      .range(from, to)
  );
  const live = entitlements
    .filter((row) => accessModeForAddonStatus({ status: row.status, currentPeriodEnd: row.current_period_end, now }) === "FULL")
    .map((row) => row.organization_id);
  if (!live.length) return { queued: 0 };

  const recently = new Date(now.getTime() - RESYNC_AFTER_MS).toISOString();
  const jobs = () => supabase.from("background_jobs").select("organization_id, status").eq("job_type", UPDATE_JOB_TYPE);
  type JobRow = { organization_id: string; status: string };
  const [settings, registrations, active] = await Promise.all([
    fetchAllIn<{ organization_id: string; gst_registered: boolean | null; last_synced_at: string | null; books_start_date: string | null; update_state: unknown }>(live, (ids, from, to) =>
      supabase.from("accounting_settings").select("organization_id, gst_registered, last_synced_at, books_start_date, update_state").in("organization_id", ids).order("organization_id").range(from, to)
    ),
    fetchAllIn<{ organization_id: string; gstin: string | null }>(live, (ids, from, to) =>
      supabase.from("gst_registrations").select("organization_id, gstin").in("organization_id", ids).order("id").range(from, to)
    ),
    fetchAllIn<JobRow>(live, (ids, from, to) =>
      jobs().in("status", ["PENDING", "QUEUED", "RUNNING", "RETRYING"]).in("organization_id", ids).order("id").range(from, to)
    ),
  ]);
  const books = new Map(settings.map((row) => [row.organization_id, row]));
  const withGstin = new Map(registrations.map((row) => [row.organization_id, row.gstin]));
  const busy = new Set(active.map((row) => row.organization_id));
  const due = [...new Set(live)].filter((organizationId) => {
    const last = books.get(organizationId)?.last_synced_at;
    if (!gstAnswered(books.get(organizationId), withGstin.get(organizationId))) return false;
    return !busy.has(organizationId) && !(last && now.getTime() - new Date(last).getTime() < RESYNC_AFTER_MS);
  });
  // A failed job's last change is its failure.
  const recent = await fetchAllIn<JobRow>(due, (ids, from, to) =>
    jobs().gte("updated_at", recently).in("organization_id", ids).order("created_at").order("id").range(from, to)
  );
  // Oldest first, so the last one in is the latest.
  const latestStatus = new Map(recent.map((row) => [row.organization_id, row.status]));
  const today = istDate(now);
  let queued = 0;
  for (const organizationId of due) {
    if (latestStatus.get(organizationId) === "FAILED") continue;
    try {
      await createUpdateJob(supabase, { organizationId, from: dailyStart(books.get(organizationId), today), to: today });
      queued += 1;
    } catch (error) {
      logError("ai_accountant.ledger_enqueue_failed", { organizationId, message: error instanceof Error ? error.message : "unknown" });
    }
  }
  return { queued };
}
