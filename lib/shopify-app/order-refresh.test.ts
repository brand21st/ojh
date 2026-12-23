import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";

const latestShopifySyncJob = vi.fn();
const enqueueShopifyOrderSync = vi.fn();
vi.mock("@/modules/shopify/sync-job", () => ({
  latestShopifySyncJob: (...args: unknown[]) => latestShopifySyncJob(...args),
  enqueueShopifyOrderSync: (...args: unknown[]) => enqueueShopifyOrderSync(...args),
}));

const { ORDER_REFRESH_INTERVAL_MS, orderRefreshIsRecent, refreshShopifyOrders } = await import(
  "@/lib/shopify-app/order-refresh"
);

const ctx = { organizationId: "org-1", userId: "user-1" } as TenantContext;
const NOW = Date.parse("2026-12-23T04:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("orderRefreshIsRecent", () => {
  it("treats an import inside the interval as recent", () => {
    expect(orderRefreshIsRecent(ago(60_000), NOW)).toBe(true);
  });
  it("allows a new import after the interval, or with no earlier import", () => {
    expect(orderRefreshIsRecent(ago(ORDER_REFRESH_INTERVAL_MS + 1), NOW)).toBe(false);
    expect(orderRefreshIsRecent(null, NOW)).toBe(false);
    expect(orderRefreshIsRecent("not a date", NOW)).toBe(false);
  });
});

describe("refreshShopifyOrders", () => {
  beforeEach(() => {
    latestShopifySyncJob.mockReset();
    enqueueShopifyOrderSync.mockReset();
  });

  it("skips the import when one started in the last five minutes", async () => {
    latestShopifySyncJob.mockResolvedValue({ created_at: ago(120_000) });
    const result = await refreshShopifyOrders({} as never, ctx, NOW);
    expect(result).toEqual({ queued: false, reason: "recent", lastImportAt: ago(120_000) });
    expect(enqueueShopifyOrderSync).not.toHaveBeenCalled();
  });

  it("starts a forced import for this store when the last one is old", async () => {
    latestShopifySyncJob.mockResolvedValue({ created_at: ago(6 * 60 * 60 * 1000) });
    enqueueShopifyOrderSync.mockResolvedValue({ queued: true, connected: true, jobId: "job-1", duplicate: false });
    const result = await refreshShopifyOrders({} as never, ctx, NOW);
    expect(result.queued).toBe(true);
    expect(enqueueShopifyOrderSync).toHaveBeenCalledWith({}, { organizationId: "org-1", userId: "user-1", force: true });
  });

  it("reports a store whose Shopify connection is gone", async () => {
    latestShopifySyncJob.mockResolvedValue(null);
    enqueueShopifyOrderSync.mockResolvedValue({ queued: false, connected: false, jobId: null, duplicate: false });
    const result = await refreshShopifyOrders({} as never, ctx, NOW);
    expect(result).toEqual({ queued: false, reason: "not_connected", lastImportAt: null });
  });
});
