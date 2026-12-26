import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Row } from "@/modules/ai-accountant/fake-db.testkit";
import { computeGstReturn } from "@/modules/ai-accountant/gst-service";
import { saveItems } from "@/modules/ai-accountant/items";
import { booked, books, DECEMBER, NOON, ORG, returned } from "@/modules/ai-accountant/ledger/books.testkit";
import { queueLedgerUpdate, runLedgerUpdateJob } from "@/modules/ai-accountant/ledger/update-job";
import { saveAccountingSettings } from "@/modules/ai-accountant/settings";

const NOVEMBER = { from: "2026-11-01", to: "2026-11-30" };

/** A registered Kerala seller. Item rates are added with `rate`. */
function seller(settings: Row = {}) {
  const own: Row = { organization_id: ORG, gst_registered: true, tax_inclusive: true, default_rate_bps: null, ...settings };
  const b = books({
    accounting_settings: [own],
    gst_registrations: [{ organization_id: ORG, gstin: "32ABCDE1234F1Z5", state_code: "32", effective_from: "2020-01-01" }],
    addresses: [
      { id: "kerala", organization_id: ORG, state: "Kerala" },
      { id: "goa", organization_id: ORG, state: "Goa" },
      { id: "nowhere", organization_id: ORG, state: "Not given" },
    ],
    accounting_items: [],
    order_line_items: [],
  });
  /** An order of 1,180.00 with one tee, sent on a day. */
  const sell = (id: string, parcel: Row, extra: Row = {}, items: Row[] = [{}]) => {
    b.order(id, [parcel], { shipping_address_id: "kerala", metadata: {}, ...extra });
    b.tables.order_line_items = b.tables.order_line_items!.filter((row) => row.order_id !== id);
    items.forEach((item, i) =>
      b.tables.order_line_items!.push({ id: `${id}-${i}`, organization_id: ORG, order_id: id, title: "Tee", variant: null, sku: "TEE", shopify_variant_id: null, quantity: 1, unit_price: "1180.00", ...item })
    );
  };
  const rate = (sku: string, bps: number | null) => {
    b.tables.accounting_items = b.tables.accounting_items!.filter((row) => row.item_key !== `s:${sku}`);
    b.tables.accounting_items!.push({ organization_id: ORG, item_key: `s:${sku}`, rate_bps: bps, hsn_sac: null });
  };
  /** GST output of a month: what the books hold, and what the GSTR-1 draft says. */
  const gst = async (month: { from: string; to: string }) => {
    const inMonth = new Set(b.tables.journal_entries!.filter((row) => String(row.entry_date) >= month.from && String(row.entry_date) <= month.to).map((row) => row.id));
    const booksTax = { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
    for (const line of b.tables.journal_lines!) {
      const key = String((line.ledger_accounts as Row).system_key);
      const part = `${key.replace("gst_output_", "")}Paise` as keyof typeof booksTax;
      if (key.startsWith("gst_output_") && inMonth.has(line.entry_id)) booksTax[part] += Number(line.credit_paise) - Number(line.debit_paise);
    }
    const [year, number] = month.from.split("-").map(Number);
    const { payload } = await computeGstReturn(b.supabase, ORG, { type: "GSTR1", month: number, year });
    if (!("totals" in payload)) throw new Error("not a draft");
    const { cgstPaise, sgstPaise, igstPaise } = payload.totals;
    return { books: booksTax, draft: { cgstPaise, sgstPaise, igstPaise }, missing: payload.missing };
  };
  const same = async (month: { from: string; to: string }, total?: number) => {
    const both = await gst(month);
    expect(both.books).toEqual(both.draft);
    if (total !== undefined) expect(both.books.cgstPaise + both.books.sgstPaise + both.books.igstPaise).toBe(total);
  };
  return { ...b, settings: own, sell, rate, gst, same };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("an order's GST is the same in the books and the GST draft", () => {
  it("uses the item rates, not the channel's tax, and taxes shipping at the highest rate", async () => {
    const s = seller();
    s.rate("tee", 500);
    s.rate("mug", 1800);
    s.sell("a", booked("2026-12-10"), { total_amount: "1250.00", shipping_amount: "50.00", tax_amount: "99.00" }, [{ unit_price: "700.00" }, { sku: "MUG", unit_price: "333.33", quantity: 2 }]);
    s.sell("b", booked("2026-12-10"), { shipping_address_id: "goa" });
    await s.sync();
    await s.same(DECEMBER);
    expect((await s.gst(DECEMBER)).books.igstPaise).toBe(5619);
  });

  it("a rate of 0% is a rate, even beside a channel tax", async () => {
    const s = seller({ default_rate_bps: 1800 });
    s.rate("tee", 0);
    s.sell("a", booked("2026-12-10"), { tax_amount: "180.00" });
    await s.sync();
    await s.same(DECEMBER, 0);
    expect(s.lines("a", "sale")).toEqual([["accounts_receivable", 118000, 0, null], ["sales", 0, 118000, null]]);
  });

  it("takes the channel's tax when a line has no rate, and nothing without one", async () => {
    const s = seller();
    s.rate("tee", 500);
    s.sell("a", booked("2026-12-10"), { tax_amount: "180.00" }, [{}, { sku: "MUG" }]);
    s.sell("b", booked("2026-12-10"), {}, [{ sku: "MUG" }]);
    s.sell("c", booked("2026-12-10"), {}, []);
    await s.sync();
    const { books: posted, draft, missing } = await s.gst(DECEMBER);
    expect(posted).toEqual({ cgstPaise: 9000, sgstPaise: 9000, igstPaise: 0 });
    expect(draft).toEqual({ cgstPaise: 0, sgstPaise: 0, igstPaise: 0 });
    expect(missing).toEqual({ tax_rate: 3 });
  });

  it("an unknown delivery state is taxed in the books and left out of the draft", async () => {
    const s = seller({ default_rate_bps: 1800 });
    s.sell("a", booked("2026-12-10"), { shipping_address_id: "nowhere" });
    await s.sync();
    const { books: posted, draft, missing } = await s.gst(DECEMBER);
    expect(posted).toEqual({ cgstPaise: 0, sgstPaise: 0, igstPaise: 18000 });
    expect(draft.igstPaise).toBe(0);
    expect(missing).toEqual({ place_of_supply: 1 });
  });

  it("prices without GST: the same tax, taken out of the sale", async () => {
    const s = seller({ tax_inclusive: false, default_rate_bps: 1800 });
    s.sell("a", booked("2026-12-10"), { total_amount: "1000.00", shipping_amount: "100.00" });
    s.sell("free-goods", booked("2026-12-10"), { total_amount: "100.00", shipping_amount: "100.00" });
    s.rate("high", 4000);
    s.sell("high", booked("2026-12-10"), { total_amount: "50.00", shipping_amount: "50.00" }, [{ sku: "HIGH" }]);
    expect(await s.sync()).toMatchObject({ failed: 0 });
    await s.same(DECEMBER, 18000 + 1800 + 2000);
    expect(s.lines("a", "sale")).toEqual(expect.arrayContaining([["sales", 0, 72000, null], ["shipping_income", 0, 10000, null]]));
    expect(s.lines("high", "sale")).toContainEqual(["shipping_income", 0, 3000, null]);
  });

  it("counts no GST before the day the seller charges it, also on a later return", async () => {
    const s = seller({ default_rate_bps: 1800, gst_registered_from: "2026-12-10" });
    s.sell("before", booked("2026-12-09"), { tax_amount: "180.00" });
    s.sell("last-month", booked("2026-11-20", returned("2026-12-20")));
    s.sell("on", booked("2026-12-10"));
    await s.sync(NOVEMBER);
    await s.sync();
    await s.same(NOVEMBER, 0);
    await s.same(DECEMBER, 18000);
    expect((await s.gst(DECEMBER)).missing).toEqual({});
  });

  it("a seller who is not registered has none", async () => {
    const s = seller({ gst_registered: false, default_rate_bps: 1800 });
    s.sell("a", booked("2026-12-10"), { tax_amount: "180.00" });
    await s.sync();
    expect(s.lines("a", "sale")).toHaveLength(2);
  });

  it("a sale and its return in another month", async () => {
    const s = seller({ default_rate_bps: 1800 });
    s.sell("a", booked("2026-11-20", returned("2026-12-05")));
    await s.sync(NOVEMBER);
    await s.sync();
    await s.same(NOVEMBER, 18000);
    await s.same(DECEMBER, -18000);
  });
});

it("an earlier day of charging GST adds it to the sales in between, and a later one removes nothing", async () => {
  const s = seller({ default_rate_bps: 1800, gst_registered_from: "2026-12-20" });
  s.sell("a", booked("2026-12-10"));
  s.sell("b", booked("2026-12-22"));
  await s.sync();
  await s.same(DECEMBER, 18000);
  s.settings.gst_registered_from = null;
  expect(await s.sync()).toMatchObject({ posted: 1 });
  await s.same(DECEMBER, 36000);
  s.settings.gst_registered_from = "2026-12-20";
  expect(await s.sync()).toMatchObject({ posted: 0 });
  expect((await s.gst(DECEMBER)).books).toEqual({ cgstPaise: 18000, sgstPaise: 18000, igstPaise: 0 });
});

describe("GST added to a sale posted without it", () => {
  it("moves the tax out of the sale on its own date, once", async () => {
    const s = seller();
    s.sell("a", booked("2026-12-10"), { total_amount: "1230.00", shipping_amount: "50.00" });
    await s.sync();
    s.rate("tee", 1800);
    expect(await s.sync()).toMatchObject({ posted: 1, failed: 0 });
    expect(s.find("a", "tax_fix_1")).toMatchObject({ entry_date: "2026-12-10" });
    expect(s.lines("a", "tax_fix_1")).toEqual([["sales", 18763, 0, null], ["gst_output_cgst", 0, 9381, "CGST"], ["gst_output_sgst", 0, 9382, "SGST"]]);
    await s.same(DECEMBER, 18763);
    expect(await s.sync()).toMatchObject({ posted: 0, failed: 0 });
    // A later rate change never taxes it again.
    s.rate("tee", 500);
    expect(await s.sync()).toMatchObject({ posted: 0, failed: 0 });
  });

  it("ends as the sale would have been posted with the tax, also when shipping has to give some", async () => {
    const late = seller();
    const early = seller({ default_rate_bps: 4000 });
    for (const s of [late, early]) {
      s.sell("a", booked("2026-12-10"), { total_amount: "100.00", shipping_amount: "90.00" });
      await s.sync();
    }
    late.settings.default_rate_bps = 4000;
    await late.sync();
    for (const key of ["sales", "shipping_income", "gst_output_cgst", "gst_output_sgst"]) expect(late.balance(key), key).toBe(early.balance(key));
    expect(late.balance("shipping_income")).toBe(-7143);
  });

  it("uses the channel's tax for a seller who registers later, from that day only", async () => {
    const s = seller({ gst_registered: false });
    s.sell("before", booked("2026-12-09"), { tax_amount: "180.00" });
    s.sell("after", booked("2026-12-10"), { tax_amount: "180.00" });
    await s.sync();
    Object.assign(s.settings, { gst_registered: true, gst_registered_from: "2026-12-10" });
    expect(await s.sync()).toMatchObject({ posted: 1 });
    expect(s.find("after", "tax_fix_1")).toBeDefined();
  });

  it("never touches a sale that has GST", async () => {
    const s = seller({ default_rate_bps: 1800 });
    s.sell("a", booked("2026-12-10"));
    await s.sync();
    s.rate("tee", 500);
    expect(await s.sync()).toMatchObject({ posted: 0, failed: 0 });
  });

  it("a later return mirrors the sale with its added tax", async () => {
    const s = seller();
    s.sell("a", booked("2026-11-20", { payment_mode: "COD", cod_amount: "1000.00" }));
    await s.sync(NOVEMBER);
    s.rate("tee", 1800);
    await s.sync(NOVEMBER);
    Object.assign(s.parcel("a-p0"), returned("2026-12-05"));
    await s.sync();
    expect(s.lines("a", "rto")).toEqual([
      ["cod_receivable", 0, 100000, null],
      ["accounts_receivable", 0, 18000, null],
      ["sales_returns", 100000, 0, null],
      ["gst_output_cgst", 9000, 0, "CGST"],
      ["gst_output_sgst", 9000, 0, "SGST"],
    ]);
    await s.same(NOVEMBER, 18000);
    await s.same(DECEMBER, -18000);
  });

  it("adds the tax before the return when both are new in one update", async () => {
    const s = seller();
    s.sell("a", booked("2026-11-20"));
    await s.sync(NOVEMBER);
    s.rate("tee", 1800);
    Object.assign(s.parcel("a-p0"), returned("2026-12-05"));
    await s.sync(NOVEMBER);
    await s.same(NOVEMBER, 18000);
    await s.sync();
    await s.same(DECEMBER, -18000);

    // The same when the update only starts after the month of the sale.
    const t = seller();
    t.sell("a", booked("2026-11-20"));
    await t.sync(NOVEMBER);
    t.rate("tee", 1800);
    Object.assign(t.parcel("a-p0"), returned("2026-12-05"));
    await t.sync();
    expect(t.posted("a").map(([event, date]) => [event, date])).toEqual([["sale", "2026-11-20"], ["tax_fix_1", "2026-11-20"], ["rto", "2026-12-05"]]);
    await t.same(NOVEMBER, 18000);
    await t.same(DECEMBER, -18000);
  });

  it("holds a return back when its tax is refused", async () => {
    const s = seller();
    s.sell("a", booked("2026-12-10"));
    await s.sync();
    s.rate("tee", 1800);
    Object.assign(s.parcel("a-p0"), returned("2026-12-20"));
    s.control.refuse = (entry) => entry.source_event === "tax_fix_1";
    expect(await s.sync()).toMatchObject({ failed: 2 });
    expect(s.find("a", "rto")).toBeUndefined();
    s.control.refuse = () => false;
    expect(await s.sync()).toMatchObject({ posted: 2, failed: 0 });
  });

  it("skips orders already returned and entries reversed by hand", async () => {
    const s = seller();
    s.sell("back", booked("2026-12-10", returned("2026-12-20")));
    s.sell("reversed", booked("2026-12-10"));
    s.sell("untaxed", booked("2026-12-10"));
    await s.sync();
    await s.reverse("reversed", "sale");
    s.rate("tee", 1800);
    expect(await s.sync()).toMatchObject({ posted: 1 });
    await s.reverse("untaxed", "tax_fix_1");
    expect(await s.sync()).toMatchObject({ posted: 0, failed: 0 });
    // Its return takes back only what is still in the books.
    Object.assign(s.parcel("untaxed-p0"), returned("2026-12-22"));
    await s.sync();
    for (const key of ["gst_output_cgst", "gst_output_sgst", "accounts_receivable"]) expect(s.balance(key), key).toBe(0);
  });

  it("adds tax to more than 1,000 sales", async () => {
    const s = seller();
    for (let i = 0; i < 1100; i += 1) s.sell(`o${String(i).padStart(4, "0")}`, booked("2026-12-10"));
    await s.sync();
    s.rate("tee", 1800);
    expect(await s.sync()).toMatchObject({ posted: 1100, failed: 0 });
    await s.same(DECEMBER, 1100 * 18000);
  }, 60_000);
});

describe("the store's tax, once the seller's own rate is known", () => {
  /** Posted with the store's tax of ₹90, then the seller sets a rate. */
  async function late(settings: Row = {}, extra: Row = {}) {
    const s = seller(settings);
    s.sell("a", booked("2026-11-20"), { tax_amount: "90.00", ...extra });
    await s.sync(NOVEMBER);
    return s;
  }

  it.each([
    ["higher", 1800, 18000, [["sales", 9000, 0, null], ["gst_output_cgst", 0, 4500, "CGST"], ["gst_output_sgst", 0, 4500, "SGST"]]],
    ["lower", 500, 5619, [["sales", 0, 3381, null], ["gst_output_cgst", 1691, 0, "CGST"], ["gst_output_sgst", 1690, 0, "SGST"]]],
    ["0%", 0, 0, [["sales", 0, 9000, null], ["gst_output_cgst", 4500, 0, "CGST"], ["gst_output_sgst", 4500, 0, "SGST"]]],
  ])("is corrected once to a %s rate, on the day of the sale", async (_name, bps, total, lines) => {
    const s = await late();
    expect((await s.gst(NOVEMBER)).books).toEqual({ cgstPaise: 4500, sgstPaise: 4500, igstPaise: 0 });
    s.settings.default_rate_bps = bps;
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 1, failed: 0 });
    expect(s.find("a", "tax_fix_1")).toMatchObject({ entry_date: "2026-11-20" });
    expect(s.lines("a", "tax_fix_1")).toEqual(lines);
    await s.same(NOVEMBER, total);
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 0, failed: 0 });
    s.settings.default_rate_bps = 1200;
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 0, failed: 0 });
    await expect(s.same(NOVEMBER)).rejects.toThrow();
  });

  it("counts as the seller's rate also when the store had it right", async () => {
    const s = await late({}, { tax_amount: "180.00" });
    s.settings.default_rate_bps = 1800;
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 1, failed: 0 });
    await s.same(NOVEMBER, 18000);
    s.settings.default_rate_bps = 500;
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 0, failed: 0 });
  });

  it("is never confused with GST of the seller's rates that happens to be as much", async () => {
    const s = seller({ default_rate_bps: 1800 });
    s.sell("a", booked("2026-11-20"), { tax_amount: "180.00" });
    await s.sync(NOVEMBER);
    s.settings.default_rate_bps = 500;
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 0, failed: 0 });
  });

  it("waits until every item has a rate", async () => {
    const s = seller();
    s.sell("a", booked("2026-11-20"), { tax_amount: "90.00" }, [{}, { sku: "MUG" }]);
    await s.sync(NOVEMBER);
    s.rate("tee", 1800);
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 0 });
    s.rate("mug", 1800);
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 1 });
    await s.same(NOVEMBER, 18000);
  });

  it("is also corrected when it came in by a correction, or between states", async () => {
    const s = await late({ gst_registered: false });
    s.settings.gst_registered = true;
    await s.sync(NOVEMBER);
    s.settings.default_rate_bps = 1800;
    // The store's tax was split as inside Kerala; the parcel goes to Goa.
    s.tables.orders![0]!.shipping_address_id = "goa";
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 1, failed: 0 });
    expect(s.find("a", "tax_fix_2")).toBeDefined();
    await s.same(NOVEMBER, 18000);
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 0, failed: 0 });
  });

  it.each([1800, 500])("ends as the sale would have been posted at %i, also when shipping gave some", async (bps) => {
    const amounts = { total_amount: "1000.00", shipping_amount: "900.00", tax_amount: "130.00" };
    const s = await late({}, amounts);
    const early = seller({ default_rate_bps: bps });
    early.sell("a", booked("2026-11-20"), amounts);
    await early.sync(NOVEMBER);
    s.settings.default_rate_bps = bps;
    await s.sync(NOVEMBER);
    for (const key of ["sales", "shipping_income", "gst_output_cgst", "gst_output_sgst"]) expect(s.balance(key), key).toBe(early.balance(key));
  });

  it("stays for returned orders, entries reversed by hand and sales before the registration", async () => {
    const s = seller();
    for (const id of ["back", "sale", "fixed", "early"]) s.sell(id, booked(id === "early" ? "2026-11-02" : "2026-11-20", id === "back" ? returned("2026-11-25") : {}), { tax_amount: "90.00" });
    await s.sync(NOVEMBER);
    await s.reverse("sale", "sale");
    s.settings.gst_registered_from = "2026-11-10";
    s.settings.default_rate_bps = 1800;
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 1, failed: 0 });
    await s.reverse("fixed", "tax_fix_1");
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 0, failed: 0 });
  });

  it("a return mirrors the sale with its correction", async () => {
    const s = await late();
    s.settings.default_rate_bps = 500;
    await s.sync(NOVEMBER);
    Object.assign(s.parcel("a-p0"), returned("2026-12-05"));
    await s.sync();
    await s.same(NOVEMBER, 5619);
    await s.same(DECEMBER, -5619);
    expect(s.lines("a", "rto")).toEqual([["accounts_receivable", 0, 118000, null], ["sales_returns", 112381, 0, null], ["gst_output_cgst", 2809, 0, "CGST"], ["gst_output_sgst", 2810, 0, "SGST"]]);
  });
});

describe("using the current rates for past orders", () => {
  const RETAX = { retax: true };

  it.each([
    ["up", 500, 1800, 18000],
    ["down", 1800, 500, 5619],
    ["to nothing", 1800, 0, 0],
    ["from nothing", 0, 1800, 18000],
  ])("moves GST of the seller's old rate %s, once, and only when asked", async (_name, before, after, total) => {
    const s = seller({ default_rate_bps: before });
    s.sell("a", booked("2026-11-20"));
    await s.sync(NOVEMBER);
    s.settings.default_rate_bps = after;
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 0, failed: 0 });
    expect(await s.sync(NOVEMBER, RETAX)).toMatchObject({ posted: 1, failed: 0 });
    expect(s.find("a", "tax_fix_1")).toMatchObject({ entry_date: "2026-11-20" });
    await s.same(NOVEMBER, total);
    expect(await s.sync(NOVEMBER, RETAX)).toMatchObject({ posted: 0, failed: 0 });
    // And back again.
    s.settings.default_rate_bps = before;
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 0 });
    expect(await s.sync(NOVEMBER, RETAX)).toMatchObject({ posted: 1, failed: 0 });
    expect(s.find("a", "tax_fix_2")).toBeDefined();
    await s.same(NOVEMBER);
  });

  it("repairs a default that came before its exception, and leaves equal orders alone", async () => {
    const s = seller({ default_rate_bps: 1800 });
    s.sell("tee", booked("2026-11-20"));
    s.sell("mug", booked("2026-11-20"), {}, [{ sku: "MUG" }]);
    await s.sync(NOVEMBER);
    s.rate("tee", 500);
    expect(await s.sync(NOVEMBER, RETAX)).toMatchObject({ posted: 1 });
    expect(s.find("mug", "tax_fix_1")).toBeUndefined();
    await s.same(NOVEMBER, 18000 + 5619);
  });

  it("changes only the split when only that differs", async () => {
    const s = seller({ default_rate_bps: 1800 });
    s.sell("a", booked("2026-11-20"));
    await s.sync(NOVEMBER);
    s.tables.orders![0]!.shipping_address_id = "goa";
    expect(await s.sync(NOVEMBER, RETAX)).toMatchObject({ posted: 1, failed: 0 });
    expect(s.lines("a", "tax_fix_1")).toEqual([["gst_output_cgst", 9000, 0, "CGST"], ["gst_output_sgst", 9000, 0, "SGST"], ["gst_output_igst", 0, 18000, "IGST"]]);
    await s.same(NOVEMBER, 18000);
  });

  it("leaves an order alone when one of its items has no rate", async () => {
    const s = seller();
    s.rate("tee", 1800);
    s.rate("mug", 1800);
    s.sell("a", booked("2026-11-20"), { tax_amount: "90.00" }, [{}, { sku: "MUG" }]);
    s.sell("store", booked("2026-11-20"), { tax_amount: "90.00" }, [{ sku: "NEW" }]);
    await s.sync(NOVEMBER);
    s.rate("tee", 500);
    s.rate("mug", null);
    expect(await s.sync(NOVEMBER, RETAX)).toMatchObject({ posted: 0, failed: 0 });
  });

  it("leaves returned orders, entries reversed by hand and sales before the registration alone", async () => {
    const s = seller({ default_rate_bps: 500 });
    for (const id of ["back", "sale", "fixed", "early", "open"]) s.sell(id, booked(id === "early" ? "2026-11-02" : "2026-11-20", id === "back" ? returned("2026-11-25") : {}));
    await s.sync(NOVEMBER);
    await s.reverse("sale", "sale");
    s.settings.default_rate_bps = 1200;
    s.settings.gst_registered_from = "2026-11-10";
    expect(await s.sync(NOVEMBER, RETAX)).toMatchObject({ posted: 2, failed: 0 });
    await s.reverse("fixed", "tax_fix_1");
    s.settings.default_rate_bps = 1800;
    expect(await s.sync(NOVEMBER, RETAX)).toMatchObject({ posted: 1, failed: 0 });
    expect(s.find("open", "tax_fix_2")).toBeDefined();
    expect([s.find("back", "tax_fix_1"), s.find("early", "tax_fix_1")]).toEqual([undefined, undefined]);
  });

  it("a later return mirrors the sale with all its corrections", async () => {
    const s = seller({ default_rate_bps: 1800 });
    s.sell("a", booked("2026-11-20"));
    await s.sync(NOVEMBER);
    s.settings.default_rate_bps = 500;
    await s.sync(NOVEMBER, RETAX);
    Object.assign(s.parcel("a-p0"), returned("2026-12-05"));
    await s.sync();
    await s.same(DECEMBER, -5619);
  });
});

describe("a rate of 0% is the seller's rate too", () => {
  it.each([
    ["a sale posted at it", 0, {}],
    ["a sale with only shipping", 0, { total_amount: "50.00", shipping_amount: "50.00" }],
    ["a sale posted before any rate", null, {}],
  ])("a later rate does not change %s", async (_name, first, extra) => {
    const s = seller({ default_rate_bps: first });
    s.sell("a", booked("2026-11-20"), extra);
    await s.sync(NOVEMBER);
    s.settings.default_rate_bps = 0;
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: first === null ? 1 : 0, failed: 0 });
    await s.same(NOVEMBER, 0);
    s.settings.default_rate_bps = 1800;
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 0, failed: 0 });
  });

  it("but a sale from before the registration is untaxed, not at 0%", async () => {
    const s = seller({ gst_registered: false, default_rate_bps: 0 });
    s.sell("a", booked("2026-11-20"));
    await s.sync(NOVEMBER);
    Object.assign(s.settings, { gst_registered: true, default_rate_bps: 1800 });
    expect(await s.sync(NOVEMBER)).toMatchObject({ posted: 1, failed: 0 });
    await s.same(NOVEMBER, 18000);
  });
});

describe("reversing a sale by hand", () => {
  it("takes its added tax out too, on the same day, and nothing else", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T06:30:00Z"));
    const s = seller();
    s.setCosts(["2000-01-01", 5000]);
    s.sell("a", booked("2026-12-10"), { tax_amount: "90.00" });
    await s.sync();
    s.rate("tee", 1800);
    await s.sync();
    await s.reverse("a", "sale");
    const reversals = () => s.tables.journal_entries!.filter((row) => row.source_type === "reversal");
    expect(reversals().map((row) => row.reversal_of).sort()).toEqual([s.find("a", "sale")!.id, s.find("a", "tax_fix_1")!.id].sort());
    expect(new Set(reversals().map((row) => row.entry_date))).toEqual(new Set(["2026-12-20"]));
    for (const key of ["gst_output_cgst", "gst_output_sgst", "accounts_receivable", "sales"]) expect(s.balance(key), key).toBe(0);
    expect(s.balance("cogs")).toBe(5000);
    expect(await s.sync()).toMatchObject({ posted: 0, failed: 0 });
  });

  it("leaves a tax correction that was reversed before as it is, and does not take the sale out with it", async () => {
    const s = seller();
    s.sell("a", booked("2026-12-10"));
    await s.sync();
    s.rate("tee", 1800);
    await s.sync();
    await s.reverse("a", "tax_fix_1");
    expect(s.balance("sales")).toBe(-118000);
    await s.reverse("a", "sale");
    expect(s.tables.journal_entries!.filter((row) => row.source_type === "reversal")).toHaveLength(2);
    expect(s.balance("sales")).toBe(0);
  });

  it("still takes the tax out when the sale was reversed first, on the day of that", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T06:30:00Z"));
    const s = seller();
    s.sell("a", booked("2026-12-10"));
    await s.sync();
    s.rate("tee", 1800);
    await s.sync();
    await s.reverse("a", "sale");
    const fix = s.find("a", "tax_fix_1")!.id;
    s.tables.journal_entries = s.tables.journal_entries!.filter((row) => row.reversal_of !== fix);
    vi.setSystemTime(new Date("2026-12-24T06:30:00Z"));
    await s.reverse("a", "sale");
    expect(s.tables.journal_entries!.find((row) => row.reversal_of === fix)).toMatchObject({ entry_date: "2026-12-20" });
  });
});

it("a registered seller from the first visit to books that agree with the GST drafts", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-25T06:30:00Z"));
  const s = seller();
  s.tables.accounting_settings = [];
  s.tables.gst_registrations = [];
  s.sell("november", booked("2026-11-10"));
  s.sell("two-items", booked("2026-11-12"), { total_amount: "1999.00", shipping_amount: "49.00", shipping_address_id: "goa" }, [{ unit_price: "999.00" }, { sku: "MUG", unit_price: "333.00", quantity: 3 }]);
  s.sell("back-later", booked("2026-11-20"));
  s.sell("december", booked("2026-12-10", { payment_mode: "COD", cod_amount: "1180.00" }));
  s.sell("no-state", booked("2026-12-11"), { shipping_address_id: "nowhere" });
  s.sell("no-rate", booked("2026-12-12"), {}, [{ sku: "NEW" }]);
  /** Runs the jobs that wait, as the drain does. */
  const drain = async () => {
    const totals = { ran: 0, posted: 0, failed: 0 };
    for (let job; (job = s.tables.background_jobs?.find((row) => row.status === "QUEUED")); totals.ran += 1) {
      Object.assign(job, { status: "RUNNING", locked_at: new Date().toISOString() });
      expect(await runLedgerUpdateJob(s.supabase, { id: job.id as string, organizationId: ORG, lockedAt: job.locked_at as string })).toBe("finished");
      job.status = "SUCCEEDED";
      const { posted = 0, failed = 0 } = s.tables.accounting_settings![0]!.update_state as { posted?: number; failed?: number };
      totals.posted += posted;
      totals.failed += failed;
    }
    return totals;
  };

  // First visit: nothing runs until the question is answered.
  expect(await queueLedgerUpdate(s.supabase, ORG)).toMatchObject({ queued: false });
  await saveAccountingSettings(s.supabase, ORG, { taxInclusive: true });
  expect(await drain()).toMatchObject({ ran: 0 });
  expect(s.tables.journal_entries ?? []).toEqual([]);

  await saveAccountingSettings(s.supabase, ORG, { gstRegistered: true, gstin: "32ABCDE1234F1Z5" });
  expect(await drain()).toMatchObject({ ran: 1, failed: 0 });
  expect((await s.gst(NOVEMBER)).books).toEqual({ cgstPaise: 0, sgstPaise: 0, igstPaise: 0 });

  // The product rates come later, and so does a return.
  Object.assign(s.parcel("back-later-p0"), returned("2026-12-05"));
  await saveItems(s.supabase, ORG, { appliesFrom: "today", items: [{ itemKey: "s:tee", title: "Tee", sku: "TEE", rateBps: 500 }, { itemKey: "s:mug", title: "Mug", sku: "MUG", rateBps: 1800 }] }, "user-1");
  // GST for five sales, and the return. The product without a rate stays as it is.
  expect(await drain()).toEqual({ ran: 1, posted: 6, failed: 0 });
  await s.same(NOVEMBER);
  expect((await s.gst(NOVEMBER)).books).toMatchObject({ cgstPaise: 5618, sgstPaise: 5620 });
  /** The books hold the tax of an order without a delivery state too; the draft leaves it out. */
  const noState = 5619;
  const december = await s.gst(DECEMBER);
  expect(december.missing).toEqual({ place_of_supply: 1, tax_rate: 1 });
  expect(december.books).toEqual({ ...december.draft, igstPaise: december.draft.igstPaise + noState });

  // New orders have their GST from the start.
  s.sell("new", booked("2026-12-24"), { total_amount: "1999.00", shipping_amount: "49.00", shipping_address_id: "goa" }, [{ unit_price: "999.00" }, { sku: "MUG", unit_price: "333.00", quantity: 3 }]);
  await queueLedgerUpdate(s.supabase, ORG);
  expect(await drain()).toEqual({ ran: 1, posted: 2, failed: 0 });
  const { payload } = await computeGstReturn(s.supabase, ORG, { type: "GSTR3B", month: 12, year: 2026 });
  if (!("outwardTaxable" in payload)) throw new Error("not a draft");
  const { cgstPaise, sgstPaise, igstPaise } = payload.outwardTaxable;
  expect((await s.gst(DECEMBER)).books).toEqual({ cgstPaise, sgstPaise, igstPaise: igstPaise + noState });
  expect(igstPaise).toBeGreaterThan(0);

  await queueLedgerUpdate(s.supabase, ORG);
  expect(await drain()).toEqual({ ran: 1, posted: 0, failed: 0 });
});

it("the drafts say how many sales have no GST in the books", async () => {
  const s = seller();
  s.rate("mug", 500);
  s.sell("none", booked("2026-12-10"));
  s.sell("no-state", booked("2026-12-10"), { shipping_address_id: "nowhere" });
  s.sell("channel", booked("2026-12-10"), { tax_amount: "180.00" });
  s.sell("rated", booked("2026-12-10"), {}, [{ sku: "MUG" }]);
  s.sell("back", booked("2026-12-10", returned("2026-12-20")));
  s.sell("last-month", { booked_at: "2026-11-20" + NOON, ...returned("2026-12-20") });
  const { payload } = await computeGstReturn(s.supabase, ORG, { type: "GSTR3B", month: 12, year: 2026 });
  expect(payload).toMatchObject({ missing: { tax_rate: 4, place_of_supply: 1 }, ordersUntaxed: 2 });
});
