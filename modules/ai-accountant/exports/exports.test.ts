import { afterEach, describe, expect, it, vi } from "vitest";
import { UTF8_BOM } from "@/lib/csv";
import { readWorkbook } from "@/lib/xlsx/read";
import { buildTallyXml, tallyGroup } from "@/modules/ai-accountant/exports/tally";
import { buildExport, createExport, serializeExport, type ExportKind } from "@/modules/ai-accountant/exports/run";
import { listExpenses } from "@/modules/ai-accountant/expenses";
import { listPurchases } from "@/modules/ai-accountant/purchases";
import { fakeDb } from "@/modules/ai-accountant/fake-db.testkit";

describe("Tally XML", () => {
  it("writes masters and balanced journal vouchers with Tally sign convention", () => {
    const xml = buildTallyXml({
      company: "Acme & Co",
      ledgers: [
        { name: "Bank", type: "ASSET", key: "bank" },
        { name: "Sales", type: "REVENUE", key: "sales" },
      ],
      vouchers: [
        {
          number: "PB-1",
          date: "2026-10-05",
          narration: "Sale <#1>",
          lines: [
            { ledger: "Bank", debitPaise: 11850, creditPaise: 0 },
            { ledger: "Sales", debitPaise: 0, creditPaise: 11850 },
          ],
        },
      ],
    });
    expect(xml).toContain("<SVCURRENTCOMPANY>Acme &amp; Co</SVCURRENTCOMPANY>");
    expect(xml).toContain('<LEDGER NAME="Bank" ACTION="Create">');
    expect(xml).toContain("<PARENT>Bank Accounts</PARENT>");
    expect(xml).toContain("<DATE>20261005</DATE>");
    expect(xml).toContain("<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-118.50</AMOUNT>");
    expect(xml).toContain("<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>118.50</AMOUNT>");
    expect(xml).toContain("Sale &lt;#1&gt;");
  });

  it("maps groups", () => {
    expect(tallyGroup({ name: "x", type: "LIABILITY", key: "gst_output_igst" })).toBe("Duties & Taxes");
    expect(tallyGroup({ name: "x", type: "EXPENSE", key: "rent" })).toBe("Indirect Expenses");
    expect(tallyGroup({ name: "x", type: "EXPENSE", key: "shipping_expense" })).toBe("Direct Expenses");
    expect(tallyGroup({ name: "x", type: "EXPENSE", key: "cod_shortfall" })).toBe("Direct Expenses");
  });
});

describe("buildExport", () => {
  const period = { from: "2026-12-01", to: "2026-12-31", label: "Dec" };
  const text = async (db: ReturnType<typeof fakeDb>, kind: ExportKind) => JSON.stringify(await buildExport(db.supabase, "org-1", kind, period));

  it("statements with a profit say when product costs are missing", async () => {
    const db = fakeDb({ accounting_cost_coverage: [{ orders: 3, costed: 1 }] });
    for (const kind of ["PNL", "CASHFLOW", "BALANCE"] as const) expect(await text(db, kind)).toContain("Product costs are missing for 2 of 3 orders");
  });

  it("GST drafts say how many orders are left out", async () => {
    const db = fakeDb({
      accounting_settings: [{ organization_id: "org-1", gst_registered: true }],
      gst_registrations: [{ organization_id: "org-1", gstin: "32ABCDE1234F1Z5", state_code: "32" }],
      shipments: [{ id: "s", organization_id: "org-1", order_id: "o", status: "BOOKED", booked_at: "2026-12-05T06:00:00Z", updated_at: "2026-12-05T06:00:00Z" }],
      addresses: [{ id: "a", organization_id: "org-1", state: "Kerala" }],
      orders: [{ id: "o", organization_id: "org-1", total_amount: "100.00", shipping_address_id: "a" }],
    });
    for (const kind of ["GSTR1", "GSTR3B"] as const) expect(await text(db, kind)).toContain("Orders left out of this draft, no GST rate: 1");
  });

  it("the COD sheet holds every row", async () => {
    const db = fakeDb({ cod_reconciliations: Array.from({ length: 1300 }, (_, i) => ({ id: `r${i}`, organization_id: "org-1", status: "UNMATCHED" })) });
    const built = await buildExport(db.supabase, "org-1", "COD", period);
    expect("sheets" in built && built.sheets[0]!.rows).toHaveLength(1301);
  });
});

describe("long exports", () => {
  const period = { from: "2026-12-01", to: "2026-12-31", label: "Dec" };
  const rowsOf = async (db: ReturnType<typeof fakeDb>, kind: ExportKind) => {
    const built = await buildExport(db.supabase, "org-1", kind, period);
    return "sheets" in built ? built.sheets[0]!.rows : built.xml;
  };
  /** Entry numbers run against the dates. */
  const journal = (entries: number) =>
    fakeDb({
      journal_entries: Array.from({ length: entries }, (_, i) => ({
        id: `e${i}`, organization_id: "org-1", entry_number: entries - i, entry_date: i % 2 ? "2026-12-20" : "2026-12-05", memo: "m", source_type: "order",
        journal_lines: [{ debit_paise: 100, credit_paise: 0, ledger_accounts: { code: "1", name: "Bank" } }],
      })),
    });

  it("the journal and Tally hold every entry, oldest first", async () => {
    const db = journal(20_500);
    const rows = (await rowsOf(db, "JOURNAL")) as unknown[][];
    expect(rows).toHaveLength(20_501);
    const order = rows.slice(1).map((row) => `${row[1]} ${String(row[0]).padStart(6, "0")}`);
    expect(order).toEqual([...order].sort());
    expect(new Set(order).size).toBe(20_500);
    expect(((await rowsOf(db, "TALLY")) as string).match(/<VOUCHERNUMBER>/g)).toHaveLength(20_500);
  }, 60_000);

  it("the expenses sheet holds every expense", async () => {
    const db = fakeDb({
      expenses: Array.from({ length: 1300 }, (_, i) => ({ id: `e${i}`, organization_id: "org-1", incurred_on: "2026-12-05", category: "rent", amount_paise: 100, tax_paise: 0 })),
    });
    expect(await rowsOf(db, "EXPENSES")).toHaveLength(1301);
  });

  it("a failed read fails the export", async () => {
    for (const [kind, table] of [["JOURNAL", "journal_entries"], ["EXPENSES", "expenses"], ["TALLY", "ledger_accounts"]] as const) {
      await expect(buildExport(fakeDb({}, { fail: (call) => call.table === table && call.kind === "read" }).supabase, "org-1", kind, period), kind).rejects.toThrow();
    }
  });
});

describe("expense and purchase lists", () => {
  const period = { from: "2026-12-01", to: "2026-12-31" };

  it("show the latest 500 with the count and total of all", async () => {
    const all = <T extends object>(row: T) => Array.from({ length: 1200 }, (_, i) => ({ id: String(i).padStart(4, "0"), organization_id: "org-1", ...row }));
    const db = fakeDb({
      expenses: all({ incurred_on: "2026-12-05", category: "rent", amount_paise: 100 }),
      purchase_invoices: all({ invoice_date: "2026-12-05", total_paise: 118, itc_eligible: true, cgst_paise: 9, sgst_paise: 9, igst_paise: 0 }),
    });
    const expenses = await listExpenses(db.supabase, "org-1", period);
    expect(expenses).toMatchObject({ count: 1200, totalPaise: 120_000, byCategory: { rent: 120_000 } });
    expect(expenses.expenses).toHaveLength(500);
    const purchases = await listPurchases(db.supabase, "org-1", period);
    expect(purchases).toMatchObject({ count: 1200, totalPaise: 1200 * 118, itcPaise: 1200 * 18 });
    expect(purchases.purchases).toHaveLength(500);
  });
});

describe("createExport", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const request = { kind: "EXPENSES", format: "CSV", from: "2026-12-01", to: "2026-12-31" };
  const shop = (fail: (call: { table: string; kind: string }) => boolean) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const db = fakeDb(
      { accounting_exports: [] },
      {
        fail: (call) => {
          const rows = db.tables.accounting_exports!;
          // The same id in another workspace must stay as it is.
          if (call.table === "accounting_exports" && call.kind === "update" && rows.length === 1) rows.push({ id: rows[0]!.id, organization_id: "org-2", status: "READY" });
          return fail(call);
        },
      }
    );
    return db;
  };

  it("fails when the file cannot be recorded, and touches only its own workspace", async () => {
    let updates = 0;
    const db = shop(({ table, kind }) => table === "accounting_exports" && kind === "update" && (updates += 1) === 1);
    await expect(createExport(db.supabase, "org-1", request, "u")).rejects.toThrow();
    const [own, other] = db.tables.accounting_exports!;
    expect(other).toMatchObject({ organization_id: "org-2", status: "READY" });
    expect(own).toMatchObject({ organization_id: "org-1", status: "FAILED" });
  });

  it("records the file on its own row only", async () => {
    const db = shop(() => false);
    await createExport(db.supabase, "org-1", request, "u");
    const [own, other] = db.tables.accounting_exports!;
    expect(own).toMatchObject({ status: "READY", file_path: expect.stringContaining("org-1/exports/") });
    expect(other).not.toHaveProperty("file_path");
  });

  it("logs when a failure cannot be recorded", async () => {
    const db = shop(({ table, kind }) => (table === "accounting_exports" && kind === "update") || (table === "expenses" && kind === "read"));
    await expect(createExport(db.supabase, "org-1", request, "u")).rejects.toThrow("The export failed.");
    expect(vi.mocked(console.error).mock.calls.flat().map(String).join()).toContain("ai_accountant.export_status_failed");
  });
});

describe("serializeExport", () => {
  const built = { sheets: [{ name: "A", rows: [["h1", "h2"], ["x", 1.5]] }, { name: "B", rows: [["only"]] }] };

  it("produces XLSX with every sheet", async () => {
    const file = await serializeExport(built, "XLSX");
    const sheets = await readWorkbook(file.bytes);
    expect(sheets.map((s) => s.name)).toEqual(["A", "B"]);
  });

  it("produces CSV with a BOM and section titles for multi-sheet exports", async () => {
    const file = await serializeExport(built, "CSV");
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(file.bytes);
    expect(text.startsWith(UTF8_BOM + "A\r\nh1,h2")).toBe(true);
    expect(text).toContain("B\r\nonly");
  });

  it("rejects mismatched formats", async () => {
    await expect(serializeExport(built, "XML")).rejects.toThrow();
    await expect(serializeExport({ xml: "<x/>" }, "CSV")).rejects.toThrow();
  });
});
