/** Test-only: the real product tables on in-process PGlite, and the PostgREST calls the store makes against them. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;
type Columns = Map<string, Set<string>>;
type Selection = { names: string[]; embeds: Array<{ table: string; inner: boolean; fields: Selection }> };
/** What the client was asked for, and the table or function that should fail. */
export type CatalogProbe = { reads: string[]; failing: string | null };

const BALANCE = "jsonb_build_object('inventory_balances', (select jsonb_build_object('on_hand', b.on_hand) from public.inventory_balances b where b.product_id = p.id))";

/** Reads a select list as PostgREST would, so a misspelt or missing column fails here too. */
function parseSelect(columns: Columns, table: string, text: string): Selection {
  const parts: string[] = [];
  let depth = 0;
  let part = "";
  for (const char of `${text},`) {
    if (char === "," && !depth) {
      parts.push(part.trim());
      part = "";
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    part += char;
  }
  const selection: Selection = { names: [], embeds: [] };
  for (const item of parts) {
    const embed = /^(\w+)((?:!\w+)*)\((.*)\)$/.exec(item);
    if (embed) selection.embeds.push({ table: embed[1], inner: embed[2].split("!").includes("inner"), fields: parseSelect(columns, embed[1], embed[3]) });
    else if (columns.get(table)?.has(item)) selection.names.push(item);
    else throw new Error(`column ${table}.${item} does not exist`);
  }
  return selection;
}

function pick(value: unknown, fields: Selection): unknown {
  if (Array.isArray(value)) return value.map((entry) => pick(entry, fields));
  if (!value) return value;
  const row = value as Row;
  return Object.fromEntries([
    ...fields.names.map((name) => [name, row[name]]),
    ...fields.embeds.map((embed) => [embed.table, pick(row[embed.table], embed.fields)]),
  ]);
}

/** The few PostgREST calls the store makes, against PGlite. Embedded rows come back as PostgREST nests them. */
class Query implements PromiseLike<{ data: unknown; error: { message: string } | null }> {
  private where: string[] = [];
  private inner: string[] = [];
  private sort: string[] = [];
  private innerSort: string[] = [];
  private max = 1000;
  private innerMax = 1000;
  private params: unknown[] = [];
  private single = false;
  /** Filters, order and limit of the category members read with each category. */
  private members = { where: ["m.category_id = t.id"], sort: [] as string[], max: 1000 };
  private fields: Selection = { names: [], embeds: [] };
  constructor(private db: PGlite, private columns: Columns, private probe: CatalogProbe, private table: string) {}
  select(text: string) { this.fields = parseSelect(this.columns, this.table, text); return this; }
  /** PostgREST leaves a row out for what is nested in it only with !inner. Without it, the filter only empties the nested part. */
  private mustBeInner(...tables: string[]) {
    let fields = this.fields;
    let embed: Selection["embeds"][number] | undefined;
    for (const table of tables) {
      embed = fields.embeds.find((one) => one.table === table);
      if (!embed) throw new Error(`${tables.join(".")} is not selected, so it cannot be filtered on`);
      fields = embed.fields;
    }
    if (!embed?.inner) throw new Error(`${tables.join(".")} needs !inner for its filter to leave rows out`);
  }
  private test(column: string, sql: (name: string, value: string) => string, value: unknown) {
    this.params.push(value);
    const member = /^product_category_members\.(products\.)?(\w+)$/.exec(column);
    if (member) {
      if (member[1]) this.mustBeInner("product_category_members", "products");
      this.members.where.push(sql(`${member[1] ? "p" : "m"}.${member[2]}`, `$${this.params.length}`));
      return this;
    }
    if (column === "products.inventory_balances.on_hand") {
      this.mustBeInner("products", "inventory_balances");
      this.inner.push(`exists (select 1 from public.inventory_balances b where b.product_id = p.id and ${sql("b.on_hand", `$${this.params.length}`)})`);
      return this;
    }
    const nested = column.startsWith("products.");
    (nested ? this.inner : this.where).push(sql(nested ? `p.${column.slice(9)}` : `t.${column}`, `$${this.params.length}`));
    return this;
  }
  eq(column: string, value: unknown) { return this.test(column, (name, at) => `${name} = ${at}`, value); }
  in(column: string, values: unknown[]) { return this.test(column, (name, at) => `${name} = any (${at})`, values); }
  gt(column: string, value: unknown) { return this.test(column, (name, at) => `${name} > ${at}`, value); }
  neq(column: string, value: unknown) { return this.test(column, (name, at) => `${name} <> ${at}`, value); }
  not(column: string) { this.where.push(`t.${column} is not null`); return this; }
  order(column: string, options: { ascending?: boolean; referencedTable?: string } = {}) {
    if (options.referencedTable === "product_category_members") {
      const related = /^products\((\w+)\)$/.exec(column);
      // PostgREST sorts on the embedded rows, which hold only the selected columns.
      const embedded = this.fields.embeds.find((embed) => embed.table === options.referencedTable)?.fields.embeds.find((embed) => embed.table === "products");
      if (related && !embedded?.fields.names.includes(related[1])) throw new Error(`column products.${related[1]} is not selected, so it cannot be sorted on`);
      this.members.sort.push(`${related ? `p.${related[1]}` : `m.${column}`} ${options.ascending === false ? "desc" : "asc"}`);
      return this;
    }
    const by = `${options.referencedTable ? "p" : "t"}.${column} ${options.ascending === false ? "desc" : "asc"}`;
    (options.referencedTable ? this.innerSort : this.sort).push(by);
    return this;
  }
  limit(count: number, options: { referencedTable?: string } = {}) {
    if (options.referencedTable === "products") this.innerMax = count;
    else if (options.referencedTable) this.members.max = count;
    else this.max = Math.min(count, 1000);
    return this;
  }
  maybeSingle() { this.single = true; return this; }
  private embed() {
    if (this.table === "products") return `|| ${BALANCE.replace("p.id", "t.id")} || jsonb_build_object('product_groups', (select to_jsonb(g) from public.product_groups g where g.id = t.group_id))`;
    if (this.table === "product_category_members") return "|| jsonb_build_object('products', (select to_jsonb(p) from public.products p where p.id = t.product_id))";
    if (this.readsMembers()) return `|| jsonb_build_object('product_category_members', (select coalesce(jsonb_agg(r.row), '[]') from (
      select to_jsonb(m) || jsonb_build_object('products', to_jsonb(p) || ${BALANCE}) as row from public.product_category_members m join public.products p on p.id = m.product_id
      where ${this.members.where.join(" and ")} order by ${this.members.sort.join(", ")} limit ${this.members.max}) r))`;
    if (this.table !== "product_groups") return "";
    return `|| jsonb_build_object('products', (select coalesce(jsonb_agg(r.row), '[]') from (select to_jsonb(p) || ${BALANCE} as row from public.products p
      where ${["p.group_id = t.id", ...this.inner].join(" and ")} ${this.innerSort.length ? `order by ${this.innerSort.join(", ")}` : ""} limit ${this.innerMax}) r))`;
  }
  private readsMembers() { return this.table === "product_categories" && this.fields.embeds.length > 0; }
  private memberRead() { return this.fields.embeds[0].fields.embeds[0].fields.names.includes("image_urls") ? "category_photos" : "category_products"; }
  private async run() {
    const name = this.readsMembers() ? this.memberRead() : this.table === "product_groups" && !this.fields.names.includes("name") ? "group_stock" : this.table;
    this.probe.reads.push(name);
    if (this.probe.failing === name) return { data: null, error: { message: "boom" } };
    const sql = `select to_jsonb(t) ${this.embed()} as row from public.${this.table} t where ${this.where.join(" and ") || "true"}
      ${this.sort.length ? `order by ${this.sort.join(", ")}` : ""} limit ${this.max}`;
    const rows = (await this.db.query<{ row: Row }>(sql, this.params)).rows.map(({ row }) => pick(row, this.fields));
    return { data: this.single ? rows[0] ?? null : rows, error: null };
  }
  then<A, B>(ok?: ((value: { data: unknown; error: { message: string } | null }) => A | PromiseLike<A>) | null, bad?: ((reason: unknown) => B | PromiseLike<B>) | null) {
    return this.run().then(ok, bad);
  }
}

/** Call it after every migration: it reads the column names once. */
export async function catalogClient(db: PGlite, probe: CatalogProbe) {
  const columns: Columns = new Map();
  const { rows } = await db.query<{ table_name: string; column_name: string }>(
    "select table_name, column_name from information_schema.columns where table_schema = 'public'");
  for (const { table_name, column_name } of rows) {
    columns.set(table_name, (columns.get(table_name) ?? new Set()).add(column_name));
  }
  return {
    from: (table: string) => new Query(db, columns, probe, table),
    rpc: async (name: string, args: Row) => {
      probe.reads.push(name);
      if (probe.failing === name) return { data: null, error: { message: "boom" } };
      const keys = Object.keys(args);
      await db.exec("set role service_role");
      try {
        const result = await db.query(`select * from public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(", ")})`, Object.values(args));
        return { data: result.rows, error: null };
      } finally {
        await db.exec("reset role");
      }
    },
  } as unknown as SupabaseClient;
}

export async function createCatalogDb() {
  const db = new PGlite();
  await db.exec(`
    set check_function_bodies = off;
    create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to service_role;
    alter default privileges in schema public grant all on tables to service_role;
    create schema auth;
    grant usage on schema auth to service_role;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create function public.set_updated_at() returns trigger language plpgsql as $$ begin return new; end $$;
    create type public.member_role as enum ('OWNER', 'ADMIN', 'MANAGER', 'OPERATOR', 'VIEWER');
    create table public.organizations (id uuid primary key);
    create table public.organization_members (organization_id uuid, user_id uuid, role public.member_role, status text default 'ACTIVE');
    create function public.is_org_member(org_id uuid) returns boolean language sql stable as $$ select false $$;
    create function public.has_org_role(org_id uuid, roles public.member_role[]) returns boolean language sql stable as $$ select false $$;
    create table public.orders (id uuid primary key default gen_random_uuid(), organization_id uuid, status text, created_at timestamptz);
    create table public.order_line_items (id uuid primary key default gen_random_uuid(), organization_id uuid, order_id uuid, quantity integer, unit_price numeric);
    create table public.shipments (organization_id uuid);
    create table public.background_jobs (organization_id uuid);
    create table public.labels (organization_id uuid);
    create table public.customers (organization_id uuid);
    create table public.addresses (organization_id uuid);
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
    "20261119150000_product_box_dimensions.sql",
    "20261126180000_product_store_sync.sql",
    "20261223100000_member_check_once_per_query.sql",
    "20261224110000_product_variant_groups.sql",
  ]) {
    await db.exec(`begin; ${readFileSync(path.join(process.cwd(), "supabase/migrations", file), "utf8")} commit;`);
  }
  // From 20261007030000_product_images.sql, which also needs the storage schema.
  await db.exec("alter table public.products add column image_urls text[] not null default '{}'");
  return db;
}
