import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";

const createBackgroundJob = vi.hoisted(() => vi.fn(async () => ({ id: "job-new", status: "QUEUED" })));
const runQueuedJobsNow = vi.hoisted(() => vi.fn(async () => undefined));
const latestJob = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));

vi.mock("@/modules/jobs/service", () => ({ createBackgroundJob }));
vi.mock("@/lib/jobs/drain", () => ({ claimedJobFromRow: (job: unknown) => job, runQueuedJobsNow }));
vi.mock("@/modules/jobs/shipment-booking-job", () => ({ loadLatestShipmentBookingJob: async () => latestJob.value }));

import { scheduleForceRetryBooking } from "@/modules/india-post/booking-force-retry";

const ctx = { organizationId: "org-1", userId: "user-1", role: "OPERATOR" } as TenantContext;

function database(shipment: Record<string, unknown>) {
  const updates: Array<{ table: string; values: Record<string, unknown> }> = [];
  return {
    updates,
    client: {
      from(table: string) {
        let updated: Record<string, unknown> | null = null;
        const query: Record<string, unknown> = {};
        for (const name of ["select", "eq", "is", "in", "filter", "order", "limit"]) query[name] = () => query;
        query.insert = async () => ({ data: null, error: null });
        query.update = (values: Record<string, unknown>) => {
          updated = values;
          updates.push({ table, values });
          return query;
        };
        query.maybeSingle = async () => ({
          data: table === "background_jobs" ? { ...latestJob.value, ...updated } : shipment,
          error: null,
        });
        return query;
      },
    },
  };
}

const failed = { id: "ship-1", status: "QUEUED", last_error_code: "PRE_POST_TRANSIENT", metadata: {} };
const waiting = () => ({
  id: "job-1",
  status: "RETRYING",
  attempt_count: 2,
  max_attempts: 5,
  next_attempt_at: new Date(Date.now() + 30 * 60_000).toISOString(),
});

describe("Force retry", () => {
  beforeEach(() => {
    process.env.BOOKING_FORCE_RETRY_ENABLED = "true";
    createBackgroundJob.mockClear();
    runQueuedJobsNow.mockClear();
  });

  it("runs a waiting retry now instead of leaving it on its timer", async () => {
    latestJob.value = waiting();
    const { client, updates } = database(failed);
    const plain = await scheduleForceRetryBooking(client as never, ctx, "ship-1");
    expect(plain.scheduled).toBe(false);
    expect(runQueuedJobsNow).not.toHaveBeenCalled();

    const forced = await scheduleForceRetryBooking(client as never, ctx, "ship-1", { force: true });
    expect(forced).toMatchObject({ scheduled: true, jobId: "job-1" });
    expect(updates.find((row) => row.table === "background_jobs")?.values).toMatchObject({
      status: "QUEUED",
      next_attempt_at: null,
    });
    expect(createBackgroundJob).not.toHaveBeenCalled();
    expect(runQueuedJobsNow).toHaveBeenCalledTimes(1);
  });

  it("starts a new job once the automatic attempts are used up", async () => {
    latestJob.value = { id: "job-1", status: "FAILED", attempt_count: 5, max_attempts: 5 };
    const { client } = database({ ...failed, status: "FAILED" });
    await expect(scheduleForceRetryBooking(client as never, ctx, "ship-1")).rejects.toThrow(/maximum number/);
    await expect(scheduleForceRetryBooking(client as never, ctx, "ship-1", { force: true })).resolves.toMatchObject({
      scheduled: true,
      jobId: "job-new",
    });
  });

  it("never sends again when India Post may already have the parcel or a booking is running", async () => {
    latestJob.value = waiting();
    const unknown = database({
      ...failed,
      status: "RECOVERY_REQUIRED",
      barcode: "ET214330016IN",
      last_error_code: "CEPT_UNKNOWN",
      metadata: { ceptSubmitIntentAt: new Date().toISOString() },
    });
    await expect(
      scheduleForceRetryBooking(unknown.client as never, ctx, "ship-1", { force: true })
    ).rejects.toMatchObject({ details: { action: "BOOKING_OUTCOME_UNKNOWN" } });

    latestJob.value = { id: "job-1", status: "RUNNING", locked_at: new Date().toISOString() };
    const running = database(failed);
    await expect(
      scheduleForceRetryBooking(running.client as never, ctx, "ship-1", { force: true })
    ).rejects.toMatchObject({ details: { action: "BOOKING_IN_PROGRESS" } });
    expect(runQueuedJobsNow).not.toHaveBeenCalled();
  });
});
