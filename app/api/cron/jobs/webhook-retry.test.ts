import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const steps: string[] = [];
const sweep = vi.fn(async () => {
  steps.push("sweep");
  return { due: 0, enqueued: 0 };
});

vi.mock("@/lib/jobs/drain", () => ({
  DEFAULT_DRAIN_LIMIT: 20,
  runQueuedJobsNow: async () => ({ claimed: 0, succeeded: 0, failed: 0 }),
  drainDueJobs: async () => {
    steps.push("drain");
    return { claimed: 0, succeeded: 0, failed: 0 };
  },
}));
vi.mock("@/lib/jobs/cron-auth", () => ({ authorizeCron: () => ({ authorized: true }) }));
vi.mock("@/lib/env", () => ({ env: { jobRunner: "database", cronSecret: "secret" } }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logInfo: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ hasAdminClient: () => true, createAdminClient: () => ({}) }));
vi.mock("@/modules/india-post/tracking-sync", () => ({ enqueueDueTrackingSyncJobs: vi.fn() }));
vi.mock("@/modules/india-post/booking-recovery", () => ({}));
vi.mock("@/modules/vachat/abandoned-signup", () => ({ sweepAbandonedSignups: vi.fn() }));
vi.mock("@/modules/sheets-crm/deliver", () => ({ drainSheetsCrmOutbox: async () => ({ processed: 0 }) }));
vi.mock("@/modules/woocommerce/sync-job", () => ({
  enqueueDueWooCommerceSyncJobs: vi.fn(),
  listWooCommerceJobsToDrain: async () => [],
}));
vi.mock("@/modules/webhooks/retry-sweep", () => ({ enqueueDueWebhookRetries: sweep }));

import { POST } from "@/app/api/cron/jobs/route";

const run = (types: string) => POST(new NextRequest(`http://localhost/api/cron/jobs?types=${types}`));

describe("webhook retry sweep on the job drain", () => {
  beforeEach(() => {
    steps.length = 0;
    sweep.mockClear();
  });

  it("sweeps before draining in the lane that runs webhook-processing", async () => {
    expect((await run("webhook-processing")).status).toBe(200);
    expect(steps).toEqual(["sweep", "drain"]);
  });

  it("does not sweep in other lanes", async () => {
    await run("label-generation");
    expect(steps).toEqual(["drain"]);
  });

  it("still drains jobs when the sweep fails", async () => {
    sweep.mockRejectedValueOnce(new Error("db down"));
    expect((await run("webhook-processing")).status).toBe(200);
    expect(steps).toEqual(["drain"]);
  });
});
