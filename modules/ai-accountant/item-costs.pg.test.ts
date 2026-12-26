/**
 * Postgres proof for item costs, batch posting, cost coverage and COD ageing.
 * Run: npx vitest run modules/ai-accountant/item-costs.pg.test.ts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { DEFAULT_CHART } from "@/modules/ai-accountant/chart";
import { ITEM_KEY_CASES } from "@/modules/ai-accountant/items.testkit";

const migration = (name: string) => readFileSync(path.join(process.cwd(), "supabase/migrations", name), "utf8");

const OWNER = "00000000-0000-0000-0000-0000000000a1";
const OUTSIDER = "00000000-0000-0000-0000-0000000000b1";

let db: PGlite;

async function asUser<T>(uid: string, fn: () => Promise<T>) {
  await db.exec(`set role authenticated; select set_config('test.uid', '${uid}', false);`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role;");
  }
}

/** Each test gets its own workspace, so figures never leak between tests. */
async function newOrg(member?: string) {
  const { rows } = await db.query<{ id: string }>("insert into public.organizations default values returning id");
  const org = rows[0]!.id;
  if (member) await db.query("insert into public.organization_members values ($1, $2, 'OWNER')", [org, member]);
  for (const account of DEFAULT_CHART) {
    await db.query(
      "insert into public.ledger_accounts (organization_id, code, name, type, system_key, is_system) values ($1, $2, $3, $4, $5, true)",
      [org, account.code, account.name, account.type, account.key]
    );
  }
  return org;
}

type Item = { variantId?: string; sku?: string; title: string; variant?: string; quantity?: number };
type Parcel = { bookedAt: string | null; status?: string; mode?: string; cod?: number };

async function newOrder(org: string, items: Item[], parcels: Parcel[]) {
  const orderId = randomUUID();
  await db.query("insert into public.orders (id, organization_id) values ($1, $2)", [orderId, org]);
  for (const item of items) {
    await db.query(
      "insert into public.order_line_items (organization_id, order_id, shopify_variant_id, sku, title, variant, quantity) values ($1, $2, $3, $4, $5, $6, $7)",
      [org, orderId, item.variantId ?? null, item.sku ?? null, item.title, item.variant ?? null, item.quantity ?? 1]
    );
  }
  const shipmentIds: string[] = [];
  for (const parcel of parcels) {
    const { rows } = await db.query<{ id: string }>(
      "insert into public.shipments (organization_id, order_id, status, payment_mode, cod_amount, booked_at) values ($1, $2, $3::public.shipment_status, $4, $5, $6) returning id",
      [org, orderId, parcel.status ?? "BOOKED", parcel.mode ?? "PREPAID", parcel.cod ?? 0, parcel.bookedAt]
    );
    shipmentIds.push(rows[0]!.id);
  }
  return { orderId, shipmentIds };
}

async function reconcile(org: string, shipmentId: string, status: string) {
  const report = await db.query<{ id: string }>(
    "insert into public.cod_reports (organization_id, source_hash) values ($1, $2) returning id",
    [org, randomUUID()]
  );
  const row = await db.query<{ id: string }>(
    "insert into public.cod_report_rows (organization_id, report_id, article_barcode, cod_amount, net_amount) values ($1, $2, 'EE1', 1, 1) returning id",
    [org, report.rows[0]!.id]
  );
  await db.query("insert into public.cod_reconciliations (organization_id, report_row_id, shipment_id, status) values ($1, $2, $3, $4)", [
    org,
    row.rows[0]!.id,
    shipmentId,
    status,
  ]);
}

const entry = (sourceId: string, event: string, date = "2026-12-05", debit = 100, credit = 100) => ({
  entry: { source_type: "order", source_id: sourceId, source_event: event, memo: event, entry_date: date },
  lines: [
    { account_key: "bank", debit_paise: debit },
    { account_key: "sales", credit_paise: credit },
  ],
});

async function postBatch(org: string, entries: unknown[]) {
  const { rows } = await db.query<{ idx: number; entry_id: string | null; error: string | null }>(
    "select * from public.accounting_post_entries($1::uuid, $2::jsonb)",
    [org, JSON.stringify(entries)]
  );
  return rows;
}

async function storedEntries(org: string) {
  const { rows } = await db.query<{ entries: number; lines: number }>(
    `select (select count(*)::int from public.journal_entries where organization_id = $1) as entries,
            (select count(*)::int from public.journal_lines where organization_id = $1) as lines`,
    [org]
  );
  return rows[0]!;
}

async function itemKey(variantId: string | null, sku: string | null, title: string | null, variant: string | null) {
  const { rows } = await db.query<{ key: string }>("select public.accounting_item_key($1, $2, $3, $4) as key", [variantId, sku, title, variant]);
  return rows[0]!.key;
}

async function soldItems(org: string, since: string) {
  const { rows } = await db.query<Record<string, unknown>>(
    `select item_key, title, variant, sku, orders, quantity, last_sold::text as last_sold, hsn_sac, rate_bps, unit_cost_paise::int as unit_cost_paise
     from public.accounting_sold_items($1::uuid, $2::date)`,
    [org, since]
  );
  return rows;
}

async function itemsTodo(org: string, since: string) {
  return (await db.query("select * from public.accounting_items_todo($1::uuid, $2::date)", [org, since])).rows;
}

async function coverage(org: string, from: string | null, to: string | null) {
  const { rows } = await db.query("select * from public.accounting_cost_coverage($1::uuid, $2::date, $3::date)", [org, from, to]);
  return rows;
}

async function codOutstanding(org: string, today: string) {
  const { rows } = await db.query(
    "select bucket, parcels, amount_paise::int as amount_paise from public.accounting_cod_outstanding($1::uuid, $2::date)",
    [org, today]
  );
  return rows;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role authenticated;
    create role anon;
    create role service_role bypassrls;
    grant usage on schema public to authenticated, anon, service_role;
    -- Supabase gives every new table and function to all three roles.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    create type public.member_role as enum ('OWNER', 'ADMIN', 'MANAGER', 'OPERATOR', 'VIEWER');
    create type public.shipment_status as enum (
      'DRAFT', 'VALIDATING', 'QUEUED', 'BOOKING', 'BOOKED', 'LABEL_PENDING', 'LABEL_READY', 'MANIFEST_PENDING', 'MANIFEST_READY',
      'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED', 'CANCELLED', 'RTO', 'NDR', 'RECOVERY_REQUIRED'
    );
    create table public.organizations (id uuid primary key default gen_random_uuid(), name text not null default 'org');
    create table public.organization_members (organization_id uuid, user_id uuid, role public.member_role);
    create function public.current_test_uid() returns uuid language sql stable as $$
      select nullif(current_setting('test.uid', true), '')::uuid $$;
    create function public.is_org_member(org_id uuid) returns boolean language sql stable security definer as $$
      select exists (select 1 from public.organization_members m where m.organization_id = org_id and m.user_id = public.current_test_uid()) $$;
    create function public.has_org_role(org_id uuid, roles public.member_role[]) returns boolean language sql stable security definer as $$
      select exists (select 1 from public.organization_members m where m.organization_id = org_id and m.user_id = public.current_test_uid() and m.role = any(roles)) $$;
    create function public.is_platform_admin() returns boolean language sql stable as $$ select false $$;
    create table public.products (id uuid primary key default gen_random_uuid(), organization_id uuid);
    create table public.orders (id uuid primary key default gen_random_uuid(), organization_id uuid);
    create table public.order_line_items (
      id uuid primary key default gen_random_uuid(), organization_id uuid, order_id uuid references public.orders(id),
      title text not null, sku text, quantity integer not null default 1, variant text, shopify_variant_id text
    );
    create table public.shipments (
      id uuid primary key default gen_random_uuid(), organization_id uuid, order_id uuid references public.orders(id), barcode text,
      status public.shipment_status not null default 'DRAFT', payment_mode text not null default 'PREPAID',
      cod_amount numeric(12,2) not null default 0, booked_at timestamptz
    );
    create table public.payments (id uuid primary key default gen_random_uuid(), organization_id uuid, billing_cycle text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;
  `);
  await db.exec(migration("20261019120000_paid_addons_ai_accountant.sql"));
  await db.exec(migration("20261026120000_ai_accountant_full.sql"));
  await db.exec(migration("20261228090000_ai_accountant_item_costs.sql"));
});

afterAll(async () => {
  await db?.close();
});

describe("accounting_item_key", () => {
  it("keeps variants apart and ignores letter case", async () => {
    const medium = await itemKey("", "", " Blue Tee ", "M");
    expect(medium).toBe("t:blue tee|m");
    expect(await itemKey("", "", "blue tee", "m")).toBe(medium);
    expect(await itemKey("", "", "Blue Tee", "L")).not.toBe(medium);
    expect(await itemKey("", "", "Blue Tee", null)).toBe("t:blue tee|");
    expect(await itemKey(null, " Tee-M ", "Blue Tee", "M")).toBe("s:tee-m");
    expect(await itemKey("4401", "Tee-M", "Blue Tee", "M")).toBe("v:4401");
    expect(await itemKey("  ", "  ", "Blue Tee", "M")).toBe(medium);
  });

  // items.test.ts runs the same table through itemKey().
  it.each(ITEM_KEY_CASES)("gives the same key as itemKey(): $name", async ({ line, key }) => {
    expect(await itemKey(line.variantId, line.sku, line.title, line.variant)).toBe(key);
  });
});

describe("accounting_post_entries", () => {
  it("checks the balance of an entry through an index on its lines", async () => {
    // Without one, every entry posted reads the lines of all workspaces.
    const { rows } = await db.query<{ indexdef: string }>("select indexdef from pg_indexes where schemaname = 'public' and tablename = 'journal_lines'");
    expect(rows.map((row) => row.indexdef)).toContainEqual(expect.stringMatching(/USING btree \(entry_id\)$/));
  });

  it("posts the good entries when one is unbalanced", async () => {
    const org = await newOrg();
    const rows = await postBatch(org, [entry(randomUUID(), "sale"), entry(randomUUID(), "sale", "2026-12-05", 100, 90), entry(randomUUID(), "sale")]);
    expect(rows.map((row) => [row.idx, Boolean(row.entry_id), row.error])).toEqual([
      [0, true, null],
      [1, false, expect.stringMatching(/^23514: journal entry .* is unbalanced/)],
      [2, true, null],
    ]);
    expect(await storedEntries(org)).toEqual({ entries: 2, lines: 4 });
  });

  it("reports other bad entries by position and keeps the rest", async () => {
    const org = await newOrg();
    const badDate = entry(randomUUID(), "sale", "not-a-date");
    const rows = await postBatch(org, [badDate, { entry: { memo: "no lines" } }, { lines: entry(randomUUID(), "sale").lines }, entry(randomUUID(), "sale")]);
    expect(rows.map((row) => row.error?.slice(0, 7) ?? null)).toEqual(["22007: ", "23514: ", "22023: ", null]);
    expect(await storedEntries(org)).toEqual({ entries: 1, lines: 2 });
    await expect(postBatch(org, { not: "a list" } as unknown as unknown[])).rejects.toThrow(/array/);
  });

  it("posting the same batch twice adds nothing", async () => {
    const org = await newOrg();
    const batch = [entry(randomUUID(), "sale"), entry(randomUUID(), "sale")];
    const first = await postBatch(org, batch);
    const second = await postBatch(org, [...batch, batch[0]]);
    expect(second.map((row) => row.entry_id)).toEqual([first[0]!.entry_id, first[1]!.entry_id, first[0]!.entry_id]);
    expect(await storedEntries(org)).toEqual({ entries: 2, lines: 4 });
  });
});

describe("accounting_sold_items", () => {
  it("counts each order once and shows the newest title, latest cost and rate", async () => {
    const org = await newOrg();
    const booked = "2026-12-10T06:00:00Z";
    // Two booked parcels for one order must not double its quantities.
    await newOrder(org, [{ variantId: "1", title: "Old name", quantity: 2 }, { variantId: "1", title: "Old name" }, { title: "Cap" }], [
      { bookedAt: "2026-12-01T06:00:00Z" },
      { bookedAt: "2026-12-02T06:00:00Z", status: "RTO" },
    ]);
    // 20:00 UTC on the 10th is already the 11th in India.
    await newOrder(org, [{ variantId: "1", title: "New name", variant: "M", sku: "N-M" }], [{ bookedAt: "2026-12-10T20:00:00Z" }]);
    await newOrder(org, [{ title: "Bag" }], [{ bookedAt: booked }]);
    for (const status of ["DRAFT", "VALIDATING", "QUEUED", "BOOKING", "FAILED", "CANCELLED", "RECOVERY_REQUIRED"]) {
      await newOrder(org, [{ title: "Never sent" }], [{ bookedAt: booked, status }]);
    }
    await newOrder(org, [{ title: "Never booked" }], [{ bookedAt: null }]);
    await newOrder(org, [{ title: "Too old" }], [{ bookedAt: "2026-11-30T18:29:00Z" }]);
    await db.query("insert into public.accounting_items (organization_id, item_key, title, hsn_sac, rate_bps) values ($1, 'v:1', 'x', '6109', 500)", [org]);
    await db.query(
      "insert into public.accounting_item_costs (organization_id, item_key, effective_from, unit_cost_paise) values ($1, 'v:1', '2000-01-01', 5000), ($1, 'v:1', '2020-01-01', 6000), ($1, 'v:1', '2999-01-01', 7000)",
      [org]
    );

    const blank = { variant: null, sku: null, hsn_sac: null, rate_bps: null, unit_cost_paise: null };
    expect(await soldItems(org, "2026-12-01")).toEqual([
      { item_key: "v:1", title: "New name", variant: "M", sku: "N-M", orders: 2, quantity: 4, last_sold: "2026-12-11", hsn_sac: "6109", rate_bps: 500, unit_cost_paise: 6000 },
      { ...blank, item_key: "t:bag|", title: "Bag", orders: 1, quantity: 1, last_sold: "2026-12-10" },
      { ...blank, item_key: "t:cap|", title: "Cap", orders: 1, quantity: 1, last_sold: "2026-12-02" },
    ]);
  });
});

describe("accounting_items_todo", () => {
  it("counts an order with two uncosted items once", async () => {
    const org = await newOrg();
    const bookedAt = "2026-12-10T06:00:00Z";
    await newOrder(org, [{ title: "Cap" }, { title: "Bag" }], [{ bookedAt }, { bookedAt }]);
    await newOrder(org, [{ title: "cap" }, { variantId: "1", title: "Tee" }], [{ bookedAt }]);
    await newOrder(org, [{ variantId: "1", title: "Tee" }], [{ bookedAt }]);
    await newOrder(org, [{ variantId: "2", title: "Later" }], [{ bookedAt }]);
    await newOrder(org, [{ title: "Never sent" }], [{ bookedAt, status: "CANCELLED" }]);
    await newOrder(org, [{ title: "Too old" }], [{ bookedAt: "2026-11-30T18:29:00Z" }]);
    await db.query("insert into public.accounting_items (organization_id, item_key, title, rate_bps) values ($1, 'v:1', 'x', 0), ($1, 't:cap|', 'x', null)", [org]);
    // A cost that starts in the future is not a cost yet.
    await db.query(
      "insert into public.accounting_item_costs (organization_id, item_key, effective_from, unit_cost_paise) values ($1, 'v:1', '2000-01-01', 5000), ($1, 'v:2', '2999-01-01', 7000)",
      [org]
    );
    expect(await itemsTodo(org, "2026-12-01")).toEqual([{ items: 4, items_missing_cost: 3, orders_missing_cost: 3, items_missing_rate: 3 }]);

    // The same answer as the list of sold items gives.
    const listed = await soldItems(org, "2026-12-01");
    expect([listed.length, listed.filter((row) => row.unit_cost_paise === null).length, listed.filter((row) => row.rate_bps === null).length]).toEqual([4, 3, 3]);
  });

  it("answers zeros when nothing was sold", async () => {
    expect(await itemsTodo(await newOrg(), "2026-12-01")).toEqual([{ items: 0, items_missing_cost: 0, orders_missing_cost: 0, items_missing_rate: 0 }]);
  });
});

describe("accounting_cost_coverage", () => {
  it("coverage ignores returned orders", async () => {
    const org = await newOrg();
    const [costed, returned, plain, earlier] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await postBatch(org, [
      entry(costed, "sale"),
      entry(costed, "cogs"),
      entry(returned, "sale"),
      entry(returned, "cogs"),
      entry(returned, "rto", "2027-01-04"),
      entry(plain, "sale"),
      entry(earlier, "sale", "2026-11-30"),
      { ...entry(plain, "sale"), entry: { ...entry(plain, "sale").entry, source_id: null } },
    ]);
    expect(await coverage(org, "2026-12-01", "2026-12-31")).toEqual([{ orders: 2, costed: 1 }]);
    expect(await coverage(org, null, null)).toEqual([{ orders: 3, costed: 1 }]);
  });
});

describe("accounting_cod_outstanding", () => {
  const today = "2026-12-31";
  const cod = (bookedAt: string, amount: number, status?: string): Parcel => ({ bookedAt, mode: "COD", cod: amount, status });

  it("groups COD by age and leaves out paid and returned parcels", async () => {
    const org = await newOrg();
    const send = (parcel: Parcel) => newOrder(org, [{ title: "Tee" }], [parcel]);
    await send(cod("2026-12-16T06:00:00Z", 100.5)); // 15 days
    await send(cod("2026-12-15T06:00:00Z", 200)); // 16 days
    await send(cod("2026-12-01T06:00:00Z", 300)); // 30 days
    await send(cod("2026-11-30T06:00:00Z", 400)); // 31 days
    await send(cod("2026-11-30T20:00:00Z", 50)); // 1 Dec in India: 30 days
    for (const status of ["RTO", "CANCELLED", "FAILED", "DRAFT", "RECOVERY_REQUIRED"]) await send(cod("2026-12-16T06:00:00Z", 999, status));
    await send(cod("2026-12-16T06:00:00Z", 0));
    await send({ bookedAt: "2026-12-16T06:00:00Z", mode: "PREPAID", cod: 999 });
    await send({ bookedAt: null, mode: "COD", cod: 999 });
    for (const status of ["RECONCILED", "WRITTEN_OFF"]) {
      await reconcile(org, (await send(cod("2026-12-16T06:00:00Z", 999))).shipmentIds[0]!, status);
    }
    await reconcile(org, (await send(cod("2026-12-16T06:00:00Z", 10))).shipmentIds[0]!, "MISMATCH");

    expect(await codOutstanding(org, today)).toEqual([
      { bucket: "0-15", parcels: 2, amount_paise: 11050 },
      { bucket: "16-30", parcels: 3, amount_paise: 55000 },
      { bucket: "30+", parcels: 1, amount_paise: 40000 },
    ]);
  });

  it("starts from the books start date", async () => {
    const org = await newOrg();
    await newOrder(org, [{ title: "Tee" }], [cod("2026-11-30T18:29:00Z", 100)]);
    await newOrder(org, [{ title: "Tee" }], [cod("2026-11-30T18:31:00Z", 200)]);
    await db.query("insert into public.accounting_settings (organization_id, books_start_date) values ($1, '2026-12-01')", [org]);
    expect(await codOutstanding(org, today)).toEqual([{ bucket: "16-30", parcels: 1, amount_paise: 20000 }]);
  });
});

describe("tenant isolation", () => {
  it("another workspace sees nothing", async () => {
    const org = await newOrg(OWNER);
    const other = await newOrg(OUTSIDER);
    const { orderId } = await newOrder(org, [{ title: "Tee" }], [{ bookedAt: "2026-12-10T06:00:00Z", mode: "COD", cod: 100 }]);
    await db.query("insert into public.accounting_items (organization_id, item_key, title, rate_bps) values ($1, 't:tee|', 'Tee', 500)", [org]);
    await db.query("insert into public.accounting_item_costs (organization_id, item_key, effective_from, unit_cost_paise) values ($1, 't:tee|', '2000-01-01', 100)", [org]);
    await postBatch(org, [entry(orderId, "sale"), entry(orderId, "cogs")]);

    for (const table of ["accounting_items", "accounting_item_costs"]) {
      await asUser(OWNER, async () => expect((await db.query(`select * from public.${table}`)).rows).toHaveLength(1));
      await asUser(OUTSIDER, async () => expect((await db.query(`select * from public.${table}`)).rows).toHaveLength(0));
    }

    expect(await soldItems(other, "2026-12-01")).toEqual([]);
    expect(await itemsTodo(other, "2026-12-01")).toMatchObject([{ items: 0, orders_missing_cost: 0 }]);
    expect(await coverage(other, "2026-12-01", "2026-12-31")).toEqual([{ orders: 0, costed: 0 }]);
    expect(await codOutstanding(other, "2026-12-31")).toEqual([]);
    expect(await storedEntries(other)).toEqual({ entries: 0, lines: 0 });
    // The same item sold elsewhere does not pick up this workspace's cost or rate.
    await newOrder(other, [{ title: "Tee" }], [{ bookedAt: "2026-12-10T06:00:00Z" }]);
    expect(await itemsTodo(other, "2026-12-01")).toMatchObject([{ items: 1, items_missing_cost: 1, items_missing_rate: 1 }]);
    expect(await soldItems(other, "2026-12-01")).toMatchObject([{ item_key: "t:tee|", rate_bps: null, unit_cost_paise: null }]);
    // Posting the same source in another workspace makes its own entry there and leaves this one alone.
    await postBatch(other, [entry(orderId, "sale")]);
    expect(await storedEntries(other)).toEqual({ entries: 1, lines: 2 });
    expect(await storedEntries(org)).toEqual({ entries: 2, lines: 4 });
  });

  it("signed-in users can read items but not write them or call the functions", async () => {
    const org = await newOrg(OWNER);
    const calls = [
      "accounting_item_key('1', '', '', '')",
      `accounting_post_entries('${org}', '[]')`,
      `accounting_sold_items('${org}', '2026-12-01')`,
      `accounting_items_todo('${org}', '2026-12-01')`,
      `accounting_cost_coverage('${org}', '2026-12-01', '2026-12-31')`,
      `accounting_cod_outstanding('${org}', '2026-12-31')`,
    ];
    await asUser(OWNER, async () => {
      for (const table of ["accounting_items", "accounting_item_costs"]) {
        await expect(db.query(`insert into public.${table} (organization_id, item_key) values ($1, 'v:1')`, [org])).rejects.toThrow(/permission denied/);
        await expect(db.query(`update public.${table} set item_key = 'v:2'`)).rejects.toThrow(/permission denied/);
        await expect(db.query(`delete from public.${table}`)).rejects.toThrow(/permission denied/);
      }
      for (const call of calls) await expect(db.query(`select * from public.${call}`)).rejects.toThrow(/permission denied/);
    });
    await db.exec("set role service_role;");
    try {
      for (const call of calls) await db.query(`select * from public.${call}`);
      await db.query("insert into public.accounting_items (organization_id, item_key, title) values ($1, 'v:1', 'Tee')", [org]);
    } finally {
      await db.exec("reset role;");
    }
  });
});
