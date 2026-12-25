/** Real PostgreSQL (in-process PGlite) check of who may read and write service_health. */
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
  const sql = readFileSync("supabase/migrations/20261225060000_service_health.sql", "utf8");
  await db.exec(sql);
  await db.exec(sql);
});
afterAll(() => db.close());

it("lets the server write, signed-in users read, and nobody else do either", async () => {
  await as("service_role", "insert into public.service_health (service, status) values ('india_post', 'down')");
  expect((await as("authenticated", "select status from public.service_health")).rows).toEqual([{ status: "down" }]);
  await expect(as("authenticated", "update public.service_health set status = 'up'")).rejects.toThrow(/permission denied/);
  await expect(as("anon", "select * from public.service_health")).rejects.toThrow(/permission denied/);
});
