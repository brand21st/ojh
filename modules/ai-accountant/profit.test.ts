import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveReconciliation } from "@/modules/ai-accountant/cod/ingest";
import type { Row } from "@/modules/ai-accountant/fake-db.testkit";
import { booked, books, DECEMBER, NOON, ORG, returned } from "@/modules/ai-accountant/ledger/books.testkit";
import { orderContribution } from "@/modules/ai-accountant/profit";

const COD = { payment_mode: "COD", cod_amount: "1180.00", status: "DELIVERED" };

/** One order of ₹1,180 with a product cost of ₹200 and postage of ₹50, of a registered seller. */
function shop(options: { settings?: Row; order?: Row; parcel?: Row | null } = {}) {
  const s = books({
    accounting_settings: [{ organization_id: ORG, gst_registered: true, gst_registered_from: null, default_rate_bps: 1800, tax_inclusive: true, update_state: {}, ...options.settings }],
    gst_registrations: [{ organization_id: ORG, gstin: "32ABCDE1234F1Z5", state_code: "32", effective_from: "2026-01-01" }],
    addresses: [{ id: "ad1", organization_id: ORG, state: "Kerala" }],
    cod_reconciliations: [],
    cod_report_rows: [],
  });
  s.order("a", options.parcel === null ? [] : [booked("2026-12-02", options.parcel ?? {})], { shipping_address_id: "ad1", ...options.order });
  s.setCosts(["2000-01-01", 10_000]);
  const profit = () => orderContribution(s.supabase, ORG, { orderId: "a" });
  const setRate = (rate: number | null) => Object.assign(s.tables.accounting_settings![0]!, { default_rate_bps: rate });
  const report = (id: string, reported: number, extra: Row = {}) => {
    s.tables.cod_report_rows!.push({ id, organization_id: ORG, article_barcode: `EL${id}`, delivered_on: "2026-12-10", cod_amount: String(reported), commission_amount: "10", net_amount: String(reported - 10) });
    s.tables.cod_reconciliations!.push({
      id: `rec-${id}`, organization_id: ORG, report_row_id: id, order_id: "a", shipment_id: "a-p0", status: "NEEDS_REVIEW", reason: null, expected_cod: "1180.00", reported_cod: String(reported), created_at: `2026-12-12${NOON}`, resolved_at: null, ...extra,
    });
  };
  const decide = (id: string, status: string) => resolveReconciliation(s.supabase, ORG, `rec-${id}`, { status, note: "checked" }, "user-1");
  /** What the books say this order brought in. Every account of the profit and loss that an order can touch. */
  const inBooks = () => -["sales", "sales_returns", "shipping_income", "cogs", "shipping_expense", "cod_commission", "cod_shortfall"].reduce((sum, key) => sum + s.balance(key), 0);
  return { ...s, profit, setRate, report, decide, inBooks };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T06:30:00Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the GST of one order", () => {
  it("comes from the seller's rates when the store sends no tax, posted or not", async () => {
    const s = shop();
    const expected = { completeness: "ACTUAL", revenueExTaxPaise: 100_000, gstPaise: 18_000, contributionPaise: 100_000 - 20_000 - 5000 };
    expect(await s.profit()).toMatchObject(expected);
    await s.sync(DECEMBER);
    expect(await s.profit()).toMatchObject(expected);
    expect(s.inBooks()).toBe(75_000);
  });

  it("comes from the books when the sale is posted, with later corrections", async () => {
    const s = shop();
    await s.sync(DECEMBER);
    // Posted entries are not changed by a new rate.
    s.setRate(500);
    expect(await s.profit()).toMatchObject({ gstPaise: 18_000 });

    const late = shop({ settings: { default_rate_bps: null } });
    await late.sync(DECEMBER);
    late.setRate(1800);
    await late.sync(DECEMBER);
    expect(late.find("a", "tax_fix_1")).toBeDefined();
    expect(await late.profit()).toMatchObject({ completeness: "ACTUAL", gstPaise: 18_000, contributionPaise: late.inBooks() });
  });

  it("follows the correction of the store's tax", async () => {
    const s = shop({ settings: { default_rate_bps: null }, order: { tax_amount: "56.00" } });
    await s.sync(DECEMBER);
    expect(await s.profit()).toMatchObject({ gstPaise: 5600, contributionPaise: s.inBooks() });
    s.setRate(1800);
    await s.sync(DECEMBER);
    expect(await s.profit()).toMatchObject({ gstPaise: 18_000, contributionPaise: s.inBooks() });
    const free = shop({ settings: { default_rate_bps: null }, order: { tax_amount: "56.00" } });
    await free.sync(DECEMBER);
    free.setRate(0);
    await free.sync(DECEMBER);
    free.setRate(1800);
    expect(await free.profit()).toMatchObject({ gstPaise: 0, contributionPaise: free.inBooks() });
  });

  it("is the store's tax when there is no rate", async () => {
    const s = shop({ settings: { default_rate_bps: null }, order: { tax_amount: "56.00" } });
    expect(await s.profit()).toMatchObject({ completeness: "ACTUAL", gstPaise: 5600, revenueExTaxPaise: 112_400 });
  });

  it.each([false, true])("is said to be missing without a rate and without the store's tax, sale posted: %s", async (posted) => {
    const s = shop({ settings: { default_rate_bps: null } });
    if (posted) await s.sync(DECEMBER);
    const result = await s.profit();
    expect(result).toMatchObject({ completeness: "INCOMPLETE", reason: "missing_gst_rate", missing: ["missing_gst_rate"], gstPaise: null, revenueExTaxPaise: null });
    expect(result).not.toHaveProperty("contributionPaise");
    s.setCosts();
    expect(await s.profit()).toMatchObject({ reason: "missing_product_cost", missing: ["missing_product_cost", "missing_gst_rate"] });
  });

  it.each([
    ["at 0%", { default_rate_bps: 0 }],
    ["before the seller was registered", { default_rate_bps: null, gst_registered_from: "2026-12-05" }],
    ["when the seller is not registered", { default_rate_bps: null, gst_registered: false }],
  ])("is nothing, and not missing, %s", async (_name, settings) => {
    const s = shop({ settings });
    expect(await s.profit()).toMatchObject({ completeness: "ACTUAL", gstPaise: 0, revenueExTaxPaise: 118_000 });
  });

  it("is still the store's tax while the seller has not said whether GST applies", async () => {
    const s = shop({ settings: { gst_registered: null }, order: { tax_amount: "180.00" } });
    expect(await s.profit()).toMatchObject({ gstPaise: 18_000, revenueExTaxPaise: 100_000 });
  });

  it("throws when a read fails", async () => {
    for (const table of ["journal_entries", "journal_lines", "accounting_settings", "gst_registrations", "accounting_items", "addresses", "cod_reconciliations", "cod_report_rows"]) {
      const s = shop({ parcel: COD });
      await s.sync(DECEMBER);
      s.report("r1", 1180, { status: "RECONCILED" });
      s.control.failRead = table;
      await expect(s.profit(), table).rejects.toThrow("database is down");
    }
  });
});

describe("the COD of one order", () => {
  it.each(["RECONCILED", "WRITTEN_OFF"])("counts the fee and what India Post did not pay of a %s row", async (status) => {
    const s = shop({ parcel: COD });
    await s.sync(DECEMBER);
    s.report("r1", 1000);
    await s.decide("r1", status);
    const result = await s.profit();
    expect(result).toMatchObject({ commissionPaise: 1000, codShortfallPaise: 18_000, contributionPaise: 75_000 - 1000 - 18_000 });
    expect(s.inBooks()).toBe(56_000);
  });

  it("does not count the fee of a duplicate that was written off", async () => {
    const s = shop({ parcel: COD });
    await s.sync(DECEMBER);
    s.report("r1", 1180);
    await s.decide("r1", "RECONCILED");
    s.report("r2", 1180, { reason: "duplicate_remittance" });
    await s.decide("r2", "WRITTEN_OFF");
    expect(await s.profit()).toMatchObject({ commissionPaise: 1000, codShortfallPaise: 0, contributionPaise: s.inBooks() });
  });
});

describe("an order that came back", () => {
  it("has no sale and no product cost, only what was spent", async () => {
    const s = shop({ parcel: COD });
    await s.sync(DECEMBER);
    s.report("r1", 1000);
    await s.decide("r1", "WRITTEN_OFF");
    Object.assign(s.parcel("a-p0"), returned("2026-12-15"));
    const expected = { completeness: "ACTUAL", returned: true, revenueExTaxPaise: 0, gstPaise: 0, cogsPaise: 0, codShortfallPaise: 0, contributionPaise: -5000 - 1000 };
    // Also before the update that posts the return.
    expect(await s.profit()).toMatchObject(expected);
    await s.sync(DECEMBER);
    expect(s.find("a", "rto")).toBeDefined();
    expect(await s.profit()).toMatchObject(expected);
    expect(s.inBooks()).toBe(-6000);
  });

  it("is a sale again when the seller reversed the return by hand", async () => {
    const s = shop({ parcel: { status: "DELIVERED" } });
    await s.sync(DECEMBER);
    Object.assign(s.parcel("a-p0"), returned("2026-12-15"));
    await s.sync(DECEMBER);
    await s.reverse("a", "rto");
    expect(await s.profit()).toMatchObject({ returned: false, revenueExTaxPaise: 100_000 });
  });

  it("misses no cost and no rate, and is not returned while one parcel is still out", async () => {
    const s = shop({ settings: { default_rate_bps: null }, parcel: returned("2026-12-15") });
    s.setCosts();
    expect(await s.profit()).toMatchObject({ completeness: "ACTUAL", returned: true, contributionPaise: -5000 });
    s.tables.shipments!.push({ ...s.parcel("a-p0"), ...COD, id: "a-p1" });
    expect(await s.profit()).toMatchObject({ completeness: "INCOMPLETE", returned: false });
  });
});
