import { beforeEach, describe, expect, it, vi } from "vitest";

const enqueueShipmentBookingJob = vi.fn(async () => ({ id: "job-1" }));

vi.mock("@/modules/jobs/shipment-booking-job", () => ({
  enqueueShipmentBookingJob: (...args: unknown[]) => enqueueShipmentBookingJob(...args),
}));

import {
  enqueueSameBarcodeRecovery,
  FIRST_BARCODE_NO_RETRY_CODES,
  firstBarcodeRetryIsPointless,
} from "@/modules/india-post/booking-recovery";

const orFilters: string[] = [];

function thenable(result: unknown) {
  const query: Record<string, unknown> = {};
  const self = () => query;
  query.select = self;
  query.update = self;
  query.eq = self;
  query.is = self;
  query.in = self;
  query.gte = self;
  query.or = (filter: string) => {
    orFilters.push(filter);
    return query;
  };
  query.order = self;
  query.limit = self;
  query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return query;
}

describe("enqueueSameBarcodeRecovery", () => {
  beforeEach(() => {
    enqueueShipmentBookingJob.mockClear();
    orFilters.length = 0;
  });

  it("queues a first barcode for every workspace Recovery Required row with no article", async () => {
    const rows = [
      {
        id: "ship-a",
        organization_id: "org-a",
        status: "RECOVERY_REQUIRED",
        barcode: null,
        tracking_number: null,
        provider_ref: null,
        booked_at: null,
        last_error_code: "BOOKING_REVIEW_REQUIRED",
        metadata: {},
        created_by: "user-a",
      },
      {
        id: "ship-b",
        organization_id: "org-b",
        status: "FAILED",
        barcode: null,
        tracking_number: null,
        provider_ref: null,
        booked_at: null,
        last_error_code: "PRE_POST_TRANSIENT",
        metadata: {},
        created_by: "user-b",
      },
    ];
    let selectCalls = 0;
    const supabase = {
      from(table: string) {
        return {
          select() {
            if (table === "background_jobs") return thenable({ data: [], error: null });
            selectCalls += 1;
            return thenable({ data: selectCalls === 1 ? rows : [], error: null });
          },
          update: () => thenable({ data: { id: "ok" }, error: null }),
        };
      },
    };

    await expect(enqueueSameBarcodeRecovery(supabase as never)).resolves.toEqual({ queued: 2 });
    expect(enqueueShipmentBookingJob).toHaveBeenCalledTimes(2);
    expect(enqueueShipmentBookingJob).toHaveBeenCalledWith(
      supabase,
      expect.objectContaining({ organizationId: "org-a", entityId: "ship-a" })
    );
    expect(enqueueShipmentBookingJob).toHaveBeenCalledWith(
      supabase,
      expect.objectContaining({ organizationId: "org-b", entityId: "ship-b" })
    );
  });

  it("does not allocate a first barcode when submit intent is already stored", async () => {
    const supabase = {
      from(table: string) {
        return {
          select: () =>
            thenable({
              data: [
                {
                  id: "ship-intent",
                  organization_id: "org-1",
                  status: "RECOVERY_REQUIRED",
                  barcode: null,
                  tracking_number: null,
                  provider_ref: null,
                  booked_at: null,
                  metadata: { ceptSubmitIntentAt: "2026-11-01T00:00:00.000Z" },
                },
              ],
              error: null,
            }),
          update: () => thenable({ data: { id: "ok" }, error: null }),
        };
      },
    };

    await expect(enqueueSameBarcodeRecovery(supabase as never)).resolves.toEqual({ queued: 0 });
    expect(enqueueShipmentBookingJob).not.toHaveBeenCalled();
  });

  it("leaves validation, billing and contract failures Failed instead of retrying them every minute", async () => {
    const base = { barcode: null, tracking_number: null, provider_ref: null, booked_at: null, metadata: {}, created_by: null };
    const rows = [
      { ...base, id: "ship-billing", organization_id: "org-x", status: "FAILED", last_error_code: "VALIDATION_ERROR", last_error: "Your subscription is not active. Please choose a plan to continue processing orders." },
      { ...base, id: "ship-contract", organization_id: "org-y", status: "FAILED", last_error_code: "INVALID_CONTRACT" },
      { ...base, id: "ship-fulfilled", organization_id: "org-s", status: "FAILED", last_error_code: "SHOPIFY_FULFILLMENT_BLOCKED", last_error: "Shopify order is already fulfilled." },
      { ...base, id: "ship-range", organization_id: "org-b", status: "FAILED", last_error_code: "INVALID_BARCODE", last_error: "The barcode range for Speed Post Parcel Domestic is used up." },
      { ...base, id: "ship-transient", organization_id: "org-z", status: "FAILED", last_error_code: "PRE_POST_TRANSIENT" },
    ];
    let selectCalls = 0;
    const supabase = {
      from(table: string) {
        return {
          select() {
            if (table === "background_jobs") return thenable({ data: [], error: null });
            selectCalls += 1;
            return thenable({ data: selectCalls === 1 ? rows : [], error: null });
          },
          update: () => thenable({ data: { id: "ok" }, error: null }),
        };
      },
    };

    await expect(enqueueSameBarcodeRecovery(supabase as never)).resolves.toEqual({ queued: 1 });
    expect(enqueueShipmentBookingJob).toHaveBeenCalledTimes(1);
    expect(enqueueShipmentBookingJob).toHaveBeenCalledWith(
      supabase,
      expect.objectContaining({ entityId: "ship-transient" })
    );
    expect(orFilters).toContain(
      `last_error_code.is.null,last_error_code.not.in.(${FIRST_BARCODE_NO_RETRY_CODES.join(",")})`
    );
  });

  it("treats a blocked Shopify order and an unusable barcode series as pointless to retry", () => {
    expect(firstBarcodeRetryIsPointless({ last_error_code: "SHOPIFY_FULFILLMENT_BLOCKED" })).toBe(true);
    expect(firstBarcodeRetryIsPointless({ last_error_code: "INVALID_BARCODE" })).toBe(true);
  });

  it("keeps retrying transient and unknown codes", () => {
    expect(firstBarcodeRetryIsPointless({ last_error_code: "VALIDATION_ERROR" })).toBe(true);
    expect(firstBarcodeRetryIsPointless({ last_error_code: "invalid_contract" })).toBe(true);
    expect(firstBarcodeRetryIsPointless({ last_error_code: "PRE_POST_TRANSIENT" })).toBe(false);
    expect(firstBarcodeRetryIsPointless({ last_error_code: null })).toBe(false);
  });
});
