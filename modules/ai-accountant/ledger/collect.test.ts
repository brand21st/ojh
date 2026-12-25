import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CHART } from "@/modules/ai-accountant/chart";
import { fakeDb, type Row } from "@/modules/ai-accountant/fake-db.testkit";
import { orderSaleEntry, splitTax } from "@/modules/ai-accountant/ledger/posting-rules";
import { postEntries, reverseEntry, reverseSourceEntries, syncLedger } from "@/modules/ai-accountant/ledger/post";

const ORG = "org-1";
const OTHER = "org-2";
const DECEMBER = { from: "2026-12-01", to: "2026-12-31" };
const NOVEMBER = { from: "2026-11-01", to: "2026-11-30" };
const JANUARY = { from: "2027-01-01", to: "2027-01-31" };
const NOON = "T06:30:00Z";

type Tables = Record<string, Row[]>;
type RpcEntry = { entry: Row; lines: Row[] };

let entryId = 0;

/** What accounting_post_entry does: one entry per source, and it must balance. */
function postOne(tables: Tables, org: unknown, { entry, lines }: RpcEntry) {
  const entries = (tables.journal_entries ??= []);
  const same = entries.find(
    (row) => row.organization_id === org && ["source_type", "source_id", "source_event"].every((column) => row[column] === entry[column])
  );
  if (same) return same.id as string;
  const sum = (column: string) => lines.reduce((total, line) => total + Number(line[column] ?? 0), 0);
  if (lines.length < 2 || sum("debit_paise") !== sum("credit_paise")) throw new Error("23514: journal entry is unbalanced");
  const id = `e${String((entryId += 1)).padStart(7, "0")}`;
  const rows = lines.map((line, index): Row => {
    const account = DEFAULT_CHART.find((known) => known.key === line.account_key || known.code === line.account_code);
    if (!account) throw new Error("23503: unknown ledger account");
    return { ...line, id: `${id}-${index}`, organization_id: org, entry_id: id, ledger_accounts: { system_key: account.key, code: account.code } };
  });
  entries.push({ reversal_of: null, ...entry, id, organization_id: org });
  (tables.journal_lines ??= []).push(...rows);
  return id;
}

type Refuse = (entry: Row) => boolean;

function books(tables: Tables = {}) {
  const control = { refuse: (() => false) as Refuse, failRead: "", readsBeforeFail: 0, failBatch: false };
  const db = fakeDb(tables, {
    fail: ({ table, kind }) => kind === "read" && table === control.failRead && (control.readsBeforeFail -= 1) < 0,
    rpc: {
      accounting_post_entries: (args, all) => {
        if (control.failBatch) return { data: null, error: { message: "statement timeout" } };
        const data = (args.p_entries as RpcEntry[]).map((item, idx) => {
          try {
            if (control.refuse(item.entry)) throw new Error("23514: refused");
            return { idx, entry_id: postOne(all, args.p_org, item), error: null };
          } catch (error) {
            return { idx, entry_id: null, error: (error as Error).message };
          }
        });
        return { data, error: null };
      },
      accounting_post_entry: (args, all) => ({ data: postOne(all, args.p_org, { entry: args.p_entry as Row, lines: args.p_lines as Row[] }), error: null }),
    },
  });
  /** Adds an order with one item, and its parcels. */
  const order = (id: string, parcels: Row[], extra: Row = {}) => {
    (tables.orders ??= []).push({ id, organization_id: ORG, order_number: `#${id}`, total_amount: "1180.00", shipping_amount: "0", tax_amount: "0", shipping_address_id: null, ...extra });
    (tables.order_line_items ??= []).push({ id: `l-${id}`, organization_id: extra.organization_id ?? ORG, order_id: id, title: "Tee", variant: null, sku: "TEE", shopify_variant_id: null, quantity: 2 });
    parcels.forEach((parcel, index) =>
      (tables.shipments ??= []).push({
        id: `${id}-p${index}`, organization_id: extra.organization_id ?? ORG, order_id: id, barcode: null, tracking_number: null, tariff_amount: "50.00",
        cod_amount: "0", payment_mode: "PREPAID", status: "BOOKED", rto_initiated_at: null, updated_at: parcel.booked_at, shipping_address_id: null, ...parcel,
      })
    );
  };
  const parcel = (id: string) => tables.shipments!.find((row) => row.id === id)!;
  const setCosts = (...costs: Array<[from: string, paise: number]>) => {
    tables.accounting_item_costs = costs.map(([from, paise]) => ({ organization_id: ORG, item_key: "s:tee", effective_from: from, unit_cost_paise: paise }));
  };
  const find = (id: string, event: string) => (tables.journal_entries ?? []).find((row) => row.source_id === id && row.source_event === event);
  /** [event, date, amount] of everything posted for an order, in posting order. */
  const posted = (id: string) =>
    (tables.journal_entries ?? []).filter((row) => row.source_id === id).map((row) => [row.source_event, row.entry_date, lineTotal(row.id)]);
  const lineTotal = (entry: unknown) =>
    tables.journal_lines!.filter((line) => line.entry_id === entry).reduce((sum, line) => sum + Number(line.debit_paise), 0);
  const lines = (id: string, event: string) =>
    tables.journal_lines!
      .filter((line) => line.entry_id === find(id, event)!.id)
      .map((line) => [(line.ledger_accounts as Row).system_key, line.debit_paise, line.credit_paise, line.gst_component]);
  /** Net debit of an account over everything posted. */
  const balance = (key: string) =>
    (tables.journal_lines ?? [])
      .filter((line) => (line.ledger_accounts as Row).system_key === key)
      .reduce((sum, line) => sum + Number(line.debit_paise) - Number(line.credit_paise), 0);
  const reverse = (id: string, event: string) => reverseEntry(db.supabase, ORG, find(id, event)!.id as string, "user-1");
  const sync = (period = DECEMBER) => syncLedger(db.supabase, ORG, period);
  return { ...db, tables, control, order, parcel, setCosts, find, posted, lines, balance, reverse, sync };
}

const returned = (on: string): Row => ({ status: "RTO", rto_initiated_at: on + NOON });
const booked = (on: string, extra: Row = {}): Row => ({ booked_at: on + NOON, ...extra });

let errorLog: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("sales", () => {
  it("posts all 3,134 parcels in a period", async () => {
    const b = books();
    for (let i = 0; i < 3134; i += 1) b.order(`o${String(i).padStart(4, "0")}`, [booked("2026-12-10")]);
    b.setCosts(["2000-01-01", 5000]);
    expect(await b.sync()).toEqual({ posted: 9402, skipped: 0, failed: 0, bySource: { order: 6268, shipment: 3134 } });
    expect(new Set(b.tables.journal_entries!.filter((row) => row.source_event === "sale").map((row) => row.source_id)).size).toBe(3134);
    const batches = b.rpcs.filter((call) => call.name === "accounting_post_entries").map((call) => (call.args.p_entries as unknown[]).length);
    expect(Math.max(...batches)).toBe(200);
    expect(await b.sync()).toEqual({ posted: 0, skipped: 9402, failed: 0, bySource: {} });
  }, 60_000);

  it("running twice posts nothing new", async () => {
    const b = books({
      cod_reconciliations: [{ id: "r1", organization_id: ORG, report_row_id: "row1", status: "RECONCILED", created_at: "2026-12-20" + NOON }],
      cod_report_rows: [{ id: "row1", organization_id: ORG, article_barcode: "EE1", delivered_on: null, commission_amount: "5.00", net_amount: "95.00" }],
      payments: [{ id: "pay1", organization_id: ORG, status: "CAPTURED", amount_paise: 99900, payment_purpose: null, paid_at: null, created_at: "2026-12-02" + NOON }],
    });
    b.order("o1", [booked("2026-12-10")]);
    b.order("o2", [booked("2026-12-10", returned("2026-12-15"))]);
    b.order("draft", [booked("2026-12-10", { status: "CANCELLED" })]);
    b.order("theirs", [booked("2026-12-10")], { organization_id: OTHER });
    b.setCosts(["2000-01-01", 5000]);
    expect(await b.sync()).toEqual({ posted: 10, skipped: 0, failed: 0, bySource: { order: 6, shipment: 2, cod_report_row: 1, payment: 1 } });
    expect(b.posted("row1")).toEqual([["remittance", "2026-12-20", 10000]]);
    expect(b.posted("pay1")).toEqual([["captured", "2026-12-02", 99900]]);
    expect(await b.sync()).toMatchObject({ posted: 0, failed: 0 });
    expect(b.tables.journal_entries).toHaveLength(10);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("each order gets the cost of its own booking date", async () => {
    const b = books();
    b.order("before", [booked("2026-12-09")]);
    // 00:30 on 10 December in India.
    b.order("after", [{ booked_at: "2026-12-09T19:00:00Z" }]);
    b.setCosts(["2000-01-01", 5000], ["2026-12-10", 7000]);
    await b.sync();
    expect(b.posted("before")).toContainEqual(["cogs", "2026-12-09", 10000]);
    expect(b.posted("after")).toContainEqual(["cogs", "2026-12-10", 14000]);
    expect(await b.sync()).toMatchObject({ posted: 0 });
  });

  it("starts at the books start date", async () => {
    const b = books({ accounting_settings: [{ organization_id: ORG, books_start_date: "2026-12-05" }] });
    b.order("early", [booked("2026-12-04", returned("2026-12-10"))]);
    b.order("late", [booked("2026-12-05")]);
    await b.sync();
    expect(b.posted("early")).toEqual([]);
    expect(b.posted("late")).toEqual([["sale", "2026-12-05", 118000]]);
  });

  it("a second parcel in a later month leaves the cost in the month of the sale", async () => {
    const b = books();
    b.order("o1", [booked("2026-11-20"), booked("2026-12-10")]);
    await b.sync(NOVEMBER);
    b.setCosts(["2000-01-01", 5000], ["2026-12-01", 7000]);
    await b.sync();
    await b.sync(NOVEMBER);
    await b.sync();
    expect(b.posted("o1")).toEqual([["sale", "2026-11-20", 118000], ["cogs", "2026-11-20", 10000]]);
  });

  it("a broken order is counted and the rest are posted", async () => {
    const b = books({ accounting_settings: [{ organization_id: ORG, gst_registered: true }], gst_registrations: [{ organization_id: ORG, gstin: "32ABCDE1234F1Z5", state_code: "32", effective_from: "2026-01-01" }] });
    b.order("bad", [booked("2026-12-10")], { tax_amount: "2000.00" });
    b.order("good", [booked("2026-12-10")]);
    expect(await b.sync()).toMatchObject({ posted: 3, failed: 1 });
    expect(b.posted("good")).toHaveLength(1);
    expect(b.posted("bad")).toEqual([]);
  });
});

describe("returns", () => {
  it("a parcel booked 60 days ago and returned today reverses today", async () => {
    const b = books();
    b.order("o1", [booked("2026-10-26")]);
    b.setCosts(["2000-01-01", 5000]);
    await b.sync({ from: "2026-10-01", to: "2026-10-31" });
    // 25 December in India, still the 24th in UTC.
    Object.assign(b.parcel("o1-p0"), { status: "RTO", rto_initiated_at: "2026-12-24T19:00:00Z" });
    // A later price must not change what comes back into stock.
    b.setCosts(["2000-01-01", 9000]);
    await b.sync({ from: "2026-11-20", to: "2026-12-25" });
    expect(b.posted("o1")).toEqual([
      ["sale", "2026-10-26", 118000],
      ["cogs", "2026-10-26", 10000],
      ["rto_cogs", "2026-12-25", 10000],
      ["rto", "2026-12-25", 118000],
    ]);
    expect(await b.sync({ from: "2026-10-01", to: "2026-12-25" })).toMatchObject({ posted: 0, failed: 0 });
  });

  it("the return mirrors the tax that was posted, even after the default rate changed", async () => {
    const settings: Row = { organization_id: ORG, gst_registered: true, default_rate_bps: 1800 };
    const b = books({
      accounting_settings: [settings],
      gst_registrations: [{ organization_id: ORG, gstin: "32ABCDE1234F1Z5", state_code: "32", effective_from: "2026-01-01" }],
      addresses: [{ id: "a1", organization_id: ORG, state: "Kerala" }],
    });
    b.order("o1", [booked("2026-12-10", { payment_mode: "COD", cod_amount: "1000.00" })], { total_amount: "1230.00", shipping_amount: "50.00", shipping_address_id: "a1" });
    await b.sync();
    settings.default_rate_bps = 500;
    Object.assign(b.parcel("o1-p0"), returned("2026-12-20"));
    await b.sync();
    expect(b.lines("o1", "sale")).toEqual([
      ["cod_receivable", 100000, 0, null],
      ["accounts_receivable", 23000, 0, null],
      ["sales", 0, 100000, null],
      ["shipping_income", 0, 5000, null],
      ["gst_output_cgst", 0, 9000, "CGST"],
      ["gst_output_sgst", 0, 9000, "SGST"],
    ]);
    expect(b.lines("o1", "rto")).toEqual([
      ["cod_receivable", 0, 100000, null],
      ["accounts_receivable", 0, 23000, null],
      ["sales_returns", 105000, 0, null],
      ["gst_output_cgst", 9000, 0, "CGST"],
      ["gst_output_sgst", 9000, 0, "SGST"],
    ]);
  });

  it("a parcel booked and returned in one period nets to nothing", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10", returned("2026-12-20"))]);
    b.setCosts(["2000-01-01", 5000]);
    await b.sync();
    for (const key of ["accounts_receivable", "cogs", "inventory"]) expect(b.balance(key)).toBe(0);
    expect(b.balance("sales") + b.balance("sales_returns")).toBe(0);
  });

  it("uses the last change when the return has no date", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10", { status: "RTO", updated_at: "2026-12-18" + NOON })]);
    await b.sync();
    expect(b.posted("o1")).toContainEqual(["rto", "2026-12-18", 118000]);
  });

  it("a failed sale gets no return and no cost, and all are posted next time", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10", returned("2026-12-20"))]);
    b.order("o2", [booked("2026-12-10")]);
    b.setCosts(["2000-01-01", 5000]);
    b.control.refuse = (entry) => entry.source_id === "o1" && entry.source_event === "sale";
    expect(await b.sync()).toMatchObject({ failed: 2 });
    expect(b.posted("o1")).toEqual([]);
    expect(b.posted("o2")).toHaveLength(2);
    b.control.refuse = () => false;
    expect(await b.sync()).toMatchObject({ posted: 4, failed: 0 });
    expect(b.posted("o1").map(([event]) => event)).toEqual(["sale", "cogs", "rto_cogs", "rto"]);
  });

  it("holds a return back until its stock is back", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10", returned("2026-12-20"))]);
    b.setCosts(["2000-01-01", 5000]);
    b.control.refuse = (entry) => entry.source_event === "rto_cogs";
    expect(await b.sync()).toMatchObject({ failed: 2 });
    expect(b.find("o1", "rto")).toBeUndefined();
    b.control.refuse = () => false;
    expect(await b.sync()).toMatchObject({ posted: 2, failed: 0 });
  });

  it("an order sent again is not a return until every parcel is back", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10", returned("2026-12-20")), booked("2026-12-22")]);
    b.order("o2", [booked("2026-12-10", returned("2026-12-20")), booked("2026-12-22", { status: "CANCELLED" })]);
    await b.sync();
    expect(b.find("o1", "rto")).toBeUndefined();
    expect(b.find("o2", "rto")).toMatchObject({ entry_date: "2026-12-20" });
    Object.assign(b.parcel("o1-p1"), returned("2027-01-05"));
    await b.sync();
    expect(b.find("o1", "rto")).toBeUndefined();
    await b.sync(JANUARY);
    expect(b.find("o1", "rto")).toMatchObject({ entry_date: "2027-01-05" });
  });

  it("a cost first added after the return is not posted", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10", returned("2026-12-20"))]);
    await b.sync();
    b.setCosts(["2000-01-01", 5000]);
    await b.sync();
    expect(b.posted("o1").map(([event]) => event)).toEqual(["sale", "rto"]);
  });

  it("finds a return by a late scan and dates it to the real return day", async () => {
    const b = books();
    b.order("o1", [booked("2026-10-10")]);
    await b.sync({ from: "2026-10-01", to: "2026-10-31" });
    Object.assign(b.parcel("o1-p0"), returned("2026-10-26"), { updated_at: "2026-12-25" + NOON });
    const window = { from: "2026-11-20", to: "2026-12-25" };
    await b.sync(window);
    expect(b.find("o1", "rto")).toMatchObject({ entry_date: "2026-10-26" });
    // Any later change to the row brings it back into the search.
    expect(await b.sync(window)).toMatchObject({ posted: 0, failed: 0 });
  });

  it("does not post a return dated after the period", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10", { ...returned("2027-01-05"), updated_at: "2026-12-20" + NOON })]);
    await b.sync();
    expect(b.find("o1", "rto")).toBeUndefined();
    await b.sync(JANUARY);
    expect(b.find("o1", "rto")).toMatchObject({ entry_date: "2027-01-05" });
  });

  it("a return scan dated before the sale posts on the day of the sale", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10", { ...returned("2026-12-01"), updated_at: "2026-12-20" + NOON })]);
    b.order("o2", [booked("2026-12-10", { ...returned("2026-10-01"), updated_at: "2026-12-20" + NOON })]);
    await b.sync();
    for (const id of ["o1", "o2"]) expect(b.find(id, "rto")).toMatchObject({ entry_date: "2026-12-10" });
  });

  it("leaves a return posted earlier on the booking day alone", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10", returned("2026-12-20"))]);
    const sale = orderSaleEntry({ orderId: "o1", orderNumber: "#o1", entryDate: "2026-12-10", totalPaise: 118000, shippingPaise: 0, codPaise: 0, gst: splitTax(0) });
    await postEntries(b.supabase, ORG, [sale, { ...sale, sourceEvent: "rto" }]);
    await b.sync();
    expect(b.posted("o1")).toEqual([["sale", "2026-12-10", 118000], ["rto", "2026-12-10", 118000]]);
  });
});

describe("cost corrections", () => {
  it("a corrected cost posts one fix, and the next run posts none", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10")]);
    b.setCosts(["2000-01-01", 50000]);
    await b.sync();
    b.setCosts(["2000-01-01", 5000]);
    expect(await b.sync()).toMatchObject({ posted: 1, failed: 0 });
    expect(b.posted("o1")).toContainEqual(["cogs_fix_1", "2026-12-10", 90000]);
    expect(b.balance("cogs")).toBe(10000);
    expect(await b.sync()).toMatchObject({ posted: 0 });
    b.setCosts(["2000-01-01", 6000]);
    await b.sync();
    expect(b.posted("o1")).toContainEqual(["cogs_fix_2", "2026-12-10", 2000]);
    expect(b.balance("cogs")).toBe(12000);
    // Stock comes back at the corrected cost.
    Object.assign(b.parcel("o1-p0"), returned("2026-12-20"));
    await b.sync();
    expect(b.posted("o1")).toContainEqual(["rto_cogs", "2026-12-20", 12000]);
    expect(b.balance("cogs")).toBe(0);
    b.setCosts(["2000-01-01", 9000]);
    expect(await b.sync()).toMatchObject({ posted: 0 });
  });

  it("numbers the tenth fix after the ninth", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10")]);
    for (let cost = 1; cost <= 12; cost += 1) {
      b.setCosts(["2000-01-01", cost * 1000]);
      await b.sync();
      expect(b.balance("cogs")).toBe(cost * 2000);
    }
    expect(b.find("o1", "cogs_fix_11")).toBeDefined();
  });

  it("keeps the posted cost when an item no longer has one", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10")]);
    b.setCosts(["2000-01-01", 5000]);
    await b.sync();
    b.setCosts();
    expect(await b.sync()).toMatchObject({ posted: 0, failed: 0 });
    expect(b.balance("cogs")).toBe(10000);
  });
});

describe("entries the seller reversed by hand", () => {
  it("a reversed sale is not returned, costed or cost-fixed", async () => {
    const b = books();
    b.order("back", [booked("2026-12-10")]);
    b.order("kept", [booked("2026-12-10")]);
    b.setCosts(["2000-01-01", 5000]);
    await b.sync();
    b.order("uncosted", [booked("2026-12-10")]);
    b.setCosts();
    await b.sync();
    for (const id of ["back", "kept", "uncosted"]) await b.reverse(id, "sale");
    Object.assign(b.parcel("back-p0"), returned("2026-12-20"));
    b.setCosts(["2000-01-01", 7000]);
    expect(await b.sync()).toMatchObject({ posted: 0, failed: 0 });
  });

  it("a return still posts when only the original cost was reversed after a fix", async () => {
    const b = books();
    b.order("o1", [booked("2026-12-10")]);
    b.setCosts(["2000-01-01", 50000]);
    await b.sync();
    b.setCosts(["2000-01-01", 5000]);
    await b.sync();
    await b.reverse("o1", "cogs");
    expect(b.balance("cogs")).toBe(-90000);
    // Not returned yet: the cost the seller took out by hand is left alone.
    expect(await b.sync()).toMatchObject({ posted: 0, failed: 0 });
    Object.assign(b.parcel("o1-p0"), returned("2026-12-20"));
    expect(await b.sync()).toMatchObject({ posted: 2, failed: 0 });
    expect(b.find("o1", "rto")).toMatchObject({ entry_date: "2026-12-20" });
    for (const key of ["cogs", "inventory", "accounts_receivable"]) expect(b.balance(key)).toBe(0);
    expect(await b.sync()).toMatchObject({ posted: 0, failed: 0 });
  });

  it("a reversed cost stays out", async () => {
    const b = books();
    b.order("back", [booked("2026-12-10")]);
    b.order("kept", [booked("2026-12-10")]);
    b.setCosts(["2000-01-01", 5000]);
    await b.sync();
    for (const id of ["back", "kept"]) await b.reverse(id, "cogs");
    Object.assign(b.parcel("back-p0"), returned("2026-12-20"));
    await b.sync();
    expect(b.balance("cogs")).toBe(0);
    expect(b.find("back", "rto")).toBeDefined();
    expect(b.find("back", "rto_cogs")).toBeUndefined();
  });
});

describe("failures", () => {
  const full = () => {
    const b = books({
      cod_reconciliations: [{ id: "r1", organization_id: ORG, report_row_id: "row1", status: "RECONCILED", created_at: "2026-12-20" + NOON }],
      payments: [{ id: "pay1", organization_id: ORG, status: "CAPTURED", amount_paise: 100, created_at: "2026-12-02" + NOON }],
      accounting_settings: [{ organization_id: ORG, gst_registered: true }],
      gst_registrations: [{ organization_id: ORG, gstin: "32ABCDE1234F1Z5", effective_from: "2026-01-01" }],
    });
    b.order("o1", [booked("2026-12-10")], { shipping_address_id: "a1" });
    return b;
  };

  it.each([
    "accounting_settings", "gst_registrations", "ledger_accounts", "shipments", "orders", "addresses", "order_line_items", "accounting_item_costs",
    "cod_reconciliations", "cod_report_rows", "payments", "subscription_tax_invoices", "journal_entries",
  ])("a read error throws: %s", async (table) => {
    const b = full();
    b.control.failRead = table;
    await expect(b.sync()).rejects.toThrow();
    expect(b.tables.journal_entries ?? []).toEqual([]);
  });

  it("a read error in posted lines throws", async () => {
    const b = full();
    b.setCosts(["2000-01-01", 5000]);
    b.control.failRead = "journal_lines";
    await expect(b.sync()).rejects.toThrow("database is down");
  });

  it.each(["journal_entries", "journal_lines"])("reversing an entry throws when %s cannot be read", async (table) => {
    const b = full();
    await b.sync();
    const id = b.find("o1", "sale")!.id as string;
    const before = b.tables.journal_entries!.length;
    Object.assign(b.control, { failRead: table });
    await expect(reverseEntry(b.supabase, ORG, id, "user-1")).rejects.toThrow("Could not read the journal");
    expect(b.tables.journal_entries).toHaveLength(before);
  });

  it.each([
    ["the source's entries", 0],
    ["earlier reversals", 1],
  ])("reversing a source throws when %s cannot be read", async (_name, readsBeforeFail) => {
    const b = full();
    await b.sync();
    const before = b.tables.journal_entries!.length;
    Object.assign(b.control, { failRead: "journal_entries", readsBeforeFail });
    await expect(reverseSourceEntries(b.supabase, ORG, "order", "o1", "user-1")).rejects.toThrow("Could not read the journal");
    expect(b.tables.journal_entries).toHaveLength(before);
  });

  it("a failed batch throws and no update time is saved", async () => {
    const b = full();
    b.control.failBatch = true;
    await expect(b.sync()).rejects.toThrow("statement timeout");
    b.control.failBatch = false;
    await b.sync();
    expect(b.tables.accounting_settings).toEqual([{ organization_id: ORG, gst_registered: true }]);
  });

  it("refused entries make one log line with a count", async () => {
    const b = books();
    for (let i = 0; i < 250; i += 1) b.order(`o${i}`, [booked("2026-12-10")]);
    b.control.refuse = (entry) => entry.source_event === "tariff";
    expect(await b.sync()).toMatchObject({ posted: 250, failed: 250 });
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(JSON.parse(errorLog.mock.calls[0]![0] as string)).toMatchObject({
      event: "ai_accountant.post_entries_failed",
      fields: { organizationId: ORG, count: 250, first: Array(3).fill("shipment:tariff 23514: refused") },
    });
  });
});
