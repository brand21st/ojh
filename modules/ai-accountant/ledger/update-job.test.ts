import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type Row, type Write } from "@/modules/ai-accountant/fake-db.testkit";

const syncLedger = vi.hoisted(() => vi.fn());
const computeGstReturn = vi.hoisted(() => vi.fn());
vi.mock("@/modules/ai-accountant/ledger/post", () => ({ syncLedger }));
vi.mock("@/modules/ai-accountant/gst-service", () => ({ computeGstReturn }));

import { saveItems } from "@/modules/ai-accountant/items";
import { enqueueDueLedgerSyncJobs } from "@/modules/ai-accountant/ledger/schedule";
import { parseUpdateState, queueLedgerUpdate, readUpdateProgress, runLedgerUpdate } from "@/modules/ai-accountant/ledger/update-job";
import { saveAccountingSettings } from "@/modules/ai-accountant/settings";

const ORG = "org-1";
const OTHER = "org-2";
const NOW = Date.parse("2026-12-25T06:30:00Z");
const TODAY = "2026-12-25";
const OLD = "2026-12-20T00:00:00Z";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const jobRow = (id: string, extra: Row = {}): Row => ({
  id, organization_id: ORG, job_type: "accounting-rebuild", status: "RUNNING", attempt_count: 0, locked_at: ago(0), created_at: ago(0), updated_at: ago(0), progress: {}, ...extra,
});
const settingsRow = (extra: Row = {}): Row => ({ organization_id: ORG, gst_registered: false, books_start_date: null, last_synced_at: OLD, update_state: {}, ...extra });

let clock = NOW;
let errorLog: ReturnType<typeof vi.spyOn>;
/** What each month costs in time. */
let monthMs = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  clock = NOW;
  monthMs = 0;
  syncLedger.mockReset().mockImplementation(async () => {
    clock += monthMs;
    return { posted: 10, skipped: 1, failed: 1, bySource: {} };
  });
  computeGstReturn.mockReset().mockResolvedValue({ payload: { type: "GSTR3B", status: "NEEDS_REVIEW", missing: { tax_rate: 3, place_of_supply: 1 }, incompleteCount: 4, ordersUntaxed: 2, totalCashPaise: 4200 } });
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function workspace(jobs: Row[], input: { settings?: Row; fail?: (write: Write | { table: string; kind: "read" }) => boolean } = {}) {
  const db = fakeDb({ background_jobs: jobs, accounting_settings: [settingsRow(input.settings)] }, { fail: input.fail });
  const job = (id: string) => db.tables.background_jobs!.find((row) => row.id === id)!;
  const run = (id: string) => runLedgerUpdate(db.supabase, { id, organizationId: ORG, lockedAt: job(id).locked_at as string, ...readUpdateProgress(job(id).progress, TODAY) }, () => clock);
  const settings = () => db.tables.accounting_settings!.find((row) => row.organization_id === ORG)!;
  const withStatus = (status: string) => db.tables.background_jobs!.filter((row) => row.status === status);
  return { ...db, job, run, settings, withStatus };
}
const months = () => syncLedger.mock.calls.map((call) => [call[1], call[2].from, call[2].to]);

describe("runLedgerUpdate", () => {
  it("works month by month, clipped to the job's dates, and stamps the time at the end", async () => {
    const w = workspace([jobRow("a", { progress: { from: "2026-10-15", to: TODAY } })]);
    expect(await w.run("a")).toEqual({ next: null, outcome: "finished" });
    expect(months()).toEqual([[ORG, "2026-10-15", "2026-10-31"], [ORG, "2026-11-01", "2026-11-30"], [ORG, "2026-12-01", TODAY]]);
    expect(w.settings()).toMatchObject({
      last_synced_at: ago(0),
      update_state: { state: "idle", startedAt: ago(0), through: "2026-12", posted: 30, failed: 3, gst: { month: "2026-12", payablePaise: 4200, ordersMissingRate: 3, ordersLeftOut: 4, ordersUntaxed: 2 } },
    });
    expect(computeGstReturn).toHaveBeenCalledWith(w.supabase, ORG, { type: "GSTR3B", month: 12, year: 2026 });
  });

  it("a full year continues in a second job when time runs out", async () => {
    monthMs = 60_000;
    const w = workspace([jobRow("a", { progress: { from: "2026-04-01", to: TODAY } })]);
    expect(await w.run("a")).toEqual({ next: { from: "2026-08-01", to: TODAY }, outcome: "finished" });
    expect(syncLedger).toHaveBeenCalledTimes(4);
    expect(w.settings()).toMatchObject({ last_synced_at: OLD, update_state: { state: "running", through: "2026-07" } });
    expect(computeGstReturn).not.toHaveBeenCalled();

    const next = w.withStatus("QUEUED");
    expect(next).toMatchObject([{ organization_id: ORG, job_type: "accounting-rebuild", progress: { from: "2026-08-01", to: TODAY, posted: 40, failed: 4 } }]);
    w.job("a").status = "SUCCEEDED";
    monthMs = 1000;
    Object.assign(next[0]!, { status: "RUNNING", locked_at: new Date(clock).toISOString() });
    expect(await w.run(next[0]!.id as string)).toEqual({ next: null, outcome: "finished" });
    expect(syncLedger).toHaveBeenCalledTimes(9);
    expect(w.settings()).toMatchObject({
      last_synced_at: new Date(clock).toISOString(),
      update_state: { state: "idle", startedAt: ago(0), posted: 90, failed: 9 },
    });
  });

  it("finishes in the same job when the time runs out in the last month", async () => {
    monthMs = 250_000;
    const w = workspace([jobRow("a", { progress: { from: "2026-12-01", to: TODAY } })]);
    expect(await w.run("a")).toMatchObject({ next: null });
    expect(w.tables.background_jobs).toHaveLength(1);
    expect(w.settings().update_state).toMatchObject({ state: "idle" });
  });

  it("a failure keeps the old updated time", async () => {
    const gst = { month: "2026-11", payablePaise: 7, ordersMissingRate: 0, ordersLeftOut: 2, ordersUntaxed: 0 };
    const w = workspace([jobRow("a", { progress: { from: "2026-11-01", to: TODAY } })], { settings: { update_state: { state: "idle", gst } } });
    syncLedger.mockRejectedValueOnce(new Error("relation orders: Asha 98470 failed"));
    await expect(w.run("a")).rejects.toMatchObject({ message: "relation orders: Asha 98470 failed", code: "TEMPORARY_PROVIDER_FAILURE" });
    expect(w.settings()).toMatchObject({ last_synced_at: OLD, update_state: { state: "failed", failedAt: ago(0), gst } });
    expect(JSON.stringify(w.settings())).not.toContain("Asha");
  });

  describe("the updated time says what the job covered", () => {
    it.each([
      ["a job that waited since the day before ends at that day", { from: "2026-12-01", to: "2026-12-24" }, OLD, "2026-12-24T18:29:59.999Z"],
      ["a job that leaves days open does not close them", { from: "2026-12-22", to: TODAY }, OLD, OLD],
      ["a job from the day of the last update leaves none open", { from: "2026-12-20", to: TODAY }, OLD, ago(0)],
      ["it never goes back", { from: "2026-12-01", to: "2026-12-10" }, OLD, OLD],
      ["a part of the year is not a first update", { from: "2026-12-01", to: TODAY }, null, null],
      ["a first update from the start of the year is", { from: "2026-04-01", to: TODAY }, null, ago(0)],
    ])("%s", async (_name, progress, before, after) => {
      const w = workspace([jobRow("a", { progress })], { settings: { last_synced_at: before } });
      await w.run("a");
      expect(w.settings()).toMatchObject({ last_synced_at: after, update_state: { state: "idle" } });
    });

    it.each([
      ["after the last update", "2026-12-01"],
      ["in the future", "2027-01-10"],
      ["today", TODAY],
    ])("days before the books start are not open, with a start %s", async (_name, start) => {
      for (const before of ["2026-10-26T06:30:00Z", null]) {
        const w = workspace([], { settings: { last_synced_at: before, books_start_date: start, update_state: { state: "idle", gst: null } } });
        w.tables.organization_entitlements = [{ id: "ent", organization_id: ORG, addon_slug: "ai-accountant", status: "ACTIVE", current_period_end: new Date(NOW + 24 * HOUR).toISOString() }];
        const scan = () => enqueueDueLedgerSyncJobs(w.supabase, new Date(NOW));
        expect(await scan()).toEqual({ queued: 1 });
        const job = w.withStatus("QUEUED")[0]!;
        Object.assign(job, { status: "RUNNING", locked_at: ago(0) });
        await w.run(job.id as string);
        expect(w.settings().last_synced_at).toBe(ago(0));
        // Gone, so that only the date can hold the next one back.
        w.tables.background_jobs!.length = 0;
        expect(await scan()).toEqual({ queued: 0 });
      }
    });

    it("counts from where the first of several jobs began", async () => {
      monthMs = 250_000;
      const w = workspace([jobRow("a", { progress: { from: "2026-11-01", to: TODAY } })]);
      await w.run("a");
      const next = w.withStatus("QUEUED")[0]!;
      w.job("a").status = "SUCCEEDED";
      Object.assign(next, { status: "RUNNING", locked_at: new Date(clock).toISOString() });
      Object.assign(w.settings(), { last_synced_at: "2026-11-10T00:00:00Z" });
      await w.run(next.id as string);
      expect(w.settings().last_synced_at).toBe(new Date(clock).toISOString());
    });
  });

  it("a failed GST estimate fails the update without redoing the months", async () => {
    const w = workspace([jobRow("a", { progress: { from: "2026-12-01", to: TODAY } })]);
    computeGstReturn.mockRejectedValueOnce(new Error("down"));
    await expect(w.run("a")).rejects.toThrow("down");
    expect(w.settings()).toMatchObject({ last_synced_at: OLD, update_state: { state: "failed" } });
    await w.run("a");
    expect(syncLedger).toHaveBeenCalledTimes(1);
    expect(w.settings()).toMatchObject({ last_synced_at: ago(0), update_state: { state: "idle", posted: 10, failed: 1 } });
  });

  it("resumes after the last finished month when the process was killed", async () => {
    const w = workspace([jobRow("a", { progress: { from: "2026-10-01", to: TODAY } })]);
    // The third month never answers: the process died there.
    syncLedger.mockImplementationOnce(async () => ({ posted: 1, failed: 0 })).mockImplementationOnce(async () => ({ posted: 2, failed: 5 })).mockImplementationOnce(() => new Promise(() => {}));
    void w.run("a");
    await vi.waitFor(() => expect(syncLedger).toHaveBeenCalledTimes(3));
    expect(w.job("a")).toMatchObject({ status: "RUNNING", progress: { from: "2026-12-01", to: TODAY, posted: 3, failed: 5 } });

    syncLedger.mockClear();
    clock += 16 * MINUTE;
    w.job("a").locked_at = new Date(clock).toISOString();
    await w.run("a");
    expect(months()).toEqual([[ORG, "2026-12-01", TODAY]]);
    expect(w.settings().update_state).toMatchObject({ state: "idle", startedAt: ago(0), posted: 13, failed: 6 });
  });

  it("stays queued on the page when another update is waiting", async () => {
    const waiting = jobRow("b", { status: "RETRYING", progress: { from: "2026-04-01", to: TODAY } });
    const w = workspace([jobRow("a", { progress: { from: "2026-12-01", to: TODAY } }), waiting, jobRow("c", { status: "QUEUED", organization_id: OTHER })]);
    await w.run("a");
    expect(w.settings()).toMatchObject({ last_synced_at: ago(0), update_state: { state: "queued", posted: 10, gst: { month: "2026-12" } } });
    waiting.status = "SUCCEEDED";
    Object.assign(w.job("a"), { status: "RUNNING" });
    await w.run("a");
    expect(w.settings().update_state).toMatchObject({ state: "idle" });
  });

  it("shows no GST estimate for a workspace that is not registered", async () => {
    computeGstReturn.mockResolvedValue({ payload: { status: "INCOMPLETE", reason: "gst_registration_required" } });
    const w = workspace([jobRow("a", { progress: { from: "2026-12-01", to: TODAY } })]);
    await w.run("a");
    expect(w.settings().update_state).toMatchObject({ state: "idle", gst: null });
  });
});

describe("since when an update waits", () => {
  const covering = { from: "2026-04-01", to: TODAY };
  const later = { from: "2026-11-01", to: TODAY };
  const waiting = (extra: Row = {}) => jobRow("a", { status: "QUEUED", created_at: ago(40 * MINUTE), progress: covering, ...extra });
  const stateAfterPress = async (jobs: Row[], update_state: Row) => {
    const w = workspace(jobs, { settings: { update_state } });
    await queueLedgerUpdate(w.supabase, ORG);
    return w.settings().update_state;
  };

  it("is saved when a job is queued", async () => {
    expect(await stateAfterPress([], {})).toEqual({ state: "queued", queuedAt: ago(0) });
  });

  it("does not start again while the same job waits", async () => {
    const queued = { state: "queued", queuedAt: ago(35 * MINUTE) };
    expect(await stateAfterPress([waiting()], queued)).toEqual(queued);
  });

  it("does not start again when the waiting job no longer covers everything and a second one is added", async () => {
    const queued = { state: "queued", queuedAt: ago(35 * MINUTE) };
    expect(await stateAfterPress([waiting({ progress: later })], queued)).toEqual(queued);
  });

  it("comes from the job itself in a state saved without it", async () => {
    expect(await stateAfterPress([waiting()], { state: "queued" })).toEqual({ state: "queued", queuedAt: ago(40 * MINUTE) });
    expect(await stateAfterPress([waiting({ progress: later })], { state: "queued" })).toEqual({ state: "queued", queuedAt: ago(40 * MINUTE) });
  });

  it("starts now when a failed job that was held back is let go", async () => {
    const held = waiting({ status: "RETRYING", next_attempt_at: new Date(NOW + HOUR).toISOString() });
    expect(await stateAfterPress([held], { state: "failed", startedAt: ago(HOUR), failedAt: ago(HOUR) })).toEqual({ state: "queued", queuedAt: ago(0) });
  });

  it("starts now for a new job after one that stopped for good", async () => {
    expect(await stateAfterPress([waiting({ status: "FAILED" })], { state: "queued", queuedAt: ago(35 * MINUTE) })).toEqual({ state: "queued", queuedAt: ago(0) });
  });

  it("leaves a running update as it is while another waits", async () => {
    const running = { state: "running", startedAt: ago(35 * MINUTE), through: "2026-10" };
    expect(await stateAfterPress([jobRow("r"), waiting()], running)).toEqual(running);
  });

  it("is kept when a job steps aside, and a running update stays shown", async () => {
    for (const [before, after] of [
      [{ state: "queued", queuedAt: ago(35 * MINUTE) }, { state: "queued", queuedAt: ago(35 * MINUTE) }],
      [{ state: "running", startedAt: ago(5 * MINUTE) }, { state: "running", startedAt: ago(5 * MINUTE) }],
      [{ state: "failed", failedAt: ago(5 * MINUTE) }, { state: "queued", queuedAt: ago(0) }],
    ]) {
      const w = workspace([jobRow("a", { locked_at: ago(1000) }), jobRow("b")], { settings: { update_state: before } });
      expect(await w.run("b")).toMatchObject({ outcome: "stepped_aside" });
      expect(w.settings().update_state).toEqual(after);
    }
  });

  it("starts now when an update ends while another waits, not when the ended one began", async () => {
    const w = workspace([jobRow("a", { progress: { from: "2026-12-01", to: TODAY, startedAt: ago(50 * MINUTE) } }), jobRow("b", { status: "QUEUED", progress: covering })]);
    await w.run("a");
    expect(w.settings().update_state).toMatchObject({ state: "queued", queuedAt: ago(0) });
    expect(w.settings().update_state).not.toHaveProperty("startedAt");
  });

  it("a second failure differs from the first", async () => {
    const w = workspace([jobRow("a", { progress: { from: "2026-12-01", to: TODAY, startedAt: ago(HOUR), posted: 0, failed: 0 } })]);
    syncLedger.mockRejectedValue(new Error("down"));
    await expect(w.run("a")).rejects.toThrow("down");
    const first = w.settings().update_state;
    clock += 2000;
    await expect(w.run("a")).rejects.toThrow("down");
    expect(w.settings().update_state).toEqual({ ...(first as Row), failedAt: new Date(NOW + 2000).toISOString() });
  });
});

describe("one update per workspace at a time", () => {
  const progress = { from: "2026-12-01", to: TODAY };

  it.each([
    ["the one claimed first", { a: ago(2000), b: ago(1000) }],
    ["the smaller id when both were claimed together", { a: ago(1000), b: ago(1000) }],
  ])("of two running jobs only %s goes ahead", async (_name, locked) => {
    const w = workspace([jobRow("b", { locked_at: locked.b, progress }), jobRow("a", { locked_at: locked.a, progress })]);
    // b looks before a has started, and again while a is halfway.
    expect(await w.run("b")).toEqual({ next: null, outcome: "stepped_aside" });
    expect(syncLedger).not.toHaveBeenCalled();
    let finishMonth = () => {};
    syncLedger.mockImplementationOnce(() => new Promise((resolve) => (finishMonth = () => resolve({ posted: 1, failed: 0 }))));
    const a = w.run("a");
    await vi.waitFor(() => expect(syncLedger).toHaveBeenCalledTimes(1));
    Object.assign(w.job("b"), { status: "RUNNING", locked_at: locked.b });
    expect(await w.run("b")).toEqual({ next: null, outcome: "stepped_aside" });
    finishMonth();
    expect(await a).toEqual({ next: null, outcome: "finished" });
    expect(syncLedger).toHaveBeenCalledTimes(1);
    expect(w.job("b")).toMatchObject({ status: "RETRYING", attempt_count: 0, next_attempt_at: new Date(NOW + MINUTE).toISOString(), progress });
    expect(w.settings().update_state).toMatchObject({ state: "queued" });
  });

  it.each([
    ["a run that died over 15 minutes ago", { locked_at: ago(15 * MINUTE + 1000) }],
    ["another workspace", { organization_id: OTHER, locked_at: ago(1000) }],
    ["another kind of job", { job_type: "gst-draft", locked_at: ago(1000) }],
    ["a waiting job", { status: "RETRYING", locked_at: ago(1000) }],
  ])("does not wait for %s", async (_name, other) => {
    const w = workspace([jobRow("a", other), jobRow("b", { progress })]);
    expect(await w.run("b")).toMatchObject({ outcome: "finished" });
    expect(syncLedger).toHaveBeenCalledTimes(1);
  });

  it("looks again before every month", async () => {
    const w = workspace([jobRow("b", { progress: { from: "2026-11-01", to: TODAY } })]);
    syncLedger.mockImplementationOnce(async () => {
      w.tables.background_jobs!.push(jobRow("a", { locked_at: ago(1000) }));
      return { posted: 4, failed: 0 };
    });
    expect(await w.run("b")).toMatchObject({ outcome: "stepped_aside" });
    expect(w.job("b")).toMatchObject({ status: "RETRYING", progress: { from: "2026-12-01", posted: 4 } });
  });

  it("checks again before a finish that only has the GST estimate left", async () => {
    const done = { from: "2026-12-26", to: TODAY, posted: 5 };
    const w = workspace([jobRow("a", { locked_at: ago(2000) }), jobRow("b", { locked_at: ago(1000), progress: done })]);
    expect(await w.run("b")).toEqual({ next: null, outcome: "stepped_aside" });
    expect(computeGstReturn).not.toHaveBeenCalled();
    expect(w.job("b")).toMatchObject({ status: "RETRYING", progress: done });
    // Not marked as updated; only that one is waiting.
    expect(w.settings()).toEqual(settingsRow({ update_state: { state: "queued", queuedAt: ago(0) } }));
  });

  it("a job claimed while another works waits, whoever renewed last", async () => {
    // "a" sorts first by id and was claimed later than "z" but before z renewed for its second month.
    const w = workspace([jobRow("z", { progress: { from: "2026-11-01", to: TODAY } })]);
    let working = 0;
    let most = 0;
    const finish: Array<() => void> = [];
    syncLedger.mockImplementation(async () => {
      most = Math.max(most, (working += 1));
      await new Promise<void>((resolve) => finish.push(resolve));
      working -= 1;
      return { posted: 1, failed: 0 };
    });
    const start = (id: string) => {
      w.job(id).locked_at = new Date((clock += 10)).toISOString();
      return runLedgerUpdate(w.supabase, { id, organizationId: ORG, lockedAt: w.job(id).locked_at as string, ...readUpdateProgress(w.job(id).progress, TODAY) }, () => (clock += 1));
    };
    const z = start("z");
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    w.tables.background_jobs!.push(jobRow("a", { progress }));
    // Claimed but not started yet: z finishes its month, renews, and sees a's older claim first.
    w.job("a").locked_at = new Date((clock += 10)).toISOString();
    finish[0]!();
    expect(await z).toEqual({ next: null, outcome: "stepped_aside" });
    const a = start("a");
    await vi.waitFor(() => expect(finish).toHaveLength(2));
    Object.assign(w.job("z"), { status: "RUNNING" });
    expect(await start("z")).toMatchObject({ outcome: "stepped_aside" });
    finish[1]!();
    expect(await a).toEqual({ next: null, outcome: "finished" });
    expect(most).toBe(1);
  });

  it("does not go ahead when the other jobs cannot be read", async () => {
    const w = workspace([jobRow("a", { progress })], { fail: ({ table, kind }) => table === "background_jobs" && kind === "read" });
    await expect(w.run("a")).rejects.toThrow("database is down");
    expect(syncLedger).not.toHaveBeenCalled();
  });
});

describe("a job claimed again by another run", () => {
  const LATER = new Date(NOW + 20 * MINUTE).toISOString();
  const twoMonths = { from: "2026-11-01", to: TODAY };
  const snapshot = (w: ReturnType<typeof workspace>) => structuredClone({ jobs: w.tables.background_jobs, settings: w.settings() });

  it("reclaimed during a month, the old run writes nothing more and the new run finishes", async () => {
    const w = workspace([jobRow("a", { progress: twoMonths })]);
    let before: unknown;
    syncLedger.mockImplementationOnce(async () => {
      w.job("a").locked_at = LATER;
      // Even with its time used up it must not queue a continuation.
      clock += 250_000;
      before = snapshot(w);
      return { posted: 9, failed: 0 };
    });
    expect(await w.run("a")).toEqual({ next: null, outcome: "lost" });
    expect(snapshot(w)).toEqual(before);
    expect(syncLedger).toHaveBeenCalledTimes(1);

    expect(await w.run("a")).toEqual({ next: null, outcome: "finished" });
    expect(months().slice(1)).toEqual([[ORG, "2026-11-01", "2026-11-30"], [ORG, "2026-12-01", TODAY]]);
    expect(w.settings().update_state).toMatchObject({ state: "idle", posted: 20 });
  });

  it("reclaimed before the first month, it does no work", async () => {
    const w = workspace([jobRow("a", { progress: twoMonths })]);
    const old = { id: "a", organizationId: ORG, lockedAt: ago(1000), ...readUpdateProgress(twoMonths, TODAY) };
    const before = snapshot(w);
    expect(await runLedgerUpdate(w.supabase, old, () => clock)).toEqual({ next: null, outcome: "lost" });
    expect(syncLedger).not.toHaveBeenCalled();
    expect(snapshot(w)).toEqual(before);
  });

  it("reclaimed while the GST estimate was worked out, it does not mark the books as updated", async () => {
    const w = workspace([jobRow("a", { progress: { from: "2026-12-26", to: TODAY } })]);
    computeGstReturn.mockImplementationOnce(async () => {
      w.job("a").locked_at = LATER;
      return { payload: { status: "INCOMPLETE" } };
    });
    expect(await w.run("a")).toEqual({ next: null, outcome: "lost" });
    expect(w.settings()).toEqual(settingsRow());
  });

  it("a run that fails after losing the job does not throw or show a failure", async () => {
    const w = workspace([jobRow("a", { progress: twoMonths })]);
    let before: unknown;
    syncLedger.mockImplementationOnce(async () => {
      w.job("a").locked_at = LATER;
      before = snapshot(w);
      throw new Error("statement timeout");
    });
    expect(await w.run("a")).toEqual({ next: null, outcome: "lost" });
    expect(snapshot(w)).toEqual(before);
  });

  it("a finished row is not started again by an old run", async () => {
    const w = workspace([jobRow("a", { status: "SUCCEEDED", progress: twoMonths })]);
    expect(await w.run("a")).toMatchObject({ outcome: "lost" });
    expect(syncLedger).not.toHaveBeenCalled();
  });

  it("each renewal is later than the stored time, even when that is ahead of this clock", async () => {
    const ahead = "2026-12-25T06:30:05.123456+00:00";
    const w = workspace([jobRow("a", { locked_at: ahead, progress: { from: "2026-12-01", to: TODAY } })]);
    let during = "";
    syncLedger.mockImplementationOnce(async () => {
      during = w.job("a").locked_at as string;
      return { posted: 1, failed: 0 };
    });
    expect(await w.run("a")).toMatchObject({ outcome: "finished" });
    expect(during).toBe("2026-12-25T06:30:05.124Z");
  });
});

describe("while the seller has not said if GST applies", () => {
  const GSTIN: Row = { organization_id: ORG, gstin: "32ABCDE1234F1Z5", effective_from: "2026-01-01" };
  const unanswered: Array<[string, Row, Row[]]> = [
    ["no answer", { gst_registered: null }, []],
    ["registered without a GSTIN", { gst_registered: true }, [{ ...GSTIN, organization_id: OTHER }]],
    ["a GSTIN but no answer", { gst_registered: null }, [GSTIN]],
  ];
  const progress = { from: "2026-12-01", to: TODAY };

  it.each(unanswered)("a waiting job ends without posting and is not an update: %s", async (_name, answer, registrations) => {
    const w = workspace([jobRow("a", { progress })], { settings: { ...answer, update_state: { state: "queued", queuedAt: ago(MINUTE) } } });
    w.tables.gst_registrations = registrations;
    expect(await w.run("a")).toEqual({ next: null, outcome: "finished" });
    expect(syncLedger).not.toHaveBeenCalled();
    expect(computeGstReturn).not.toHaveBeenCalled();
    expect(w.settings()).toMatchObject({ last_synced_at: OLD, update_state: { state: "idle" } });
    expect(w.withStatus("QUEUED")).toEqual([]);
  });

  it.each(unanswered)("nothing is queued: %s", async (_name, answer, registrations) => {
    const w = workspace([], { settings: answer });
    w.tables.gst_registrations = registrations;
    expect(await queueLedgerUpdate(w.supabase, ORG)).toEqual({ queued: false, unanswered: true });
    await saveItems(w.supabase, ORG, { items: [{ itemKey: "s:tee", title: "Tee", unitCostPaise: 5000 }], appliesFrom: "start" }, "user-1");
    await saveAccountingSettings(w.supabase, ORG, { taxInclusive: false });
    w.tables.organization_entitlements = [{ id: "ent", organization_id: ORG, addon_slug: "ai-accountant", status: "ACTIVE", current_period_end: new Date(NOW + HOUR).toISOString() }];
    expect(await enqueueDueLedgerSyncJobs(w.supabase, new Date(NOW))).toEqual({ queued: 0 });
    expect(w.tables.background_jobs).toEqual([]);
    expect(w.settings().update_state).toEqual({});
  });

  it("nothing is queued for a workspace without settings", async () => {
    const db = fakeDb({ organization_entitlements: [{ id: "ent", organization_id: ORG, addon_slug: "ai-accountant", status: "ACTIVE", current_period_end: new Date(NOW + HOUR).toISOString() }] });
    expect(await enqueueDueLedgerSyncJobs(db.supabase, new Date(NOW))).toEqual({ queued: 0 });
    expect(await queueLedgerUpdate(db.supabase, ORG)).toEqual({ queued: false, unanswered: true });
  });

  it("the first answer starts the update, No or Yes with a GSTIN", async () => {
    for (const answer of [{ gstRegistered: false }, { gstRegistered: true, gstin: "32ABCDE1234F1Z5" }]) {
      const w = workspace([], { settings: { gst_registered: null } });
      await saveAccountingSettings(w.supabase, ORG, answer);
      expect(w.withStatus("QUEUED")).toMatchObject([{ progress: { from: "2026-04-01", to: TODAY } }]);
      expect(w.settings().update_state).toMatchObject({ state: "queued" });
    }
  });

  it("a failed read is a failed update, not an unanswered one", async () => {
    const w = workspace([jobRow("a", { progress })], { fail: ({ table }) => table === "gst_registrations" });
    await expect(w.run("a")).rejects.toThrow("database is down");
    expect(w.settings().update_state).toMatchObject({ state: "failed" });
  });
});

describe("queueLedgerUpdate", () => {
  it("pressing update twice queues one job", async () => {
    const w = workspace([]);
    expect(await queueLedgerUpdate(w.supabase, ORG, { userId: "user-1" })).toEqual({ queued: true });
    expect(await queueLedgerUpdate(w.supabase, ORG, { userId: "user-1" })).toEqual({ queued: false });
    expect(w.tables.background_jobs).toMatchObject([{ status: "QUEUED", created_by: "user-1", progress: { from: "2026-04-01", to: TODAY } }]);
    expect(w.settings().update_state).toMatchObject({ state: "queued" });
  });

  it("starts from the day the books start", async () => {
    const w = workspace([], { settings: { books_start_date: "2026-07-01" } });
    await queueLedgerUpdate(w.supabase, ORG);
    expect(w.tables.background_jobs).toMatchObject([{ progress: { from: "2026-07-01" } }]);
  });

  it.each([
    ["is running", { status: "RUNNING", progress: { from: "2026-04-01", to: TODAY } }],
    ["has already finished the first months", { status: "RETRYING", progress: { from: "2026-09-01", to: TODAY } }],
    ["stops yesterday", { status: "QUEUED", progress: { from: "2026-04-01", to: "2026-12-24" } }],
    ["belongs to another workspace", { status: "QUEUED", organization_id: OTHER, progress: { from: "2026-04-01", to: TODAY } }],
  ])("queues when the other update %s", async (_name, other) => {
    const w = workspace([jobRow("a", other)]);
    expect(await queueLedgerUpdate(w.supabase, ORG)).toEqual({ queued: true });
    expect(w.tables.background_jobs).toHaveLength(2);
  });

  it("does not queue behind a waiting job with an earlier start", async () => {
    const w = workspace([jobRow("a", { status: "PENDING", progress: { from: "2026-04-01", to: TODAY } })]);
    expect(await queueLedgerUpdate(w.supabase, ORG, { from: "2026-11-20" })).toEqual({ queued: false });
  });

  describe("when the waiting job is held back until later", () => {
    const held = (extra: Row = {}) =>
      jobRow("a", { status: "RETRYING", attempt_count: 2, locked_at: ago(HOUR), next_attempt_at: new Date(NOW + 30 * MINUTE).toISOString(), progress: { from: "2026-04-01", to: TODAY }, ...extra });

    it("lets it run now, without a second job or an attempt used", async () => {
      const w = workspace([held()]);
      expect(await queueLedgerUpdate(w.supabase, ORG)).toEqual({ queued: false });
      expect(w.tables.background_jobs).toEqual([held({ next_attempt_at: null })]);
    });

    it("leaves a job alone that started running in between", async () => {
      const w = workspace([held()], {
        fail: ({ table, kind }) => {
          if (table === "background_jobs" && kind === "update") w.job("a").status = "RUNNING";
          return false;
        },
      });
      expect(await queueLedgerUpdate(w.supabase, ORG)).toEqual({ queued: false });
      expect(w.tables.background_jobs).toEqual([held({ status: "RUNNING" })]);
      expect(w.writes).toContainEqual({ table: "background_jobs", kind: "update" });
    });

    it("leaves a held job alone that does not cover the range", async () => {
      const later = held({ progress: { from: "2026-11-01", to: TODAY } });
      const w = workspace([later]);
      expect(await queueLedgerUpdate(w.supabase, ORG)).toEqual({ queued: true });
      expect(w.job("a")).toEqual(held({ progress: { from: "2026-11-01", to: TODAY } }));
    });

    it("throws when it cannot be released", async () => {
      const w = workspace([held()], { fail: ({ table, kind }) => table === "background_jobs" && kind === "update" });
      await expect(queueLedgerUpdate(w.supabase, ORG)).rejects.toThrow("database is down");
    });
  });

  it("throws when the waiting jobs cannot be read", async () => {
    const w = workspace([], { fail: ({ table, kind }) => table === "background_jobs" && kind === "read" });
    await expect(queueLedgerUpdate(w.supabase, ORG)).rejects.toThrow();
    expect(w.tables.background_jobs).toEqual([]);
  });
});

describe("an update that uses the current GST rates for past orders", () => {
  const FULL = { from: "2026-04-01", to: TODAY };
  const RETAX = { retax: true };
  const flags = () => syncLedger.mock.calls.map((call) => Boolean(call[3]?.retax));
  const progressOf = (w: ReturnType<typeof workspace>) => w.tables.background_jobs!.map((row) => [row.status, Boolean((row.progress as Row).retax)]);

  it("is queued for all books, whatever start is asked for, and tells every month", async () => {
    const w = workspace([], { settings: { books_start_date: "2026-10-05" } });
    expect(await queueLedgerUpdate(w.supabase, ORG, { ...RETAX, from: "2026-12-01", userId: "user-1" })).toEqual({ queued: true });
    const job = w.withStatus("QUEUED")[0]!;
    expect(job).toMatchObject({ created_by: "user-1", progress: { from: "2026-10-05", to: TODAY, retax: true } });
    Object.assign(job, { status: "RUNNING", locked_at: ago(0) });
    await w.run(job.id as string);
    expect(flags()).toEqual([true, true, true]);
  });

  it("other updates are not told", async () => {
    const w = workspace([jobRow("a", { progress: { from: "2026-11-01", to: TODAY, retax: "yes" } })]);
    await w.run("a");
    expect(flags()).toEqual([false, false]);
  });

  it("joins an update that waits for the same dates, also one held back, and lets it go", async () => {
    const later = new Date(NOW + 30 * MINUTE).toISOString();
    const w = workspace([jobRow("a", { status: "RETRYING", next_attempt_at: later, progress: { ...FULL, posted: 7 } })]);
    expect(await queueLedgerUpdate(w.supabase, ORG, RETAX)).toEqual({ queued: false });
    expect(w.tables.background_jobs).toMatchObject([{ status: "RETRYING", next_attempt_at: null, progress: { ...FULL, posted: 7, retax: true } }]);
    // Neither a second click nor an ordinary update adds one or takes the flag away.
    expect(await queueLedgerUpdate(w.supabase, ORG, RETAX)).toEqual({ queued: false });
    expect(await queueLedgerUpdate(w.supabase, ORG)).toEqual({ queued: false });
    expect(progressOf(w)).toEqual([["RETRYING", true]]);
  });

  it.each([
    ["is running", { status: "RUNNING", progress: FULL }],
    ["is running with the same request", { status: "RUNNING", progress: { ...FULL, retax: true } }],
    ["starts later", { status: "QUEUED", progress: { from: "2026-09-01", to: TODAY } }],
    ["starts before the day the seller was told", { status: "QUEUED", progress: { from: "2026-02-01", to: TODAY } }],
  ])("gets its own job when the other update %s", async (_name, other) => {
    const w = workspace([jobRow("a", other)]);
    expect(await queueLedgerUpdate(w.supabase, ORG, RETAX)).toEqual({ queued: true });
    expect(w.withStatus("QUEUED").at(-1)).toMatchObject({ progress: { ...FULL, retax: true } });
    expect(w.job("a").progress).toEqual(other.progress);
  });

  it("gets its own job when the waiting one starts at that moment", async () => {
    const w = workspace([jobRow("a", { status: "QUEUED", progress: FULL })], {
      fail: ({ table, kind }) => {
        if (table === "background_jobs" && kind === "update") w.job("a").status = "RUNNING";
        return false;
      },
    });
    expect(await queueLedgerUpdate(w.supabase, ORG, RETAX)).toEqual({ queued: true });
    expect(progressOf(w)).toEqual([["RUNNING", false], ["QUEUED", true]]);
  });

  it("keeps the request over a failure, stepping aside and a second job", async () => {
    const w = workspace([jobRow("a", { progress: { from: "2026-10-01", to: TODAY, retax: true } })]);
    syncLedger.mockResolvedValueOnce({ posted: 1, failed: 0 }).mockRejectedValueOnce(new Error("down"));
    await expect(w.run("a")).rejects.toThrow("down");
    expect(w.job("a").progress).toMatchObject({ from: "2026-11-01", retax: true });

    w.tables.background_jobs!.push(jobRow("b", { locked_at: ago(MINUTE) }));
    expect(await w.run("a")).toMatchObject({ outcome: "stepped_aside" });
    expect(w.job("a")).toMatchObject({ status: "RETRYING", progress: { from: "2026-11-01", retax: true } });
    w.job("b").status = "SUCCEEDED";

    monthMs = 250_000;
    Object.assign(w.job("a"), { status: "RUNNING", locked_at: new Date(clock).toISOString() });
    expect(await w.run("a")).toMatchObject({ next: { from: "2026-12-01" } });
    w.job("a").status = "SUCCEEDED";
    const next = w.withStatus("QUEUED")[0]!;
    expect(next.progress).toMatchObject({ from: "2026-12-01", retax: true });
    Object.assign(next, { status: "RUNNING", locked_at: new Date(clock).toISOString() });
    await w.run(next.id as string);
    expect(flags()).toEqual([true, true, true, true]);
  });

  it("does not reach the next daily update", async () => {
    const w = workspace([jobRow("a", { progress: { from: "2026-12-01", to: TODAY, retax: true } })]);
    await w.run("a");
    w.job("a").status = "SUCCEEDED";
    w.tables.organization_entitlements = [{ id: "ent", organization_id: ORG, addon_slug: "ai-accountant", status: "ACTIVE", current_period_end: new Date(NOW + 72 * HOUR).toISOString() }];
    expect(await enqueueDueLedgerSyncJobs(w.supabase, new Date(NOW + 24 * HOUR))).toEqual({ queued: 1 });
    expect(w.withStatus("QUEUED")[0]!.progress).not.toHaveProperty("retax");
    expect(JSON.stringify(w.settings())).not.toContain("retax");
  });
});

describe("saving", () => {
  const items = { items: [{ itemKey: "s:tee", title: "Tee", unitCostPaise: 5000 }], appliesFrom: "start" };

  it("saving costs queues an update, even while one is running", async () => {
    const w = workspace([jobRow("a", { progress: { from: "2026-04-01", to: TODAY } })]);
    await saveItems(w.supabase, ORG, items, "user-1");
    expect(w.withStatus("QUEUED")).toMatchObject([{ progress: { from: "2026-04-01", to: TODAY } }]);
  });

  it("saving settings queues an update from the new start", async () => {
    const w = workspace([]);
    await saveAccountingSettings(w.supabase, ORG, { booksStartDate: "2026-06-01" });
    expect(w.withStatus("QUEUED")).toMatchObject([{ progress: { from: "2026-06-01", to: TODAY } }]);
  });

  it("a save still succeeds when the update cannot be queued", async () => {
    const w = workspace([], { fail: ({ table, kind }) => table === "background_jobs" && kind === "insert" });
    expect(await saveItems(w.supabase, ORG, items, "user-1")).toEqual({ saved: 1 });
    expect(await saveAccountingSettings(w.supabase, ORG, { taxInclusive: true })).toMatchObject({ settings: { tax_inclusive: true } });
    expect(w.tables.accounting_item_costs).toHaveLength(1);
    expect(errorLog).toHaveBeenCalledTimes(2);
    expect(errorLog.mock.calls[0]![0]).toContain("ai_accountant.update_queue_failed");
  });
});

describe("enqueueDueLedgerSyncJobs", () => {
  const entitlement = (org: string): Row => ({ id: `ent-${org}`, organization_id: org, addon_slug: "ai-accountant", status: "ACTIVE", current_period_end: new Date(NOW + 24 * HOUR).toISOString() });
  function due(settings: Row[], jobs: Row[] = [], entitlements = [entitlement(ORG)], fail?: (write: { table: string; kind: string }) => boolean) {
    return fakeDb({ organization_entitlements: entitlements, accounting_settings: settings, background_jobs: jobs }, { fail });
  }
  const enqueue = (db: ReturnType<typeof fakeDb>) => enqueueDueLedgerSyncJobs(db.supabase, new Date(NOW));
  const queuedFrom = (db: ReturnType<typeof fakeDb>) => db.tables.background_jobs!.filter((row) => row.status === "QUEUED").map((row) => (row.progress as Row).from);

  it("the first ever update covers the financial year", async () => {
    const db = due([settingsRow({ last_synced_at: null })]);
    expect(await enqueue(db)).toEqual({ queued: 1 });
    expect(queuedFrom(db)).toEqual(["2026-04-01"]);
    const started = due([settingsRow({ last_synced_at: null, books_start_date: "2026-09-10" })]);
    await enqueue(started);
    expect(queuedFrom(started)).toEqual(["2026-09-10"]);
  });

  it.each([
    ["yesterday", { last_synced_at: "2026-12-24T06:30:00Z" }, "2026-11-19"],
    ["two months ago", { last_synced_at: "2026-10-26T06:30:00Z" }, "2026-09-21"],
    // 19:00 UTC is already the next day in India.
    ["late at night in India", { last_synced_at: "2026-10-25T19:00:00Z" }, "2026-09-21"],
    ["before 1 April", { last_synced_at: "2026-03-20T06:30:00Z" }, "2026-02-13"],
    ["before the books start", { last_synced_at: "2026-10-26T06:30:00Z", books_start_date: "2026-10-01" }, "2026-10-01"],
    ["well after the books start", { last_synced_at: "2026-10-26T06:30:00Z", books_start_date: "2026-04-01" }, "2026-09-21"],
  ])("goes back 35 days from a last update %s", async (_name, settings, from) => {
    const db = due([settingsRow({ update_state: { state: "idle", gst: null }, ...settings })]);
    await enqueue(db);
    expect(queuedFrom(db)).toEqual([from]);
  });

  it.each([
    ["never ran the new update", {}],
    ["failed its first one", { state: "failed", failedAt: ago(21 * HOUR) }],
  ])("goes back to the start for books that %s, whenever they were last updated", async (_name, state) => {
    const db = due([settingsRow({ last_synced_at: ago(21 * HOUR), update_state: state })]);
    await enqueue(db);
    expect(queuedFrom(db)).toEqual(["2026-04-01"]);
  });

  it("runs once a day", async () => {
    const db = due([settingsRow({ last_synced_at: ago(21 * HOUR) })]);
    expect(await enqueue(db)).toEqual({ queued: 1 });
    expect(await enqueue(db)).toEqual({ queued: 0 });
    expect(await enqueue(due([settingsRow({ last_synced_at: ago(19 * HOUR) })]))).toEqual({ queued: 0 });
  });

  it("waits 20 hours after a failed update, but a manual one is allowed", async () => {
    const failed = jobRow("a", { status: "FAILED", created_at: ago(20 * HOUR), updated_at: ago(19 * HOUR) });
    const db = due([settingsRow({ last_synced_at: null })], [failed]);
    expect(await enqueue(db)).toEqual({ queued: 0 });
    expect(await queueLedgerUpdate(db.supabase, ORG)).toEqual({ queued: true });
    const later = due([settingsRow()], [{ ...failed, updated_at: ago(20 * HOUR + 1000) }]);
    expect(await enqueue(later)).toEqual({ queued: 1 });
  });

  it("waits 20 hours after an update that finished, whatever date it left", async () => {
    const done = (hours: number) => jobRow("a", { status: "SUCCEEDED", created_at: ago(30 * HOUR), updated_at: ago(hours * HOUR) });
    expect(await enqueue(due([settingsRow()], [done(19)]))).toEqual({ queued: 0 });
    expect(await enqueue(due([settingsRow()], [done(21)]))).toEqual({ queued: 1 });
  });

  it("covers more than 1,000 workspaces", async () => {
    const orgs = Array.from({ length: 1100 }, (_, i) => `w${String(i).padStart(4, "0")}`);
    const synced = orgs.map((org) => settingsRow({ organization_id: org, last_synced_at: org === "w1099" ? OLD : ago(HOUR) }));
    const db = due(synced, [], orgs.map(entitlement));
    expect(await enqueue(db)).toEqual({ queued: 1 });
    expect(db.tables.background_jobs).toMatchObject([{ organization_id: "w1099" }]);
  });

  it.each(["organization_entitlements", "accounting_settings", "background_jobs"])("throws when %s cannot be read", async (table) => {
    const db = due([settingsRow()], [], undefined, (step) => step.table === table && step.kind === "read");
    await expect(enqueue(db)).rejects.toThrow("database is down");
    expect(db.tables.background_jobs).toEqual([]);
  });
});

describe("parseUpdateState", () => {
  it.each([[null], ["x"], [[]], [{}], [{ state: "hacked", posted: "9" }]])("reads %j as idle", (raw) => {
    expect(parseUpdateState(raw)).toEqual({ state: "idle" });
  });

  it("keeps only fields of the right type", () => {
    expect(parseUpdateState({ state: "failed", startedAt: 5, through: "2026-11", posted: 3, failed: -1, gst: { month: 1 }, note: "x" })).toEqual({
      state: "failed", through: "2026-11", posted: 3,
    });
    const gst = { month: "2026-12", payablePaise: 1, ordersMissingRate: 0, ordersLeftOut: 5, ordersUntaxed: 1 };
    expect(parseUpdateState({ state: "idle", gst })).toEqual({ state: "idle", gst });
    expect(parseUpdateState({ state: "idle", gst: null })).toEqual({ state: "idle", gst: null });
  });

  it("keeps the times it can read", () => {
    const state = { state: "failed", queuedAt: ago(5), failedAt: ago(1) };
    expect(parseUpdateState(state)).toEqual(state);
    expect(parseUpdateState({ state: "queued", queuedAt: "soon", failedAt: 5 })).toEqual({ state: "queued" });
  });

  it("reads an estimate saved before left-out and untaxed orders were counted", () => {
    const gst = { month: "2026-12", payablePaise: 1, ordersMissingRate: 3 };
    expect(parseUpdateState({ state: "idle", gst }).gst).toEqual({ ...gst, ordersLeftOut: 3, ordersUntaxed: 3 });
  });
});
