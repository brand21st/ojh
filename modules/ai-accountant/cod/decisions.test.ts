import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listCodReports, resolveReconciliation } from "@/modules/ai-accountant/cod/ingest";
import type { Row } from "@/modules/ai-accountant/fake-db.testkit";
import { booked, books, NOON, ORG, returned } from "@/modules/ai-accountant/ledger/books.testkit";

const NOVEMBER = { from: "2026-11-01", to: "2026-11-30" };
const COD = { payment_mode: "COD", cod_amount: "1180.00" };

/** A COD order of ₹1,180 sent on 2 November, and rows of payment reports about it. */
function shop() {
  const s = books({ accounting_settings: [{ organization_id: ORG, gst_registered: false, update_state: {} }], cod_reconciliations: [], cod_report_rows: [] });
  s.order("a", [booked("2026-11-02", { ...COD, status: "DELIVERED" })]);
  const report = (id: string, reported: number, extra: Row = {}, order: string | null = "a") => {
    s.tables.cod_report_rows!.push({
      id, organization_id: ORG, article_barcode: `EL${id}`, delivered_on: "2026-11-10", cod_amount: String(reported), commission_amount: reported ? "10" : "0", net_amount: String(reported ? reported - 10 : 0),
    });
    s.tables.cod_reconciliations!.push({
      id: `rec-${id}`, organization_id: ORG, report_row_id: id, order_id: order, shipment_id: order && `${order}-p0`, status: "NEEDS_REVIEW",
      expected_cod: order ? "1180.00" : null, reported_cod: String(reported), created_at: `2026-11-12${NOON}`, resolved_at: null, ...extra,
    });
  };
  const decide = (id: string, status: string) => resolveReconciliation(s.supabase, ORG, `rec-${id}`, { status, note: "checked" }, "user-1");
  /** Bank, fees, not paid by India Post, still expected from India Post. */
  const money = () => ["bank", "cod_commission", "cod_shortfall", "cod_receivable"].map((key) => s.balance(key));
  const events = (id: string) => (s.tables.journal_entries ?? []).filter((row) => row.source_id === id).map((row) => row.source_event);
  return { ...s, report, decide, money, events };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-20T06:30:00Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a decided COD row", () => {
  it("accepting less than expected records what is missing as a cost", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 1000);
    await s.decide("r1", "RECONCILED");
    expect(s.money()).toEqual([99_000, 1000, 18_000, 0]);
    expect(s.find("r1", "shortfall")).toMatchObject({ source_type: "cod_report_row", entry_date: "2026-11-10" });
    // The update finds everything done.
    expect((await s.sync(NOVEMBER)).posted).toBe(0);
  });

  it.each([
    ["nothing was paid", 0, [0, 0, 118_000, 0]],
    ["a part was paid", 500, [49_000, 1000, 68_000, 0]],
  ])("writing off records the loss when %s", async (_name, reported, expected) => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", reported);
    await s.decide("r1", "WRITTEN_OFF");
    expect(s.money()).toEqual(expected);
    expect((await s.sync(NOVEMBER)).posted).toBe(0);
  });

  it("without a parcel only what was paid is recorded", async () => {
    const s = shop();
    s.report("r1", 500, {}, null);
    await s.decide("r1", "WRITTEN_OFF");
    expect(s.money()).toEqual([49_000, 1000, 0, -50_000]);
  });

  it("records no loss when the full amount or more was paid", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 1200);
    await s.decide("r1", "RECONCILED");
    expect(s.events("r1")).toEqual(["remittance"]);
  });

  it("a changed decision and repeated clicks post nothing twice", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 1000);
    await Promise.allSettled([s.decide("r1", "WRITTEN_OFF"), s.decide("r1", "WRITTEN_OFF")]);
    await s.decide("r1", "RECONCILED");
    await s.sync(NOVEMBER);
    expect(s.money()).toEqual([99_000, 1000, 18_000, 0]);
    expect(s.events("r1").sort()).toEqual(["remittance", "shortfall"]);
  });

  it("a written-off row whose money is in the books cannot be called unmatched again", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 1000);
    await s.decide("r1", "WRITTEN_OFF");
    await expect(s.decide("r1", "UNMATCHED")).rejects.toThrow("already");
    expect(s.tables.cod_reconciliations![0]!.status).toBe("WRITTEN_OFF");
  });

  it.each(["RECONCILED", "WRITTEN_OFF"])("an update posts a %s row that was decided but not posted", async (status) => {
    const s = shop();
    s.report("r1", 1000, { status });
    // The sale is posted by the same update.
    expect((await s.sync(NOVEMBER)).failed).toBe(0);
    expect(s.money()).toEqual([99_000, 1000, 18_000, 0]);
    expect((await s.sync(NOVEMBER)).posted).toBe(0);
  });

  it("the daily update finds a row from long ago by the day it was decided", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 1000, { status: "WRITTEN_OFF", created_at: `2026-11-12${NOON}`, resolved_at: `2027-01-20${NOON}` });
    await s.sync({ from: "2027-01-01", to: "2027-01-31" });
    expect(s.money()).toEqual([99_000, 1000, 18_000, 0]);
  });

  it("a decision before the sale is in the books waits for it", async () => {
    const s = shop();
    s.report("r1", 0);
    await s.decide("r1", "WRITTEN_OFF");
    expect(s.balance("cod_shortfall")).toBe(0);
    await s.sync(NOVEMBER);
    expect(s.money()).toEqual([0, 0, 118_000, 0]);
  });

  it("a parcel in two reports is not lost twice, and never more than is still expected", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 1000);
    s.report("r2", 0);
    await s.decide("r1", "RECONCILED");
    await s.decide("r2", "WRITTEN_OFF");
    expect(s.money()).toEqual([99_000, 1000, 18_000, 0]);

    const both = shop();
    both.report("r1", 0, { status: "WRITTEN_OFF" });
    both.report("r2", 500, { status: "WRITTEN_OFF" });
    await both.sync(NOVEMBER);
    expect(both.balance("cod_receivable")).toBe(0);
    expect(both.balance("cod_shortfall")).toBe(68_000);
  });

  it("a prepaid order expects nothing from India Post", async () => {
    const s = shop();
    Object.assign(s.parcel("a-p0"), { payment_mode: "PREPAID" });
    await s.sync(NOVEMBER);
    s.report("r1", 0);
    await s.decide("r1", "WRITTEN_OFF");
    expect(s.balance("cod_shortfall")).toBe(0);
  });
});

describe("writing off a COD row whose payment is already recorded", () => {
  const PAID = [117_000, 1000, 0, 0];

  it.each([
    ["marked as a duplicate", { reason: "duplicate_remittance" }],
    ["of a parcel that is already paid", {}],
  ])("posts nothing for a row %s", async (_name, extra) => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 1180);
    await s.decide("r1", "RECONCILED");
    // The second report says less, so without the rule it would also be a loss.
    s.report("r2", 500, extra);
    await s.decide("r2", "WRITTEN_OFF");
    expect(s.events("r2")).toEqual([]);
    expect(s.money()).toEqual(PAID);
    expect((await s.sync(NOVEMBER)).posted).toBe(0);
    expect(s.money()).toEqual(PAID);
  });

  it("keeps the loss of a first row that was short", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 1000);
    await s.decide("r1", "WRITTEN_OFF");
    s.report("r2", 700);
    await s.decide("r2", "WRITTEN_OFF");
    await s.sync(NOVEMBER);
    expect(s.money()).toEqual([99_000, 1000, 18_000, 0]);
  });

  it("an update ignores duplicates that were written off, whichever row it reads first", async () => {
    // By reason; by an accepted row; by the row decided first. The duplicate has the lower id.
    const s = shop();
    s.report("r1", 500, { status: "WRITTEN_OFF", resolved_at: `2026-11-16${NOON}` });
    s.report("r2", 1000, { status: "WRITTEN_OFF", resolved_at: `2026-11-15${NOON}` });
    s.report("r3", 1180, { status: "WRITTEN_OFF", reason: "duplicate_remittance", resolved_at: `2026-11-14${NOON}` });
    await s.sync(NOVEMBER);
    expect([s.events("r1"), s.events("r3")]).toEqual([[], []]);
    expect(s.money()).toEqual([99_000, 1000, 18_000, 0]);
    expect((await s.sync(NOVEMBER)).posted).toBe(0);

    const accepted = shop();
    accepted.report("r1", 500, { status: "WRITTEN_OFF" });
    accepted.report("r2", 1180, { status: "RECONCILED", created_at: `2026-11-13${NOON}` });
    await accepted.sync(NOVEMBER);
    expect(accepted.money()).toEqual(PAID);
  });

  it("an update ignores a duplicate of a row from another month", async () => {
    const s = shop();
    s.report("r1", 1180, { status: "RECONCILED" });
    await s.sync(NOVEMBER);
    s.report("r2", 1180, { status: "WRITTEN_OFF", created_at: `2026-12-03${NOON}` });
    await s.sync({ from: "2026-12-01", to: "2026-12-31" });
    expect(s.money()).toEqual(PAID);
  });

  it("records it when the first payment was reversed by hand, or belongs to another parcel", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 1180);
    await s.decide("r1", "RECONCILED");
    await s.reverse("r1", "remittance");
    s.report("r2", 1180);
    await s.decide("r2", "WRITTEN_OFF");
    expect(s.money()).toEqual(PAID);

    const two = shop();
    two.report("r1", 500, { status: "RECONCILED", shipment_id: "a-p1" });
    two.report("r2", 680);
    await two.decide("r2", "WRITTEN_OFF");
    expect(two.events("r2")).toContain("remittance");
  });

  it("a second row that is accepted still records a second payment", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 1180);
    await s.decide("r1", "RECONCILED");
    s.report("r2", 1180, { reason: "duplicate_remittance" });
    await s.decide("r2", "RECONCILED");
    expect(s.events("r2")).toEqual(["remittance"]);
  });

  it("the list says for which rows the payment is already recorded", async () => {
    const s = shop();
    s.tables.cod_reports = [];
    await s.sync(NOVEMBER);
    s.report("r1", 1180);
    await s.decide("r1", "RECONCILED");
    s.report("r2", 500);
    s.report("r3", 500, { reason: "duplicate_remittance" }, null);
    s.report("r4", 500, {}, null);
    const flags = async () => Object.fromEntries((await listCodReports(s.supabase, ORG)).reconciliations.map((row) => [row.id, row.payment_recorded]));
    expect(await flags()).toEqual({ "rec-r1": false, "rec-r2": true, "rec-r3": true, "rec-r4": false });
    s.control.failRead = "journal_entries";
    await expect(flags()).rejects.toThrow("database is down");
  });
});

describe("a decided COD row of an order that comes back", () => {
  it("has no loss when the return is already in the books", async () => {
    const s = shop();
    Object.assign(s.parcel("a-p0"), returned("2026-11-15"));
    await s.sync(NOVEMBER);
    s.report("r1", 500);
    await s.decide("r1", "WRITTEN_OFF");
    await s.sync(NOVEMBER);
    expect(s.events("r1")).toEqual(["remittance"]);
  });

  it("gives the loss back on the day of the return, before the return", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 0);
    await s.decide("r1", "WRITTEN_OFF");
    expect(s.balance("cod_shortfall")).toBe(118_000);
    Object.assign(s.parcel("a-p0"), returned("2026-12-05"));
    const december = { from: "2026-12-01", to: "2026-12-31" };
    await s.sync(december);
    expect(s.money()).toEqual([0, 0, 0, 0]);
    expect(s.posted("a").map(([event, date]) => [event, date]).slice(-2)).toEqual([["rto_shortfall", "2026-12-05"], ["rto", "2026-12-05"]]);
    expect((await s.sync(december)).posted).toBe(0);
  });

  it("is not returned before the loss is given back", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 0);
    await s.decide("r1", "WRITTEN_OFF");
    Object.assign(s.parcel("a-p0"), returned("2026-11-18"));
    s.control.refuse = (entry) => entry.source_event === "rto_shortfall";
    await s.sync(NOVEMBER);
    expect(s.find("a", "rto")).toBeUndefined();
    s.control.refuse = () => false;
    await s.sync(NOVEMBER);
    expect(s.money()).toEqual([0, 0, 0, 0]);
  });

  it("a loss the seller reversed by hand is not given back again", async () => {
    const s = shop();
    await s.sync(NOVEMBER);
    s.report("r1", 0);
    await s.decide("r1", "WRITTEN_OFF");
    await s.reverse("r1", "shortfall");
    Object.assign(s.parcel("a-p0"), returned("2026-11-18"));
    await s.sync(NOVEMBER);
    expect(s.money()).toEqual([0, 0, 0, 0]);
  });
});
