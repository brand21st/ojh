import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/modules/india-post/booking-force-retry", () => ({
  evaluateOwnedBookingRetry: vi.fn(async () => ({ action: "BOOKING_OUTCOME_UNKNOWN", reason: "unknown" })),
}));

vi.mock("@/modules/india-post/booking-run", () => ({
  persistBookedShipment: vi.fn(async () => true),
}));

vi.mock("@/modules/india-post/provider", () => ({
  indiaPostFromRow: vi.fn(() => ({
    trackShipment: vi.fn(async () => [{ article_number: "CX923823486IN" }]),
  })),
}));

vi.mock("@/modules/jobs/service", () => ({
  createBackgroundJob: vi.fn(async () => ({ id: "job-1" })),
}));

vi.mock("@/modules/automation/service", () => ({
  getAutomationSettings: vi.fn(async () => ({ autoShopifyFulfillment: true })),
}));

vi.mock("@/modules/shopify/fulfillment-jobs", () => ({
  enqueueShipmentFulfillment: vi.fn(async () => ({ queued: true })),
}));

import { persistBookedShipment } from "@/modules/india-post/booking-run";
import { createBackgroundJob } from "@/modules/jobs/service";
import { enqueueShipmentFulfillment } from "@/modules/shopify/fulfillment-jobs";
import { reconcileUncertainBooking } from "@/modules/india-post/booking-reconcile";

function client() {
  const updates: Array<{ table: string; values: unknown }> = [];
  return {
    updates,
    from(table: string) {
      const self = {
        select() {
          return self;
        },
        eq() {
          return self;
        },
        insert() {
          return Promise.resolve({ error: null });
        },
        update(values: unknown) {
          updates.push({ table, values });
          return self;
        },
        maybeSingle() {
          if (table === "shipments") {
            return Promise.resolve({
              data: {
                id: "ship-1",
                barcode: "CX923823486IN",
                tracking_number: "CX923823486IN",
                booked_at: null,
                order_id: "order-1",
              },
              error: null,
            });
          }
          if (table === "india_post_connections") {
            return Promise.resolve({
              data: { status: "CONNECTED" },
              error: null,
            });
          }
          return Promise.resolve({ data: null, error: null });
        },
        then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
          return Promise.resolve({ error: null }).then(resolve, reject);
        },
      };
      return self;
    },
  };
}

describe("reconcileUncertainBooking", () => {
  beforeEach(() => {
    vi.mocked(createBackgroundJob).mockClear();
    vi.mocked(persistBookedShipment).mockClear();
    vi.mocked(enqueueShipmentFulfillment).mockClear();
  });

  it("queues label generation and Shopify fulfillment after tracking confirms the booking", async () => {
    const supabase = client();
    const result = await reconcileUncertainBooking(
      supabase as never,
      { organizationId: "org-1", userId: "user-1" } as never,
      "ship-1"
    );

    expect(result.reconciled).toBe(true);
    expect(persistBookedShipment).toHaveBeenCalled();
    expect(supabase.updates).toEqual(
      expect.arrayContaining([{ table: "shipments", values: { status: "LABEL_PENDING" } }])
    );
    expect(createBackgroundJob).toHaveBeenCalledWith(
      supabase,
      expect.objectContaining({
        organizationId: "org-1",
        jobType: "label-generation",
        entityType: "shipment",
        entityId: "ship-1",
      })
    );
    expect(createBackgroundJob).toHaveBeenCalledWith(
      supabase,
      expect.objectContaining({
        organizationId: "org-1",
        jobType: "invoice-generation",
        entityType: "shipment",
        entityId: "ship-1",
      })
    );
    expect(enqueueShipmentFulfillment).toHaveBeenCalledWith(supabase, {
      organizationId: "org-1",
      shipmentId: "ship-1",
    });
  });
});
