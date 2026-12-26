/** Real PostgreSQL (in-process PGlite) check of who may read and write pincode_directory. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

let db: PGlite;
const as = (role: string, sql: string) =>
  db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}`);
    return tx.query(sql);
  });

beforeAll(async () => {
  db = new PGlite();
  await db.exec("create role anon; create role authenticated; create role service_role bypassrls;");
  const sql = readFileSync("supabase/migrations/20261227160000_pincode_directory.sql", "utf8");
  await db.exec(sql);
  await db.exec(sql);
});
afterAll(() => db.close());

it("only the server reads and writes it, and only real PIN shapes fit", async () => {
  const insert = (pin: string) =>
    as("service_role", `insert into public.pincode_directory (pincode, found, states) values ('${pin}', true, '{Kerala}')`);
  await insert("673001");
  expect((await as("service_role", "select found, states from public.pincode_directory")).rows).toEqual([
    { found: true, states: ["Kerala"] },
  ]);
  await expect(insert("Rahul")).rejects.toThrow(/check constraint/);
  for (const role of ["anon", "authenticated"]) {
    await expect(as(role, "select * from public.pincode_directory")).rejects.toThrow(/permission denied/);
  }
});
