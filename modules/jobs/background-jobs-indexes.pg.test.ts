/**
 * Isolated PGlite proof that the index runbook runs statement by statement and that the
 * planner picks the new indexes. Does not connect to production Supabase.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const ORG = "00000000-0000-0000-0000-000000000001";
const SHIP = "00000000-0000-0000-0000-000000000002";
let db: PGlite;
let invalid: unknown[] = [];

async function plan(sql: string) {
  const { rows } = await db.query<{ "QUERY PLAN": string }>(`explain ${sql}`);
  return rows.map((row) => row["QUERY PLAN"]).join("\n");
}

describe("background_jobs index runbook", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create type job_status as enum ('PENDING','QUEUED','RUNNING','SUCCEEDED','FAILED','RETRYING','CANCELLED');
      create table background_jobs (id uuid primary key default gen_random_uuid(), organization_id uuid, job_type text,
        entity_type text, entity_id uuid, status job_status, locked_at timestamptz, created_at timestamptz default now());
      create index jobs_org_status_idx on background_jobs (organization_id, status);
      create table labels (id uuid primary key default gen_random_uuid(), organization_id uuid, status text);
      insert into background_jobs (organization_id, job_type, entity_type, entity_id, status)
        select '${ORG}', case when g % 2 = 0 then 'shipment-booking' else 'tracking-sync' end, 'shipment', gen_random_uuid(),
          (case when g % 4 = 0 then 'FAILED' else 'SUCCEEDED' end)::job_status from generate_series(1, 20000) g;
    `);
    const sql = readFileSync("supabase/manual/20261223_background_jobs_indexes_concurrently.sql", "utf8").replace(/--.*$/gm, "");
    for (const statement of sql.split(";").map((part) => part.trim()).filter(Boolean)) {
      const result = await db.query(statement);
      if (/^select/i.test(statement)) invalid = result.rows;
    }
  });
  afterAll(async () => { await db?.close(); });

  it("leaves no invalid index", () => expect(invalid).toEqual([]));

  it("uses the entity index for one shipment's jobs", async () => {
    expect(
      await plan(`select id from background_jobs where organization_id='${ORG}' and job_type='shipment-booking' and entity_type='shipment' and entity_id='${SHIP}' limit 1`)
    ).toContain("background_jobs_org_type_entity_created_idx");
  });

  it("uses the status index for recent failed jobs", async () => {
    expect(
      await plan(`select id from background_jobs where organization_id='${ORG}' and job_type='shipment-booking' and status='FAILED' order by created_at desc limit 20`)
    ).toContain("background_jobs_org_type_status_created_idx");
  });
});
