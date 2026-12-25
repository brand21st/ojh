import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import {
  listGroupedLabels,
  matchesLabelKindFilter,
  normalizeLabelDownloadedFilter,
  normalizeLabelKindFilter,
  normalizeLabelSourceFilter,
  resolveLabelListSort,
} from "@/modules/labels/list";

describe("label list sort", () => {
  it("accepts numeric order-id sorts and ignores junk", () => {
    expect(resolveLabelListSort("-order_number")).toBe("-order_number");
    expect(resolveLabelListSort("order_number")).toBe("order_number");
    expect(resolveLabelListSort("created_at")).toBe("created_at");
    expect(resolveLabelListSort("amount")).toBeNull();
    expect(resolveLabelListSort(undefined)).toBeNull();
  });
});

describe("label source and download filters", () => {
  it("keeps known order sources and yes/no download flags", () => {
    expect(normalizeLabelSourceFilter("shopify")).toBe("SHOPIFY");
    expect(normalizeLabelSourceFilter("manual")).toBe("MANUAL");
    expect(normalizeLabelSourceFilter("woocommerce")).toBe("WOOCOMMERCE");
    expect(normalizeLabelSourceFilter("other")).toBeNull();
    expect(normalizeLabelDownloadedFilter("YES")).toBe("yes");
    expect(normalizeLabelDownloadedFilter("no")).toBe("no");
    expect(normalizeLabelDownloadedFilter("all")).toBeNull();
  });
});

describe("label kind filters", () => {
  it("normalizes unknown kinds to ALL", () => {
    expect(normalizeLabelKindFilter("complete")).toBe("COMPLETE");
    expect(normalizeLabelKindFilter("other")).toBe("ALL");
  });

  it("matches complete and incomplete shipment groups", () => {
    expect(matchesLabelKindFilter(true, true, "COMPLETE")).toBe(true);
    expect(matchesLabelKindFilter(true, false, "COMPLETE")).toBe(false);
    expect(matchesLabelKindFilter(true, false, "INCOMPLETE")).toBe(true);
    expect(matchesLabelKindFilter(true, false, "INDIA_POST")).toBe(true);
    expect(matchesLabelKindFilter(false, true, "MERCHANT")).toBe(true);
    expect(matchesLabelKindFilter(true, true, "ALL")).toBe(true);
  });
});

describe("label list query", () => {
  async function argsFor(query: Partial<Parameters<typeof listGroupedLabels>[2]>) {
    let sent: Record<string, unknown> = {};
    const organization = { select: () => organization, eq: () => organization, maybeSingle: async () => ({ data: { timezone: "America/New_York" } }) };
    const db = {
      from: () => organization,
      rpc: async (_name: string, args: Record<string, unknown>) => ((sent = args), { data: [], error: null }),
    } as unknown as SupabaseClient;
    await listGroupedLabels(db, { organizationId: "o1" } as TenantContext, { page: 1, pageSize: 20, ...query });
    return sent;
  }

  it("searches for an underscore as written and drops wildcards", async () => {
    expect((await argsFor({ q: "SHOP_1%" })).p_search).toBe("SHOP\\_1");
    expect(await argsFor({ q: "%" })).not.toHaveProperty("p_search");
  });

  it("reads dates in the workspace's time zone unless one is given", async () => {
    const day = { date: "range", from: "2026-12-24", to: "2026-12-24" };
    expect((await argsFor(day)).p_from).toBe("2026-12-24T05:00:00.000Z");
    expect((await argsFor({ ...day, timezone: "Asia/Kolkata" })).p_from).toBe("2026-12-23T18:30:00.000Z");
  });
});
