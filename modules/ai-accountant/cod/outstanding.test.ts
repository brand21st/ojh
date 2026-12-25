import { describe, expect, it } from "vitest";
import { codOutstanding, countReconciliations } from "@/modules/ai-accountant/cod/outstanding";
import { fakeDb } from "@/modules/ai-accountant/fake-db.testkit";

const ORG = "org-1";

describe("codOutstanding", () => {
  it("COD totals add up across age groups", async () => {
    const db = fakeDb({
      accounting_cod_outstanding: [
        { bucket: "30+", parcels: 1, amount_paise: "40000" },
        { bucket: "0-15", parcels: 2, amount_paise: 11050 },
      ],
    });
    expect(await codOutstanding(db.supabase, ORG, "2026-12-31")).toEqual({
      totalPaise: 51050,
      parcels: 3,
      over30Paise: 40000,
      buckets: [
        { bucket: "0-15", parcels: 2, amountPaise: 11050 },
        { bucket: "16-30", parcels: 0, amountPaise: 0 },
        { bucket: "30+", parcels: 1, amountPaise: 40000 },
      ],
    });
    expect(db.rpcs).toEqual([{ name: "accounting_cod_outstanding", args: { p_org: ORG, p_today: "2026-12-31" } }]);
  });

  it("throws when a read fails", async () => {
    const db = fakeDb({}, { fail: () => true });
    await expect(codOutstanding(db.supabase, ORG, "2026-12-31")).rejects.toThrow();
    await expect(countReconciliations(db.supabase, ORG, ["UNMATCHED"])).rejects.toThrow();
  });
});

describe("countReconciliations", () => {
  it("counts more than 1,000 rows of one workspace", async () => {
    const row = (status: string, organization_id = ORG) => ({ organization_id, status });
    const db = fakeDb({
      cod_reconciliations: [...Array(1200).fill(row("NEEDS_REVIEW")), ...Array(3).fill(row("UNMATCHED")), row("RECONCILED"), row("UNMATCHED", "org-2")],
    });
    expect(await countReconciliations(db.supabase, ORG, ["NEEDS_REVIEW", "UNMATCHED"])).toBe(1203);
  });
});
