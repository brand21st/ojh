import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExpense, deleteExpense, updateExpense } from "@/modules/ai-accountant/expenses";
import { fakeDb, type Row } from "@/modules/ai-accountant/fake-db.testkit";
import { books, ORG } from "@/modules/ai-accountant/ledger/books.testkit";
import { reverseEntry } from "@/modules/ai-accountant/ledger/post";
import { createPurchase, deletePurchase, updatePurchase } from "@/modules/ai-accountant/purchases";
import { attachReceipt } from "@/modules/ai-accountant/receipts";

const expense = (extra: Row = {}) => ({ incurredOn: "2026-11-05", category: "rent", amountPaise: 50_000, ...extra });
const purchase = (extra: Row = {}) => ({ vendorName: "Mill", invoiceDate: "2026-11-05", taxablePaise: 50_000, category: "rent", ...extra });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T06:30:00Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const KINDS = [
  ["expense", "expenses", expense, createExpense, updateExpense, deleteExpense],
  ["purchase", "purchase_invoices", purchase, createPurchase, updatePurchase, deletePurchase],
] as const;

describe.each(KINDS)("an %s", (_name, table, input, create, update, remove) => {
  const rent = (s: ReturnType<typeof books>) => {
    const months: Record<string, number> = {};
    for (const line of s.tables.journal_lines ?? []) {
      if ((line.ledger_accounts as Row).system_key !== "rent") continue;
      const month = String(s.tables.journal_entries!.find((entry) => entry.id === line.entry_id)!.entry_date).slice(0, 7);
      months[month] = (months[month] ?? 0) + Number(line.debit_paise) - Number(line.credit_paise);
    }
    return months;
  };

  it("deleted later leaves nothing behind in its own month", async () => {
    const s = books();
    const { id } = await create(s.supabase, ORG, input(), "user-1");
    await remove(s.supabase, ORG, id, "user-1");
    expect(rent(s)).toEqual({ "2026-11": 0 });
  });

  it("edited later changes its own month only", async () => {
    const s = books();
    const { id } = await create(s.supabase, ORG, input(), "user-1");
    vi.setSystemTime(new Date("2026-12-21T06:30:00Z"));
    await update(s.supabase, ORG, id, input({ amountPaise: 60_000, taxablePaise: 60_000 }), "user-1");
    expect(rent(s)).toEqual({ "2026-11": 60_000 });
  });

  it("reversed by hand in the Ledger is taken out today", async () => {
    const s = books();
    await create(s.supabase, ORG, input(), "user-1");
    await reverseEntry(s.supabase, ORG, s.tables.journal_entries![0]!.id as string, "user-1");
    expect(rent(s)).toEqual({ "2026-11": 50_000, "2026-12": -50_000 });
  });

  it("that cannot be posted is withdrawn in its own workspace only", async () => {
    const tables: Record<string, Row[]> = { [table]: [] };
    const db = fakeDb(tables, {
      rpc: {
        accounting_post_entry: () => {
          tables[table]!.push({ ...tables[table]![0], organization_id: "org-2" });
          return { data: null, error: { message: "refused" } };
        },
      },
    });
    await expect(create(db.supabase, ORG, input(), "user-1")).rejects.toThrow("Could not post");
    expect(tables[table]!.map((row) => [row.organization_id, Boolean(row.deleted_at)])).toEqual([[ORG, true], ["org-2", false]]);
  });

  it("that cannot be read is an error, not missing", async () => {
    const db = fakeDb({ [table]: [{ id: "r1", organization_id: ORG, deleted_at: null }] }, { fail: (step) => step.table === table && step.kind === "read" });
    const receipt = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "bill.pdf");
    for (const action of [
      () => remove(db.supabase, ORG, "r1", "user-1"),
      () => update(db.supabase, ORG, "r1", input(), "user-1"),
      () => attachReceipt(db.supabase, ORG, { table, id: "r1" }, receipt),
    ]) {
      await expect(action()).rejects.toThrow("Please try again");
    }
  });
});
