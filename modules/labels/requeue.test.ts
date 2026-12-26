import { describe, expect, it, vi } from "vitest";

vi.mock("@/modules/jobs/service", () => ({
  createBackgroundJob: vi.fn(async () => ({ id: "new-job" })),
}));

import { createBackgroundJob } from "@/modules/jobs/service";
import { requeueStuckLabelJobs } from "@/modules/labels/requeue";

function client(input: { job?: { id: string; status: string } | null }) {
  const updates: unknown[] = [];
  const statusFilters: string[][] = [];
  return {
    updates,
    statusFilters,
    from(table: string) {
      const self = {
        select() {
          return self;
        },
        eq(column: string, value: string) {
          if (table === "shipments" && column === "status") statusFilters.push([value]);
          return self;
        },
        in(column: string, values: string[]) {
          if (table === "shipments" && column === "status") statusFilters.push(values);
          return self;
        },
        not() {
          return self;
        },
        order() {
          return self;
        },
        limit() {
          if (table === "shipments") {
            return Promise.resolve({
              data: [{ id: "ship-1", organization_id: "org-1" }],
              error: null,
            });
          }
          return Promise.resolve({ data: input.job ? [input.job] : [], error: null });
        },
        update(values: unknown) {
          updates.push(values);
          return self;
        },
        then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
          return Promise.resolve({ error: null }).then(resolve, reject);
        },
      };
      return self;
    },
  };
}

describe("requeueStuckLabelJobs", () => {
  it("resets a failed label job for a booked shipment", async () => {
    const supabase = client({ job: { id: "job-1", status: "FAILED" } });
    const result = await requeueStuckLabelJobs(supabase as never);
    expect(result.requeued).toBe(1);
    expect(supabase.updates[0]).toMatchObject({ status: "QUEUED", attempt_count: 0, last_error: null });
    expect(createBackgroundJob).not.toHaveBeenCalled();
  });

  it("leaves a queued label job alone", async () => {
    const supabase = client({ job: { id: "job-1", status: "QUEUED" } });
    const result = await requeueStuckLabelJobs(supabase as never);
    expect(result.requeued).toBe(0);
    expect(supabase.updates).toEqual([]);
  });

  it("queues a label job for a booked shipment that never entered label pending", async () => {
    const supabase = client({ job: null });
    const result = await requeueStuckLabelJobs(supabase as never);
    expect(supabase.statusFilters.some((values) => values.includes("BOOKED"))).toBe(true);
    expect(result.requeued).toBe(1);
    expect(createBackgroundJob).toHaveBeenCalledWith(
      supabase,
      expect.objectContaining({
        organizationId: "org-1",
        jobType: "label-generation",
        entityType: "shipment",
        entityId: "ship-1",
      })
    );
  });
});
