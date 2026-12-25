import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const enqueueShipmentBookingJob = vi.fn();
vi.mock("@/modules/jobs/shipment-booking-job", async (original) => ({
  ...(await original<typeof import("@/modules/jobs/shipment-booking-job")>()),
  enqueueShipmentBookingJob: (...args: unknown[]) => enqueueShipmentBookingJob(...args),
}));

import { enqueueSameBarcodeRecovery } from "@/modules/india-post/booking-recovery";

type Row = Record<string, unknown>;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-24T09:08:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

let tables: Record<string, Row[]>;
let jobLookupError: { message: string } | null;

function db() {
  return {
    from(table: string) {
      let patch: Row | null = null;
      let max = Infinity;
      let sort: { column: string; ascending: boolean } | null = null;
      const filters: Array<(row: Row) => boolean> = [];
      const run = () => {
        if (table === "background_jobs" && jobLookupError) return { data: null, error: jobLookupError };
        let rows = (tables[table] ?? []).filter((row) => filters.every((match) => match(row)));
        const by = sort;
        if (by) {
          rows = [...rows].sort((a, b) => String(a[by.column]).localeCompare(String(b[by.column])) * (by.ascending ? 1 : -1));
        }
        rows = rows.slice(0, max);
        if (patch) rows.forEach((row) => Object.assign(row, patch, { updated_at: iso(Date.now()) }));
        return { data: rows.map((row) => ({ ...row })), error: null };
      };
      const query: Record<string, unknown> = {
        select: () => query,
        update: (value: Row) => ((patch = value), query),
        eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), query),
        is: (column: string, value: unknown) => (filters.push((row) => (row[column] ?? null) === value), query),
        in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), query),
        gte: (column: string, value: string) => (filters.push((row) => String(row[column]) >= value), query),
        or: () => query,
        order: (column: string, options?: { ascending?: boolean }) => (
          (sort = { column, ascending: options?.ascending !== false }), query
        ),
        limit: (count: number) => ((max = count), query),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
      };
      return query;
    },
  } as never;
}

const shipment = (patch: Row = {}): Row => ({
  id: "ship-1",
  organization_id: "org-1",
  status: "FAILED",
  barcode: null,
  tracking_number: null,
  provider_ref: null,
  booked_at: null,
  last_error: "India Post authentication failed.",
  last_error_code: "HTTP_400",
  metadata: {},
  created_by: null,
  updated_at: iso(START),
  ...patch,
});
const finishedJob = (at: number, patch: Row = {}): Row => ({
  id: `job-${at}`,
  organization_id: "org-1",
  job_type: "shipment-booking",
  entity_type: "shipment",
  entity_id: "ship-1",
  status: "FAILED",
  created_at: iso(at),
  updated_at: iso(at),
  ...patch,
});

/** The cron runs every minute; each new job fails at once, as a refused login does. */
async function runCronFor(ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await enqueueSameBarcodeRecovery(db());
    vi.setSystemTime(Date.now() + MINUTE);
  }
}

describe("re-queueing a failed booking that never got a barcode", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START);
    jobLookupError = null;
    tables = { shipments: [shipment()], background_jobs: [] };
    enqueueShipmentBookingJob.mockReset();
    enqueueShipmentBookingJob.mockImplementation(async (_db: unknown, input: { organizationId: string; entityId: string }) => {
      tables.background_jobs.push(
        finishedJob(Date.now(), { organization_id: input.organizationId, entity_id: input.entityId })
      );
      const row = tables.shipments.find((item) => item.id === input.entityId);
      Object.assign(row!, { status: "FAILED", last_error_code: "HTTP_400" });
      return { id: "job" };
    });
  });
  afterEach(() => vi.useRealTimers());

  it("does not start a new job every minute while India Post keeps refusing the login", async () => {
    await runCronFor(24 * HOUR);
    // It was 1,440 before: one per minute.
    expect(enqueueShipmentBookingJob.mock.calls.length).toBeLessThanOrEqual(16);
    expect(enqueueShipmentBookingJob.mock.calls.length).toBeGreaterThan(8);
  });

  it("keeps the slow pace on the second day", async () => {
    await runCronFor(24 * HOUR);
    enqueueShipmentBookingJob.mockClear();
    await runCronFor(24 * HOUR);
    expect(enqueueShipmentBookingJob.mock.calls.length).toBeLessThanOrEqual(12);
    expect(enqueueShipmentBookingJob.mock.calls.length).toBeGreaterThan(8);
  });

  it("keeps the shipment Failed with its reason while it waits", async () => {
    tables.background_jobs = [finishedJob(START - MINUTE)];
    await expect(enqueueSameBarcodeRecovery(db())).resolves.toEqual({ queued: 0 });
    expect(tables.shipments[0]).toMatchObject({
      status: "FAILED",
      last_error: "India Post authentication failed.",
      last_error_code: "HTTP_400",
    });
  });

  it("tries again by itself once the wait is over", async () => {
    tables.background_jobs = [finishedJob(START - 5 * MINUTE)];
    await expect(enqueueSameBarcodeRecovery(db())).resolves.toEqual({ queued: 1 });
  });

  it("counts a job that ended without an error but left the shipment unbooked", async () => {
    tables.background_jobs = [finishedJob(START - MINUTE, { status: "SUCCEEDED" })];
    await expect(enqueueSameBarcodeRecovery(db())).resolves.toEqual({ queued: 0 });
  });

  it("waits from the end of a job that spent an hour on its own retries", async () => {
    tables.background_jobs = [finishedJob(START - HOUR, { updated_at: iso(START - MINUTE) })];
    await expect(enqueueSameBarcodeRecovery(db())).resolves.toEqual({ queued: 0 });
  });

  it("ignores another workspace's or shipment's jobs", async () => {
    tables.background_jobs = [
      finishedJob(START - MINUTE, { entity_id: "ship-2" }),
      finishedJob(START - MINUTE, { organization_id: "org-2" }),
    ];
    await expect(enqueueSameBarcodeRecovery(db())).resolves.toEqual({ queued: 1 });
  });

  it("does not let many waiting shipments hold back one that is due", async () => {
    tables.shipments = [
      ...Array.from({ length: 150 }, (_, i) => shipment({ id: `wait-${i}`, updated_at: iso(START - HOUR) })),
      shipment({ id: "due" }),
    ];
    tables.background_jobs = tables.shipments
      .filter((row) => row.id !== "due")
      .map((row) => finishedJob(START - MINUTE, { entity_id: row.id }));
    await expect(enqueueSameBarcodeRecovery(db())).resolves.toEqual({ queued: 1 });
    expect(enqueueShipmentBookingJob).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ entityId: "due" }));
  });

  it("does not re-queue when the past jobs cannot be read", async () => {
    jobLookupError = { message: "canceling statement due to statement timeout" };
    await expect(enqueueSameBarcodeRecovery(db())).resolves.toEqual({ queued: 0 });
    expect(tables.shipments[0].status).toBe("FAILED");
  });
});
