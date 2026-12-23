import { beforeEach, describe, expect, it, vi } from "vitest";

const createBackgroundJob = vi.fn();
vi.mock("@/modules/jobs/service", () => ({
  createBackgroundJob: (...args: unknown[]) => createBackgroundJob(...args),
}));

import { enqueueShipmentFulfillment } from "@/modules/shopify/fulfillment-jobs";

const BOOKED_AT = "2026-12-23T03:00:00.000Z";
const AFTER = "2026-12-23T03:00:05.000Z";
const BEFORE = "2026-12-23T02:00:00.000Z";

type Job = { id: string; status: string; created_at: string; progress?: unknown };

function client(input: { jobs?: Job[]; bookedAt?: string | null; jobsError?: string }) {
  const filters: Record<string, unknown> = {};
  return {
    filters,
    from(table: string) {
      const result =
        table === "background_jobs"
          ? { data: input.jobsError ? null : (input.jobs ?? []), error: input.jobsError ? { message: input.jobsError } : null }
          : { data: { booked_at: input.bookedAt === undefined ? BOOKED_AT : input.bookedAt }, error: null };
      const self: Record<string, unknown> = {};
      for (const method of ["select", "order", "limit", "in"]) self[method] = () => self;
      self.eq = (column: string, value: unknown) => {
        filters[`${table}.${column}`] = value;
        return self;
      };
      self.maybeSingle = async () => result;
      self.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
      return self;
    },
  };
}

const input = { organizationId: "org-1", shipmentId: "shp-1" };

describe("enqueueShipmentFulfillment", () => {
  beforeEach(() => {
    createBackgroundJob.mockReset();
    createBackgroundJob.mockResolvedValue({ id: "job-new" });
  });

  it("queues the first Shopify update for a shipment", async () => {
    const db = client({ jobs: [] });
    expect(await enqueueShipmentFulfillment(db as never, input)).toEqual({ queued: true });
    expect(createBackgroundJob).toHaveBeenCalledWith(db, {
      organizationId: "org-1",
      jobType: "shopify-fulfillment",
      entityType: "shipment",
      entityId: "shp-1",
    });
    expect(db.filters["background_jobs.organization_id"]).toBe("org-1");
  });

  it.each(["QUEUED", "RETRYING"])("does not queue a second update while one is %s", async (status) => {
    const db = client({ jobs: [{ id: "j1", status, created_at: AFTER, progress: {} }] });
    expect(await enqueueShipmentFulfillment(db as never, input)).toEqual({ queued: false });
    expect(createBackgroundJob).not.toHaveBeenCalled();
  });

  it("does not queue again once this booking reached Shopify", async () => {
    const db = client({
      jobs: [{ id: "j1", status: "SUCCEEDED", created_at: AFTER, progress: { skipped: false, fulfilled: true } }],
    });
    expect(await enqueueShipmentFulfillment(db as never, input)).toEqual({ queued: false });
    expect(db.filters["shipments.organization_id"]).toBe("org-1");
  });

  it("does not queue again for an order that is not from Shopify", async () => {
    const db = client({
      jobs: [{ id: "j1", status: "SUCCEEDED", created_at: AFTER, progress: { skipped: true, reason: "not_shopify" } }],
    });
    expect(await enqueueShipmentFulfillment(db as never, input)).toEqual({ queued: false });
  });

  it("queues again after a rebooking, which can change the barcode", async () => {
    const db = client({
      jobs: [{ id: "j1", status: "SUCCEEDED", created_at: BEFORE, progress: { fulfilled: true } }],
    });
    expect(await enqueueShipmentFulfillment(db as never, input)).toEqual({ queued: true });
  });

  it.each([
    ["a failed update", { status: "FAILED", progress: {} }],
    ["a running update, which may have read the old barcode", { status: "RUNNING", progress: {} }],
    ["an update skipped because Shopify was not connected", { status: "SUCCEEDED", progress: { skipped: true, reason: "shopify_not_connected" } }],
    ["a queued in-transit stage job", { status: "QUEUED", progress: { event: "in_transit" } }],
  ])("still queues after %s", async (_name, job) => {
    const db = client({ jobs: [{ id: "j1", created_at: AFTER, ...job }] });
    expect(await enqueueShipmentFulfillment(db as never, input)).toEqual({ queued: true });
  });

  it("queues when the earlier jobs cannot be read, so an update is never lost", async () => {
    const db = client({ jobsError: "timeout" });
    expect(await enqueueShipmentFulfillment(db as never, input)).toEqual({ queued: true });
  });
});
