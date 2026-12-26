/** Updates a workspace's books in the background, one month at a time. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logError, logInfo } from "@/lib/logger";
import { fetchAll } from "@/lib/supabase/fetch-all";
import { loadGstAnswered } from "@/modules/ai-accountant/books-context";
import { addDays, fiscalYearPeriod, isIsoDate, istDate, istDayEndExclusiveUtc, monthPeriod } from "@/modules/ai-accountant/period";
import { createBackgroundJob } from "@/modules/jobs/service";

export const UPDATE_JOB_TYPE = "accounting-rebuild";
/** The drain stops at 300 seconds, so a job hands over to a new one well before that. */
const WORK_MS = 200_000;
/** After this long claim_background_jobs takes a RUNNING job for dead and claims it again. */
const STALE_LOCK_MS = 15 * 60_000;
export const STEP_ASIDE_MS = 60_000;
const WAITING = ["PENDING", "QUEUED", "RETRYING"];
const UNFINISHED = [...WAITING, "RUNNING"];

type GstEstimate = {
  month: string;
  payablePaise: number;
  ordersMissingRate: number;
  /** Every order left out, whatever it lacks. */
  ordersLeftOut: number;
  /** Sales of the month whose GST is not in the books, because it is not known. */
  ordersUntaxed: number;
};

/** Shown to the seller only. Owners can write this column, so nothing is ever decided from it. */
export type UpdateState = {
  state: "idle" | "queued" | "running" | "failed";
  /** Since when it waits to start. Only on a queued update. */
  queuedAt?: string;
  startedAt?: string;
  failedAt?: string;
  /** Last month finished, `YYYY-MM`. */
  through?: string;
  posted?: number;
  /** Entries the database refused, over the whole update. */
  failed?: number;
  gst?: GstEstimate | null;
};

/** What a job still has to do (`from` moves on after each month, `start` stays) and the totals so far. */
type UpdateProgress = {
  from: string;
  to: string;
  start: string;
  posted: number;
  failed: number;
  startedAt?: string;
  through?: string;
  /** The seller asked to use the current GST rates for past orders. Lives in the job only, so later updates do not have it. */
  retax?: true;
};

/**
 * `finished`: this job's part is done. `stepped_aside`: another update of the workspace is
 * running, so the job is back in the queue. `lost`: another run has claimed this same job.
 */
export type UpdateOutcome = "finished" | "stepped_aside" | "lost";

/** `lockedAt` is the row's `locked_at` as this run claimed it. It proves the job is still its own. */
export type UpdateJob = { id: string; organizationId: string; lockedAt: string | null; from: string; to: string } & Partial<UpdateProgress>;

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isTimestamp = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));
const isMonth = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}$/.test(value);

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

export function parseUpdateState(raw: unknown): UpdateState {
  const { state, queuedAt, startedAt, failedAt, through, posted, failed, gst } = asRecord(raw);
  if (state !== "idle" && state !== "queued" && state !== "running" && state !== "failed") return { state: "idle" };
  const parsed: UpdateState = { state };
  if (isTimestamp(queuedAt)) parsed.queuedAt = queuedAt;
  if (isTimestamp(startedAt)) parsed.startedAt = startedAt;
  if (isTimestamp(failedAt)) parsed.failedAt = failedAt;
  if (isMonth(through)) parsed.through = through;
  if (isCount(posted)) parsed.posted = posted;
  if (isCount(failed)) parsed.failed = failed;
  const { month, payablePaise, ordersMissingRate, ordersLeftOut, ordersUntaxed } = asRecord(gst);
  if (gst === null) parsed.gst = null;
  else if (isMonth(month) && isCount(payablePaise) && isCount(ordersMissingRate)) {
    // States saved before every left-out order was counted have only the missing rates.
    parsed.gst = {
      month,
      payablePaise,
      ordersMissingRate,
      ordersLeftOut: isCount(ordersLeftOut) ? ordersLeftOut : ordersMissingRate,
      ordersUntaxed: isCount(ordersUntaxed) ? ordersUntaxed : ordersMissingRate,
    };
  }
  return parsed;
}

/** Whether an update by this code has ever finished. Only a finish saves the GST estimate, or that there is none. */
export function everFinished(updateState: unknown) {
  return parseUpdateState(updateState).gst !== undefined;
}

export function readUpdateProgress(raw: unknown, today = istDate()): UpdateProgress {
  const { from, to, start, posted, failed, startedAt, through, retax } = asRecord(raw);
  const next = isIsoDate(from) ? from : fiscalYearPeriod(today).from;
  return {
    from: next,
    start: isIsoDate(start) && start < next ? start : next,
    to: isIsoDate(to) ? to : today,
    posted: isCount(posted) ? posted : 0,
    failed: isCount(failed) ? failed : 0,
    ...(isTimestamp(startedAt) ? { startedAt } : {}),
    ...(isMonth(through) ? { through } : {}),
    ...(retax === true ? { retax } : {}),
  };
}

/** Where a full update starts. */
export function booksStart(booksStartDate: string | null | undefined, today: string) {
  return booksStartDate ?? fiscalYearPeriod(today).from;
}

/**
 * Until when the books are complete after a job: now, or the end of its last day. Null when that is
 * no news: the job left days open since the last update, or did not get as far. Days before the
 * books start are never open; no job looks at them.
 */
function coveredUntil(job: { start: string; to: string }, last: string | null | undefined, booksStartDate: string | null | undefined, finished: Date) {
  const booksFrom = booksStart(booksStartDate, istDate(finished));
  const openFrom = last && !(booksStartDate && booksStartDate > istDate(last)) ? istDate(last) : booksFrom;
  if (job.start > openFrom) return null;
  const until = new Date(Math.min(finished.getTime(), Date.parse(istDayEndExclusiveUtc(job.to)) - 1)).toISOString();
  return last && Date.parse(until) <= Date.parse(last) ? null : until;
}

function assertDone(error: { message: string } | null) {
  if (error) throw new Error(error.message, { cause: error });
}

async function loadSettings(supabase: SupabaseClient, organizationId: string) {
  const { data, error } = await supabase
    .from("accounting_settings")
    .select("books_start_date, last_synced_at, update_state")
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

/** Shows a job that stepped aside as waiting. While the other update is shown as running, that says more. */
async function showSteppedAside(supabase: SupabaseClient, organizationId: string, nowMs: number) {
  try {
    const shown = parseUpdateState((await loadSettings(supabase, organizationId))?.update_state);
    if (shown.state === "running" || (shown.state === "queued" && shown.queuedAt)) return;
    await saveUpdateState(supabase, organizationId, { state: "queued", queuedAt: new Date(nowMs).toISOString() });
  } catch (error) {
    logError("ai_accountant.update_state_failed", { organizationId, state: "queued", message: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * Whether another running job of the workspace was claimed or renewed before this one. Two updates
 * at once could post a corrected cost after a return, and that order would stay wrong.
 * Only safe straight after renewing this job's own claim: a job that is working is then always
 * seen by one that wants to start, and is older than it.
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

/** This run's claim on its job row. Every write goes through it and fails once another run has the row. */
function holdClaim(supabase: SupabaseClient, job: Pick<UpdateJob, "id" | "organizationId" | "lockedAt">, now: () => number) {
  // Kept exactly as the database returned it: Postgres stores microseconds.
  let token = job.lockedAt;

  const write = async (values: Record<string, unknown>) => {
    const row = supabase.from("background_jobs").update(values).eq("organization_id", job.organizationId).eq("id", job.id).eq("status", "RUNNING");
    const { data, error } = await (token === null ? row.is("locked_at", null) : row.eq("locked_at", token)).select("locked_at").maybeSingle();
    assertDone(error);
    if (!data) return false;
    token = data.locked_at as string | null;
    return true;
  };

  return {
    /** Renews the claim, saving `values` with it. False when the job is no longer this run's. */
    renew: (values: Record<string, unknown> = {}) =>
      write({ ...values, locked_at: new Date(Math.max(now(), token === null ? 0 : Date.parse(token) + 1)).toISOString() }),
    /** Puts the job back in the queue without using an attempt. */
    stepAside: () => write({ status: "RETRYING", next_attempt_at: new Date(now() + STEP_ASIDE_MS).toISOString(), locked_at: null }),
  };
}

async function hasOtherUnfinishedUpdate(supabase: SupabaseClient, job: UpdateJob) {
  const { data, error } = await supabase
    .from("background_jobs")
    .select("id")
    .eq("organization_id", job.organizationId)
    .eq("job_type", UPDATE_JOB_TYPE)
    .in("status", UNFINISHED)
    .neq("id", job.id)
    .limit(1)
    .maybeSingle();
  assertDone(error);
  return Boolean(data);
}

async function estimateGst(supabase: SupabaseClient, organizationId: string, today: string): Promise<GstEstimate | null> {
  const { computeGstReturn } = await import("@/modules/ai-accountant/gst-service");
  const [year, month] = today.split("-").map(Number);
  const { payload } = await computeGstReturn(supabase, organizationId, { type: "GSTR3B", month, year });
  if (!("totalCashPaise" in payload)) return null;
  return {
    month: today.slice(0, 7),
    payablePaise: payload.totalCashPaise,
    ordersMissingRate: payload.missing.tax_rate ?? 0,
    ordersLeftOut: payload.incompleteCount,
    ordersUntaxed: payload.ordersUntaxed,
  };
}

/**
 * Runs a claimed update job. `next` is what a new job carries on with when time ran out.
 * Unless the outcome is `finished`, the caller must not touch the job row.
 */
export async function runLedgerUpdate(
  supabase: SupabaseClient,
  job: UpdateJob,
  now: () => number = Date.now
): Promise<{ next: { from: string; to: string } | null; outcome: UpdateOutcome }> {
  const { organizationId, to } = job;
  const begun = now();
  const claim = holdClaim(supabase, job, now);
  const lost = (reason?: unknown) => {
    const fields = { organizationId, jobId: job.id };
    if (reason) logError("ai_accountant.update_job_lost", { ...fields, message: reason instanceof Error ? reason.message : "unknown" });
    else logInfo("ai_accountant.update_job_lost", fields);
    return { next: null, outcome: "lost" as const };
  };
  const progress: UpdateProgress = {
    from: job.from,
    to,
    start: job.start ?? job.from,
    posted: job.posted ?? 0,
    failed: job.failed ?? 0,
    startedAt: job.startedAt ?? new Date(begun).toISOString(),
    through: job.through,
    ...(job.retax ? { retax: true } : {}),
  };
  const shown = (state: UpdateState["state"]): UpdateState => {
    const { startedAt, through, posted, failed } = progress;
    return { state, startedAt, through, posted, failed };
  };

  try {
    const { syncLedger } = await import("@/modules/ai-accountant/ledger/post");
    for (;;) {
      // In this order: see anotherUpdateGoesFirst.
      if (!(await claim.renew())) return lost();
      if (await anotherUpdateGoesFirst(supabase, job, now())) {
        if (!(await claim.stepAside())) return lost();
        await showSteppedAside(supabase, organizationId, now());
        return { next: null, outcome: "stepped_aside" };
      }
      if (!(await loadGstAnswered(supabase, organizationId))) {
        // Queued before the question was asked. The answer queues a new one.
        await saveUpdateState(supabase, organizationId, { state: "idle" });
        return { next: null, outcome: "finished" };
      }
      if (progress.from > to) break;
      await saveUpdateState(supabase, organizationId, shown("running"));

      const [year, month] = progress.from.split("-").map(Number);
      const monthEnd = monthPeriod(year!, month!).to;
      const chunk = { from: progress.from, to: monthEnd < to ? monthEnd : to };
      const result = await syncLedger(supabase, organizationId, chunk, { retax: progress.retax });
      progress.posted += result.posted;
      progress.failed += result.failed;
      progress.through = chunk.from.slice(0, 7);
      progress.from = addDays(chunk.to, 1);
      // Saved after every month, so a job killed later is claimed again from here.
      if (!(await claim.renew({ progress: { ...progress } }))) return lost();

      if (progress.from <= to && now() - begun > WORK_MS) {
        await createBackgroundJob(supabase, { organizationId, jobType: UPDATE_JOB_TYPE, progress: { ...progress } });
        await trySaveUpdateState(supabase, organizationId, shown("running"));
        return { next: { from: progress.from, to }, outcome: "finished" };
      }
    }

    const finished = new Date(now());
    const gst = await estimateGst(supabase, organizationId, istDate(finished));
    // The page keeps checking while another update is still to come. That one waits from now on.
    const ended: UpdateState = (await hasOtherUnfinishedUpdate(supabase, job))
      ? { state: "queued", queuedAt: finished.toISOString(), through: progress.through, posted: progress.posted, failed: progress.failed }
      : shown("idle");
    const settings = await loadSettings(supabase, organizationId);
    const syncedAt = coveredUntil(progress, settings?.last_synced_at, settings?.books_start_date, finished);
    if (!(await claim.renew())) return lost();
    await saveUpdateState(supabase, organizationId, { ...ended, gst }, syncedAt ? { last_synced_at: syncedAt } : {});
    return { next: null, outcome: "finished" };
  } catch (error) {
    // The caller marks the job as failed when this throws, so only throw while the job is still
    // this run's. Renewing keeps it that way for 15 minutes. When even that cannot be asked, the
    // row stays as it is and the job is claimed again later.
    if (!(await claim.renew().catch(() => false))) return lost(error);
    await trySaveUpdateState(supabase, organizationId, { ...shown("failed"), failedAt: new Date(now()).toISOString() });
    // Repeating an update posts nothing twice, so whatever went wrong the job is tried again.
    throw Object.assign(new Error(error instanceof Error ? error.message : "Could not update the books.", { cause: error }), {
      code: "TEMPORARY_PROVIDER_FAILURE",
    });
  }
}

/**
 * Reads where the job is and runs it. `lockedAt` comes from the claim; only a job from Redis,
 * which has no claim, takes it from the row.
 */
export async function runLedgerUpdateJob(
  supabase: SupabaseClient,
  job: { id: string; organizationId: string; lockedAt?: string }
): Promise<UpdateOutcome> {
  const { data: row, error } = await supabase
    .from("background_jobs")
    .select("progress, locked_at")
    .eq("organization_id", job.organizationId)
    .eq("id", job.id)
    .maybeSingle();
  if (error || !row) {
    // The caller marks the job as failed when this throws, so the job must still be this run's.
    const lost = job.lockedAt && !(await holdClaim(supabase, { ...job, lockedAt: job.lockedAt }, Date.now).renew().catch(() => false));
    if (lost) {
      logError("ai_accountant.update_job_lost", { organizationId: job.organizationId, jobId: job.id, message: error?.message ?? "not found" });
      return "lost";
    }
    throw Object.assign(new Error("Could not read the update job.", { cause: error }), { code: "TEMPORARY_PROVIDER_FAILURE" });
  }
  const { outcome } = await runLedgerUpdate(supabase, {
    ...readUpdateProgress(row.progress),
    id: job.id,
    organizationId: job.organizationId,
    lockedAt: job.lockedAt ?? row.locked_at,
  });
  return outcome;
}

/** `queuedAt`: since when the seller waits, when that is longer than this job exists. */
export async function createUpdateJob(supabase: SupabaseClient, input: { organizationId: string; from: string; to: string; userId?: string; queuedAt?: string; retax?: boolean }) {
  await createBackgroundJob(supabase, {
    organizationId: input.organizationId,
    jobType: UPDATE_JOB_TYPE,
    userId: input.userId,
    progress: { from: input.from, to: input.to, ...(input.retax ? { retax: true } : {}) },
  });
  await trySaveUpdateState(supabase, input.organizationId, { state: "queued", queuedAt: input.queuedAt ?? new Date().toISOString() });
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

/** Adds the request to use the current GST rates to a waiting job. False when it has started in the meantime. */
async function addRetax(supabase: SupabaseClient, organizationId: string, job: WaitingJob) {
  const { data, error } = await supabase
    .from("background_jobs")
    .update({ progress: { ...asRecord(job.progress), retax: true } })
    .eq("organization_id", organizationId)
    .eq("id", job.id)
    .in("status", WAITING)
    .select("id");
  assertDone(error);
  return Boolean(data?.length);
}

type WaitingJob = { id: string; progress: unknown; next_attempt_at: string | null; created_at: string };

/** Since when the seller waits. Asking again does not start it anew while a job still waits, unless the last one failed. */
function waitingSince(shown: UpdateState, waiting: WaitingJob[]) {
  if (!waiting.length || shown.state === "failed") return new Date().toISOString();
  if (shown.state === "queued" && shown.queuedAt) return shown.queuedAt;
  return waiting.map((job) => job.created_at).reduce((oldest, at) => (Date.parse(at) < Date.parse(oldest) ? at : oldest));
}

/**
 * Queues an update from `from`, or from the start of the books. Not queued when a waiting job
 * already covers it; one held back until later is let go now. A running job does not count: it
 * may be past the month a new cost affects. Nothing is queued before the seller has said if GST applies.
 * `retax` uses the current GST rates for past orders, always from the start of the books.
 */
export async function queueLedgerUpdate(
  supabase: SupabaseClient,
  organizationId: string,
  input: { from?: string; userId?: string; retax?: boolean } = {}
): Promise<{ queued: boolean; unanswered?: true }> {
  if (!(await loadGstAnswered(supabase, organizationId))) return { queued: false, unanswered: true };
  const today = istDate();
  const settings = await loadSettings(supabase, organizationId);
  const start = booksStart(settings?.books_start_date, today);
  const from = input.retax ? start : (input.from ?? start);
  const waiting = await fetchAll<WaitingJob>((start, end) =>
    supabase
      .from("background_jobs")
      .select("id, progress, next_attempt_at, created_at")
      .eq("organization_id", organizationId)
      .eq("job_type", UPDATE_JOB_TYPE)
      .in("status", WAITING)
      .order("id")
      .range(start, end)
  );
  const shown = parseUpdateState(settings?.update_state);
  const queuedAt = waitingSince(shown, waiting);
  let covering = waiting.filter((job) => {
    const range = readUpdateProgress(job.progress, today);
    // The seller agreed to a start day for the current rates, so no job that starts earlier may get them.
    return (input.retax ? range.from === from : range.from <= from) && range.to >= today;
  });
  if (input.retax) {
    const asked = covering.filter((job) => readUpdateProgress(job.progress, today).retax);
    if (asked.length) covering = asked;
    else covering = covering[0] && (await addRetax(supabase, organizationId, covering[0])) ? [covering[0]] : [];
  }
  if (covering.length) {
    // Before the job is let go, so that this cannot hide what the job then says itself.
    if (shown.state !== "running" && !(shown.state === "queued" && shown.queuedAt)) {
      await trySaveUpdateState(supabase, organizationId, { state: "queued", queuedAt });
    }
    const isHeldBack = (job: { next_attempt_at: string | null }) => Boolean(job.next_attempt_at && Date.parse(job.next_attempt_at) > Date.now());
    if (covering.every(isHeldBack)) await releaseWaitingJob(supabase, organizationId, covering[0]!.id);
    return { queued: false };
  }
  await createUpdateJob(supabase, { organizationId, from, to: today, userId: input.userId, queuedAt, retax: input.retax });
  return { queued: true };
}

/** For use after a save, which must not be reported as failed. The daily job is the fallback. */
export async function queueUpdateAfterSave(supabase: SupabaseClient, organizationId: string, input: { from?: string; userId?: string } = {}) {
  try {
    await queueLedgerUpdate(supabase, organizationId, input);
  } catch (error) {
    logError("ai_accountant.update_queue_failed", { organizationId, message: error instanceof Error ? error.message : "unknown" });
  }
}
