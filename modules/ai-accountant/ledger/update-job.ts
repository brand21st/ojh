/** Updates a workspace's books in the background, one month at a time. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import { fetchAll } from "@/lib/supabase/fetch-all";
import { addDays, fiscalYearPeriod, isIsoDate, istDate, monthPeriod } from "@/modules/ai-accountant/period";
import { createBackgroundJob } from "@/modules/jobs/service";

export const UPDATE_JOB_TYPE = "accounting-rebuild";
/** The drain stops at 300 seconds, so a job hands over to a new one well before that. */
const WORK_MS = 200_000;
/** After this long claim_background_jobs takes a RUNNING job for dead and claims it again. */
const STALE_LOCK_MS = 15 * 60_000;
const STEP_ASIDE_MS = 60_000;
const WAITING = ["PENDING", "QUEUED", "RETRYING"];

type GstEstimate = { month: string; payablePaise: number; ordersMissingRate: number };

/** Shown to the seller only. Owners can write this column, so nothing is ever decided from it. */
export type UpdateState = {
  state: "idle" | "queued" | "running" | "failed";
  startedAt?: string;
  /** Last month finished, `YYYY-MM`. */
  through?: string;
  posted?: number;
  /** Entries the database refused, over the whole update. */
  failed?: number;
  gst?: GstEstimate | null;
};

/** What a job still has to do (`from` moves on after each month) and the totals so far. */
type UpdateProgress = { from: string; to: string; posted: number; failed: number; startedAt?: string; through?: string };

export type UpdateJob = { id: string; organizationId: string; from: string; to: string } & Partial<UpdateProgress>;

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isTimestamp = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));
const isMonth = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}$/.test(value);

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

export function parseUpdateState(raw: unknown): UpdateState {
  const { state, startedAt, through, posted, failed, gst } = asRecord(raw);
  if (state !== "idle" && state !== "queued" && state !== "running" && state !== "failed") return { state: "idle" };
  const parsed: UpdateState = { state };
  if (isTimestamp(startedAt)) parsed.startedAt = startedAt;
  if (isMonth(through)) parsed.through = through;
  if (isCount(posted)) parsed.posted = posted;
  if (isCount(failed)) parsed.failed = failed;
  const { month, payablePaise, ordersMissingRate } = asRecord(gst);
  if (gst === null) parsed.gst = null;
  else if (isMonth(month) && isCount(payablePaise) && isCount(ordersMissingRate)) parsed.gst = { month, payablePaise, ordersMissingRate };
  return parsed;
}

export function readUpdateProgress(raw: unknown, today = istDate()): UpdateProgress {
  const { from, to, posted, failed, startedAt, through } = asRecord(raw);
  return {
    from: isIsoDate(from) ? from : fiscalYearPeriod(today).from,
    to: isIsoDate(to) ? to : today,
    posted: isCount(posted) ? posted : 0,
    failed: isCount(failed) ? failed : 0,
    ...(isTimestamp(startedAt) ? { startedAt } : {}),
    ...(isMonth(through) ? { through } : {}),
  };
}

/** Where a full update starts. */
export function booksStart(booksStartDate: string | null | undefined, today: string) {
  return booksStartDate ?? fiscalYearPeriod(today).from;
}

function assertDone(error: { message: string } | null) {
  if (error) throw new Error(error.message, { cause: error });
}

async function loadSettings(supabase: SupabaseClient, organizationId: string) {
  const { data, error } = await supabase
    .from("accounting_settings")
    .select("books_start_date, update_state")
    .eq("organization_id", organizationId)
    .maybeSingle();
  assertDone(error);
  return data;
}

/** The last GST estimate stays on show until a new one replaces it. */
async function saveUpdateState(supabase: SupabaseClient, organizationId: string, state: UpdateState, extra: { last_synced_at?: string } = {}) {
  const gst = state.gst === undefined ? parseUpdateState((await loadSettings(supabase, organizationId))?.update_state).gst : state.gst;
  const { error } = await supabase
    .from("accounting_settings")
    .upsert({ organization_id: organizationId, update_state: { ...state, ...(gst === undefined ? {} : { gst }) }, ...extra }, { onConflict: "organization_id" });
  assertDone(error);
}

async function trySaveUpdateState(supabase: SupabaseClient, organizationId: string, state: UpdateState) {
  try {
    await saveUpdateState(supabase, organizationId, state);
  } catch (error) {
    logError("ai_accountant.update_state_failed", { organizationId, state: state.state, message: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * Two updates at once could post a corrected cost after a return, so of a workspace's running
 * jobs only the one claimed first goes ahead. A job cannot see one whose claim is not committed
 * yet, so this is asked before every month, not just at the start.
 */
async function anotherUpdateGoesFirst(supabase: SupabaseClient, job: UpdateJob, nowMs: number) {
  const { data: first, error } = await supabase
    .from("background_jobs")
    .select("id")
    .eq("organization_id", job.organizationId)
    .eq("job_type", UPDATE_JOB_TYPE)
    .eq("status", "RUNNING")
    .gte("locked_at", new Date(nowMs - STALE_LOCK_MS).toISOString())
    .order("locked_at")
    .order("id")
    .limit(1)
    .maybeSingle();
  assertDone(error);
  return Boolean(first && first.id !== job.id);
}

async function updateJobRow(supabase: SupabaseClient, job: UpdateJob, values: Record<string, unknown>) {
  const { error } = await supabase.from("background_jobs").update(values).eq("organization_id", job.organizationId).eq("id", job.id);
  assertDone(error);
}

async function estimateGst(supabase: SupabaseClient, organizationId: string, today: string): Promise<GstEstimate | null> {
  const { computeGstReturn } = await import("@/modules/ai-accountant/gst-service");
  const [year, month] = today.split("-").map(Number);
  const { payload } = await computeGstReturn(supabase, organizationId, { type: "GSTR3B", month, year });
  if (!("totalCashPaise" in payload)) return null;
  return { month: today.slice(0, 7), payablePaise: payload.totalCashPaise, ordersMissingRate: payload.missing.tax_rate ?? 0 };
}

/**
 * Runs a claimed update job. `next` is what a new job carries on with when time ran out.
 * `steppedAside` means another update of this workspace is running: the job is already back
 * in the queue and must not be marked as done.
 */
export async function runLedgerUpdate(
  supabase: SupabaseClient,
  job: UpdateJob,
  now: () => number = Date.now
): Promise<{ next: { from: string; to: string } | null; steppedAside: boolean }> {
  const { organizationId, to } = job;
  const begun = now();
  const progress: UpdateProgress = {
    from: job.from,
    to,
    posted: job.posted ?? 0,
    failed: job.failed ?? 0,
    startedAt: job.startedAt ?? new Date(begun).toISOString(),
    through: job.through,
  };
  const shown = (state: UpdateState["state"]): UpdateState => {
    const { startedAt, through, posted, failed } = progress;
    return { state, startedAt, through, posted, failed };
  };

  try {
    const { syncLedger } = await import("@/modules/ai-accountant/ledger/post");
    while (progress.from <= to) {
      if (await anotherUpdateGoesFirst(supabase, job, now())) {
        await updateJobRow(supabase, job, { status: "RETRYING", next_attempt_at: new Date(now() + STEP_ASIDE_MS).toISOString(), locked_at: null });
        return { next: null, steppedAside: true };
      }
      await saveUpdateState(supabase, organizationId, shown("running"));

      const [year, month] = progress.from.split("-").map(Number);
      const monthEnd = monthPeriod(year!, month!).to;
      const chunk = { from: progress.from, to: monthEnd < to ? monthEnd : to };
      const result = await syncLedger(supabase, organizationId, chunk);
      progress.posted += result.posted;
      progress.failed += result.failed;
      progress.through = chunk.from.slice(0, 7);
      progress.from = addDays(chunk.to, 1);
      // Saved after every month, so a job killed later is claimed again from here.
      await updateJobRow(supabase, job, { progress: { ...progress } });

      if (progress.from <= to && now() - begun > WORK_MS) {
        await createBackgroundJob(supabase, { organizationId, jobType: UPDATE_JOB_TYPE, progress: { ...progress } });
        await trySaveUpdateState(supabase, organizationId, shown("running"));
        return { next: { from: progress.from, to }, steppedAside: false };
      }
    }

    const finished = new Date(now());
    const gst = await estimateGst(supabase, organizationId, istDate(finished));
    await saveUpdateState(supabase, organizationId, { ...shown("idle"), gst }, { last_synced_at: finished.toISOString() });
    return { next: null, steppedAside: false };
  } catch (error) {
    await trySaveUpdateState(supabase, organizationId, shown("failed"));
    // Repeating an update posts nothing twice, so whatever went wrong the job is tried again.
    throw Object.assign(new Error(error instanceof Error ? error.message : "Could not update the books.", { cause: error }), {
      code: "TEMPORARY_PROVIDER_FAILURE",
    });
  }
}

export async function createUpdateJob(supabase: SupabaseClient, input: { organizationId: string; from: string; to: string; userId?: string }) {
  await createBackgroundJob(supabase, {
    organizationId: input.organizationId,
    jobType: UPDATE_JOB_TYPE,
    userId: input.userId,
    progress: { from: input.from, to: input.to },
  });
  await trySaveUpdateState(supabase, input.organizationId, { state: "queued" });
}

/** Lets a waiting job run on the next drain. One that started in the meantime is left alone. */
async function releaseWaitingJob(supabase: SupabaseClient, organizationId: string, jobId: string) {
  const { error } = await supabase
    .from("background_jobs")
    .update({ next_attempt_at: null })
    .eq("organization_id", organizationId)
    .eq("id", jobId)
    .in("status", WAITING);
  assertDone(error);
}

/**
 * Queues an update from `from`, or from the start of the books. Not queued when a waiting job
 * already covers it; one held back until later is let go now. A running job does not count: it
 * may be past the month a new cost affects.
 */
export async function queueLedgerUpdate(
  supabase: SupabaseClient,
  organizationId: string,
  input: { from?: string; userId?: string } = {}
): Promise<{ queued: boolean }> {
  const today = istDate();
  const from = input.from ?? booksStart((await loadSettings(supabase, organizationId))?.books_start_date, today);
  const waiting = await fetchAll<{ id: string; progress: unknown; next_attempt_at: string | null }>((start, end) =>
    supabase
      .from("background_jobs")
      .select("id, progress, next_attempt_at")
      .eq("organization_id", organizationId)
      .eq("job_type", UPDATE_JOB_TYPE)
      .in("status", WAITING)
      .order("id")
      .range(start, end)
  );
  const covering = waiting.filter((job) => readUpdateProgress(job.progress, today).from <= from);
  if (covering.length) {
    const isHeldBack = (job: { next_attempt_at: string | null }) => Boolean(job.next_attempt_at && Date.parse(job.next_attempt_at) > Date.now());
    if (covering.every(isHeldBack)) await releaseWaitingJob(supabase, organizationId, covering[0]!.id);
    return { queued: false };
  }
  await createUpdateJob(supabase, { organizationId, from, to: today, userId: input.userId });
  return { queued: true };
}

/** For use after a save, which must not be reported as failed. The daily job is the fallback. */
export async function queueUpdateAfterSave(supabase: SupabaseClient, organizationId: string, userId?: string) {
  try {
    await queueLedgerUpdate(supabase, organizationId, { userId });
  } catch (error) {
    logError("ai_accountant.update_queue_failed", { organizationId, message: error instanceof Error ? error.message : "unknown" });
  }
}
