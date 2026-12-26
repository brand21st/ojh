import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const migration = readFileSync("supabase/migrations/20261227180000_one_invoice_per_payment.sql", "utf8");
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create table payments(id uuid primary key, organization_id uuid, razorpay_payment_id text, razorpay_invoice_id text);
    create table invoices(id uuid primary key default gen_random_uuid(), organization_id uuid, payment_id uuid references payments(id) on delete set null,
      razorpay_invoice_id text, created_at timestamptz default now());
    insert into payments values
      ('${id(1)}', '${id(91)}', 'pay_1', null), ('${id(2)}', '${id(91)}', 'pay_2', 'inv_2'),
      ('${id(3)}', '${id(91)}', 'pay_3', null), ('${id(4)}', '${id(92)}', 'pay_4', null);
    insert into invoices(id, organization_id, razorpay_invoice_id, created_at) values
      ('${id(11)}', '${id(91)}', 'pay_1', '2026-12-01'),
      ('${id(12)}', '${id(91)}', 'inv_2', '2026-12-02'),
      ('${id(13)}', '${id(91)}', 'pay_3', '2026-12-04'),
      ('${id(14)}', '${id(91)}', 'pay_3', '2026-12-03'),
      ('${id(15)}', '${id(91)}', 'pay_4', '2026-12-05'),
      ('${id(16)}', '${id(91)}', null, '2026-12-06');`);
  await db.exec(migration);
  // Safe to run again.
  await db.exec(migration);
}, 30000);
afterAll(async () => { await db?.close(); });

it("links old invoices to their payment and keeps every one of them", async () => {
  const { rows } = await db.query<{ id: string; payment_id: string | null }>("select id, payment_id from invoices order by id");
  expect(rows).toEqual([
    { id: id(11), payment_id: id(1) },
    { id: id(12), payment_id: id(2) },
    { id: id(13), payment_id: null },
    { id: id(14), payment_id: id(3) },
    { id: id(15), payment_id: null },
    { id: id(16), payment_id: null },
  ]);
});

it("refuses a second invoice for a payment, and skips it quietly the way the app asks", async () => {
  const again = `insert into invoices(organization_id, payment_id) values ('${id(91)}', '${id(1)}')`;
  await expect(db.exec(again)).rejects.toThrow(/invoices_payment_id_uidx/);
  const skipped = await db.query(`${again} on conflict (payment_id) do nothing returning id`);
  expect(skipped.rows).toEqual([]);
});
