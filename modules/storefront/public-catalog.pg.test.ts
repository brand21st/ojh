/** What the public store shows, read through the real SQL on in-process PGlite. Never connects to a hosted project. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { orIlike } from "@/lib/api/filters";
import { logError } from "@/lib/logger";
import { mapProductImageUrls } from "@/modules/products/images";
import type { PageContent } from "@/modules/storefront/pages/content";
import { DEFAULT_FOOTER_CONFIG } from "@/modules/storefront/footer";
import { AUTO_PRODUCTS } from "@/modules/storefront/layout/premium";
import { makeSection, normalizeStoreLayout, type LayoutSection, type StoreLayout } from "@/modules/storefront/layout/schema";
import { buildStorefrontPreview } from "@/modules/storefront/preview";
import type { ProductRecord } from "@/types/api";
import {
  getPublicProduct,
  getPublicProductBySlug,
  listPublicProducts,
  loadLayoutSectionProducts,
  loadPublicProductCards,
  loadPublicProductsByIds,
  loadPublicStorefront,
} from "@/modules/storefront/public";
import { storeSitemap } from "@/modules/storefront/host-seo";

const state = vi.hoisted(() => ({ client: null as unknown, settings: {} as Record<string, unknown> }));
vi.mock("@/lib/supabase/admin", () => ({ hasAdminClient: () => true, createAdminClient: () => state.client }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logInfo: vi.fn(), logWarn: vi.fn() }));
vi.mock("@/modules/customer-order-links/public", () => ({ findPublicCollectionLink: async () => ({ organization_id: ORG, status: "ACTIVE" }) }));
vi.mock("@/modules/storefront/service", () => ({ getStorefrontSettings: async () => state.settings }));
vi.mock("@/modules/storefront/bundles", () => ({ listStoreBundles: async () => [] }));
vi.mock("@/modules/storefront/coupons/service", () => ({ findAutoApplyCoupon: async () => null, publicCouponSummary: () => null }));
vi.mock("@/modules/merchant-payments/checkout", () => ({ storefrontOnlinePaymentProvider: async () => null }));

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type Row = Record<string, unknown>;
let db: PGlite;
let reads: string[];
let failing: string | null;
const query = async <T = Row>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;

const BALANCE = "jsonb_build_object('inventory_balances', (select jsonb_build_object('on_hand', b.on_hand) from public.inventory_balances b where b.product_id = p.id))";

let columns: Map<string, Set<string>>;
type Selection = { names: string[]; embeds: Array<{ table: string; inner: boolean; fields: Selection }> };

/** Reads a select list as PostgREST would, so a misspelt or missing column fails here too. */
function parseSelect(table: string, text: string): Selection {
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
    if (embed) selection.embeds.push({ table: embed[1], inner: embed[2].split("!").includes("inner"), fields: parseSelect(embed[1], embed[3]) });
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
  constructor(private table: string) {}
  select(text: string) { this.fields = parseSelect(this.table, text); return this; }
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
    reads.push(name);
    if (failing === name) return { data: null, error: { message: "boom" } };
    const sql = `select to_jsonb(t) ${this.embed()} as row from public.${this.table} t where ${this.where.join(" and ") || "true"}
      ${this.sort.length ? `order by ${this.sort.join(", ")}` : ""} limit ${this.max}`;
    const rows = (await query<{ row: Row }>(sql, this.params)).map(({ row }) => pick(row, this.fields));
    return { data: this.single ? rows[0] ?? null : rows, error: null };
  }
  then<A, B>(ok?: ((value: { data: unknown; error: { message: string } | null }) => A | PromiseLike<A>) | null, bad?: ((reason: unknown) => B | PromiseLike<B>) | null) {
    return this.run().then(ok, bad);
  }
}

const client = {
  from: (table: string) => new Query(table),
  rpc: async (name: string, args: Row) => {
    reads.push(name);
    if (failing === name) return { data: null, error: { message: "boom" } };
    const keys = Object.keys(args);
    await db.exec("set role service_role");
    try {
      return { data: await query(`select * from public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(", ")})`, Object.values(args)), error: null };
    } finally {
      await db.exec("reset role");
    }
  },
} as unknown as SupabaseClient;

let clock = 0;
async function product(over: { org?: string; name: string; sku?: string; price?: number; stock?: number; photos?: string[] }) {
  clock += 1;
  const org = over.org ?? ORG;
  const [{ id }] = await query<{ id: string }>("select public.create_inventory_product($1, $2, $3, $4, 200, true, true, 0, $5) as id", [
    org, over.name, over.sku ?? over.name, over.price ?? 499, over.stock ?? 5,
  ]);
  await query("update public.products set public_slug = $2, image_urls = $3, created_at = $4, updated_at = $4 where id = $1", [
    id, `slug-${over.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, over.photos ?? [], new Date(Date.UTC(2026, 0, 1, 0, clock)).toISOString(),
  ]);
  return id;
}
async function category(name: string, productIds: string[] = [], org = ORG) {
  const [{ id }] = await query<{ id: string }>(
    "insert into public.product_categories (organization_id, name, slug) values ($1, $2::text, md5($2::text)) returning id", [org, name]);
  for (const productId of productIds) {
    await query("insert into public.product_category_members (product_id, category_id, organization_id) values ($1, $2, $3)", [productId, id, org]);
  }
  return id;
}
async function groupUp(name: string, members: Array<[string, string]>, sizes = members.map(([size]) => size)) {
  const [{ id }] = await query<{ id: string }>(
    "insert into public.product_groups (organization_id, name, options) values ($1, $2, $3::jsonb) returning id",
    [ORG, name, JSON.stringify([{ name: "Size", values: sizes }])]);
  for (const [position, [size, productId]] of members.entries()) {
    await query("update public.products set group_id = $1, option_values = $2::jsonb, variant_position = $3 where id = $4", [id, JSON.stringify({ Size: size }), position, productId]);
  }
  return id;
}
async function tee(stock: Record<"S" | "M" | "L", number> = { S: 5, M: 5, L: 5 }) {
  const S = await product({ name: "Tee - S", price: 499, stock: stock.S, photos: ["org/s.jpg"] });
  const M = await product({ name: "Tee - M", price: 599, stock: stock.M });
  const L = await product({ name: "Tee - L", price: 499, stock: stock.L });
  return { S, M, L, group: await groupUp("Tee", [["S", S], ["M", M], ["L", L]]) };
}
const hide = (id: string) => query("update public.products set store_visible = false where id = $1", [id]);
async function recommend(from: string, to: string[], kind = "UPSELL") {
  for (const [index, id] of to.entries()) {
    await query("insert into public.product_recommendations (product_id, related_product_id, organization_id, kind, sort_order) values ($1, $2, $3, $4, $5)", [from, id, ORG, kind, index]);
  }
}
async function sell(id: string, quantity: number) {
  const [order] = await query<{ id: string }>("insert into public.orders (organization_id, status, created_at) values ($1, 'BOOKED', now()) returning id", [ORG]);
  await query("insert into public.order_line_items (organization_id, order_id, product_id, quantity, unit_price) values ($1, $2, $3, $4, 100)", [ORG, order.id, id, quantity]);
}
const list = (input: Partial<Parameters<typeof listPublicProducts>[2]> = {}) => listPublicProducts(client, ORG, { page: 1, pageSize: 24, ...input });
const ids = (items: Array<{ id: string }>) => items.map((item) => item.id);
const groupReads = () => reads.filter((name) => name === "product_groups").length;

beforeAll(async () => {
  db = new PGlite();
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
  columns = new Map();
  for (const { table_name, column_name } of await query<{ table_name: string; column_name: string }>(
    "select table_name, column_name from information_schema.columns where table_schema = 'public'")) {
    columns.set(table_name, (columns.get(table_name) ?? new Set()).add(column_name));
  }
  state.client = client;
}, 60000);

afterAll(async () => { await db?.close(); });

beforeEach(async () => {
  await db.exec(`truncate public.organizations, public.orders, public.order_line_items cascade; insert into public.organizations values ('${ORG}'), ('${OTHER_ORG}');`);
  reads = [];
  failing = null;
  state.settings = { published: true, storeName: "Demo", slides: [], featuredProductIds: [], workspace: "demo", publishedLayout: null, pageLinks: [] };
});

it("the test client refuses columns that do not exist", () => {
  expect(() => client.from("products").select("id, grup_id")).toThrow("column products.grup_id does not exist");
  expect(() => client.from("product_groups").select("id, products!products_group_fk(id, inventory_balances(onhand))")).toThrow("column inventory_balances.onhand does not exist");
});

describe("a store without groups", () => {
  /** The rules listPublicProducts sent to PostgREST before groups existed. */
  async function before(input: { q?: string; categoryId?: string; sort?: string; priceMin?: number; priceMax?: number; inStock?: string }) {
    const params: unknown[] = [ORG];
    const at = (value: unknown) => `$${params.push(value)}`;
    const where = ["p.organization_id = $1", "p.active", "p.store_visible"];
    if (input.priceMin !== undefined) where.push(`p.price >= ${at(input.priceMin)}`);
    if (input.priceMax !== undefined) where.push(`p.price <= ${at(input.priceMax)}`);
    if (input.inStock === "true") where.push("b.on_hand > 0");
    if (input.q) {
      const clauses: string[] = [];
      const pattern = orIlike(["name"], input.q)?.slice("name.ilike.".length);
      if (pattern) clauses.push(`p.name ilike ${at(pattern)}`, `p.sku ilike $${params.length}`);
      const members = await query<{ product_id: string }>(
        "select m.product_id from public.product_category_members m join public.product_categories c on c.id = m.category_id where c.organization_id = $1 and c.name ilike $2",
        // PostgREST reads * as %.
        [ORG, `%${input.q.replace(/[%_,]/g, "")}%`.replaceAll("*", "%")]);
      if (members.length) clauses.push(`p.id = any (${at(members.map((row) => row.product_id))})`);
      if (clauses.length) where.push(`(${clauses.join(" or ")})`);
    }
    if (input.categoryId) where.push(`p.id in (select product_id from public.product_category_members where category_id = ${at(input.categoryId)})`);
    const order = { priceAsc: "p.price asc", priceDesc: "p.price desc", name: "p.name asc" }[input.sort ?? ""] ?? "p.created_at desc";
    return (await query<{ id: string }>(
      `select p.id from public.products p left join public.inventory_balances b on b.product_id = p.id where ${where.join(" and ")} order by ${order}, p.id`, params)).map((row) => row.id);
  }

  async function catalogue() {
    const all = [
      await product({ name: "Brass diya", price: 450 }),
      await product({ name: "brass bell", price: 120.5, stock: 0 }),
      await product({ name: "Äpple jam", price: 450 }),
      await product({ name: "Neem comb", sku: "BRASS-99", price: 0 }),
      await product({ name: "TShirt", price: 999.99 }),
      await product({ name: "Rice 15 kg", price: 450 }),
      await product({ name: "മലയാളം പുസ്തകം", price: 300 }),
      await product({ name: "Hidden brass", price: 10 }),
      await product({ name: "Old brass", price: 10 }),
    ];
    await query("update public.products set created_at = '2026-03-01' where id = any ($1)", [all.slice(0, 3)]);
    await hide(all[7]);
    await query("update public.products set active = false where id = $1", [all[8]]);
    await query("delete from public.inventory_balances where product_id = $1", [all[3]]);
    await product({ org: OTHER_ORG, name: "Their brass" });
    const gifts = await category("Gifts & brass", [all[4], all[5], all[7]]);
    await query("update public.product_categories set active = false where id = $1", [await category("Retired jam", [all[6]])]);
    return { all, gifts, empty: await category("Empty") };
  }

  it("lists the same products in the same order with the same total", async () => {
    const { gifts, empty } = await catalogue();
    const searches = [undefined, "brass", "BRASS", "jam", "99", "പുസ്തകം", "t,shirt", "T.Shirt", "1.5 kg", "50% off", "b_ass", "(comb)", "(brass)", "...", "none"];
    for (const sort of [undefined, "newest", "priceAsc", "priceDesc", "name"]) {
      for (const q of searches) {
        for (const filter of [{}, { inStock: "true" }, { inStock: "false" }, { priceMin: 120.5, priceMax: 450 }, { priceMin: 0 }, { categoryId: gifts }, { categoryId: empty }]) {
          const input = { sort, q, ...filter };
          const expected = await before(input);
          const result = await list(input);
          expect({ input, ids: ids(result.items), total: result.total }).toEqual({ input, ids: expected, total: expected.length });
        }
      }
    }
  }, 60000);

  it("finds a category by its exact name, as before", async () => {
    const { all } = await catalogue();
    await category("Dr. Care", [all[0]]);
    for (const q of ["Dr. Care", "dr.", "(brass)", ".", "()"]) {
      const expected = await before({ q });
      expect({ q, ids: ids((await list({ q })).items) }).toEqual({ q, ids: expected });
    }
    expect(ids((await list({ q: "Dr. Care" })).items)).toEqual([all[0]]);
    expect((await list({ q: "(brass)" })).total).toBe(3);
  });

  // Before, these listed only products that have a category.
  it("treats a lone % or _ as no search", async () => {
    await catalogue();
    for (const q of ["%", "_"]) expect((await list({ q })).total).toBe(7);
  });

  it("sends the same fields as before, without variant fields", async () => {
    const id = await product({ name: "Mug", photos: ["org/mug.jpg"] });
    const gifts = await category("Gifts", [id]);
    const [item] = (await list()).items;
    expect(Object.keys(item).sort()).toEqual([
      "bestSeller", "categoryIds", "codAdvancePercent", "codEnabled", "compareAtPrice", "createdAt", "crossSellIds", "description", "discountPercent",
      "id", "imageUrls", "inStock", "lowStockThreshold", "name", "onHand", "prepaidEnabled", "price", "returnAvailable", "sku", "slug", "upsellIds", "weightGrams",
    ]);
    expect(item).toMatchObject({ id, categoryIds: [gifts], bestSeller: false });
    expect(await getPublicProduct(client, ORG, id)).not.toHaveProperty("group");
    expect(groupReads()).toBe(0);
  });

  it("keeps the first three best sellers and the first 24 related products", async () => {
    const made: string[] = [];
    for (let i = 0; i < 30; i += 1) made.push(await product({ name: `P${i}` }));
    for (const [i, id] of made.slice(0, 5).entries()) await sell(id, 10 - i);
    await hide(made[1]);
    await recommend(made[29], made.slice(0, 28));
    const result = await list({ pageSize: 48 });
    expect(ids(result.bestSellers)).toEqual([made[0], made[2]]);
    expect(result.items.filter((item) => item.bestSeller).map((item) => item.id)).toEqual([made[2], made[0]]);
    expect(ids(result.related)).toEqual(made.slice(0, 24).filter((id) => id !== made[1]));
  });

  it("keeps the total on a page past the end", async () => {
    for (let i = 0; i < 5; i += 1) await product({ name: `P${i}` });
    expect(await list({ page: 2, pageSize: 5 })).toMatchObject({ items: [], page: 2, total: 5 });
    expect(await list({ page: 9, pageSize: 5 })).toMatchObject({ items: [], page: 9, total: 5 });
    expect(await list({ page: 2, pageSize: 5, q: "none" })).toMatchObject({ items: [], total: 0 });
    reads = [];
    await list({ q: "none" });
    expect(reads.filter((name) => name === "public_store_catalog_page")).toHaveLength(1);
  });

  it("reports a failed read instead of showing an empty store", async () => {
    await product({ name: "Mug" });
    for (const name of ["public_store_catalog_page", "products"]) {
      failing = name;
      await expect(list()).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
  });
});

describe("a store with groups", () => {
  it("shows one card per group with a short summary", async () => {
    const { S, M, L, group } = await tee();
    const mug = await product({ name: "Mug" });
    const result = await list();
    expect(ids(result.items)).toEqual([mug, S]);
    expect(result.total).toBe(2);
    expect(result.items[0]).not.toHaveProperty("group");
    expect(result.items[1].group).toEqual({ id: group, name: "Tee", minPrice: 499, maxPrice: 599, variantIds: [S, M, L], inStock: true, optionCount: 1 });
  });

  it("keeps variants and options out of every list", async () => {
    const { S, M, L, group } = await tee();
    const mug = await product({ name: "Mug" });
    const tops = await category("Tops", [S, M, L]);
    await recommend(mug, [M]);
    await sell(L, 5);
    state.settings.featuredProductIds = [S];
    state.settings.publishedLayout = normalizeStoreLayout({
      sections: [
        makeSection("collection", "col", { categoryId: tops }),
        makeSection("category_grid", "rows", { style: "rows", categoryIds: [tops] }),
        makeSection("video_shopping", "vid", { videos: [{ url: "https://youtu.be/aaaaaaaaaaa", caption: "", productIds: [S, M] }] }),
      ],
    });
    const store = await loadPublicStorefront(client, { kind: "path", workspace: "demo" });
    const { products, sectionProducts } = store;
    if (!("related" in products)) throw new Error("The store is not published.");
    const lists = [products.items, products.related, products.bestSellers, products.featured, ...Object.values(sectionProducts)];
    expect(lists).toHaveLength(7);
    for (const items of lists) {
      const card = items.find((item) => item.group);
      expect(card?.group).toEqual({ id: group, name: "Tee", minPrice: 499, maxPrice: 599, variantIds: [S, M, L], inStock: true, optionCount: 1 });
    }
    expect(JSON.stringify(store)).not.toContain('"variants"');
  });

  it("never shows hidden or inactive variants anywhere", async () => {
    const { S, M, L } = await tee();
    await hide(S);
    await query("update public.products set image_urls = array['org/l.jpg'] where id = $1", [L]);
    const check = (item: { id: string; imageUrls: string[]; group?: unknown }) => {
      expect(JSON.stringify(item)).not.toContain(S);
      expect(JSON.stringify(item)).not.toContain("s.jpg");
      expect(item.group).toMatchObject({ minPrice: 499, maxPrice: 599, variantIds: [M, L] });
      expect(item.imageUrls[0]).toContain("l.jpg");
    };
    check((await list()).items[0]);
    const detail = await getPublicProduct(client, ORG, M);
    check(detail);
    expect(detail.group?.options).toEqual([{ name: "Size", values: ["M", "L"] }]);
    expect(detail.group?.variants.map((variant) => variant.id)).toEqual([M, L]);
    check((await loadPublicProductCards(client, ORG, [S, M]))[0]);

    await query("update public.products set active = false where id = $1", [L]);
    const alone = await getPublicProduct(client, ORG, M);
    expect(alone).toMatchObject({ id: M, imageUrls: [] });
    expect(alone).not.toHaveProperty("group");
    expect((await list()).items[0]).not.toHaveProperty("group");
    expect((await storeSitemap("demo", ORG)).map((entry) => entry.url).filter((url) => url.includes("/products/"))).toEqual([expect.stringMatching(/\/products\/slug-tee-m$/)]);
    await expect(getPublicProduct(client, ORG, S)).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND", details: { productId: S } });
  });

  it("gives the product page the exact variant with its group", async () => {
    const { S, M, L, group } = await tee();
    const page = await getPublicProductBySlug(client, ORG, "slug-tee-m");
    expect(page).toMatchObject({ id: M, name: "Tee - M", price: 599, group: { name: "Tee" } });
    expect(page.group).toMatchObject({ id: group, minPrice: 499, maxPrice: 599, variantIds: [S, M, L], options: [{ name: "Size", values: ["S", "M", "L"] }] });
    expect(page.group?.variants.map(({ id, price, slug, values }) => [id, price, slug, values.Size])).toEqual([
      [S, 499, "slug-tee-s", "S"], [M, 599, "slug-tee-m", "M"], [L, 499, "slug-tee-l", "L"],
    ]);
    expect(groupReads()).toBe(1);
  });

  it("reads groups once for items, related products and best sellers together", async () => {
    const { S, M, L } = await tee({ S: 5, M: 0, L: 5 });
    const mug = await product({ name: "Mug" });
    const bowl = await product({ name: "Bowl" });
    await recommend(mug, [M, L, bowl]);
    for (const [id, quantity] of [[S, 9], [M, 8], [L, 7], [mug, 6], [bowl, 5]] as const) await sell(id, quantity);
    reads = [];
    const result = await list();
    expect(groupReads()).toBe(1);
    // The sold-out medium gives way to a size the shopper can buy.
    expect(ids(result.related)).toEqual([S, bowl]);
    expect(ids(result.bestSellers)).toEqual([S, mug, bowl]);
    expect(result.items.map((item) => [item.id, item.bestSeller])).toEqual([[bowl, true], [mug, true], [S, true]]);
  });

  it("collapses related products before counting them", async () => {
    const mug = await product({ name: "Mug" });
    const sizes: Array<[string, string]> = [];
    for (let i = 0; i < 26; i += 1) sizes.push([`${i}`, await product({ name: `Ring ${i}` })]);
    await groupUp("Ring", sizes);
    const bowl = await product({ name: "Bowl" });
    await recommend(mug, [...sizes.map(([, id]) => id), bowl]);
    expect(ids(await loadPublicProductCards(client, ORG, [...sizes.map(([, id]) => id), bowl]))).toEqual([sizes[0][1], bowl]);
    expect(ids((await list()).related)).toEqual([sizes[0][1], bowl]);
  });

  it("keeps exact variants when loading by id for bundles", async () => {
    const { S, M } = await tee();
    const exact = await loadPublicProductsByIds(client, ORG, [M, S]);
    expect(ids(exact)).toEqual([M, S]);
    expect(exact[0]).not.toHaveProperty("group");
    // The medium has no photo of its own.
    expect(exact[0].imageUrls[0]).toContain("s.jpg");
    reads = [];
    await loadPublicProductsByIds(client, ORG, [S, await product({ name: "Mug" })]);
    expect(groupReads()).toBe(0);
  });

  it("names a variant sold without its group after the group and its size, whatever the product is called", async () => {
    const { S, M, L } = await tee();
    await query("update public.products set name = 'Cotton Tee' where id = $1", [M]);
    expect((await loadPublicProductsByIds(client, ORG, [S, M])).map((item) => item.name)).toEqual(["Tee - S", "Tee - M"]);
    await hide(S);
    await hide(L);
    const alone = await getPublicProduct(client, ORG, M);
    expect(alone).not.toHaveProperty("group");
    expect(alone.name).toBe("Tee - M");
    expect((await list()).items[0].name).toBe("Tee - M");
  });

  it("features one card per group in the merchant's order", async () => {
    const { S, M, L } = await tee({ S: 0, M: 5, L: 5 });
    const mug = await product({ name: "Mug" });
    state.settings.featuredProductIds = [S, mug, L];
    const store = await loadPublicStorefront(client, { kind: "path", workspace: "demo" });
    expect(ids(store.products.featured)).toEqual([M, mug]);
    // The classic home finds its featured cards by these ids.
    expect(store.featuredProductIds).toEqual([M, mug]);
  });

  it("fills collections and category rows with cards, not variants", async () => {
    const sizes: Array<[string, string]> = [];
    for (let i = 0; i < 45; i += 1) sizes.push([`${i}`.padStart(2, "0"), await product({ name: `Ring ${i}`, stock: i === 3 ? 5 : 0 })]);
    await hide(sizes[0][1]);
    const { S, M, L } = await tee();
    const mug = await product({ name: "Mug", stock: 0 });
    // Members arrive in table order: every ring, then the tee, then the mug.
    const gifts = await category("Gifts", [...sizes.map(([, id]) => id), L, M, S, mug]);
    await groupUp("Ring", sizes.slice(0, 30));
    const layout = normalizeStoreLayout({
      sections: [
        makeSection("collection", "col", { categoryId: gifts, limit: 2 }),
        makeSection("category_grid", "rows", { style: "rows", categoryIds: [gifts] }),
        makeSection("video_shopping", "vid", { videos: [
          { url: "https://youtu.be/aaaaaaaaaaa", caption: "", productIds: [S, M] },
          { url: "https://youtu.be/bbbbbbbbbbb", caption: "", productIds: [M] },
        ] }),
      ],
    }) as StoreLayout;
    reads = [];
    const sections = await loadLayoutSectionProducts(client, ORG, layout, [gifts]);
    expect(groupReads()).toBe(1);
    expect(ids(sections.col)).toEqual([sizes[3][1], sizes[30][1]]);
    expect(sections[`rows:${gifts}`]).toHaveLength(8);
    expect(ids(sections[`rows:${gifts}`]).slice(0, 2)).toEqual([sizes[3][1], S]);
    // A lookup by id for each video, so the second video still finds the medium.
    expect(ids(sections.vid)).toEqual([S, M]);
  });

  it("fills a home section whose places in the first read went to groups with many sizes", async () => {
    const big = await category("Rings");
    const mugs = await category("Mugs");
    await query(`with made as (
        insert into public.products (organization_id, name, sku, price, weight_grams)
        select $1, 'Ring ' || g || ' ' || n, 'R-' || g || '-' || n, 100, 100 from generate_series(1, 7) g, generate_series(1, 90) n returning id
      ) insert into public.product_category_members (product_id, category_id, organization_id) select id, $2, $1 from made`, [ORG, big]);
    for (let g = 1; g <= 7; g += 1) {
      const rows = await query<{ id: string }>("select id from public.products where sku like $1", [`R-${g}-%`]);
      const [{ id }] = await query<{ id: string }>("insert into public.product_groups (organization_id, name, options) values ($1, $2, $3::jsonb) returning id", [
        ORG, `Ring ${g}`, JSON.stringify([{ name: "Size", values: Array.from({ length: 30 }, (_, i) => `${i}`) }, { name: "Fit", values: ["a", "b", "c"] }])]);
      await query("update public.products p set group_id = $1, variant_position = r.n, option_values = jsonb_build_object('Size', (r.n / 3)::text, 'Fit', substr('abc', (r.n % 3)::int + 1, 1)) from (select u.id, u.n - 1 as n from unnest($2::uuid[]) with ordinality u(id, n)) r where p.id = r.id",
        [id, rows.map((row) => row.id)]);
    }
    const mug = await product({ name: "Mug" });
    await query("insert into public.product_category_members (product_id, category_id, organization_id) values ($1, $2, $4), ($1, $3, $4)", [mug, big, mugs, ORG]);
    const layout = normalizeStoreLayout({
      sections: [
        makeSection("collection", "rings", { categoryId: big, limit: 12 }),
        makeSection("collection", "mugs", { categoryId: mugs, limit: 12 }),
        makeSection("category_grid", "rows", { style: "rows", categoryIds: [big, mugs] }),
      ],
    }) as StoreLayout;
    reads = [];
    const sections = await loadLayoutSectionProducts(client, ORG, layout, [big, mugs]);
    expect(sections.rings.map((item) => item.group?.name ?? item.name).sort()).toEqual(["Mug", "Ring 1", "Ring 2", "Ring 3", "Ring 4", "Ring 5", "Ring 6", "Ring 7"]);
    expect(ids(sections.mugs)).toEqual([mug]);
    expect(sections[`rows:${big}`]).toHaveLength(8);
    expect(ids(sections[`rows:${mugs}`])).toEqual([mug]);
    expect(reads.filter((name) => name === "public_store_catalog_page")).toHaveLength(2);

    // The same number of products without groups: one read, as before.
    await query("update public.products set group_id = null");
    reads = [];
    await loadLayoutSectionProducts(client, ORG, layout, [big, mugs]);
    expect(reads).toEqual(["product_category_members", "products"]);
  });

  it("reads products for a profile home's Categories tab without taking them from its sections", async () => {
    const mugs = await category("Mugs", [await product({ name: "Mug" })]);
    const cups: string[] = [];
    for (let i = 0; i < 10; i += 1) cups.push(await product({ name: `Cup ${i}` }));
    const more = await category("Cups", cups);
    const sections = (style: "profile" | "split") => normalizeStoreLayout({ sections: [makeSection("hero", "hero", { style }), makeSection("collection", "col", { categoryId: more, limit: 12 }), makeSection("profile_tabs", "tabs"), makeSection("catalog", "catalog")] }) as StoreLayout;
    const profile = await loadLayoutSectionProducts(client, ORG, sections("profile"), [mugs, more]);
    expect(profile[`tabs:${mugs}`].map((item) => item.name)).toEqual(["Mug"]);
    expect(profile[`tabs:${more}`]).toHaveLength(8);
    expect(profile.col).toHaveLength(10);
    reads = [];
    const other = await loadLayoutSectionProducts(client, ORG, sections("split"), [mugs, more]);
    expect(Object.keys(other)).toEqual(["col"]);
    expect(reads).toEqual(["product_category_members", "products"]);
  });

  describe("the Categories tab of a profile home", () => {
    const profile = normalizeStoreLayout({ sections: [makeSection("hero", "hero", { style: "profile" }), makeSection("profile_tabs", "tabs"), makeSection("catalog", "catalog")] }) as StoreLayout;
    const make = async (count: number, name: string, stock = 5) => {
      const made: string[] = [];
      for (let i = 0; i < count; i += 1) made.push(await product({ name: `${name} ${i}`, stock }));
      return made;
    };

    it("shows what is live, however many removed and hidden products the category has", async () => {
      const live = await make(6, "Live");
      const gone = await make(60, "Gone");
      await query("update public.products set active = false where id = any ($1)", [gone.slice(0, 30)]);
      await query("update public.products set store_visible = false where id = any ($1)", [gone.slice(30)]);
      const sale = await category("Sale", [...gone, ...live]);
      const sections = await loadLayoutSectionProducts(client, ORG, profile, [sale, await category("Mugs")]);
      expect(ids(sections[`tabs:${sale}`])).toEqual(live.toReversed());
    });

    it("shows products in stock before newer ones that are sold out", async () => {
      const inStock = await make(6, "In stock");
      const soldOut = await make(8, "Sold out", 0);
      const sale = await category("Sale", [...soldOut, ...inStock]);
      const sections = await loadLayoutSectionProducts(client, ORG, profile, [sale, await category("Mugs")]);
      expect(ids(sections[`tabs:${sale}`])).toEqual([...inStock.toReversed(), ...soldOut.toReversed().slice(0, 2)]);
    });

    it("shows a product with sizes once, in stock when one size is", async () => {
      const mug = await product({ name: "Mug", stock: 0 });
      const { S, M, L } = await tee({ S: 0, M: 5, L: 0 });
      const sale = await category("Sale", [mug, S, M, L]);
      const sections = await loadLayoutSectionProducts(client, ORG, profile, [sale, await category("Mugs")]);
      expect(ids(sections[`tabs:${sale}`])).toEqual([M, mug]);
    });

    it("fills every category of a large store with one read", async () => {
      const big = await category("Big");
      await query(`with made as (
          insert into public.products (organization_id, name, sku, price, weight_grams)
          select $1, 'Ring ' || n, 'R-' || n, 100, 100 from generate_series(1, 640) n returning id
        ) insert into public.product_category_members (product_id, category_id, organization_id) select id, $2, $1 from made`, [ORG, big]);
      await tee();
      const small = await category("Small", await make(3, "Mug"));
      reads = [];
      const sections = await loadLayoutSectionProducts(client, ORG, profile, [big, small]);
      expect(sections[`tabs:${big}`]).toHaveLength(8);
      expect(sections[`tabs:${small}`]).toHaveLength(3);
      expect(reads).toEqual(["category_products", "products"]);
    });

    /** One product with this many sizes, all in the category. Sizes of a later product are newer. */
    async function sized(name: string, categoryId: string, count: number, stock: (size: number) => number = () => 5) {
      clock += 1;
      const [{ id }] = await query<{ id: string }>("insert into public.product_groups (organization_id, name, options) values ($1, $2, $3::jsonb) returning id", [
        ORG, name, JSON.stringify([{ name: "Size", values: Array.from({ length: Math.min(count, 30) }, (_, i) => `${i}`) }, { name: "Fit", values: ["a", "b", "c", "d"] }])]);
      const sizes = await query<{ id: string; n: number }>(`insert into public.products (organization_id, name, sku, price, weight_grams, created_at, group_id, variant_position, option_values)
        select $1, $2::text || ' ' || n, $2::text || '-' || n, 100, 100, $3, $4, n, jsonb_build_object('Size', (n / 4)::text, 'Fit', substr('abcd', n % 4 + 1, 1)) from generate_series(0, $5::int - 1) n
        returning id, variant_position as n`, [ORG, name, new Date(Date.UTC(2026, 0, 1, 0, clock)).toISOString(), id, count]);
      await query(`insert into public.inventory_balances (organization_id, product_id, on_hand) select $1, u.id, u.stock from unnest($2::uuid[], $3::int[]) u(id, stock)
        on conflict (product_id) do update set on_hand = excluded.on_hand`, [ORG, sizes.map((size) => size.id), sizes.map((size) => stock(size.n))]);
      await query("insert into public.product_category_members (product_id, category_id, organization_id) select unnest($1::uuid[]), $2, $3", [sizes.map((size) => size.id), categoryId, ORG]);
      return sizes.sort((a, b) => a.n - b.n).map((size) => size.id);
    }
    const titles = (items: Array<{ name: string; group?: { name: string } }>) => items.map((item) => item.group?.name ?? item.name);
    const countOf = (name: string) => reads.filter((read) => read === name).length;

    it("fills the tab with clothing in many sizes", async () => {
      const shirts = await category("Shirts");
      for (let i = 1; i <= 8; i += 1) await sized(`Shirt ${i}`, shirts, 24);
      const mugs = await category("Mugs", await make(2, "Mug"));
      reads = [];
      const sections = await loadLayoutSectionProducts(client, ORG, profile, [shirts, mugs]);
      expect(titles(sections[`tabs:${shirts}`])).toEqual([8, 7, 6, 5, 4, 3, 2, 1].map((i) => `Shirt ${i}`));
      expect(sections[`tabs:${mugs}`]).toHaveLength(2);
      expect(countOf("public_store_catalog_page")).toBe(1);
    });

    it("shows the other products behind a new one with 100 sizes", async () => {
      const sale = await category("Sale", await make(7, "Mug"));
      await sized("Ring", sale, 100);
      const sections = await loadLayoutSectionProducts(client, ORG, profile, [sale, await category("Mugs")]);
      expect(titles(sections[`tabs:${sale}`])).toEqual(["Ring", ...[6, 5, 4, 3, 2, 1, 0].map((i) => `Mug ${i}`)]);
    });

    it("puts older products in stock before new ones with many sizes that are sold out", async () => {
      const sale = await category("Sale", await make(6, "Mug"));
      for (let i = 1; i <= 9; i += 1) await sized(`Shirt ${i}`, sale, 30, () => 0);
      const sections = await loadLayoutSectionProducts(client, ORG, profile, [sale, await category("Mugs")]);
      expect(titles(sections[`tabs:${sale}`])).toEqual([...[5, 4, 3, 2, 1, 0].map((i) => `Mug ${i}`), "Shirt 9", "Shirt 8"]);
    });

    it("reads at most 10 such categories again, and the later ones still show what was read", async () => {
      const shops: string[] = [];
      for (let c = 0; c < 12; c += 1) {
        const id = await category(`Shop ${c}`, await make(6, `Mug ${c}`));
        await sized(`Ring ${c}`, id, 100, (size) => (size ? 0 : 5));
        shops.push(id);
      }
      reads = [];
      const sections = await loadLayoutSectionProducts(client, ORG, profile, shops);
      expect(shops.map((id) => sections[`tabs:${id}`].length)).toEqual([...Array(10).fill(7), 1, 1]);
      expect(countOf("public_store_catalog_page")).toBe(10);
      expect(reads.length).toBeLessThanOrEqual(15);
    }, 30000);

    it("counts a product as in stock when only a size outside the category is", async () => {
      const { S, M, L } = await tee({ S: 0, M: 0, L: 5 });
      const soldOut = await make(8, "Sold out", 0);
      const sale = await category("Sale", [S, M, ...soldOut]);
      const sections = await loadLayoutSectionProducts(client, ORG, profile, [sale, await category("Mugs")]);
      expect(sections[`tabs:${sale}`][0]).toMatchObject({ id: L, inStock: true });
      expect(sections[`tabs:${sale}`]).toHaveLength(8);

      await hide(L);
      const without = await loadLayoutSectionProducts(client, ORG, profile, [sale, await category("Cups")]);
      expect(ids(without[`tabs:${sale}`])).toEqual(soldOut.toReversed());
    });

    it("counts a product as in stock when only a size past the limit is", async () => {
      const sale = await category("Sale");
      const sizes = await sized("Ring", sale, 100, () => 0);
      for (let i = 1; i <= 8; i += 1) await sized(`Shirt ${i}`, sale, 12, () => 0);
      const last = [...sizes].sort().at(-1)!;
      await query("update public.inventory_balances set on_hand = 5 where product_id = $1", [last]);
      const sections = await loadLayoutSectionProducts(client, ORG, profile, [sale, await category("Mugs")]);
      expect(sections[`tabs:${sale}`][0]).toMatchObject({ id: last, inStock: true, group: { name: "Ring" } });
      expect(sections[`tabs:${sale}`]).toHaveLength(8);
    });

    it.each(["public_store_catalog_page", "group_stock"])("still shows products when the %s read fails", async (name) => {
      const sale = await category("Sale", await make(3, "Mug"));
      await sized("Ring", sale, 100, () => 0);
      failing = name;
      const sections = await loadLayoutSectionProducts(client, ORG, profile, [sale, await category("Mugs")]);
      expect(titles(sections[`tabs:${sale}`])).toEqual(name === "group_stock" ? ["Mug 2", "Mug 1", "Mug 0", "Ring"] : ["Ring"]);
    });

    it("leaves the rest of the store standing when that read fails", async () => {
      const mugs = await category("Mugs", await make(1, "Mug"));
      failing = "category_products";
      const cups = await category("Cups");
      expect(await loadLayoutSectionProducts(client, ORG, profile, [mugs, cups])).toEqual({ [`tabs:${mugs}`]: [], [`tabs:${cups}`]: [] });
    });
  });

  it("keeps a sold-out size pinned to a video, and says another size is in stock", async () => {
    const S = await product({ name: "Tee S", stock: 0 });
    const M = await product({ name: "Tee M" });
    await query("update public.products set low_stock_threshold = 9 where id = $1", [M]);
    await groupUp("Tee", [["S", S], ["M", M]]);
    const layout = normalizeStoreLayout({ sections: [makeSection("video_shopping", "vid", { videos: [{ url: "https://youtu.be/aaaaaaaaaaa", caption: "", productIds: [S] }] })] }) as StoreLayout;
    const sections = await loadLayoutSectionProducts(client, ORG, layout, []);
    expect(sections.vid).toMatchObject([{ id: S, inStock: false, group: { inStock: true, optionCount: 1 } }]);
    expect((await getPublicProduct(client, ORG, S))?.group?.variants.map((variant) => variant.lowStockThreshold)).toEqual([5, 9]);
  });

  it("still sells the product when its group cannot be read", async () => {
    const { S } = await tee();
    failing = "product_groups";
    const [item] = (await list()).items;
    expect(item.id).toBe(S);
    expect(item).not.toHaveProperty("group");
    expect(await getPublicProduct(client, ORG, S)).toMatchObject({ id: S });
  });

  it("lists one sitemap address per group, the first visible variant's", async () => {
    const { S, M } = await tee();
    await product({ name: "Mug" });
    await query("update public.products set updated_at = '2026-06-01T12:00:00Z' where id = $1", [M]);
    const products = async () => (await storeSitemap("demo", ORG)).filter((entry) => entry.url.includes("/products/"));
    expect((await products()).map(({ url, lastModified }) => [url.split("/products/")[1], (lastModified as Date).toISOString().slice(0, 10)])).toEqual([
      ["slug-tee-s", "2026-06-01"], ["slug-mug", "2026-01-01"],
    ]);
    await hide(S);
    expect((await products()).map((entry) => entry.url.split("/products/")[1])).toEqual(["slug-tee-m", "slug-mug"]);
  });
});

describe("products and photos for the premium sections", () => {
  const PHOTO = ["org/a.jpg"];
  const deactivate = (id: string) => query("update public.products set active = false where id = $1", [id]);
  const pageOf = (sections: LayoutSection[]) => ({
    kind: "custom" as const, slug: "sale", content: { title: "Sale", sections, seoTitle: "", seoDescription: "", showInFooter: false, noindex: false } satisfies PageContent,
  });

  /** Every product of the store, newest first, as the dashboard holds them. */
  async function records(): Promise<ProductRecord[]> {
    const rows = await query<Row & { id: string; category_ids: string[] }>(`
      select p.*, b.on_hand, g.name as group_name, g.options as group_options,
        array(select m.category_id::text from public.product_category_members m where m.product_id = p.id) as category_ids
      from public.products p left join public.inventory_balances b on b.product_id = p.id left join public.product_groups g on g.id = p.group_id
      where p.organization_id = $1 order by p.created_at desc, p.id`, [ORG]);
    return rows.map((row) => ({
      id: row.id, name: String(row.name), sku: String(row.sku), price: Number(row.price), weightGrams: 200, active: row.active as boolean, storeVisible: row.store_visible as boolean,
      prepaidEnabled: true, codEnabled: true, codAdvancePercent: 0, onHand: Number(row.on_hand), reserved: 0, imageUrls: mapProductImageUrls(row.image_urls).imageUrls,
      optionValues: row.option_values as Record<string, string>, variantPosition: Number(row.variant_position), categoryIds: row.category_ids,
      group: row.group_id ? { id: String(row.group_id), name: String(row.group_name), options: row.group_options as Array<{ name: string; values: string[] }> } : undefined,
    }));
  }

  /** What both sides show for the same store and design, after checking that they agree. */
  async function both(sections: LayoutSection[], options: { featured?: string[]; page?: boolean } = {}) {
    const layout = normalizeStoreLayout({ sections })!;
    const page = options.page ? pageOf(sections) : null;
    state.settings.publishedLayout = options.page ? null : layout;
    state.settings.featuredProductIds = options.featured ?? [];
    const live = await loadPublicStorefront(client, { kind: "path", workspace: "demo" }, page);
    const preview = buildStorefrontPreview({
      settings: { storeName: "Demo", logoUrl: null, accentColor: "#E11D48", seoTitle: null, seoDescription: null, featuredProductIds: options.featured ?? [], slides: [], workspace: "demo", footer: DEFAULT_FOOTER_CONFIG },
      products: await records(),
      categories: live.categories.map(({ id, name, slug, imageUrl }) => ({ id, name, slug, imageUrl, active: true })),
      bundles: [],
      drafts: { layout: options.page ? null : layout, page },
    });
    const shape = (store: { sectionProducts?: typeof preview.sectionProducts; categories: typeof preview.categories }) => ({
      products: Object.fromEntries(Object.entries(store.sectionProducts ?? {}).map(([key, items]) => [key, items.map(({ id, imageUrls, inStock }) => ({ id, imageUrls, inStock }))])),
      photos: Object.fromEntries(store.categories.map((item) => [item.id, "photoUrl" in item ? item.photoUrl : "none"])),
    });
    expect(shape(preview)).toEqual(shape(live));
    return {
      products: Object.fromEntries(Object.entries(shape(live).products).map(([key, items]) => [key, items.map((item) => item.id)])),
      photos: shape(live).photos,
    };
  }
  const strip = () => makeSection("photo_strip", "strip");

  it("automatic products are the pictured ones among the 12 newest cards", async () => {
    const old = await product({ name: "Old", photos: PHOTO });
    const made: string[] = [];
    for (let i = 0; i < 11; i += 1) made.push(await product({ name: `P${i}`, photos: i % 2 ? [] : PHOTO }));
    const { S, M, L } = await tee({ S: 0, M: 5, L: 5 });
    const hidden = await product({ name: "Hidden", photos: PHOTO });
    await hide(hidden);
    await deactivate(await product({ name: "Inactive", photos: PHOTO }));
    await product({ org: OTHER_ORG, name: "Theirs", photos: PHOTO });
    const auto = (await both([strip()])).products[AUTO_PRODUCTS];
    // The group is one card, shown by its first size in stock with the photo of another size.
    expect(auto).toEqual([M, made[10], made[8], made[6], made[4], made[2], made[0]]);
    expect(auto).not.toContain(old);
    expect([S, L].some((id) => auto.includes(id))).toBe(false);
  });

  it("stops at 10 automatic products", async () => {
    for (let i = 0; i < 12; i += 1) await product({ name: `P${i}`, photos: PHOTO });
    expect((await both([strip()])).products[AUTO_PRODUCTS]).toHaveLength(10);
  });

  it("a page gets them too, from the cards already loaded", async () => {
    const mug = await product({ name: "Mug", photos: PHOTO });
    expect((await both([strip()], { page: true })).products).toEqual({ [AUTO_PRODUCTS]: [mug] });
    const catalogReads = () => reads.filter((name) => name === "public_store_catalog_page" || name === "products");
    reads = [];
    await loadPublicStorefront(client, { kind: "path", workspace: "demo" }, pageOf([strip()]));
    const withStrip = catalogReads();
    reads = [];
    await loadPublicStorefront(client, { kind: "path", workspace: "demo" }, pageOf([]));
    expect(withStrip).toEqual(catalogReads());
  });

  it("featured products fill themselves only when none of the picks can be shown", async () => {
    const mug = await product({ name: "Mug", photos: PHOTO });
    const gone = await product({ name: "Gone", photos: PHOTO });
    await hide(gone);
    const fill = (productIds: string[] = []) => [makeSection("featured_products", "picks", { autoFill: true, productIds })];
    expect((await both(fill(), { featured: [mug] })).products).toEqual({});
    expect((await both(fill(), { featured: [gone] })).products).toEqual({ [AUTO_PRODUCTS]: [mug] });
    // A page looks at its own list, not the store-wide one.
    expect((await both(fill([mug]), { page: true })).products).toEqual({ picks: [mug] });
    expect((await both(fill([gone]), { page: true, featured: [mug] })).products).toEqual({ picks: [], [AUTO_PRODUCTS]: [mug] });
    expect((await both([makeSection("featured_products", "picks")])).products).toEqual({});
  });

  it("gives spotlight and look sections their own products, without the ones shoppers can't see", async () => {
    const { S, M } = await tee({ S: 0, M: 5, L: 5 });
    const mug = await product({ name: "Mug" });
    const hidden = await product({ name: "Hidden" });
    await hide(hidden);
    const inactive = await product({ name: "Inactive" });
    await deactivate(inactive);
    const theirs = await product({ org: OTHER_ORG, name: "Theirs" });
    const look = (...ids: Array<string | null>) => makeSection("shop_look", "look", { points: ids.map((productId, i) => ({ id: `${i}`, x: 10, y: 10, productId })) });
    const spot = (id: string, productId: string) => makeSection("product_spotlight", id, { productId });
    for (const page of [false, true]) {
      const { products } = await both([spot("one", S), spot("two", hidden), { ...spot("off", mug), visible: false }, look(M, null, inactive, S, M, theirs)], { page });
      // The chosen size stays, even sold out. The one that is gone asks for the automatic products: those with a photo. A point finds its own product by id.
      expect(products).toEqual({ one: [S], two: [], look: [M, S], auto: [M] });
    }
  });

  it("a category without an image gets a photo of its newest visible product that has one", async () => {
    const [older, newer, bare] = [await product({ name: "Older", photos: ["org/older.jpg"] }), await product({ name: "Newer", photos: ["org/newer.jpg", "org/second.jpg"] }), await product({ name: "Bare" })];
    const hidden = await product({ name: "Hidden", photos: ["org/hidden.jpg"] });
    await hide(hidden);
    const inactive = await product({ name: "Inactive", photos: ["org/inactive.jpg"] });
    await deactivate(inactive);
    const theirs = await product({ org: OTHER_ORG, name: "Theirs", photos: ["org/theirs.jpg"] });
    const all = [older, newer, bare, hidden, inactive];
    const [lamps, pictured, plain] = [await category("Lamps", [...all, theirs]), await category("Pictured", all), await category("Plain", [bare, hidden])];
    await query("update public.product_categories set image_path = 'https://cdn.example/own.jpg' where id = $1", [pictured]);
    // More products than one read returns, all newer than those with photos.
    await query(`with made as (insert into public.products (organization_id, name, sku, price, weight_grams) select $1, 'Bulk ' || n, 'B-' || n, 100, 100 from generate_series(1, 1100) n returning id)
      insert into public.product_category_members (product_id, category_id, organization_id) select id, $2, $1 from made`, [ORG, lamps]);
    const { photos } = await both([]);
    expect(photos).toEqual({ [lamps]: expect.stringContaining("org/newer.jpg"), [pictured]: "none", [plain]: "none" });
    reads = [];
    await loadPublicStorefront(client, { kind: "path", workspace: "demo" });
    expect(reads.filter((name) => name === "category_photos")).toHaveLength(1);
  });

  it("asks for no category photos when every category has an image, or there are none", async () => {
    await loadPublicStorefront(client, { kind: "path", workspace: "demo" });
    await query("update public.product_categories set image_path = 'https://cdn.example/own.jpg' where id = $1", [await category("Lamps", [await product({ name: "Lamp", photos: PHOTO })])]);
    await loadPublicStorefront(client, { kind: "path", workspace: "demo" });
    expect(reads).not.toContain("category_photos");
  });

  it("logs a failed read of category photos and loads the store without them", async () => {
    const lamp = await product({ name: "Lamp", photos: PHOTO });
    await category("Lamps", [lamp]);
    failing = "category_photos";
    const store = await loadPublicStorefront(client, { kind: "path", workspace: "demo" });
    expect(ids(store.products.items)).toEqual([lamp]);
    expect(store.categories).toEqual([expect.objectContaining({ name: "Lamps" })]);
    expect(store.categories[0]).not.toHaveProperty("photoUrl");
    expect(logError).toHaveBeenCalledWith("storefront.categories.photos_failed", { organizationId: ORG, message: "boom" });
  });
});
