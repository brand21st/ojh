import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const enqueueShipmentBookingJob = vi.fn();
vi.mock("@/modules/jobs/shipment-booking-job", async (original) => ({
  ...(await original<typeof import("@/modules/jobs/shipment-booking-job")>()),
  enqueueShipmentBookingJob: (...args: unknown[]) => enqueueShipmentBookingJob(...args),
}));

import { enqueueSameBarcodeRecovery, runBookingAutoRecovery } from "@/modules/india-post/booking-recovery";

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let tableErrors: Record<string, { code: string; message: string }>;

function db() {
  return {
    from(table: string) {
      let patch: Row | null = null;
      const filters: Array<(row: Row) => boolean> = [];
      const run = () => {
        if (tableErrors[table]) return { data: null, error: tableErrors[table] };
        const rows = (tables[table] ?? []).filter((row) => filters.every((match) => match(row)));
        if (patch) rows.forEach((row) => Object.assign(row, patch));
        return { data: rows.map((row) => ({ ...row })), error: null };
      };
      const query: Record<string, unknown> = {
        select: () => query,
        update: (value: Row) => ((patch = value), query),
        eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), query),
        is: (column: string, value: unknown) => (filters.push((row) => (row[column] ?? null) === value), query),
        in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), query),
        lt: (column: string, value: string) => (filters.push((row) => String(row[column]) < value), query),
        gte: (column: string, value: string) => (filters.push((row) => String(row[column]) >= value), query),
        or: () => query,
        order: () => query,
        limit: () => query,
        maybeSingle: async () => {
          const result = run();
          return { data: result.data?.[0] ?? null, error: result.error };
        },
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
      };
      return query;
    },
  } as never;
}

const shipment = (patch: Row = {}): Row => ({
  id: "ship-1",
  organization_id: "org-1",
  status: "QUEUED",
  barcode: null,
  tracking_number: null,
  provider_ref: null,
  booked_at: null,
  last_error: null,
  last_error_code: null,
  metadata: {},
  created_by: null,
  updated_at: "2026-12-07T10:58:54.000Z",
  ...patch,
});
const job = (status: string): Row => ({
  id: "job-old",
  organization_id: "org-1",
  job_type: "shipment-booking",
  entity_type: "shipment",
  entity_id: "ship-1",
  status,
});

describe("shipments left Queued without a booking job", () => {
  beforeEach(() => {
    vi.stubEnv("BOOKING_AUTO_RECOVERY", "true");
    enqueueShipmentBookingJob.mockReset();
    enqueueShipmentBookingJob.mockResolvedValue({ id: "job-new" });
    tables = { shipments: [], background_jobs: [], india_post_bulk_batch_articles: [] };
    tableErrors = {};
  });
  afterEach(() => vi.unstubAllEnvs());

  it("puts the shipment back to Failed when its booking job cannot be created", async () => {
    tables.shipments = [
      shipment({ status: "FAILED", last_error: "Database was busy.", last_error_code: "PRE_POST_TRANSIENT" }),
    ];
    enqueueShipmentBookingJob.mockRejectedValue(new Error("canceling statement due to statement timeout"));
    await expect(enqueueSameBarcodeRecovery(db())).resolves.toEqual({ queued: 0 });
    expect(tables.shipments[0]).toMatchObject({
      status: "FAILED",
      last_error: "Database was busy.",
      last_error_code: "PRE_POST_TRANSIENT",
    });
  });

  it("does not undo a shipment that got a barcode meanwhile", async () => {
    tables.shipments = [shipment({ status: "FAILED", last_error_code: "PRE_POST_TRANSIENT" })];
    enqueueShipmentBookingJob.mockImplementation(async () => {
      Object.assign(tables.shipments[0], { barcode: "EL123456789IN" });
      throw new Error("timeout");
    });
    await enqueueSameBarcodeRecovery(db());
    expect(tables.shipments[0].status).toBe("QUEUED");
  });

  it("rescues a stranded shipment even if it had booking jobs before", async () => {
    tables.shipments = [shipment()];
    tables.background_jobs = [job("FAILED")];
    await expect(runBookingAutoRecovery(db())).resolves.toMatchObject({ recovered: 1 });
  });

  it.each(["PENDING", "QUEUED", "RUNNING", "RETRYING"])("leaves a shipment with a %s job alone", async (status) => {
    tables.shipments = [shipment()];
    tables.background_jobs = [job(status)];
    await expect(runBookingAutoRecovery(db())).resolves.toMatchObject({ recovered: 0 });
    expect(enqueueShipmentBookingJob).not.toHaveBeenCalled();
  });

  it("leaves a shipment owned by a bulk batch alone", async () => {
    tables.shipments = [shipment()];
    tables.india_post_bulk_batch_articles = [
      { organization_id: "org-1", shipment_id: "ship-1", article_result: "PENDING" },
    ];
    await expect(runBookingAutoRecovery(db())).resolves.toMatchObject({ recovered: 0 });
  });

  it("works where the bulk tables do not exist, and holds back when they cannot be read", async () => {
    tables.shipments = [shipment()];
    tableErrors.india_post_bulk_batch_articles = { code: "57014", message: "statement timeout" };
    await expect(runBookingAutoRecovery(db())).resolves.toMatchObject({ recovered: 0 });
    tableErrors.india_post_bulk_batch_articles = { code: "PGRST205", message: "Could not find the table" };
    await expect(runBookingAutoRecovery(db())).resolves.toMatchObject({ recovered: 1 });
  });
});
