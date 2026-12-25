/** 20261223120000 and scripts/purge-jobs.mjs on in-process PGlite. Never connects to a hosted project. */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const ORG = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const OTHER_ORG = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const SHIPMENT = "11111111-1111-1111-1111-111111111111";
const OTHER_SHIPMENT = "22222222-2222-2222-2222-222222222222";

let db: PGlite;

type Job = { tag: string; type?: string; status?: string; days: number; touched?: number; org?: string; entity?: string | null; entityType?: string };

async function add(...jobs: Job[]) {
  for (const j of jobs) {
    await db.query(
      `insert into public.background_jobs (tag, organization_id, job_type, entity_type, entity_id, status, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6::public.job_status, now() - make_interval(days => $7), now() - make_interval(days => $8))`,
      [
        j.tag,
        j.org ?? ORG,
        j.type ?? "shipment-booking",
        j.entityType ?? "shipment",
        j.entity === undefined ? SHIPMENT : j.entity,
        j.status ?? "SUCCEEDED",
        j.days,
        j.touched ?? j.days,
      ]
    );
  }
}

const tags = async () =>
  (await db.query<{ tag: string }>("select tag from public.background_jobs order by tag")).rows.map((r) => r.tag);

type Page = { scanned: number; matched: number; removed: number; last_id: string | null };
async function purge(args = "p_delete => true") {
  return (await db.query<Page>(`select * from public.purge_finished_jobs(${args})`)).rows[0];
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create type public.job_status as enum ('PENDING','QUEUED','RUNNING','SUCCEEDED','FAILED','RETRYING','CANCELLED');
    create table public.background_jobs (
      id uuid primary key default gen_random_uuid(), tag text, organization_id uuid not null, job_type text not null,
      entity_type text, entity_id uuid, status public.job_status not null, created_at timestamptz not null, updated_at timestamptz not null);
    create table public.shipment_job_attempts (job_id uuid not null references public.background_jobs(id) on delete cascade);
    grant select, delete on public.background_jobs to service_role, authenticated;
  `);
  await db.exec(readFileSync(path.join(process.cwd(), "supabase/migrations/20261223120000_purge_finished_jobs.sql"), "utf8"));
}, 60_000);

afterAll(() => db?.close());
beforeEach(() => db.exec("truncate public.background_jobs cascade"));

describe("purge_finished_jobs", () => {
  it("only counts unless told to delete", async () => {
    await add({ tag: "old", days: 20 }, { tag: "newest", days: 10 });
    expect(await purge("")).toMatchObject({ scanned: 2, matched: 1, removed: 0 });
    expect(await tags()).toEqual(["newest", "old"]);
  });

  it("keeps the newest booking job of each shipment, however old or whatever its status", async () => {
    await add(
      { tag: "a1", days: 90, status: "FAILED" },
      { tag: "a2", days: 80 },
      { tag: "a3-newest", days: 70, status: "FAILED" },
      { tag: "b-only", days: 90, entity: OTHER_SHIPMENT },
      { tag: "other-org-only", days: 90, org: OTHER_ORG }
    );
    expect((await purge()).removed).toBe(2);
    expect(await tags()).toEqual(["a3-newest", "b-only", "other-org-only"]);
  });

  it("does not treat a bulk batch job as a newer job for the shipment", async () => {
    await add({ tag: "shipment", days: 20 }, { tag: "bulk", days: 10, entityType: "india_post_bulk_batch" });
    expect((await purge()).removed).toBe(0);
  });

  it.each(["PENDING", "QUEUED", "RUNNING", "RETRYING"])("never removes a %s job", async (status) => {
    await add({ tag: "open", days: 40, status }, { tag: "newest", days: 1 });
    expect((await purge()).removed).toBe(0);
  });

  it("keeps the last 7 days, jobs touched in them, and ignores a shorter setting", async () => {
    await add({ tag: "6-days", days: 6 }, { tag: "touched", days: 30, touched: 2 }, { tag: "newest", days: 1 });
    expect((await purge("p_delete => true, p_keep_days => 0")).removed).toBe(0);
  });

  it("keeps the last 10 tracking jobs of each status in each workspace", async () => {
    for (let i = 0; i < 13; i += 1) {
      const day = 20 + i;
      await add(
        { tag: `f${day}`, type: "tracking-sync", entityType: "organization", entity: ORG, status: "FAILED", days: day },
        { tag: `s${day}`, type: "tracking-sync", entityType: "organization", entity: ORG, days: day }
      );
    }
    await add({ tag: "other", type: "tracking-sync", entityType: "organization", entity: OTHER_ORG, org: OTHER_ORG, days: 99 });
    expect((await purge()).removed).toBe(6);
    const left = await tags();
    expect(left).toHaveLength(21);
    for (const gone of ["f30", "f31", "f32", "s30", "s31", "s32"]) expect(left).not.toContain(gone);
  });

  it.each(["vachat-notify", "wati-notify", "shopify-fulfillment", "invoice-generation", "manifest-generation"])(
    "never removes %s jobs",
    async (type) => {
      await add({ tag: "old", type, days: 90 }, { tag: "new", type, days: 1 });
      expect((await purge()).matched).toBe(0);
    }
  );

  it("removes the attempts of a deleted job and keeps the rest", async () => {
    await add({ tag: "old", days: 20 }, { tag: "newest", days: 10 });
    await db.exec("insert into public.shipment_job_attempts select id from public.background_jobs");
    await purge();
    expect((await db.query("select 1 from public.shipment_job_attempts")).rows).toHaveLength(1);
  });

  it("can only be run by the service role", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      await expect(purge("")).rejects.toThrow(/permission denied for function/);
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    expect((await purge("")).scanned).toBe(0);
    await db.exec("reset role");
  });
});

describe("scripts/purge-jobs.mjs", () => {
  let server: Server;
  let calls: Array<Record<string, unknown>>;
  let failures = 0;

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      calls.push(body);
      if (failures-- > 0) return void res.writeHead(500).end("boom");
      const { rows } = await db.query("select * from public.purge_finished_jobs($1, $2, 7, $3)", [body.p_after, body.p_page, body.p_delete]);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(rows));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });
  afterAll(() => void server?.close());
  beforeEach(async () => {
    calls = [];
    failures = 0;
    for (let i = 0; i < 12; i += 1) await add({ tag: `j${String(i).padStart(2, "0")}`, days: 40 - i });
  });

  const run = (env: Record<string, string> = {}) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, ["scripts/purge-jobs.mjs"], {
        env: {
          PATH: process.env.PATH ?? "",
          SystemRoot: process.env.SystemRoot ?? "",
          NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          SUPABASE_SERVICE_ROLE_KEY: "test",
          PURGE_PAGE: "5",
          PURGE_PAUSE_MS: "0",
          PURGE_RETRY_MS: "0",
          ...env,
        } as unknown as NodeJS.ProcessEnv,
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", (code) => resolve({ code, out }));
    });

  it("walks every page and only counts by default", async () => {
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ mode: "count", complete: true, scanned: 12, matched: 11, removed: 0 });
    expect(calls).toHaveLength(4);
    expect(await tags()).toHaveLength(12);
  });

  it("deletes with PURGE_JOBS=delete and leaves the newest job", async () => {
    const { out } = await run({ PURGE_JOBS: "delete" });
    expect(JSON.parse(out)).toMatchObject({ mode: "delete", complete: true, removed: 11 });
    expect(await tags()).toEqual(["j11"]);
  });

  it("tries a page again after a temporary failure", async () => {
    failures = 2;
    const { code, out } = await run({ PURGE_JOBS: "delete" });
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ complete: true, removed: 11 });
  });

  it("exits with an error when the database refuses", async () => {
    failures = 3;
    const { code, out } = await run({ PURGE_JOBS: "delete" });
    expect(code).toBe(1);
    expect(out).toContain("500 boom");
  });
});
