import { describe, expect, it } from "vitest";
import { fakeDb, type Row } from "@/modules/ai-accountant/fake-db.testkit";
import { computeGstReturn, listGstDrafts, prepareGstReturn } from "@/modules/ai-accountant/gst-service";

const ORG = "org-1";
const NOON = "T06:30:00Z";

type Options = { fail?: (call: { table: string; kind: string }) => boolean; settings?: Row };

/** A Kerala seller whose prices include GST. Every order is 1,180.00 to Kerala. */
function shop(options: Options = {}) {
  const tables: Record<string, Row[]> = {
    accounting_settings: [{ organization_id: ORG, gst_registered: true, tax_inclusive: true, default_rate_bps: 1800, default_hsn: "9999", ...options.settings }],
    gst_registrations: [{ organization_id: ORG, gstin: "32ABCDE1234F1Z5", state_code: "32", effective_from: "2020-01-01" }],
    addresses: [
      { id: "kerala", organization_id: ORG, state: "Kerala" },
      { id: "goa", organization_id: ORG, state: "Goa" },
    ],
    accounting_items: [],
    orders: [],
    order_line_items: [],
    shipments: [],
    accounting_account_totals: [],
    journal_entries: [],
  };
  const order = (id: string, parcels: Row[], items: Row[] = [{}], extra: Row = {}) => {
    tables.orders!.push({ id, organization_id: ORG, order_number: `#${id}`, total_amount: "1180.00", shipping_amount: "0", shipping_address_id: "kerala", metadata: {}, ...extra });
    items.forEach((item, i) =>
      tables.order_line_items!.push({ id: `${id}-l${i}`, organization_id: ORG, order_id: id, title: "Tee", variant: null, sku: "TEE", shopify_variant_id: null, quantity: 1, unit_price: "1180.00", ...item })
    );
    parcels.forEach((parcel, i) =>
      tables.shipments!.push({ id: `${id}-p${i}`, organization_id: ORG, order_id: id, status: "BOOKED", rto_initiated_at: null, updated_at: parcel.booked_at, shipping_address_id: null, ...parcel })
    );
  };
  const db = fakeDb(tables, { fail: options.fail });
  const draft = async (month: number, year = 2026) => {
    const { payload } = await computeGstReturn(db.supabase, ORG, { type: "GSTR1", month, year });
    if (!("totals" in payload)) throw new Error("not a draft");
    return payload;
  };
  const posted = (id: string, event: string, on: string) =>
    tables.journal_entries!.push({ id: `${id}-${event}`, organization_id: ORG, source_type: "order", source_id: id, source_event: event, entry_date: on, reversal_of: null });
  /** Sales and returned order numbers of a month. */
  const month = async (m: number, year?: number) => {
    const { invoiceCount, creditNotes, totals } = await draft(m, year);
    return { sales: invoiceCount, returns: creditNotes.unregistered.map((note) => [note.orderNumber, note.date]), taxable: totals.taxablePaise };
  };
  return { ...db, tables, order, posted, draft, month };
}
const booked = (on: string, extra: Row = {}): Row => ({ booked_at: on + NOON, ...extra });
const back = (on: string | null, seen: string): Row => ({ status: "RTO", rto_initiated_at: on && on + NOON, updated_at: seen + NOON });

describe("which sales and returns a month holds", () => {
  it("a return is reported in the month it came back", async () => {
    const s = shop();
    // The row changed again in January.
    s.order("a", [booked("2026-11-20", back("2026-12-03", "2027-01-09"))]);
    expect(await s.month(11)).toEqual({ sales: 1, returns: [], taxable: 100_000 });
    expect(await s.month(12)).toEqual({ sales: 0, returns: [["#a", "2026-12-03"]], taxable: -100_000 });
    expect(await s.month(1, 2027)).toEqual({ sales: 0, returns: [], taxable: 0 });
  });

  it("uses the last change only when the return has no date", async () => {
    const s = shop();
    s.order("a", [booked("2026-11-20", back(null, "2026-12-08"))]);
    expect((await s.month(12)).returns).toEqual([["#a", "2026-12-08"]]);
  });

  it("a scan that reached us late counts in the month the parcel came back", async () => {
    const s = shop();
    s.order("a", [booked("2026-10-20", back("2026-11-28", "2026-12-04"))]);
    expect((await s.month(11)).returns).toEqual([["#a", "2026-11-28"]]);
    expect((await s.month(12)).returns).toEqual([]);
  });

  it("an order with two parcels in different months is one sale, in the first", async () => {
    const s = shop();
    s.order("a", [booked("2026-12-02"), booked("2026-11-20"), booked("2026-10-02", { status: "CANCELLED" })]);
    expect([(await s.month(10)).sales, (await s.month(11)).sales, (await s.month(12)).sales]).toEqual([0, 1, 0]);
  });

  it("one returned parcel of two is not a return until the other comes back", async () => {
    const s = shop();
    s.order("a", [booked("2026-11-20", back("2026-12-01", "2026-12-01")), booked("2026-11-21")]);
    expect((await s.month(12)).returns).toEqual([]);
    Object.assign(s.tables.shipments![1]!, back("2027-01-05", "2027-01-05"));
    expect((await s.month(12)).returns).toEqual([]);
    expect((await s.month(1, 2027)).returns).toEqual([["#a", "2027-01-05"]]);
  });

  it("never dates a return before its sale", async () => {
    const s = shop();
    s.order("a", [booked("2026-12-01", back("2026-11-30", "2026-12-01"))]);
    expect(await s.month(11)).toMatchObject({ sales: 0, returns: [] });
    expect(await s.month(12)).toEqual({ sales: 1, returns: [["#a", "2026-12-01"]], taxable: 0 });
  });

  describe("a return already in the books", () => {
    it("keeps its month when the parcel changes later", async () => {
      const s = shop();
      s.order("a", [booked("2026-10-20", back("2026-12-03", "2026-12-03"))]);
      s.posted("a", "rto", "2026-11-28");
      expect((await s.month(11)).returns).toEqual([["#a", "2026-11-28"]]);
      expect((await s.month(12)).returns).toEqual([]);
      // A second parcel, or a corrected status, does not take it back either.
      s.tables.shipments![0]!.status = "DELIVERED";
      expect((await s.month(11)).returns).toEqual([["#a", "2026-11-28"]]);
    });

    it("counts by its parcels again after it was reversed by hand", async () => {
      const s = shop();
      s.order("a", [booked("2026-10-20", back("2026-12-03", "2026-12-03"))]);
      s.posted("a", "rto", "2026-11-28");
      s.tables.journal_entries!.push({ id: "r", organization_id: ORG, source_type: "reversal", source_id: "a-rto", source_event: "reverse", entry_date: "2026-12-20", reversal_of: "a-rto" });
      expect((await s.month(11)).returns).toEqual([]);
      expect((await s.month(12)).returns).toEqual([["#a", "2026-12-03"]]);
    });

    it("of another workspace is ignored", async () => {
      const s = shop();
      s.order("a", [booked("2026-10-20", back("2026-12-03", "2026-12-03"))]);
      s.posted("a", "rto", "2026-11-28");
      s.tables.journal_entries![0]!.organization_id = "org-2";
      expect((await s.month(11)).returns).toEqual([]);
    });
  });

  it("uses the India date at a month's edge", async () => {
    const s = shop();
    s.order("a", [{ booked_at: "2026-11-30T18:29:00Z" }]);
    s.order("b", [{ booked_at: "2026-11-30T18:31:00Z" }]);
    expect([(await s.month(11)).sales, (await s.month(12)).sales]).toEqual([1, 1]);
  });

  it("holds every parcel of a month with more than 1,000", async () => {
    const s = shop();
    for (let i = 0; i < 2300; i += 1) s.order(String(i).padStart(4, "0"), [booked("2026-12-10")]);
    expect(await s.month(12)).toMatchObject({ sales: 2300, taxable: 2300 * 100_000 });
  }, 30_000);

  it("leaves out another workspace", async () => {
    const s = shop();
    s.order("a", [booked("2026-12-10")]);
    s.tables.shipments!.push({ ...s.tables.shipments![0]!, id: "x", organization_id: "org-2", order_id: "other" });
    expect((await s.month(12)).sales).toBe(1);
  });
});

describe("rates", () => {
  const item = (key: string, rate: number | null, hsn: string | null): Row => ({ organization_id: ORG, item_key: key, rate_bps: rate, hsn_sac: hsn });
  const hsn = async (s: ReturnType<typeof shop>) => (await s.draft(12)).hsn.map((row) => [row.hsn, row.rateBps]);

  it("item rate wins over the default rate", async () => {
    const s = shop();
    s.tables.accounting_items!.push(item("s:tee", 500, "6109"), item("t:mug|blue", null, "6912"), { ...item("t:cap|", 1200, "6505"), organization_id: "org-2" });
    s.order("a", [booked("2026-12-10")]);
    s.order("b", [booked("2026-12-10")], [{ sku: null, title: "Mug", variant: "Blue" }]);
    s.order("c", [booked("2026-12-10")], [{ sku: null, title: "Cap" }]);
    expect(await hsn(s)).toEqual([["6109", 500], ["6912", 1800], ["9999", 1800]]);
  });

  it("a zero rate is a rate", async () => {
    const s = shop();
    s.tables.accounting_items!.push(item("s:tee", 0, "4901"));
    s.order("a", [booked("2026-12-10")]);
    expect(await hsn(s)).toEqual([["4901", 0]]);
  });

  it("reads more than 1,000 item rates", async () => {
    const s = shop();
    for (let i = 0; i < 1500; i += 1) s.tables.accounting_items!.push(item(`v:${String(i).padStart(4, "0")}`, 500, "6109"));
    s.order("a", [booked("2026-12-10")], [{ shopify_variant_id: "1499" }]);
    expect(await hsn(s)).toEqual([["6109", 500]]);
  });

  it("counts an order without a rate once, even when it also came back", async () => {
    const s = shop({ settings: { default_rate_bps: null } });
    s.order("a", [booked("2026-12-01", back("2026-12-09", "2026-12-09"))]);
    s.order("b", [booked("2026-12-01")]);
    s.order("free", [booked("2026-12-01")], [{}], { total_amount: "0" });
    expect(await s.draft(12)).toMatchObject({ status: "NEEDS_REVIEW", missing: { tax_rate: 2 }, incompleteCount: 2 });
  });
});

describe("failed reads and writes", () => {
  it("a failed read never shows as zero", async () => {
    for (const table of ["accounting_settings", "gst_registrations", "shipments", "orders", "order_line_items", "addresses", "accounting_items", "accounting_account_totals", "journal_entries"]) {
      const s = shop({ fail: (call) => call.table === table && call.kind === "read" });
      s.order("a", [booked("2026-12-10")]);
      await expect(computeGstReturn(s.supabase, ORG, { type: "GSTR3B", month: 12, year: 2026 }), table).rejects.toThrow();
    }
    const drafts = shop({ fail: (call) => call.table === "gst_return_drafts" });
    await expect(listGstDrafts(drafts.supabase, ORG)).rejects.toThrow();
    await expect(prepareGstReturn(drafts.supabase, ORG, { type: "GSTR1", month: 12, year: 2026 })).rejects.toThrow("Could not save the GST draft");
  });
});
