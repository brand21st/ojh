import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAssistantTool } from "@/modules/ai-accountant/assistant/tools";
import { DEFAULT_CHART } from "@/modules/ai-accountant/chart";
import { fakeDb, type Row } from "@/modules/ai-accountant/fake-db.testkit";
import { loadOverview } from "@/modules/ai-accountant/overview";
import { cashflow, profitAndLoss } from "@/modules/ai-accountant/reports/service";
import { loadAccountingWorkspace } from "@/modules/ai-accountant/settings";

const ORG = "org-1";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 1 January in India, still December in UTC.
  vi.setSystemTime(new Date("2026-12-31T19:00:00Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const gst = (month: string) => ({ state: "idle", gst: { month, payablePaise: 1865000, ordersMissingRate: 12, ordersLeftOut: 15, ordersUntaxed: 9 } });

function books(settings: Row = {}, fail?: (call: { table: string; kind: string }) => boolean) {
  const total = (key: string, debit: number, credit = 0): Row => {
    const { code, name, type } = DEFAULT_CHART.find((account) => account.key === key)!;
    return { code, name, type, system_key: key, debit_paise: debit, credit_paise: credit };
  };
  return fakeDb(
    {
      accounting_settings: [{ organization_id: ORG, gst_registered: true, default_rate_bps: null, last_synced_at: "2026-12-31T00:40:00Z", update_state: gst("2027-01"), ...settings }],
      accounting_account_totals: [
        total("sales", 0, 1000), total("cogs", 300), total("shipping_expense", 100), total("cod_commission", 20), total("cod_shortfall", 25), total("packaging", 30), total("rent", 50),
      ],
      accounting_cost_coverage: [{ orders: 3, costed: 1 }],
      accounting_cod_outstanding: [{ bucket: "30+", parcels: 2, amount_paise: 900 }],
      accounting_items_todo: [{ items: 9, items_missing_cost: 6, orders_missing_cost: 398, items_missing_rate: 4 }],
      gst_registrations: [{ organization_id: ORG, gstin: "32ABCDE1234F1Z5", state_code: "32" }],
      cod_reconciliations: ["NEEDS_REVIEW", "UNMATCHED", "RECONCILED", "WRITTEN_OFF"].map((status) => ({ organization_id: ORG, status })),
    },
    { fail }
  );
}

describe("loadOverview", () => {
  it("shows this month's profit parts with how complete they are", async () => {
    const db = books();
    const overview = await loadOverview(db.supabase, ORG);
    expect(overview).toEqual({
      period: { from: "2027-01-01", to: "2027-01-31", label: expect.stringContaining("2027") },
      lastSyncedAt: "2026-12-31T00:40:00Z",
      pnl: {
        revenuePaise: 1000, productCostPaise: 300, postagePaise: 100, codFeesPaise: 20, codUnpaidPaise: 25, otherCostPaise: 80, netProfitPaise: 475,
        coverage: { orders: 3, costed: 1 },
        completeness: "INCOMPLETE",
        notes: [
          "Product costs are missing for 2 of 3 orders, so your real profit is lower.",
          "Your profit may be too high because 9 orders have no GST rate.",
          "COD fees are not all counted yet, so your real profit may be a little lower.",
        ],
      },
      cod: {
        totalPaise: 900, parcels: 2, over30Paise: 900,
        buckets: [{ bucket: "0-15", parcels: 0, amountPaise: 0 }, { bucket: "16-30", parcels: 0, amountPaise: 0 }, { bucket: "30+", parcels: 2, amountPaise: 900 }],
        needsReview: 2,
      },
      gst: { registered: true, answered: true, payablePaise: 1865000, ordersMissingRate: 12, ordersLeftOut: 15, ordersUntaxed: 9 },
      todo: { itemsMissingCost: 6, ordersCovered: 398, itemsMissingRate: 4 },
    });
    expect(db.rpcs.find((call) => call.name === "accounting_cost_coverage")!.args).toEqual({ p_org: ORG, p_from: "2027-01-01", p_to: "2027-01-31" });
    expect(db.rpcs.find((call) => call.name === "accounting_items_todo")!.args).toEqual({ p_org: ORG, p_since: "2026-10-03" });
  });

  it("says when the books were never updated", async () => {
    expect((await loadOverview(books({ last_synced_at: null }).supabase, ORG)).lastSyncedAt).toBeNull();
  });

  it("warns about COD fees only while COD waits for a payment report", async () => {
    const db = books();
    db.tables.accounting_cod_outstanding = [];
    expect((await loadOverview(db.supabase, ORG)).pnl.notes).toEqual([expect.stringContaining("Product costs"), expect.stringContaining("GST rate")]);
    const loss = books();
    loss.tables.accounting_account_totals = loss.tables.accounting_account_totals!.filter((row) => row.system_key !== "sales");
    expect((await loadOverview(loss.supabase, ORG)).pnl.notes).toContain("COD fees are not all counted yet, so your real loss may be a little bigger.");
  });

  it("does not show a GST estimate from last month", async () => {
    const { gst: shown } = await loadOverview(books({ update_state: gst("2026-12") }).supabase, ORG);
    expect(shown).toEqual({ registered: true, answered: true, payablePaise: null, ordersMissingRate: 0, ordersLeftOut: 0, ordersUntaxed: 0 });
  });

  it.each([false, null])("shows no GST amount when registration is %s", async (registered) => {
    const { gst: shown } = await loadOverview(books({ gst_registered: registered }).supabase, ORG);
    expect(shown).toEqual({ registered, answered: registered === false, payablePaise: null, ordersMissingRate: 0, ordersLeftOut: 0, ordersUntaxed: 0 });
  });

  it("a Yes without a GSTIN is not an answer yet", async () => {
    const db = books();
    db.tables.gst_registrations = [];
    expect((await loadOverview(db.supabase, ORG)).gst).toMatchObject({ registered: true, answered: false, payablePaise: null });
  });

  it("asks for no item rates when unregistered or a default rate is set", async () => {
    expect((await loadOverview(books({ gst_registered: false }).supabase, ORG)).todo.itemsMissingRate).toBe(0);
    expect((await loadOverview(books({ default_rate_bps: 0 }).supabase, ORG)).todo.itemsMissingRate).toBe(0);
  });

  it("a failed read never shows as zero", async () => {
    for (const table of ["accounting_settings", "gst_registrations", "accounting_item_costs", "accounting_account_totals", "accounting_cost_coverage", "accounting_cod_outstanding", "accounting_items_todo", "cod_reconciliations"]) {
      await expect(loadOverview(books({}, (call) => call.table === table && call.kind === "read").supabase, ORG), table).rejects.toThrow();
    }
  });
});

describe("loadAccountingWorkspace", () => {
  it("costs are ready once an item has one", async () => {
    const db = books();
    expect((await loadAccountingWorkspace(db.supabase, ORG)).setup.costsReady).toBe(false);
    db.tables.accounting_item_costs = [{ organization_id: ORG, item_key: "v:1" }];
    expect((await loadAccountingWorkspace(db.supabase, ORG)).setup.costsReady).toBe(true);
  });
});

describe("reports", () => {
  const year = { from: "2026-04-01", to: "2027-03-31", label: "FY" };

  it("profit and loss reads the coverage of its own period once", async () => {
    const db = books();
    const report = await profitAndLoss(db.supabase, ORG, year);
    expect(report).toMatchObject({ completeness: "INCOMPLETE", coverage: { orders: 3, costed: 1 }, notes: [expect.stringContaining("2 of 3 orders")] });
    expect(report.series).toHaveLength(12);
    expect(db.rpcs.filter((call) => call.name === "accounting_cost_coverage")).toEqual([
      { name: "accounting_cost_coverage", args: { p_org: ORG, p_from: "2026-04-01", p_to: "2027-03-31" } },
    ]);
  });

  it("cash flow carries the same warning with its profit", async () => {
    expect(await cashflow(books().supabase, ORG, year)).toMatchObject({ netProfitPaise: 475, completeness: "INCOMPLETE", notes: [expect.stringContaining("2 of 3")] });
  });
});

describe("assistant tools", () => {
  const ask = async (db: ReturnType<typeof books>, name: string, args: Row = {}) => {
    const answer = await runAssistantTool(db.supabase, ORG, name, JSON.stringify(args));
    return answer.ok ? JSON.parse(answer.result!) : answer;
  };

  it("get_books_status returns the overview with its warnings", async () => {
    expect(await ask(books(), "get_books_status")).toMatchObject({ pnl: { completeness: "INCOMPLETE", notes: [expect.any(String), expect.stringContaining("GST rate"), expect.stringContaining("COD fees")] }, cod: { over30Paise: 900 } });
  });

  it("list_top_expenses adds up every expense and finds the largest of all", async () => {
    const db = books();
    db.tables.expenses = Array.from({ length: 2300 }, (_, i) => ({
      id: `e${String(i).padStart(4, "0")}`, organization_id: ORG, incurred_on: i ? "2026-12-20" : "2026-12-01", category: i ? "rent" : "packaging", amount: i ? 1 : 90, amount_paise: i ? 100 : 9000, deleted_at: null,
    }));
    expect(await ask(db, "list_top_expenses", { from: "2026-12-01", to: "2026-12-31" })).toMatchObject({
      totalPaise: 2299 * 100 + 9000, byCategory: { rent: 229900, packaging: 9000 }, expenseCount: 2300, top: { 0: { amountPaise: 9000 }, length: 10 },
    });
  });

  it("get_gst_summary says how many orders are left out", async () => {
    const db = books();
    Object.assign(db.tables, {
      gst_registrations: [{ organization_id: ORG, gstin: "32ABCDE1234F1Z5", state_code: "32" }],
      shipments: ["a", "b"].map((id) => ({ id, organization_id: ORG, order_id: id, status: "BOOKED", booked_at: "2026-12-05T06:00:00Z", updated_at: "2026-12-05T06:00:00Z", shipping_address_id: id })),
      addresses: [{ id: "a", organization_id: ORG, state: "Kerala" }, { id: "b", organization_id: ORG, state: "?" }],
      orders: ["a", "b"].map((id) => ({ id, organization_id: ORG, total_amount: "100.00" })),
    });
    expect(await ask(db, "get_gst_summary", { month: 12, year: 2026 })).toMatchObject({ missing: { tax_rate: 1, place_of_supply: 1 }, ordersLeftOut: 2 });
  });

  it("get_cod_status adds COD outstanding and hides nothing that needs review", async () => {
    const db = books();
    const recent = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}`, organization_id: ORG, status: "RECONCILED", created_at: "2026-12-30T00:00:00Z" }));
    db.tables.cod_reconciliations = [...recent, { id: "old", organization_id: ORG, status: "UNMATCHED", reason: "missing_shipment", expected_cod: null, reported_cod: 10, created_at: "2026-11-01T00:00:00Z" }];
    expect(await ask(db, "get_cod_status")).toMatchObject({
      outstanding: { totalPaise: 900, parcels: 2 },
      summary: { RECONCILED: 300, UNMATCHED: 1 },
      needsAttention: [{ status: "UNMATCHED", reason: "missing_shipment" }],
      needsAttentionCount: 1,
    });
  });

  it("a failed read is an error, not a zero", async () => {
    expect(await ask(books({}, (call) => call.table === "accounting_cod_outstanding"), "get_cod_status")).toMatchObject({ ok: false });
  });
});
