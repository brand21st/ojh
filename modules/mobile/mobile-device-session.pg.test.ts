import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

const id = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
const [active, ended, phoneLogin, webLogin] = [1, 2, 3, 4].map(id);
let db: PGlite;
const phones = async () =>
  (await db.query<{ platform: string; user_id: string }>("select user_id from mobile_devices order by user_id")).rows.map((row) => row.user_id);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create schema auth;
    create table auth.users(id uuid primary key);
    create table auth.sessions(id uuid primary key, user_id uuid);
    create table mobile_devices(id uuid primary key default gen_random_uuid(), user_id uuid, push_token text);
    insert into auth.sessions values ('${phoneLogin}','${active}'), ('${webLogin}','${active}');
    insert into mobile_devices(user_id, push_token) values ('${active}','a'), ('${ended}','b');
  `);
  const sql = readFileSync("supabase/migrations/20261228100000_mobile_device_session.sql", "utf8");
  await db.exec(sql);
  await db.exec(sql); // Safe to run twice.
}, 30_000);
afterAll(async () => { await db?.close(); });

it("forgets phones already signed out, and keeps the rest until they next open the app", async () => {
  expect(await phones()).toEqual([active]);
});

it("forgets a phone when its own sign-in ends, not when the website signs out", async () => {
  await db.exec(`update mobile_devices set session_id = '${phoneLogin}'`);
  await db.exec(`delete from auth.sessions where id = '${webLogin}'`);
  expect(await phones()).toEqual([active]);
  await db.exec(`delete from auth.sessions where id = '${phoneLogin}'`);
  expect(await phones()).toEqual([]);
});
