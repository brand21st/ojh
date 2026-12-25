import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ingestCodReport, listCodReports, resolveReconciliation } from "@/modules/ai-accountant/cod/ingest";
import { fakeDb, type Row } from "@/modules/ai-accountant/fake-db.testkit";

const ORG = "org-1";
const HEADER = "Article Number,COD Amount,Commission,Net Payable";
const article = (n: number) => `EL${String(n).padStart(9, "0")}IN`;
const line = (n: number, cod = 100) => `${article(n)},${cod},5,${cod - 5}`;
const report = (...lines: string[]) => new File([[HEADER, ...lines].join("\n")], "cod.csv", { type: "text/csv" });
const empty = () => new File(["India Post\nNothing here"], "cod.csv", { type: "text/csv" });

function shop(parcels = 2) {
  const tables: Record<string, Row[]> = {
    shipments: Array.from({ length: parcels }, (_, i) => ({
      id: `s${i + 1}`, organization_id: ORG, order_id: `o${i + 1}`, cod_amount: "100.00", status: "DELIVERED", payment_mode: "COD", barcode: article(i + 1), tracking_number: null,
    })),
    journal_entries: [],
  };
  const control = { fail: "", failPosting: false, beforePosting: () => {} };
  const db = fakeDb(tables, {
    fail: ({ table, kind }) => `${table}:${kind}` === control.fail,
    rpc: {
      accounting_post_entries: (args, all) => {
        control.beforePosting();
        if (control.failPosting) return { data: null, error: { message: "statement timeout" } };
        const data = (args.p_entries as Array<{ entry: Row; lines: Row[] }>).map(({ entry, lines }, idx) => {
          all.journal_entries!.push({ ...entry, organization_id: ORG, bank: lines.find((l) => l.account_key === "bank")?.debit_paise });
          return { idx, entry_id: `e${idx}`, error: null };
        });
        return { data, error: null };
      },
    },
  });
  const upload = (file: File) => ingestCodReport(db.supabase, { organizationId: ORG, userId: "u", file });
  const resolve = (id: string, status = "RECONCILED") => resolveReconciliation(db.supabase, ORG, id, { status, note: "checked" }, "u");
  const count = (table: string) => (db.tables[table] ?? []).length;
  /** Money posted to the bank so far. */
  const banked = () => db.tables.journal_entries!.reduce((sum, row) => sum + Number(row.bank), 0);
  return { ...db, control, upload, resolve, count, banked };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("ingestCodReport", () => {
  it("stores what matched before it posts the money", async () => {
    const s = shop();
    let stored: unknown;
    s.control.beforePosting = () => (stored = s.tables.cod_reconciliations!.map((row) => row.status));
    expect(await s.upload(report(line(1), line(2, 80), line(9)))).toMatchObject({ duplicate: false, rows: 3, matched: 1 });
    expect(stored).toEqual(["RECONCILED", "NEEDS_REVIEW", "UNMATCHED"]);
    expect(s.banked()).toBe(9500);
    expect(s.tables.cod_reports).toMatchObject([{ matched_count: 1, row_count: 3, status: "EXTRACTED" }]);
  });

  it("matches a report with more than 1,000 rows", async () => {
    const s = shop(2100);
    expect(await s.upload(report(...Array.from({ length: 2100 }, (_, i) => line(i + 1))))).toMatchObject({ rows: 2100, matched: 2100 });
    expect(s.banked()).toBe(2100 * 9500);
  }, 30_000);

  it.each(["shipments:read", "cod_reconciliations:read", "cod_reports:insert", "cod_report_rows:insert", "cod_reconciliations:insert"])(
    "an import that fails at %s can be uploaded again without double money",
    async (fail) => {
      const s = shop();
      s.control.fail = fail;
      await expect(s.upload(report(line(1), line(2)))).rejects.toThrow("upload it again");
      expect([s.count("cod_reports"), s.count("cod_report_rows"), s.count("cod_reconciliations"), s.banked()]).toEqual([0, 0, 0, 0]);
      s.control.fail = "";
      expect(await s.upload(report(line(1), line(2)))).toMatchObject({ duplicate: false, matched: 2 });
      expect(s.banked()).toBe(19000);
    }
  );

  it("throws when it cannot tell whether the file was imported before", async () => {
    const s = shop();
    s.control.fail = "cod_reports:read";
    await expect(s.upload(report(line(1)))).rejects.toThrow();
    expect(s.count("cod_reports")).toBe(0);
  });

  it("a finished report is still a duplicate, even when posting failed or nothing matched", async () => {
    const s = shop();
    s.control.failPosting = true;
    const first = await s.upload(report(line(1)));
    s.control.failPosting = false;
    s.tables.cod_reports![0]!.created_at = "2020-01-01T00:00:00Z";
    expect(await s.upload(report(line(1)))).toMatchObject({ duplicate: true, reportId: first.reportId });
    expect(s.count("cod_reports")).toBe(1);

    await s.upload(report(line(77)));
    s.tables.cod_reports![1]!.created_at = "2020-01-01T00:00:00Z";
    expect(await s.upload(report(line(77)))).toMatchObject({ duplicate: true });
    expect(s.count("cod_reconciliations")).toBe(2);
  });

  it("a report read as empty can be uploaded again", async () => {
    const s = shop();
    const first = await s.upload(empty());
    expect(first).toMatchObject({ duplicate: false, rows: 0 });
    const second = await s.upload(empty());
    expect(second).toMatchObject({ duplicate: false, rows: 0 });
    expect(s.tables.cod_reports!.map((row) => row.id)).toEqual([second.reportId]);
  });

  it("replaces an import that was cut off, but not one that may still be running", async () => {
    const s = shop();
    await s.upload(report(line(1)));
    s.tables.cod_reconciliations = [];
    s.tables.journal_entries = [];
    const stored = s.tables.cod_reports![0]!;
    stored.created_at = new Date(Date.now() - 14 * 60_000).toISOString();
    expect(await s.upload(report(line(1)))).toMatchObject({ duplicate: true });
    stored.created_at = new Date(Date.now() - 16 * 60_000).toISOString();
    expect(await s.upload(report(line(1)))).toMatchObject({ duplicate: false, matched: 1 });
    expect([s.count("cod_reports"), s.count("cod_report_rows"), s.banked()]).toEqual([1, 1, 9500]);
  });

  it("a parcel paid under both its numbers is matched once", async () => {
    const s = shop(1);
    s.tables.shipments![0]!.tracking_number = article(50);
    expect(await s.upload(report(line(1), line(50)))).toMatchObject({ matched: 1 });
    expect(s.tables.cod_reconciliations!.map((row) => row.reason)).toEqual([null, "duplicate_remittance"]);
  });
});

describe("resolveReconciliation", () => {
  const review = async () => {
    const s = shop();
    await s.upload(report(line(1, 80)));
    return { ...s, id: s.tables.cod_reconciliations![0]!.id as string };
  };

  it("two resolve clicks post once", async () => {
    const s = await review();
    const results = await Promise.allSettled([s.resolve(s.id), s.resolve(s.id)]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(s.rpcs.filter((call) => call.name === "accounting_post_entries")).toHaveLength(1);
    expect(s.banked()).toBe(7500);
  });

  it.each(["cod_reconciliations:read", "cod_report_rows:read", "cod_reconciliations:update"])("changes nothing when %s fails", async (fail) => {
    const s = await review();
    s.control.fail = fail;
    await expect(s.resolve(s.id)).rejects.toThrow();
    expect(s.tables.cod_reconciliations![0]!.status).toBe("NEEDS_REVIEW");
    expect(s.banked()).toBe(0);
  });
});

describe("listCodReports", () => {
  it("counts every row by status and throws when a read fails", async () => {
    const s = shop();
    s.tables.cod_reconciliations = Array.from({ length: 1300 }, (_, i) => ({ id: `r${i}`, organization_id: ORG, status: i < 1200 ? "RECONCILED" : "UNMATCHED", created_at: "2026-12-01T00:00:00Z" }));
    const list = await listCodReports(s.supabase, ORG, ["NEEDS_REVIEW", "UNMATCHED"]);
    expect(list.summary).toEqual({ RECONCILED: 1200, NEEDS_REVIEW: 0, UNMATCHED: 100, WRITTEN_OFF: 0 });
    expect(list.reconciliations).toHaveLength(100);
    for (const table of ["cod_reports", "cod_reconciliations"]) {
      s.control.fail = `${table}:read`;
      await expect(listCodReports(s.supabase, ORG)).rejects.toThrow();
    }
  });
});
