/**
 * Webhook retry sweep and delivery claims on in-process PGlite with the real migration.
 * Requests go to an injected fetch, so nothing leaves the machine and no hosted project is used.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

vi.hoisted(() => {
  process.env.JOB_RUNNER = "database";
});
vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logInfo: vi.fn() }));

import { encryptSecret } from "@/lib/security/crypto";
import { runWebhookProcessing } from "@/modules/webhooks/deliver";
import { MAX_SWEEP_WORKSPACES, enqueueDueWebhookRetries } from "@/modules/webhooks/retry-sweep";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const orgId = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;

let db: PGlite;
const lookup = async () => [{ address: "93.184.216.34", family: 4 as const }];

/** The supabase-js calls used here, run as real SQL. `beforeUpdate` lets a test hold one run back. */
function client(hooks: { beforeUpdate?: () => Promise<void> } = {}) {
  return {
    from(table: string) {
      const values: unknown[] = [];
      const where: string[] = [];
      let orderBy: string[] = [];
      let columns = "*";
      let max = "";
      let one = false;
      let write: { op: "insert" | "update"; row: Record<string, unknown> } | null = null;
      const param = (value: unknown) => {
        values.push(value !== null && typeof value === "object" && !Array.isArray(value) ? JSON.stringify(value) : value);
        return `$${values.length}`;
      };
      const run = async () => {
        if (write?.op === "update") await hooks.beforeUpdate?.();
        const embed = columns.includes("webhook_endpoints(*)");
        const own = columns.replace(/,?\s*webhook_endpoints\(\*\)/, "") || "*";
        const filter = where.length ? ` where ${where.join(" and ")}` : "";
        let sql: string;
        if (write?.op === "insert") {
          const keys = Object.keys(write.row);
          const row = write.row;
          sql = `insert into ${table} (${keys.join(",")}) values (${keys.map((k) => param(row[k])).join(",")}) returning *`;
        } else if (write) {
          sql = `update ${table} set ${Object.entries(write.row).map(([k, v]) => `${k} = ${param(v)}`).join(",")}${filter} returning *`;
        } else {
          const join = embed
            ? `, (select to_jsonb(e) from webhook_endpoints e where e.id = ${table}.endpoint_id) as webhook_endpoints`
            : "";
          sql = `select ${own}${join} from ${table}${filter}${orderBy.length ? ` order by ${orderBy.join(",")}` : ""}${max}`;
        }
        try {
          const { rows } = await db.query<Record<string, unknown>>(sql, values);
          return { data: one ? (rows[0] ?? null) : rows, error: null };
        } catch (error) {
          return { data: null, error: { message: (error as Error).message } };
        }
      };
      const q = {
        select: (c = "*") => ((columns = c), q),
        insert: (row: Record<string, unknown>) => ((write = { op: "insert", row }), q),
        update: (row: Record<string, unknown>) => ((write = { op: "update", row }), q),
        eq: (c: string, v: unknown) => (where.push(`${c} = ${param(v)}`), q),
        in: (c: string, v: unknown[]) => (where.push(`${c}::text = any(${param(v)}::text[])`), q),
        not: (c: string, _op: "in", list: string) => (
          where.push(`not (${c}::text = any(${param(list.slice(1, -1).split(","))}::text[]))`), q
        ),
        or: (expression: string) => {
          const match = /^next_attempt_at\.is\.null,next_attempt_at\.lte\.(\S+)$/.exec(expression);
          if (!match) throw new Error(`unsupported or() ${expression}`);
          where.push(`(next_attempt_at is null or next_attempt_at <= ${param(match[1])})`);
          return q;
        },
        order: (c: string, o?: { ascending?: boolean; nullsFirst?: boolean }) => (
          (orderBy = [...orderBy, `${c} ${o?.ascending === false ? "desc" : "asc"}${o?.nullsFirst ? " nulls first" : ""}`]), q
        ),
        limit: (n: number) => ((max = ` limit ${n}`), q),
        single: () => ((one = true), q),
        maybeSingle: () => ((one = true), q),
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => run().then(resolve, reject),
      };
      return q;
    },
  } as never;
}

async function addOrg(id: string) {
  await db.query("insert into organizations (id) values ($1) on conflict do nothing", [id]);
  const { rows } = await db.query<{ id: string }>(
    `insert into webhook_endpoints (organization_id, url, secret_hash, encrypted_secret)
     values ($1, 'https://hooks.example.com/in', 'x', $2) returning id`,
    [id, encryptSecret("test-signing-secret")]
  );
  return rows[0].id;
}

/** `dueInSeconds` null leaves next_attempt_at empty, as a never-attempted delivery has. */
async function addDelivery(
  org: string,
  endpoint: string,
  row: { status?: string; attempts?: number; dueInSeconds?: number | null; count?: number } = {}
) {
  const { rows } = await db.query<{ id: string }>(
    `insert into webhook_deliveries (organization_id, endpoint_id, event, payload, status, attempt_count, next_attempt_at)
     select $1, $2, 'shipment.booked', '{"id":"evt_1"}', $3, $4, now() + make_interval(secs => $5)
     from generate_series(1, $6) returning id`,
    [org, endpoint, row.status ?? "RETRYING", row.attempts ?? 1, row.dueInSeconds === undefined ? -5 : row.dueInSeconds, row.count ?? 1]
  );
  return rows[0].id;
}

const delivery = async (id: string) =>
  (await db.query<{ status: string; attempt_count: number; next_attempt_at: Date | null }>(
    "select status, attempt_count, next_attempt_at from webhook_deliveries where id = $1", [id])).rows[0];

const jobs = async () =>
  (await db.query<{ id: string; organization_id: string; job_type: string; status: string }>(
    "select id, organization_id, job_type, status::text from background_jobs order by created_at")).rows;

function receiver(status: number) {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    return new Response("ok", { status });
  };
  return { calls, deps: { lookup, fetchImpl } };
}

/** One cron tick: sweep, then run each queued job once, as the drain does. */
async function tick(deps: ReturnType<typeof receiver>["deps"]) {
  await enqueueDueWebhookRetries(client());
  for (const job of (await jobs()).filter((row) => row.status === "QUEUED")) {
    await runWebhookProcessing(client(), job.organization_id, deps);
    await db.query("update background_jobs set status = 'SUCCEEDED' where id = $1", [job.id]);
  }
}

let endpoint: string;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create type public.member_role as enum ('OWNER','ADMIN');
    create type public.job_status as enum ('PENDING','QUEUED','RUNNING','SUCCEEDED','FAILED','RETRYING','CANCELLED');
    create function public.has_org_role(uuid, public.member_role[]) returns boolean language sql as 'select true';
    create table public.organizations (id uuid primary key);
    create table public.webhook_endpoints (id uuid primary key default gen_random_uuid(),
      organization_id uuid not null references public.organizations(id), url text not null, secret_hash text not null,
      encrypted_secret text, events text[] not null default '{}', is_active boolean not null default true);
    create table public.webhook_deliveries (id uuid primary key default gen_random_uuid(),
      organization_id uuid not null references public.organizations(id), endpoint_id uuid not null references public.webhook_endpoints(id),
      event text not null, payload jsonb not null, status text not null default 'PENDING', attempt_count integer not null default 0,
      last_error text, response_code integer, created_at timestamptz not null default now());
    create table public.background_jobs (id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      job_type text not null, entity_type text, entity_id uuid, status public.job_status not null default 'PENDING',
      created_by uuid, progress jsonb, created_at timestamptz not null default clock_timestamp());
  `);
  await db.exec(readFileSync("supabase/migrations/20261018200000_merchant_webhook_platform.sql", "utf8"));
}, 60_000);

beforeEach(async () => {
  process.env.MERCHANT_WEBHOOKS_ENABLED = "true";
  process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST = `${ORG},${OTHER}`;
  await db.exec("truncate organizations, webhook_endpoints, webhook_deliveries, webhook_events, background_jobs");
  endpoint = await addOrg(ORG);
});

afterAll(async () => {
  delete process.env.MERCHANT_WEBHOOKS_ENABLED;
  delete process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST;
  await db?.close();
});

describe("webhook retry sweep", () => {
  it("retries a due delivery with no new event", async () => {
    const id = await addDelivery(ORG, endpoint);
    const { calls, deps } = receiver(200);
    await tick(deps);
    expect(calls).toHaveLength(1);
    expect(await delivery(id)).toMatchObject({ status: "DELIVERED", attempt_count: 2 });
  });

  it("picks up a delivery that was never attempted", async () => {
    const id = await addDelivery(ORG, endpoint, { status: "PENDING", attempts: 0, dueInSeconds: null });
    await tick(receiver(200).deps);
    expect((await delivery(id)).status).toBe("DELIVERED");
  });

  it("leaves a delivery alone until it is due", async () => {
    const id = await addDelivery(ORG, endpoint, { dueInSeconds: 60 });
    const { calls, deps } = receiver(200);
    await tick(deps);
    expect(calls).toHaveLength(0);
    expect(await jobs()).toHaveLength(0);
    expect(await delivery(id)).toMatchObject({ status: "RETRYING", attempt_count: 1 });
  });

  it("stops for good after the sixth attempt", async () => {
    const id = await addDelivery(ORG, endpoint, { status: "PENDING", attempts: 0, dueInSeconds: null });
    const { calls, deps } = receiver(500);
    for (let round = 0; round < 9; round += 1) {
      await tick(deps);
      await db.query("update webhook_deliveries set next_attempt_at = now() - interval '1 second' where id = $1", [id]);
    }
    expect(calls).toHaveLength(6);
    expect(await delivery(id)).toMatchObject({ status: "FAILED", attempt_count: 6 });
    expect(await jobs()).toHaveLength(6);
  });

  it("queues one job per workspace however many deliveries are due", async () => {
    await addDelivery(ORG, endpoint, { count: 5 });
    await addDelivery(OTHER, await addOrg(OTHER));
    expect(await enqueueDueWebhookRetries(client())).toEqual({ due: 2, enqueued: 2 });
    const queued = await jobs();
    expect(queued.map((job) => job.organization_id).sort()).toEqual([ORG, OTHER]);
    expect(new Set(queued.map((job) => job.job_type))).toEqual(new Set(["webhook-processing"]));
  });

  it.each(["PENDING", "QUEUED", "RUNNING", "RETRYING"])("adds no job while one is %s", async (status) => {
    await addDelivery(ORG, endpoint);
    await db.query("insert into background_jobs (organization_id, job_type, status) values ($1, 'webhook-processing', $2)", [ORG, status]);
    expect(await enqueueDueWebhookRetries(client())).toEqual({ due: 1, enqueued: 0 });
    expect(await jobs()).toHaveLength(1);
  });

  it("queues nothing for a workspace whose webhooks are switched off", async () => {
    await addDelivery(ORG, endpoint);
    process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST = OTHER;
    await enqueueDueWebhookRetries(client());
    process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST = ORG;
    process.env.MERCHANT_WEBHOOKS_ENABLED = "false";
    await enqueueDueWebhookRetries(client());
    expect(await jobs()).toHaveLength(0);
  });

  it.each([
    ["test", "false", 0],
    ["test", "true", 1],
    ["live", "true", 0],
  ])("%s delivery, sandbox %s, live closed: queues %i", async (mode, sandbox, expected) => {
    await db.exec("alter table webhook_endpoints add column if not exists mode text not null default 'live'");
    await db.query("update webhook_endpoints set mode = $1", [mode]);
    process.env.MERCHANT_API_SANDBOX_ENABLED = sandbox;
    process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST = OTHER;
    await addDelivery(ORG, endpoint);
    await enqueueDueWebhookRetries(client());
    delete process.env.MERCHANT_API_SANDBOX_ENABLED;
    expect(await jobs()).toHaveLength(expected);
  });

  it("reaches an open workspace behind a large backlog from a closed one", async () => {
    await addDelivery(OTHER, await addOrg(OTHER), { dueInSeconds: -9999, count: 450 });
    await addDelivery(ORG, endpoint);
    process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST = ORG;
    await enqueueDueWebhookRetries(client());
    expect((await jobs()).map((job) => job.organization_id)).toEqual([ORG]);
  });

  it("caps the workspaces handled in one run", async () => {
    const ids = Array.from({ length: MAX_SWEEP_WORKSPACES + 5 }, (_, n) => orgId(n));
    process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST = ids.join(",");
    for (const id of ids) await addDelivery(id, await addOrg(id));
    await enqueueDueWebhookRetries(client());
    expect(await jobs()).toHaveLength(MAX_SWEEP_WORKSPACES);
  });
});

describe("overlapping delivery runs", () => {
  it("sends once when two runs start together", async () => {
    await addDelivery(ORG, endpoint);
    const { calls, deps } = receiver(200);
    await Promise.all([runWebhookProcessing(client(), ORG, deps), runWebhookProcessing(client(), ORG, deps)]);
    expect(calls).toHaveLength(1);
  });

  it("does not resend from a stale list after the other run failed and rescheduled", async () => {
    const id = await addDelivery(ORG, endpoint);
    const { calls, deps } = receiver(500);
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let reachedClaim = () => {};
    const atClaim = new Promise<void>((resolve) => (reachedClaim = resolve));
    const slow = runWebhookProcessing(
      client({ beforeUpdate: () => (reachedClaim(), released) }), ORG, deps
    );
    await atClaim;
    await runWebhookProcessing(client(), ORG, deps);
    release();
    await slow;
    expect(calls).toHaveLength(1);
    expect(await delivery(id)).toMatchObject({ status: "RETRYING", attempt_count: 2 });
  });

  it("is not blocked by older deliveries that are not due yet", async () => {
    await addDelivery(ORG, endpoint, { dueInSeconds: 3600, count: 25 });
    const id = await addDelivery(ORG, endpoint);
    await runWebhookProcessing(client(), ORG, receiver(200).deps);
    expect((await delivery(id)).status).toBe("DELIVERED");
  });
});

describe("index for due deliveries", () => {
  it("serves the sweep and the per-workspace read without scanning delivered rows", async () => {
    await addDelivery(ORG, endpoint, { status: "DELIVERED", dueInSeconds: null, count: 20_000 });
    await addDelivery(ORG, endpoint, { count: 20 });
    await db.exec("analyze webhook_deliveries");
    const due = "status in ('PENDING','RETRYING') and (next_attempt_at is null or next_attempt_at <= now())";
    for (const sql of [
      `select * from webhook_deliveries where ${due} order by next_attempt_at nulls first limit 200`,
      `select * from webhook_deliveries where organization_id = '${ORG}' and ${due} order by created_at limit 20`,
    ]) {
      const { rows } = await db.query<{ "QUERY PLAN": string }>(`explain ${sql}`);
      const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
      expect(plan).toContain("webhook_deliveries_due_idx");
      expect(plan).not.toContain("Seq Scan");
    }
  });
});
