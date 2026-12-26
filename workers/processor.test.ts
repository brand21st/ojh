import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type Row } from "@/modules/ai-accountant/fake-db.testkit";

const syncLedger = vi.hoisted(() => vi.fn());
let db: ReturnType<typeof fakeDb>;
vi.mock("@/lib/supabase/admin", () => ({ hasAdminClient: () => true, createAdminClient: () => db.supabase }));
vi.mock("@/modules/ai-accountant/ledger/post", () => ({ syncLedger }));
const usesDatabaseJobRunner = vi.hoisted(() => vi.fn(() => true));
const enqueueJob = vi.hoisted(() => vi.fn());
vi.mock("@/lib/env", async (original) => ({ ...(await original<typeof import("@/lib/env")>()), usesDatabaseJobRunner }));
vi.mock("@/lib/queue/queues", () => ({ enqueueJob }));

import { claimedJobFromRow, jobPayloadFromClaimed } from "@/lib/jobs/drain";
import { processJob } from "@/workers/processor";

const ORG = "org-1";
const job = (id: string, extra: Row = {}): Row => ({
  id, organization_id: ORG, job_type: "accounting-rebuild", status: "RUNNING", attempt_count: 1, max_attempts: 5, locked_at: new Date(Date.now()).toISOString(),
  progress: { from: "2026-12-01", to: "2026-12-25" }, ...extra,
});
const row = (id: string) => db.tables.background_jobs!.find((have) => have.id === id)!;
/** Claims a row as the drain does. The returned run keeps what was claimed, however late it starts. */
function claim(id: string) {
  const payload = jobPayloadFromClaimed(claimedJobFromRow({ ...row(id) } as Parameters<typeof claimedJobFromRow>[0]));
  return () => processJob("accounting-rebuild", payload);
}
const process = (id: string) => claim(id)();
/** BullMQ sends no claim. */
const processFromRedis = (id: string) => processJob("accounting-rebuild", { organizationId: ORG, jobId: id });

beforeEach(() => {
  syncLedger.mockReset().mockResolvedValue({ posted: 1, failed: 0 });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Updates only run once the seller has said if GST applies. */
const NOT_REGISTERED = { organization_id: ORG, gst_registered: false };

describe("accounting-rebuild jobs", () => {
  it("marks a finished update as succeeded", async () => {
    db = fakeDb({ background_jobs: [job("a")], accounting_settings: [{ ...NOT_REGISTERED }] });
    await process("a");
    expect(row("a")).toMatchObject({ status: "SUCCEEDED", attempt_count: 1 });
    expect(db.tables.accounting_settings).toMatchObject([{ organization_id: ORG, update_state: { state: "idle", posted: 1 } }]);
  });

  it("ends without posting while the seller has not said if GST applies", async () => {
    db = fakeDb({ background_jobs: [job("a")], accounting_settings: [{ organization_id: ORG, gst_registered: null }] });
    await process("a");
    expect(row("a")).toMatchObject({ status: "SUCCEEDED", attempt_count: 1 });
    expect(syncLedger).not.toHaveBeenCalled();
  });

  it("puts a job back without using an attempt when another update is running", async () => {
    db = fakeDb({ background_jobs: [job("a", { locked_at: new Date(Date.now() - 5000).toISOString() }), job("b")], accounting_settings: [{ ...NOT_REGISTERED }] });
    await process("b");
    expect(row("b")).toMatchObject({ status: "RETRYING", attempt_count: 1 });
    expect(Date.parse(row("b").next_attempt_at as string)).toBeGreaterThan(Date.now() + 50_000);
    expect(row("b")).not.toHaveProperty("completed_at");
    expect(db.tables.shipment_job_attempts ?? []).toEqual([]);
    expect(syncLedger).not.toHaveBeenCalled();
  });

  it("retries a failed update from the month that failed", async () => {
    db = fakeDb({ background_jobs: [job("a", { progress: { from: "2026-11-01", to: "2026-12-25" } })], accounting_settings: [{ ...NOT_REGISTERED }] });
    syncLedger.mockResolvedValueOnce({ posted: 1, failed: 0 }).mockRejectedValueOnce(new Error("column x is broken"));
    await expect(process("a")).rejects.toThrow("column x is broken");
    expect(row("a")).toMatchObject({ status: "RETRYING", attempt_count: 2, progress: { from: "2026-12-01", posted: 1 } });
  });

  it.each([
    ["finishes", async () => ({ posted: 1, failed: 0 })],
    ["throws", async () => Promise.reject(new Error("statement timeout"))],
  ])("leaves the row alone when a run that lost it %s", async (_name, end) => {
    db = fakeDb({ background_jobs: [job("a")], accounting_settings: [{ ...NOT_REGISTERED, last_synced_at: null }] });
    let before: Row = {};
    syncLedger.mockImplementationOnce(async () => {
      row("a").locked_at = new Date(Date.now() + 60_000).toISOString();
      before = structuredClone(row("a"));
      return end();
    });
    await process("a");
    expect(row("a")).toEqual(before);
    expect(db.tables.shipment_job_attempts ?? []).toEqual([]);
    expect(db.tables.accounting_settings).toMatchObject([{ last_synced_at: null, update_state: { state: "running" } }]);
  });

  it("with the Redis runner a job that stepped aside is sent again", async () => {
    usesDatabaseJobRunner.mockReturnValueOnce(false);
    db = fakeDb({ background_jobs: [job("a", { locked_at: new Date(Date.now() - 5000).toISOString() }), job("b", { locked_at: null })], accounting_settings: [{ ...NOT_REGISTERED }] });
    await processFromRedis("b");
    expect(row("b")).toMatchObject({ status: "RETRYING" });
    expect(enqueueJob).toHaveBeenCalledWith("accounting-rebuild", { organizationId: ORG, jobId: "b" }, expect.objectContaining({ delay: 60_000 }));
  });

  it("with the Redis runner a failed resend is logged and uses no attempt", async () => {
    usesDatabaseJobRunner.mockReturnValueOnce(false);
    enqueueJob.mockRejectedValueOnce(new Error("Redis enqueue timed out"));
    db = fakeDb({ background_jobs: [job("a", { locked_at: new Date(Date.now() - 5000).toISOString() }), job("b", { locked_at: null })], accounting_settings: [{ ...NOT_REGISTERED }] });
    await processFromRedis("b");
    expect(row("b")).toMatchObject({ status: "RETRYING", attempt_count: 1 });
    expect(db.tables.shipment_job_attempts ?? []).toEqual([]);
    expect(vi.mocked(console.error).mock.calls.join()).toContain("ai_accountant.update_resend_failed");
  });

  describe("when the job row cannot be read", () => {
    /** Only the first read fails, or the failure itself could not be recorded. */
    function unreadable(onRead = () => {}) {
      let reads = 0;
      db = fakeDb({ background_jobs: [job("a")], accounting_settings: [{ ...NOT_REGISTERED }] }, {
        fail: ({ table, kind }) => {
          if (table !== "background_jobs" || kind !== "read" || (reads += 1) > 1) return false;
          onRead();
          return true;
        },
      });
    }

    it.each([["the database runner", process], ["the Redis runner", processFromRedis]])("fails normally with %s", async (_name, run) => {
      unreadable();
      await expect(run("a")).rejects.toThrow("Could not read the update job.");
      expect(row("a")).toMatchObject({ status: "RETRYING", attempt_count: 2 });
      expect(syncLedger).not.toHaveBeenCalled();
    });

    it("changes nothing when the job has a new owner", async () => {
      const later = new Date(Date.now() + 60_000).toISOString();
      unreadable(() => (row("a").locked_at = later));
      await process("a");
      expect(row("a")).toMatchObject({ status: "RUNNING", attempt_count: 1, locked_at: later });
      expect(db.tables.shipment_job_attempts ?? []).toEqual([]);
    });
  });

  describe("a run that waited in the pool while the job was claimed again", () => {
    const claimedLongAgo = () => job("a", { locked_at: new Date(Date.now() - 16 * 60_000).toISOString(), started_at: "old" });

    it("posts and changes nothing beside the new owner, which finishes", async () => {
      db = fakeDb({ background_jobs: [claimedLongAgo()], accounting_settings: [{ ...NOT_REGISTERED }] });
      const late = claim("a");
      row("a").locked_at = new Date().toISOString();
      const owner = claim("a");
      let finishMonth = () => {};
      syncLedger.mockImplementationOnce(() => new Promise((resolve) => (finishMonth = () => resolve({ posted: 1, failed: 0 }))));
      const working = owner();
      await vi.waitFor(() => expect(syncLedger).toHaveBeenCalledTimes(1));
      const before = structuredClone(db.tables);
      await late();
      expect(db.tables).toEqual(before);
      finishMonth();
      await working;
      expect(syncLedger).toHaveBeenCalledTimes(1);
      expect(row("a")).toMatchObject({ status: "SUCCEEDED", attempt_count: 1 });
    });

    it("posts and changes nothing when it starts before the new owner does", async () => {
      db = fakeDb({ background_jobs: [claimedLongAgo()], accounting_settings: [{ ...NOT_REGISTERED }] });
      const late = claim("a");
      row("a").locked_at = new Date().toISOString();
      const before = structuredClone(db.tables);
      await late();
      expect(db.tables).toEqual(before);
      expect(syncLedger).not.toHaveBeenCalled();
    });

    it.each([
      ["finished", { status: "SUCCEEDED" }],
      ["stepped aside", { status: "RETRYING", locked_at: null, next_attempt_at: "2026-12-25T06:31:00Z" }],
    ])("leaves a job that has %s exactly as it was", async (_name, now) => {
      db = fakeDb({ background_jobs: [claimedLongAgo()], accounting_settings: [{ ...NOT_REGISTERED }] });
      const late = claim("a");
      Object.assign(row("a"), now);
      const before = structuredClone(db.tables);
      await late();
      expect(db.tables).toEqual(before);
      expect(syncLedger).not.toHaveBeenCalled();
    });
  });

  it("uses the claim exactly as the database returned it, microseconds included", async () => {
    const lockedAt = new Date().toISOString().replace("Z", "456+00:00");
    db = fakeDb({ background_jobs: [job("a", { locked_at: lockedAt })], accounting_settings: [{ ...NOT_REGISTERED }] });
    expect(jobPayloadFromClaimed(claimedJobFromRow(row("a") as Parameters<typeof claimedJobFromRow>[0])).lockedAt).toBe(lockedAt);
    await process("a");
    expect(row("a")).toMatchObject({ status: "SUCCEEDED" });
    expect(syncLedger).toHaveBeenCalledTimes(1);
  });
});

describe("other jobs", () => {
  it("are marked as running whatever the row says, and carry no claim", async () => {
    db = fakeDb({ background_jobs: [job("a", { job_type: "cleanup", status: "QUEUED", locked_at: null })] });
    const seen: unknown[] = [];
    const from = db.supabase.from.bind(db.supabase);
    vi.spyOn(db.supabase, "from").mockImplementation((table: string) => (seen.push(row("a").status), from(table)));
    await processJob("cleanup", { organizationId: ORG, jobId: "a" });
    expect(seen).toEqual(["QUEUED", "RUNNING"]);
    expect(row("a")).toMatchObject({ status: "SUCCEEDED", started_at: expect.any(String) });
    const claimed = claimedJobFromRow({ id: "a", organization_id: ORG, job_type: "cleanup", locked_at: "2026-12-25T06:30:00Z" });
    expect(jobPayloadFromClaimed(claimed)).not.toHaveProperty("lockedAt");
  });
});
