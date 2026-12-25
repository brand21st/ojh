/** Variant groups and the grouped store catalogue, on in-process PGlite. Never connects to a hosted project. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MANAGER = "11111111-1111-4111-8111-111111111111";
const VIEWER = "22222222-2222-4222-8222-222222222222";
const OWNER_B = "33333333-3333-4333-8333-333333333333";
const OPERATOR = "44444444-4444-4444-8444-444444444444";
const SUSPENDED = "55555555-5555-4555-8555-555555555555";
const MIGRATION = "20261224110000_product_variant_groups.sql";
const SAVE = "public.save_product_group(uuid, uuid, uuid, text, jsonb, jsonb, jsonb)";
const CATALOG =
  "public.public_store_catalog_page(uuid, text, uuid, numeric, numeric, boolean, text, integer, integer, text)";

type Member = {
  productId?: string | null;
  values: unknown;
  sku?: unknown;
  price?: unknown;
  compareAtPrice?: unknown;
  stock?: unknown;
};
type Row = Record<string, unknown>;

let db: PGlite;
const readMigration = (file: string) => readFileSync(path.join(process.cwd(), "supabase/migrations", file), "utf8");
const query = async <T = Row>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const one = async <T = Row>(sql: string, params: unknown[] = []) => (await query<T>(sql, params))[0];

async function as<T>(role: string, uid: string, fn: () => Promise<T>) {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${uid}', false);`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false);");
  }
}

const sizes = (...values: string[]) => [{ name: "Size", values }];
const member = (size: string, over: Partial<Member> = {}): Member => ({
  productId: null,
  values: { Size: size },
  sku: `TEE-${size}`,
  price: 499,
  compareAtPrice: null,
  stock: 5,
  ...over,
});

type SaveInput = { org?: string; groupId?: string | null; base: string | null; name?: unknown; options?: unknown; members: unknown; expected?: unknown };
async function callSave(input: SaveInput) {
  const row = await one<{ id: string }>(`select public.save_product_group($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb) as id`, [
    input.org ?? ORG_A,
    input.groupId ?? null,
    input.base,
    input.name === undefined ? "Tee" : input.name,
    JSON.stringify(input.options ?? sizes("S", "M", "L")),
    JSON.stringify(input.members),
    input.expected === undefined ? null : JSON.stringify(input.expected),
  ]);
  return row.id;
}
const save = (input: SaveInput) => as("authenticated", MANAGER, () => callSave(input));

async function product(over: { org?: string; name?: string; sku: string; price?: number; stock?: number }) {
  const row = await one<{ id: string }>(
    "select public.create_inventory_product($1, $2, $3, $4, 200, true, true, 0, $5) as id",
    [over.org ?? ORG_A, over.name ?? over.sku, over.sku, over.price ?? 499, over.stock ?? 5]
  );
  return row.id;
}
const members = (groupId: string) =>
  query<{ id: string; name: string; sku: string; price: string; option_values: Row; variant_position: number }>(
    "select id, name, sku, price, option_values, variant_position from public.products where group_id = $1 order by variant_position",
    [groupId]
  );
/** What an editor that loads the group now would send back. */
const loaded = async (groupId: string) =>
  (await query<{ id: string; sku: string; price: string; compare: string | null }>(
    "select id, sku, price, compare_at_price as compare from public.products where group_id = $1", [groupId]
  )).map((row) => ({ productId: row.id, sku: row.sku, price: Number(row.price), compareAtPrice: row.compare === null ? null : Number(row.compare) }));
const onHand = async (id: string) =>
  (await one<{ on_hand: number }>("select on_hand from public.inventory_balances where product_id = $1", [id])).on_hand;
const count = async (table: string) => (await one<{ n: number }>(`select count(*)::int as n from public.${table}`)).n;

type CatalogInput = {
  org?: string; q?: string | null; category?: string | null; min?: number | null; max?: number | null;
  inStock?: boolean | null; sort?: string | null; limit?: number; offset?: number;
};
const catalog = (input: CatalogInput = {}) =>
  as("service_role", "", () =>
    query<{ product_id: string; total_count: number }>(
      "select product_id, total_count::int from public.public_store_catalog_page($1, $2, $3, $4, $5, $6, $7, $8, $9)",
      [input.org ?? ORG_A, input.q ?? null, input.category ?? null, input.min ?? null, input.max ?? null,
        input.inStock ?? null, input.sort ?? null, input.limit ?? 24, input.offset ?? 0]
    )
  );
const ids = async (input: CatalogInput = {}) => (await catalog(input)).map((row) => row.product_id);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    set check_function_bodies = off;
    create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    create schema auth;
    grant usage on schema auth to anon, authenticated, service_role;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function public.set_updated_at() returns trigger language plpgsql as $$
      begin new.updated_at = now(); return new; end $$;
    create type public.member_role as enum ('OWNER', 'ADMIN', 'MANAGER', 'OPERATOR', 'VIEWER');
    create table public.organizations (id uuid primary key);
    create table public.organization_members (organization_id uuid, user_id uuid, role public.member_role, status text default 'ACTIVE');
    create function public.is_org_member(org_id uuid) returns boolean language sql stable security definer set search_path = public as $$
      select exists (select 1 from public.organization_members m
        where m.organization_id = org_id and m.user_id = auth.uid() and m.status = 'ACTIVE') $$;
    create function public.has_org_role(org_id uuid, roles public.member_role[]) returns boolean language sql stable security definer set search_path = public as $$
      select exists (select 1 from public.organization_members m
        where m.organization_id = org_id and m.user_id = auth.uid() and m.role = any(roles) and m.status = 'ACTIVE') $$;
    create table public.orders (id uuid primary key default gen_random_uuid(), organization_id uuid, status text, created_at timestamptz);
    create table public.order_line_items (id uuid primary key default gen_random_uuid(), organization_id uuid, order_id uuid);
    create table public.shipments (organization_id uuid);
    create table public.background_jobs (organization_id uuid);
    create table public.labels (organization_id uuid);
    create table public.customers (organization_id uuid);
    create table public.addresses (organization_id uuid);
    create table public.storefront_events (organization_id uuid, event_type text, created_at timestamptz);
  `);
  for (const table of ["orders", "shipments", "order_line_items", "background_jobs", "labels", "customers", "addresses"]) {
    await db.exec(`create policy ${table}_tenant_all on public.${table} for all using (public.is_org_member(organization_id));`);
  }
  for (const file of [
    "20261007020000_inventory_products.sql",
    "20261007040000_storefront_and_stock_commit.sql",
    "20261007050000_inventory_v2.sql",
    "20261007060000_inventory_master_analytics.sql",
    "20261007140000_product_return_available.sql",
    "20261119130000_storefront_coupons.sql",
    "20261119150000_product_box_dimensions.sql",
    "20261126180000_product_store_sync.sql",
    "20261223100000_member_check_once_per_query.sql",
  ]) {
    await db.exec(`begin; ${readMigration(file)} commit;`);
  }
  await db.exec("set check_function_bodies = on;");
  await db.exec(`begin; ${readMigration(MIGRATION)} commit;`);
  await db.exec(`begin; ${readMigration(MIGRATION)} commit;`); // re-runnable
}, 60000);

afterAll(async () => { await db?.close(); });

beforeEach(async () => {
  await db.exec(`
    reset role;
    truncate public.organizations, public.organization_members cascade;
    insert into public.organizations values ('${ORG_A}'), ('${ORG_B}');
    insert into public.organization_members values
      ('${ORG_A}', '${MANAGER}', 'MANAGER', 'ACTIVE'), ('${ORG_A}', '${VIEWER}', 'VIEWER', 'ACTIVE'), ('${ORG_A}', '${OPERATOR}', 'OPERATOR', 'ACTIVE'),
      ('${ORG_A}', '${SUSPENDED}', 'OWNER', 'SUSPENDED'), ('${ORG_B}', '${OWNER_B}', 'OWNER', 'ACTIVE');
    insert into auth.users values ('${MANAGER}'), ('${VIEWER}'), ('${OWNER_B}') on conflict do nothing;
  `);
});

describe("product groups", () => {
  it("keeps the group inside one workspace", async () => {
    const mine = await product({ sku: "A" });
    const theirs = await product({ org: ORG_B, sku: "B" });
    const theirGroup = await callSave({ org: ORG_B, base: theirs, members: [member("S", { productId: theirs })] });
    await expect(query("update public.products set group_id = $1 where id = $2", [theirGroup, mine])).rejects.toThrow(/products_group_fk/);
  });

  it("checks the workspace of every id, for the service role too", async () => {
    const mine = await product({ sku: "A" });
    const theirs = await product({ org: ORG_B, sku: "B" });
    const theirGroup = await callSave({ org: ORG_B, base: theirs, members: [member("S", { productId: theirs })] });
    const asService = (input: SaveInput) => as("service_role", "", () => callSave(input));
    const own = member("S", { productId: mine });

    await expect(asService({ base: mine, members: [own, member("M", { productId: theirs })] })).rejects.toMatchObject({ code: "P0002" });
    await expect(asService({ base: theirs, members: [own, member("M")] })).rejects.toMatchObject({ code: "P0002" });
    await expect(asService({ base: mine, groupId: theirGroup, members: [own] })).rejects.toMatchObject({ code: "P0002" });
    expect((await members(theirGroup)).map((row) => row.sku)).toEqual(["TEE-S"]);
    expect(await count("product_groups")).toBe(1);
    await expect(asService({ base: mine, members: [own] })).resolves.toBeTruthy();
  });

  it("deleting a group keeps products", async () => {
    const base = await product({ sku: "A" });
    const groupId = await save({ base, members: [member("S", { productId: base }), member("M")] });
    await as("authenticated", MANAGER, () => query("delete from public.product_groups where id = $1", [groupId]));
    const rows = await query("select organization_id, group_id from public.products");
    expect(rows).toEqual([
      { organization_id: ORG_A, group_id: null },
      { organization_id: ORG_A, group_id: null },
    ]);
  });

  it("deleting a workspace deletes its groups and products", async () => {
    const base = await product({ sku: "A" });
    await save({ base, members: [member("S", { productId: base }), member("M")] });
    await query("delete from public.organizations where id = $1", [ORG_A]);
    expect(await count("product_groups")).toBe(0);
    expect(await count("products")).toBe(0);
  });

  it("rejects duplicate combinations", async () => {
    const base = await product({ sku: "A" });
    await expect(
      save({ base, members: [member("M", { productId: base }), member("M", { sku: "OTHER" })] })
    ).rejects.toThrow("Two variants have the same options.");
  });

  it("creates missing variants in one go", async () => {
    const base = await product({ name: "Plain tee", sku: "TEE" });
    const [category] = await query<{ id: string }>(
      "insert into public.product_categories (organization_id, name, slug) values ($1, 'Shirts', 'shirts') returning id", [ORG_A]
    );
    await query("insert into public.product_category_members (product_id, category_id, organization_id) values ($1, $2, $3)", [base, category.id, ORG_A]);
    await query(
      `update public.products set description = 'Soft cotton', weight_grams = 180, length_cm = 30, width_cm = 20, height_cm = 3,
         low_stock_threshold = 12, prepaid_enabled = false, cod_advance_percent = 10, return_available = false, store_visible = false where id = $1`, [base]
    );
    const groupId = await save({
      base, name: " Tee ",
      members: [member("S", { productId: base }), member("M", { price: 550, compareAtPrice: 700, stock: 7 }), member("L", { stock: 0 })],
    });

    const rows = await members(groupId);
    expect(rows.map((row) => [row.name, row.sku, Number(row.price), row.option_values, row.variant_position])).toEqual([
      ["Plain tee", "TEE-S", 499, { Size: "S" }, 0],
      ["Tee - M", "TEE-M", 550, { Size: "M" }, 1],
      ["Tee - L", "TEE-L", 499, { Size: "L" }, 2],
    ]);
    const [, medium, large] = rows;
    expect(
      await one(
        `select description, weight_grams, length_cm::float, width_cm::float, height_cm::float, prepaid_enabled, cod_enabled,
           cod_advance_percent::float, return_available, store_visible, active, compare_at_price::float, public_slug, low_stock_threshold
         from public.products where id = $1`, [medium.id]
      )
    ).toEqual({
      description: "Soft cotton", weight_grams: 180, length_cm: 30, width_cm: 20, height_cm: 3, prepaid_enabled: false, cod_enabled: true,
      cod_advance_percent: 10, return_available: false, store_visible: false, active: true, compare_at_price: 700, low_stock_threshold: 12,
      public_slug: `tee-m-${medium.id.slice(-6)}`,
    });
    expect(await query("select category_id, organization_id from public.product_category_members where product_id = $1", [medium.id]))
      .toEqual([{ category_id: category.id, organization_id: ORG_A }]);
    expect(await query("select reason, quantity_delta, created_by from public.inventory_movements where product_id = $1", [medium.id]))
      .toEqual([{ reason: "OPENING", quantity_delta: 7, created_by: MANAGER }]);
    expect(await onHand(large.id)).toBe(0);
    expect(await one("select organization_id, name, options, source from public.product_groups where id = $1", [groupId]))
      .toEqual({ organization_id: ORG_A, name: "Tee", options: sizes("S", "M", "L"), source: null });
  });

  it("puts a new variant on the coupons of the product it was copied from", async () => {
    const base = await product({ sku: "A" });
    const joining = await product({ sku: "B" });
    const theirs = await product({ org: ORG_B, sku: "A" });
    const coupon = async (code: string, appliesTo: string, productIds: string[], org = ORG_A) =>
      query(`insert into public.storefront_coupons (organization_id, code, discount_type, value, applies_to, product_ids, status)
        values ($1, $2, 'PERCENT', 10, $3, $4, case when $2 = 'PAUSED' then 'PAUSED' else 'ACTIVE' end)`, [org, code, appliesTo, productIds]);
    const filler = Array.from({ length: 199 }, () => crypto.randomUUID());
    await coupon("BOTH", "PRODUCTS", [joining, base]);
    await coupon("PAUSED", "PRODUCTS", [base]);
    await coupon("OTHER", "PRODUCTS", [joining]);
    await coupon("ALL", "ALL", []);
    await coupon("FULL", "PRODUCTS", [base, ...filler]);
    await coupon("THEIRS", "PRODUCTS", [theirs], ORG_B);
    const scopes = async () =>
      Object.fromEntries((await query<{ code: string; product_ids: string[] }>("select code, product_ids from public.storefront_coupons")).map((row) => [row.code, row.product_ids]));

    const before = await scopes();
    const groupId = await save({ base, members: [member("S", { productId: base }), member("M", { productId: joining })] });
    expect(await scopes()).toEqual(before);

    await save({ base, groupId, members: [member("S", { productId: base }), member("M", { productId: joining }), member("L"), member("XL")], options: sizes("S", "M", "L", "XL") });
    const [, , large, extra] = await members(groupId);
    expect(await scopes()).toEqual({ ...before, BOTH: [joining, base, large.id, extra.id], PAUSED: [base, large.id, extra.id] });
  });

  it("names new variants in option order and keeps long names within 200 characters", async () => {
    const base = await product({ sku: "A" });
    const options = [{ name: "Size", values: ["S", "M"] }, { name: "Colour", values: ["Red", "നീല"] }];
    const groupId = await save({
      base, name: "x".repeat(200), options,
      members: [
        member("S", { productId: base, values: { Colour: "Red", Size: "S" } }),
        member("M", { values: { Colour: "Red", Size: "M" } }),
        member("M", { values: { Colour: "നീല", Size: "M" }, sku: "TEE-M-BLUE" }),
      ],
    });
    const rows = await members(groupId);
    expect(rows[1].name).toBe(`${"x".repeat(190)} - M / Red`);
    expect(rows[2].name).toMatch(/ - M \/ നീല$/);
    expect(new Set((await query("select public_slug from public.products where group_id = $1 and id <> $2", [groupId, base])).map((r) => r.public_slug)).size).toBe(2);
  });

  it("a new variant of an inactive product stays off the store", async () => {
    const base = await product({ sku: "A" });
    await query("update public.products set active = false where id = $1", [base]);
    await save({ base, members: [member("S", { productId: base }), member("M")] });
    expect(await catalog()).toEqual([]);
  });

  it("is all or nothing", async () => {
    const base = await product({ sku: "A" });
    await product({ sku: "Taken" });
    await expect(
      save({ base, members: [member("S", { productId: base }), member("M"), member("L", { sku: " taken " })] })
    ).rejects.toMatchObject({ code: "23505", message: "The SKU taken is already used by another product." });
    expect(await count("products")).toBe(2);
    expect(await count("product_groups")).toBe(0);
    expect(await one("select sku, group_id from public.products where id = $1", [base])).toEqual({ sku: "A", group_id: null });
  });

  it("updates members without touching stock", async () => {
    const base = await product({ sku: "A", stock: 3 });
    const groupId = await save({ base, members: [member("S", { productId: base, stock: 99 }), member("M")] });
    const again = await save({
      base, groupId, name: "Tee 2",
      members: [member("S", { productId: base, sku: "NEW", price: 650, compareAtPrice: 800, stock: 99 }), member("M", { productId: (await members(groupId))[1].id, stock: 99 })],
    });
    expect(again).toBe(groupId);
    expect(await one("select sku, price::float, compare_at_price::float from public.products where id = $1", [base]))
      .toEqual({ sku: "NEW", price: 650, compare_at_price: 800 });
    expect(await onHand(base)).toBe(3);
    expect(await onHand((await members(groupId))[1].id)).toBe(5);
    expect((await one("select name from public.product_groups")).name).toBe("Tee 2");
    expect(await count("products")).toBe(2);
  });

  it("changes nothing when the last variant of an existing group has a taken SKU", async () => {
    const base = await product({ sku: "A" });
    await product({ sku: "Taken" });
    const groupId = await save({ base, members: [member("S", { productId: base }), member("M"), member("L")] });
    const state = async () => ({
      members: await members(groupId),
      group: await one("select name, options, updated_at from public.product_groups where id = $1", [groupId]),
      products: await count("products"),
    });
    const before = await state();
    const [small, medium, large] = before.members;
    await expect(
      save({
        base, groupId, name: "Tee 2", options: sizes("XS", "XL", "XXL"),
        members: [
          member("XS", { productId: medium.id, sku: "NEW-1", price: 1 }),
          member("XL", { productId: small.id, sku: "NEW-2" }),
          member("XXL", { productId: large.id, sku: "TAKEN" }),
        ],
      })
    ).rejects.toMatchObject({ code: "23505", message: "The SKU TAKEN is already used by another product." });
    expect(await state()).toEqual(before);
  });

  it("lets two variants swap options, SKUs and places", async () => {
    const base = await product({ sku: "A" });
    const groupId = await save({ base, members: [member("S", { productId: base }), member("M")] });
    const [small, medium] = await members(groupId);
    await save({ base, groupId, members: [member("S", { productId: medium.id }), member("M", { productId: small.id })] });
    expect((await members(groupId)).map((row) => [row.id, row.sku, row.option_values])).toEqual([
      [medium.id, "TEE-S", { Size: "S" }],
      [small.id, "TEE-M", { Size: "M" }],
    ]);
  });

  it("removes left-out members", async () => {
    const base = await product({ sku: "A" });
    const groupId = await save({ base, members: [member("S", { productId: base }), member("M"), member("L")] });
    const [, medium, large] = await members(groupId);
    await save({ base, groupId, members: [member("L", { productId: large.id }), member("S", { productId: base })] });
    expect((await members(groupId)).map((row) => row.id)).toEqual([large.id, base]);
    expect(await one("select group_id, option_values, variant_position, sku, active from public.products where id = $1", [medium.id]))
      .toEqual({ group_id: null, option_values: {}, variant_position: 0, sku: "TEE-M", active: true });
  });

  it("does not take a product from another group", async () => {
    const first = await product({ sku: "A", name: "Blue tee" });
    const second = await product({ sku: "B" });
    const groupId = await save({ base: first, members: [member("S", { productId: first })] });
    await expect(
      save({ base: second, members: [member("S", { productId: second, sku: "X" }), member("M", { productId: first })] })
    ).rejects.toThrow('"Blue tee" already belongs to another group of variants. Remove it from that group first.');
    // Saving the same new group twice (a double click) must not make a second one.
    await expect(save({ base: first, members: [member("S", { productId: first })] })).rejects.toThrow(/already belongs/);
    expect(await members(groupId)).toHaveLength(1);
    expect(await count("product_groups")).toBe(1);
  });

  it("says when the group was deleted", async () => {
    const base = await product({ sku: "A" });
    await expect(save({ base, groupId: crypto.randomUUID(), members: [member("S", { productId: base })] }))
      .rejects.toMatchObject({ code: "P0002", message: "This group of variants was not found. Refresh the page and try again." });
  });

  it("viewers cannot save", async () => {
    const base = await product({ sku: "A" });
    for (const user of [VIEWER, OPERATOR, SUSPENDED, OWNER_B]) {
      await expect(
        as("authenticated", user, () => callSave({ base, members: [member("S", { productId: base })] }))
      ).rejects.toMatchObject({ code: "42501" });
    }
    await expect(as("anon", "", () => callSave({ base, members: [member("S", { productId: base })] }))).rejects.toMatchObject({ code: "42501" });
  });

  it("members read groups, only inventory roles write them", async () => {
    const base = await product({ sku: "A" });
    await save({ base, members: [member("S", { productId: base })] });
    const read = (user: string) => as("authenticated", user, () => query("select id from public.product_groups"));
    expect(await read(VIEWER)).toHaveLength(1);
    expect(await read(OWNER_B)).toHaveLength(0);
    expect(await read(SUSPENDED)).toHaveLength(0);
    await expect(as("anon", "", () => query("select id from public.product_groups"))).rejects.toThrow(/permission denied/);

    const insert = (user: string, org: string) => as("authenticated", user, () =>
      query("insert into public.product_groups (organization_id, name, options) values ($1, 'G', $2::jsonb)", [org, JSON.stringify(sizes("S"))]));
    await expect(insert(VIEWER, ORG_A)).rejects.toThrow(/row-level security/);
    await expect(insert(MANAGER, ORG_B)).rejects.toThrow(/row-level security/);
    await expect(insert(MANAGER, ORG_A)).resolves.toBeTruthy();
    for (const sql of ["update public.product_groups set name = 'x' returning id", "delete from public.product_groups returning id"]) {
      expect(await as("authenticated", VIEWER, () => query(sql))).toHaveLength(0);
      expect(await as("authenticated", OWNER_B, () => query(sql))).toHaveLength(0);
    }
    const plan = await as("authenticated", VIEWER, () => query("explain select id from public.product_groups"));
    expect(JSON.stringify(plan)).not.toMatch(/is_org_member|inventory_writer/);
  });

  it("allows one group per imported store product", async () => {
    const insert = (source: string | null, external: string | null) =>
      query("insert into public.product_groups (organization_id, name, options, source, external_product_id) values ($1, 'G', $2::jsonb, $3, $4)",
        [ORG_A, JSON.stringify(sizes("S")), source, external]);
    await insert(null, null);
    await insert(null, null);
    await insert("shopify", "1");
    await insert("woocommerce", "1");
    await expect(insert("shopify", "1")).rejects.toMatchObject({ code: "23505" });
    await expect(insert("shopify", null)).rejects.toMatchObject({ code: "23514" });
  });
});

describe("saves from an old screen", () => {
  const CHANGED = "These variants were changed by someone else. Refresh the page and try again.";
  async function openGroup() {
    const base = await product({ sku: "A" });
    const groupId = await save({ base, members: [member("S", { productId: base, price: 499.5, compareAtPrice: 699 }), member("M")] });
    const [small, medium] = await members(groupId);
    const mine = [member("S", { productId: small.id, price: 550 }), member("M", { productId: medium.id })];
    return { base, groupId, small, medium, mine, expected: await loaded(groupId) };
  }

  it("saves when nothing changed, whatever the order and letter case of the ids", async () => {
    const { base, groupId, small, mine, expected } = await openGroup();
    const shuffled = [...expected].reverse().map((item) => ({ ...item, productId: item.productId.toUpperCase() }));
    await save({ base, groupId, members: mine, expected: shuffled });
    expect(Number((await members(groupId)).find((row) => row.id === small.id)!.price)).toBe(550);
  });

  it("stops when someone added a variant, and keeps theirs", async () => {
    const { base, groupId, mine, expected } = await openGroup();
    await save({ base, groupId, members: [...mine, member("L")] });
    await expect(save({ base, groupId, members: mine, expected })).rejects.toMatchObject({ code: "P0001", message: CHANGED });
    expect(await members(groupId)).toHaveLength(3);
  });

  it("stops when someone removed a variant", async () => {
    const { base, groupId, mine, expected } = await openGroup();
    await save({ base, groupId, members: [mine[0]] });
    await expect(save({ base, groupId, members: mine, expected })).rejects.toThrow(CHANGED);
    expect(await members(groupId)).toHaveLength(1);
  });

  it.each([["price", "777"], ["sku", "'NEW'"], ["compare_at_price", "800"], ["compare_at_price", "null"]])(
    "stops when someone changed %s to %s",
    async (column, value) => {
      const { base, groupId, small, mine, expected } = await openGroup();
      await query(`update public.products set ${column} = ${value} where id = $1`, [small.id]);
      const before = await members(groupId);
      await expect(save({ base, groupId, members: mine, expected })).rejects.toThrow(CHANGED);
      expect(await members(groupId)).toEqual(before);
    }
  );

  it("allows stock to change meanwhile, and leaves it alone", async () => {
    const { base, groupId, small, mine, expected } = await openGroup();
    await query("update public.inventory_balances set on_hand = 2 where product_id = $1", [small.id]);
    await save({ base, groupId, members: mine, expected });
    expect(await onHand(small.id)).toBe(2);
  });

  it("compares the first product of a new group", async () => {
    const base = await product({ sku: "A", price: 499 });
    const mine = [member("S", { productId: base }), member("M")];
    const now = { productId: base, sku: "A", price: 499, compareAtPrice: null };
    await expect(save({ base, members: mine, expected: [{ ...now, price: 450 }] })).rejects.toThrow(CHANGED);
    await expect(save({ base, members: mine, expected: [] })).rejects.toThrow(CHANGED);
    expect(await count("product_groups")).toBe(0);
    await expect(save({ base, members: mine, expected: [now] })).resolves.toBeTruthy();
  });

  it("skips the check without a list", async () => {
    const { base, groupId, small, mine } = await openGroup();
    await query("update public.products set price = 777 where id = $1", [small.id]);
    await save({ base, groupId, members: mine });
    expect(Number((await members(groupId))[0].price)).toBe(550);
  });
});

describe("limits and messages", () => {
  const many = (n: number, prefix = "V") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
  const S = sizes("S");
  const bad: Array<[string, { name?: unknown; options?: unknown; members?: unknown[] }, string]> = [
    ["no name", { name: "  " }, "Enter a name between 1 and 200 characters."],
    ["a null name", { name: null }, "Enter a name between 1 and 200 characters."],
    ["a long name", { name: "x".repeat(201) }, "Enter a name between 1 and 200 characters."],
    ["no options", { options: [] }, "Add between 1 and 3 options, such as Size or Colour."],
    ["options that are not a list", { options: {} }, "Add between 1 and 3 options, such as Size or Colour."],
    ["4 options", { options: ["A", "B", "C", "D"].map((name) => ({ name, values: ["1"] })) }, "Add between 1 and 3 options, such as Size or Colour."],
    ["a blank option name", { options: [{ name: " ", values: ["S"] }] }, "Option names must be 1 to 30 characters, without spaces at the start or end."],
    ["a 31-character option name", { options: [{ name: "x".repeat(31), values: ["S"] }] }, "Option names must be 1 to 30 characters, without spaces at the start or end."],
    ["an option that is not an object", { options: ["Size"] }, "Option names must be 1 to 30 characters, without spaces at the start or end."],
    ["the same option name twice", { options: [...S, { name: "size", values: ["S"] }] }, "Two options have the same name."],
    ["no values", { options: [{ name: "Size", values: [] }] }, "Each option needs between 1 and 30 values."],
    ["missing values", { options: [{ name: "Size" }] }, "Each option needs between 1 and 30 values."],
    ["31 values", { options: [{ name: "Size", values: many(31) }] }, "Each option needs between 1 and 30 values."],
    ["a 61-character value", { options: sizes("x".repeat(61)) }, "Option values must be 1 to 60 characters, without spaces at the start or end."],
    ["a value that is not text", { options: [{ name: "Size", values: [1] }] }, "Option values must be 1 to 60 characters, without spaces at the start or end."],
    ["the same value twice", { options: sizes("S", "S") }, "An option has the same value twice."],
    ["no variants", { members: [] }, "Add between 1 and 100 variants."],
    ["101 variants", { members: many(101).map((v) => member(v)) }, "Add between 1 and 100 variants."],
    ["a value that isn't listed", { members: [member("XL")] }, "Choose one of the listed values for every option of each variant."],
    ["a missing option", { members: [member("S", { values: {} })] }, "Choose one of the listed values for every option of each variant."],
    ["an extra option", { members: [member("S", { values: { Size: "S", Fit: "Slim" } })] }, "Choose one of the listed values for every option of each variant."],
    ["values that are not an object", { members: [member("S", { values: ["S"] })] }, "Choose one of the listed values for every option of each variant."],
    ["a variant that is not an object", { members: ["S"] }, "Choose one of the listed values for every option of each variant."],
    ["a blank SKU", { members: [member("S", { sku: " " })] }, "Enter a SKU of 1 to 64 characters for every variant."],
    ["a missing SKU", { members: [member("S", { sku: undefined })] }, "Enter a SKU of 1 to 64 characters for every variant."],
    ["a 65-character SKU", { members: [member("S", { sku: "x".repeat(65) })] }, "Enter a SKU of 1 to 64 characters for every variant."],
    ["the same SKU twice", { members: [member("S", { sku: "a" }), member("M", { sku: "A " })] }, "Two variants have the same SKU."],
    ["a negative price", { members: [member("S", { price: -1 })] }, "Enter a price of 0 or more for every variant."],
    ["a missing price", { members: [member("S", { price: null })] }, "Enter a price of 0 or more for every variant."],
    ["a price as text", { members: [member("S", { price: "499" })] }, "Enter a price of 0 or more for every variant."],
    ["a price too large to save", { members: [member("S", { price: 1e10 })] }, "Enter a price of 0 or more for every variant."],
    ["a negative compare-at price", { members: [member("S", { compareAtPrice: -1 })] }, "The compare-at price must be 0 or more."],
    ["negative stock", { members: [member("S", { stock: -1 })] }, "Stock must be a whole number, 0 or more."],
    ["part of a unit in stock", { members: [member("S", { stock: 1.5 })] }, "Stock must be a whole number, 0 or more."],
    ["stock too large to save", { members: [member("S", { stock: 3e9 })] }, "Stock must be a whole number, 0 or more."],
    ["an id that is not an id", { members: [member("S", { productId: "nope" })] }, "Product not found. Refresh the page and try again."],
  ];
  it.each(bad)("rejects %s", async (_label, over, message) => {
    const base = await product({ sku: "BASE" });
    await expect(
      save({ base, name: over.name, options: over.options, members: over.members ?? [member("S")] })
    ).rejects.toMatchObject({ message });
    expect(await count("products")).toBe(1);
    expect(await count("product_groups")).toBe(0);
  });

  it("rejects the same product twice and a missing base", async () => {
    const base = await product({ sku: "BASE" });
    await expect(save({ base, members: [member("S", { productId: base }), member("M", { productId: base })] }))
      .rejects.toThrow("The same product is listed twice.");
    await expect(save({ base: null, members: [member("S", { productId: base })] })).rejects.toThrow(/Product not found/);
  });

  it("accepts exactly 3 options, 30 values and 100 variants", async () => {
    const base = await product({ sku: "BASE" });
    const options = [
      { name: "x".repeat(30), values: many(30, "a".repeat(58)) },
      { name: "Fit", values: many(4) },
      { name: "Pack", values: ["1"] },
    ];
    const list = Array.from({ length: 100 }, (_, i) =>
      member("", { values: { [options[0].name]: options[0].values[i % 25], Fit: options[1].values[Math.floor(i / 25)], Pack: "1" }, sku: `K${i}`, productId: i ? null : base })
    );
    const groupId = await save({ base, options, members: list });
    expect(await members(groupId)).toHaveLength(100);
  });

  it("applies the option limits to direct writes too", async () => {
    const insert = (options: unknown) => as("authenticated", MANAGER, () =>
      query("insert into public.product_groups (organization_id, name, options) values ($1, 'G', $2::jsonb)", [ORG_A, JSON.stringify(options)]));
    await expect(insert(sizes(...many(31)))).rejects.toMatchObject({ code: "23514" });
    await expect(insert({})).rejects.toMatchObject({ code: "23514" });
  });
});

describe("store catalogue", () => {
  async function shirt(list: Array<Partial<Member> & { size: string }>, name = "Shirt") {
    const base = await product({ name, sku: `${name}-base`, stock: Number(list[0].stock ?? 5) });
    const groupId = await save({
      base, name, options: sizes(...list.map((row) => row.size)),
      members: list.map(({ size, ...over }, i) => member(size, { sku: `${name}-${size}`, productId: i ? null : base, ...over })),
    });
    return { groupId, rows: await members(groupId) };
  }

  it("lists one row per group", async () => {
    const group = await shirt(Array.from({ length: 12 }, (_, i) => ({ size: `S${i}` })));
    for (let i = 0; i < 12; i += 1) await product({ sku: `P${i}` });
    const page = await catalog({ limit: 12 });
    expect(new Set(page.map((row) => row.product_id)).size).toBe(12);
    expect(page.map((row) => row.total_count)).toEqual(Array(12).fill(13));
    const all = await ids({ limit: 48 });
    expect(all.filter((id) => group.rows.some((row) => row.id === id))).toEqual([group.rows[0].id]);
  });

  it("lists products exactly as before when there are no groups", async () => {
    for (let i = 0; i < 5; i += 1) await product({ sku: `P${i}` });
    const before = await query("select id from public.products order by created_at desc, id");
    expect(await ids()).toEqual(before.map((row) => row.id));
    expect(await ids({ org: ORG_B })).toEqual([]);
  });

  it("picks an in-stock variant", async () => {
    const { rows } = await shirt([{ size: "S", stock: 0 }, { size: "M", stock: 0 }, { size: "L" }, { size: "XL" }]);
    expect(await ids()).toEqual([rows[2].id]);
  });

  it("shows the first variant when all are sold out", async () => {
    const { rows } = await shirt([{ size: "S", stock: 0 }, { size: "M", stock: 0 }]);
    expect(await ids()).toEqual([rows[0].id]);
  });

  it("filters by variant", async () => {
    const { rows } = await shirt([{ size: "S", price: 499 }, { size: "M", price: 550 }, { size: "L", price: 700 }]);
    expect(await catalog({ min: 500, max: 600 })).toEqual([{ product_id: rows[1].id, total_count: 1 }]);
    expect(await ids({ min: 550, max: 550 })).toEqual([rows[1].id]);
    expect(await ids({ min: 800 })).toEqual([]);

    const soldOut = await shirt([{ size: "S", stock: 0 }, { size: "M", stock: 0 }], "Gone");
    expect(await ids()).toContain(soldOut.rows[0].id);
    expect(await ids({ inStock: true })).toEqual([rows[0].id]);
    expect(await catalog({ inStock: false })).toHaveLength(2);

    await query("update public.products set store_visible = false where id = $1", [rows[0].id]);
    await query("update public.products set active = false where id = $1", [rows[1].id]);
    // One visible variant left: still one row.
    expect(await ids({ inStock: true })).toEqual([rows[2].id]);
    await query("update public.products set active = false where id = $1", [rows[2].id]);
    expect(await ids({ inStock: true })).toEqual([]);
  });

  it("search finds the group name, SKU and category name", async () => {
    const { rows } = await shirt([{ size: "S" }, { size: "M" }], "Linen Kurta");
    await query("update public.products set name = 'plain' where id = $1", [rows[0].id]);
    const mug = await product({ name: "Mug", sku: "MUG-1" });
    const [category] = await query<{ id: string }>(
      "insert into public.product_categories (organization_id, name, slug) values ($1, 'Kitchenware', 'kitchen') returning id", [ORG_A]
    );
    await query("insert into public.product_category_members (product_id, category_id, organization_id) values ($1, $2, $3)", [mug, category.id, ORG_A]);

    expect(await ids({ q: " linen kurta " })).toEqual([rows[0].id]);
    expect(await ids({ q: "kurta-m" })).toEqual([rows[1].id]);
    expect(await ids({ q: "kitchen" })).toEqual([mug]);
    expect(await ids({ q: "mug" })).toEqual([mug]);
    expect(await ids({ q: "sofa" })).toEqual([]);
    expect(await ids({ q: "  " })).toHaveLength(2);
    expect(await ids({ category: category.id })).toEqual([mug]);
    expect(await ids({ category: crypto.randomUUID() })).toEqual([]);
  });

  it("treats %, _ and \\ in a search as plain characters", async () => {
    const percent = await product({ name: "100% cotton", sku: "P1" });
    const underscore = await product({ name: "Tee", sku: "T_1" });
    const slash = await product({ name: "Back\\slash", sku: "P2" });
    await product({ name: "Mug", sku: "M1" });
    expect(await ids({ q: "%" })).toEqual([percent]);
    expect(await ids({ q: "_" })).toEqual([underscore]);
    expect(await ids({ q: "\\" })).toEqual([slash]);
    expect(await ids({ q: "0% c" })).toEqual([percent]);
  });

  it("pages don't repeat", async () => {
    // Every single product has the same price, name and time, so only the id breaks ties.
    for (let i = 0; i < 9; i += 1) await product({ name: "Same", sku: `P${i}` });
    await shirt([{ size: "S" }, { size: "M" }], "Same");
    await query("update public.products set created_at = '2026-12-01'");
    for (const sort of ["newest", "priceAsc", "priceDesc", "name"]) {
      const first = await ids({ sort, limit: 5 });
      const second = await ids({ sort, limit: 5, offset: 5 });
      expect(new Set([...first, ...second]).size).toBe(10);
      expect(await ids({ sort, limit: 5, offset: 10 })).toEqual([]);
    }
  });

  it("sorts by price, name and newest", async () => {
    const cheap = await product({ name: "Bag", sku: "B", price: 100 });
    const { rows } = await shirt([{ size: "S", price: 300 }, { size: "M", price: 50 }], "Apron");
    const dear = await product({ name: "Cap", sku: "C", price: 900 });
    await query("update public.products set created_at = '2026-12-01'");
    await query("update public.products set created_at = '2026-12-02' where id = $1", [dear]);
    await query("update public.products set created_at = '2026-12-03' where id = $1", [rows[1].id]);
    expect(await ids({ sort: "priceAsc" })).toEqual([cheap, rows[0].id, dear]);
    expect(await ids({ sort: "priceDesc" })).toEqual([dear, rows[0].id, cheap]);
    expect(await ids({ sort: "name" })).toEqual([rows[0].id, cheap, dear]);
    expect(await ids({ sort: "newest" })).toEqual([rows[0].id, dear, cheap]);
    expect(await ids({ sort: "anything" })).toEqual([rows[0].id, dear, cheap]);
  });

  it("keeps the page size between 1 and 48", async () => {
    for (let i = 0; i < 50; i += 1) await product({ sku: `P${i}` });
    expect(await ids({ limit: 500 })).toHaveLength(48);
    expect(await ids({ limit: 0, offset: -5 })).toHaveLength(1);
  });

  it("only the server can call it", async () => {
    for (const role of ["anon", "authenticated"]) {
      await expect(
        as(role, "", () => query("select * from public.public_store_catalog_page($1, null, null, null, null, null, null, 10, 0)", [ORG_A]))
      ).rejects.toThrow(/permission denied for function public_store_catalog_page/);
    }
    const can = (role: string, fn: string) =>
      one<{ ok: boolean }>("select has_function_privilege($1, $2, 'execute') as ok", [role, fn]).then((row) => row.ok);
    expect(await can("service_role", CATALOG)).toBe(true);
    expect(await can("anon", SAVE)).toBe(false);
    expect(await can("authenticated", SAVE)).toBe(true);
    expect(await can("service_role", SAVE)).toBe(true);
  });
});
