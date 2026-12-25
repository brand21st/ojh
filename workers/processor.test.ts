import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type Row } from "@/modules/ai-accountant/fake-db.testkit";

const syncLedger = vi.hoisted(() => vi.fn());
let db: ReturnType<typeof fakeDb>;
vi.mock("@/lib/supabase/admin", () => ({ hasAdminClient: () => true, createAdminClient: () => db.supabase }));
vi.mock("@/modules/ai-accountant/ledger/post", () => ({ syncLedger }));

import { processJob } from "@/workers/processor";

const ORG = "org-1";
const job = (id: string, extra: Row = {}): Row => ({
  id, organization_id: ORG, job_type: "accounting-rebuild", status: "RUNNING", attempt_count: 1, max_attempts: 5, locked_at: new Date(Date.now()).toISOString(),
  progress: { from: "2026-12-01", to: "2026-12-25" }, ...extra,
});
const row = (id: string) => db.tables.background_jobs!.find((have) => have.id === id)!;
const process = (id: string) => processJob("accounting-rebuild", { organizationId: ORG, jobId: id });

beforeEach(() => {
  syncLedger.mockReset().mockResolvedValue({ posted: 1, failed: 0 });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("accounting-rebuild jobs", () => {
  it("marks a finished update as succeeded", async () => {
    db = fakeDb({ background_jobs: [job("a")] });
    await process("a");
    expect(row("a")).toMatchObject({ status: "SUCCEEDED", attempt_count: 1 });
    expect(db.tables.accounting_settings).toMatchObject([{ organization_id: ORG, update_state: { state: "idle", posted: 1 } }]);
  });

  it("puts a job back without using an attempt when another update is running", async () => {
    db = fakeDb({ background_jobs: [job("a", { locked_at: new Date(Date.now() - 5000).toISOString() }), job("b")] });
    await process("b");
    expect(row("b")).toMatchObject({ status: "RETRYING", attempt_count: 1 });
    expect(Date.parse(row("b").next_attempt_at as string)).toBeGreaterThan(Date.now() + 50_000);
    expect(row("b")).not.toHaveProperty("completed_at");
    expect(db.tables.shipment_job_attempts ?? []).toEqual([]);
    expect(syncLedger).not.toHaveBeenCalled();
  });

  it("retries a failed update from the month that failed", async () => {
    db = fakeDb({ background_jobs: [job("a", { progress: { from: "2026-11-01", to: "2026-12-25" } })] });
    syncLedger.mockResolvedValueOnce({ posted: 1, failed: 0 }).mockRejectedValueOnce(new Error("column x is broken"));
    await expect(process("a")).rejects.toThrow("column x is broken");
    expect(row("a")).toMatchObject({ status: "RETRYING", attempt_count: 2, progress: { from: "2026-12-01", posted: 1 } });
  });

  it("does not run a job whose dates cannot be read", async () => {
    db = fakeDb({ background_jobs: [job("a")] }, { fail: ({ table, kind }) => table === "background_jobs" && kind === "read" });
    await expect(process("a")).rejects.toThrow();
    expect(syncLedger).not.toHaveBeenCalled();
  });
});
