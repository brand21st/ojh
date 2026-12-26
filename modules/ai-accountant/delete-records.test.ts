import { expect, it } from "vitest";
import { deleteExpense } from "@/modules/ai-accountant/expenses";
import { fakeDb } from "@/modules/ai-accountant/fake-db.testkit";
import { deletePurchase } from "@/modules/ai-accountant/purchases";

const ORG = "org-1";

it.each([
  ["expenses", deleteExpense, "Could not delete the expense."],
  ["purchase_invoices", deletePurchase, "Could not delete the purchase."],
])("a failed delete in %s is reported and not logged as done", async (table, remove, message) => {
  let broken = true;
  const db = fakeDb({ [table]: [{ id: "r1", organization_id: ORG, deleted_at: null }] }, { fail: (step) => broken && step.table === table && step.kind === "update" });
  await expect(remove(db.supabase, ORG, "r1", "user-1")).rejects.toThrow(message);
  expect(db.tables.accounting_audit_logs ?? []).toEqual([]);
  broken = false;
  await expect(remove(db.supabase, ORG, "r1", "user-1")).resolves.toEqual({ id: "r1", deleted: true });
  expect(db.tables[table]![0]!.deleted_at).toEqual(expect.any(String));
});
