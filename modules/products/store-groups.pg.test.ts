/** Grouping of imported and synced store variants, on in-process PGlite. No store or hosted project is contacted. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";

const mocks = vi.hoisted(() => ({
  admin: null as unknown,
  graphql: vi.fn(),
  logError: vi.fn(),
  logInfo: vi.fn(),
  failCreate: new Set<string>(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.admin }));
vi.mock("@/lib/logger", () => ({ logError: mocks.logError, logInfo: mocks.logInfo, logWarn: vi.fn() }));
vi.mock("@/modules/shopify/orders", () => ({
  loadShopifyConnection: async () => ({ status: "CONNECTED", shop_domain: "test.myshopify.com" }),
  resolveShopifyAdminToken: async () => "token",
  shopifyReadyToSync: () => true,
}));
vi.mock("@/modules/shopify/graphql/client", () => ({
  shopifyAdminGraphql: (_shop: string, _token: string, query: string, variables: unknown) => mocks.graphql(query, variables),
}));
vi.mock("@/modules/products/service", () => ({
  createProduct: async (supabase: SupabaseClient, ctx: TenantContext, input: Record<string, unknown>) => {
    const { AppError, ERROR_CODES } = await import("@/lib/api/errors");
    if (mocks.failCreate.has(String(input.sku))) throw new Error("Could not save");
    const { data, error } = await supabase.rpc("create_inventory_product", {
      p_organization_id: ctx.organizationId,
      p_name: input.name,
      p_sku: input.sku,
      p_price: input.price,
      p_weight_grams: 0,
      p_prepaid_enabled: true,
      p_cod_enabled: true,
      p_cod_advance_percent: 0,
      p_opening_stock: input.openingStock,
    });
    if (error) throw new AppError(error.code === "23505" ? ERROR_CODES.CONFLICT : ERROR_CODES.VALIDATION_ERROR, error.message);
    return { id: data };
  },
}));

import { groupStoreItems } from "@/modules/products/store-groups";
import { mapShopifyProduct, mapWooProduct, recordStoreLink, runProductImport, type ShopifyProductNode } from "@/modules/products/store-import";
import { applyStoreItems } from "@/modules/products/store-sync";
import { ungroupVariants } from "@/modules/products/variant-groups";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MANAGER = "11111111-1111-4111-8111-111111111111";
const VIEWER = "22222222-2222-4222-8222-222222222222";

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null };

let db: PGlite;
let statements: string[] = [];
let failOn: RegExp | null = null;
/** Runs before a request, to act as someone else changing things meanwhile. */
let before: ((sql: string) => Promise<unknown>) | null = null;

/** The part of supabase-js these modules use, with each request run as one role, like PostgREST does. */
function client(role: "authenticated" | "service_role", uid = ""): SupabaseClient {
  const run = async (sql: string, params: unknown[]): Promise<Result> => {
    statements.push(sql);
    await before?.(sql);
    if (failOn?.test(sql)) return { data: null, error: { code: "XX000", message: "database is down" } };
    try {
      const rows = await db.transaction(async (tx) => {
        await tx.exec(`set local role ${role}; select set_config('request.jwt.claim.sub', '${uid}', true);`);
        return (await tx.query<{ row: unknown }>(sql, params)).rows;
      });
      return { data: rows.map((entry) => entry.row), error: null };
    } catch (error) {
      return { data: null, error: { code: (error as { code?: string }).code, message: (error as Error).message } };
    }
  };
  const from = (table: string) => {
    const params: unknown[] = [];
    const where: string[] = [];
    const param = (value: unknown) => `$${params.push(value)}`;
    let build = () => `select to_jsonb(t) as row from public.${table} t${where.length ? ` where ${where.join(" and ")}` : ""}`;
    let tail = "";
    let returning = false;
    const write = (row: Row, value: unknown, make: (columns: string, source: string) => string) => {
      const columns = Object.keys(row).join(", ");
      const source = param(JSON.stringify(value));
      build = () => `${make(columns, source)}${returning ? " returning to_jsonb(t) as row" : ""}`;
      return api;
    };
    const execute = () => run(build() + tail, params);
    const api = {
      select() { returning = true; return api; },
      eq(column: string, value: unknown) { where.push(`t.${column} = ${param(value)}`); return api; },
      neq(column: string, value: unknown) { where.push(`t.${column} <> ${param(value)}`); return api; },
      ilike(column: string, value: unknown) { where.push(`t.${column} ilike ${param(value)}`); return api; },
      /** Only what live sync sends: `column.ilike."pattern"` entries, unquoted the way PostgREST does. */
      or(filters: string) {
        const entry = /(\w+)\.ilike\."((?:[^"\\]|\\.)*)"/g;
        if (filters.replace(entry, "").replace(/,/g, "")) throw new Error(`Unreadable filter: ${filters}`);
        where.push(`(${[...filters.matchAll(entry)].map(([, column, value]) => `t.${column} ilike ${param(value.replace(/\\(.)/g, "$1"))}`).join(" or ")})`);
        return api;
      },
      in(column: string, values: unknown[]) { where.push(`t.${column}::text = any(${param(values)}::text[])`); return api; },
      order(column: string) { tail += `${tail ? "," : " order by"} t.${column}`; return api; },
      limit(count: number) { tail += ` limit ${count}`; return api; },
      insert(value: Row | Row[]) { return api.upsert(value); },
      delete() {
        build = () => `delete from public.${table} t where ${where.join(" and ")}${returning ? " returning to_jsonb(t) as row" : ""}`;
        return api;
      },
      upsert(value: Row | Row[], options?: { onConflict: string }) {
        const rows = Array.isArray(value) ? value : [value];
        return write(rows[0], rows, (columns, source) => {
          const conflict = options
            ? ` on conflict (${options.onConflict}) do update set ${columns.split(", ").map((c) => `${c} = excluded.${c}`).join(", ")}`
            : "";
          return `insert into public.${table} as t (${columns}) select ${columns} from jsonb_populate_recordset(null::public.${table}, ${source}::jsonb)${conflict}`;
        });
      },
      update(value: Row) {
        return write(value, value, (columns, source) =>
          `update public.${table} t set (${columns}) = row(${columns.split(", ").map((c) => `n.${c}`).join(", ")}) from jsonb_populate_record(null::public.${table}, ${source}::jsonb) n where ${where.join(" and ")}`);
      },
      async maybeSingle(): Promise<Result> {
        const result = await execute();
        return { ...result, data: (result.data as Row[] | null)?.[0] ?? null };
      },
      single: () => api.maybeSingle(),
      then: (resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown) => execute().then(resolve, reject),
    };
    return api;
  };
  const rpc = async (name: string, args: Row) => {
    const entries = Object.entries(args);
    const sql = `select to_jsonb(public.${name}(${entries.map(([key, value], i) => `${key} => $${i + 1}${value !== null && typeof value === "object" ? "::jsonb" : ""}`).join(", ")})) as row`;
    const result = await run(sql, entries.map(([, value]) => (value !== null && typeof value === "object" ? JSON.stringify(value) : value)));
    return { ...result, data: (result.data as unknown[] | null)?.[0] ?? null };
  };
  return { from, rpc } as unknown as SupabaseClient;
}

const merchant = client("authenticated", MANAGER);
const service = client("service_role");
const context = (userId = MANAGER, role = "MANAGER") => ({ organizationId: ORG, userId, role, permissions: [] }) as unknown as TenantContext;
const query = async <T = Row>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const readMigration = (file: string) => readFileSync(path.join(process.cwd(), "supabase/migrations", file), "utf8");

type Variant = [id: number, ...values: string[]];
function tee(variants: Variant[], over: { id?: number; title?: string; options?: string[]; sku?: (id: number) => string } = {}): ShopifyProductNode {
  const names = over.options ?? ["Size"];
  return {
    id: `gid://shopify/Product/${over.id ?? 1}`,
    title: over.title ?? "Tee",
    options: names.map((name, i) => ({ name, position: i + 1, values: [...new Set(variants.map((v) => String(v[i + 1])))] })),
    variants: {
      nodes: variants.map(([id, ...values]) => ({
        id: `gid://shopify/ProductVariant/${id}`,
        title: values.join(" / "),
        sku: over.sku ? over.sku(id) : `SKU-${id}`,
        price: "499",
        compareAtPrice: "599",
        inventoryQuantity: 5,
        selectedOptions: values.map((value, i) => ({ name: names[i], value })),
      })),
    },
  };
}
const SM: Variant[] = [[1, "S"], [2, "M"]];
const SML: Variant[] = [...SM, [3, "L"]];

/** One page per entry. */
function store(...pages: ShopifyProductNode[][]) {
  mocks.graphql.mockImplementation(async (text: string, variables: { after?: string | null }) => {
    if (text.includes("collections(first: 100")) return { data: { collections: { nodes: [] } } };
    const page = Number(variables.after ?? 0);
    const more = page + 1 < pages.length;
    return { data: { products: { nodes: pages[page], pageInfo: { hasNextPage: more, endCursor: more ? String(page + 1) : null } } } };
  });
}
const importStore = (cursor: string | null = null, now?: () => number, supabase = merchant, ctx = context()) =>
  runProductImport(supabase, ctx, { source: "shopify", cursor, includeImages: false }, now);
const sync = (node: ShopifyProductNode) => applyStoreItems(service, ORG, "shopify", mapShopifyProduct(node));

async function product(sku: string, name = sku) {
  const [row] = await query<{ id: string }>("select public.create_inventory_product($1, $2, $3, 499, 200, true, true, 0, 5) as id", [ORG, name, sku]);
  return row.id;
}
/** Products as an import before this feature left them. */
async function importedEarlier(variants: Variant[] = SM) {
  for (const item of mapShopifyProduct(tee(variants))) {
    await recordStoreLink(service, ORG, "shopify", await product(item.sku, item.name), item);
  }
}
type GroupRow = { id: string; name: string; options: unknown; source: string | null; external_product_id: string | null };
const groups = () => query<GroupRow>("select id, name, options, source, external_product_id from public.product_groups order by created_at, id");
const members = async (groupId?: string) =>
  (await query<{ sku: string; option_values: Record<string, string> }>(
    "select sku, option_values from public.products where group_id = coalesce($1, group_id) order by variant_position", [groupId ?? null]
  )).map((row) => [row.sku, Object.values(row.option_values).join("/")]);
const names = async () => (await query<{ name: string }>("select name from public.products order by sku")).map((row) => row.name);
const idOf = async (sku: string) => (await query<{ id: string }>("select id from public.products where sku = $1", [sku]))[0].id;
const idsOf = async (variants: Variant[]) =>
  new Map(await Promise.all(variants.map(async ([id]) => [String(id), await idOf(`SKU-${id}`)] as const)));
/** A merchant's own save from Inventory. */
async function editGroup(groupId: string | null, name: string, options: unknown, rows: Array<[sku: string, values: Row]>) {
  const list = await Promise.all(rows.map(async ([sku, values]) => ({ productId: await idOf(sku), values, sku, price: 499, compareAtPrice: null })));
  const { data, error } = await merchant.rpc("save_product_group", {
    p_organization_id: ORG, p_group_id: groupId, p_base_product_id: list[0].productId, p_name: name, p_options: options, p_members: list,
  });
  if (error) throw new Error(error.message);
  return String(data);
}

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
  ]) {
    await db.exec(`begin; ${readMigration(file)} commit;`);
  }
  await db.exec("set check_function_bodies = on;");
  await db.exec(`begin; ${readMigration("20261224110000_product_variant_groups.sql")} commit;`);
}, 60000);

afterAll(async () => { await db?.close(); });

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.admin = null; // the import must not need the service role
  mocks.failCreate.clear();
  failOn = null;
  before = null;
  await db.exec(`
    truncate public.organizations, public.organization_members cascade;
    insert into public.organizations values ('${ORG}');
    insert into auth.users values ('${MANAGER}'), ('${VIEWER}') on conflict do nothing;
    insert into public.organization_members values ('${ORG}', '${MANAGER}', 'MANAGER', 'ACTIVE'), ('${ORG}', '${VIEWER}', 'VIEWER', 'ACTIVE');
  `);
  statements = [];
});

describe("grouping during an import", () => {
  it("groups new products and remembers the store product", async () => {
    store([tee(SM)]);
    expect(await importStore()).toMatchObject({ created: 2, failed: 0, grouped: 2, notGrouped: 0, done: true });
    expect(await groups()).toEqual([
      { id: expect.any(String), name: "Tee", options: [{ name: "Size", values: ["S", "M"] }], source: "shopify", external_product_id: "1" },
    ]);
    expect(await members()).toEqual([["SKU-1", "S"], ["SKU-2", "M"]]);
    expect(await names()).toEqual(["Tee - S", "Tee - M"]);
    expect(await query("select price::int, compare_at_price from public.products")).toEqual(Array(2).fill({ price: 499, compare_at_price: null }));
    expect(await query("select on_hand from public.inventory_balances")).toEqual([{ on_hand: 5 }, { on_hand: 5 }]);
  });

  it("groups products that were here already, even without a link, and only once", async () => {
    await product("sKu-1", "Tee - S");
    await product("SKU-2", "Tee - M");
    await query("update public.products set price = 321, compare_at_price = 400 where sku = 'SKU-2'");
    store([tee(SM)]);
    expect(await importStore()).toMatchObject({ created: 0, skipped: 2, grouped: 2 });
    expect(await importStore()).toMatchObject({ created: 0, skipped: 2, grouped: 0, notGrouped: 0 });
    expect(await groups()).toHaveLength(1);
    expect(await members()).toEqual([["sKu-1", "S"], ["SKU-2", "M"]]);
    expect(await query("select price::int, compare_at_price::int from public.products where sku = 'SKU-2'")).toEqual([{ price: 321, compare_at_price: 400 }]);
    expect(await query("select on_hand from public.inventory_balances")).toEqual([{ on_hand: 5 }, { on_hand: 5 }]);
  });

  it("never reads or writes store links, which the import could not write before either", async () => {
    store([tee(SM)]);
    await importStore();
    await importStore();
    expect(statements.filter((sql) => sql.includes("product_store_links"))).toEqual([]);
    expect(await query("select 1 from public.product_store_links")).toEqual([]);
    await recordStoreLink(merchant, ORG, "shopify", await idOf("SKU-1"), { externalId: "1", externalProductId: "1" });
    expect(mocks.logError).toHaveBeenCalledWith("products.sync.link_failed", expect.objectContaining({ message: expect.stringContaining("row-level security") }));
    expect(await query("select 1 from public.product_store_links")).toEqual([]);
  });

  it("imports a variant again when its SKU was changed in PostBus, as before", async () => {
    store([tee(SM)]);
    await importStore();
    await query("update public.products set sku = 'MINE' where sku = 'SKU-1'");
    expect(await importStore()).toMatchObject({ created: 1, skipped: 1, grouped: 0, notGrouped: 1 });
    expect(await members()).toEqual([["MINE", "S"], ["SKU-2", "M"]]);
  });

  it("groups the variants that imported, and adds the failed one on the next run", async () => {
    store([tee(SML)]);
    mocks.failCreate.add("SKU-2");
    expect(await importStore()).toMatchObject({ created: 2, failed: 1, grouped: 2 });
    mocks.failCreate.clear();
    expect(await importStore()).toMatchObject({ created: 1, failed: 0, grouped: 1 });
    expect(await members()).toEqual([["SKU-1", "S"], ["SKU-3", "L"], ["SKU-2", "M"]]);
    expect((await groups())[0].options).toEqual([{ name: "Size", values: ["S", "M", "L"] }]);
  });

  it("makes no group for fewer than two products", async () => {
    store([tee([[1, "S"]]), tee([[5, "S"], [6, "M"]], { id: 2, sku: () => "SAME" })]);
    expect(await importStore()).toMatchObject({ created: 2, skipped: 1, grouped: 0, notGrouped: 1 });
    expect(await groups()).toEqual([]);
  });

  it("imports the products when their options cannot be grouped, and says so", async () => {
    store([tee([[1, "S"], [2, "x".repeat(61)]])]);
    expect(await importStore()).toMatchObject({ created: 2, failed: 0, grouped: 0, notGrouped: 1 });
    expect(mocks.logInfo).toHaveBeenCalledWith("products.group.skipped", expect.objectContaining({ externalProductId: "1", reason: expect.stringContaining("60") }));
  });

  it("logs and counts a grouping error and keeps the products; the next run groups them", async () => {
    store([tee(SM), tee([[5, "S"], [6, "M"]], { id: 2 })]);
    failOn = /save_product_group/;
    expect(await importStore()).toMatchObject({ created: 4, failed: 0, grouped: 0, notGrouped: 0, groupErrors: 2, done: true });
    expect(mocks.logError).toHaveBeenCalledWith("products.group.failed", expect.objectContaining({ externalProductId: "1" }));
    failOn = /product_groups/;
    expect(await importStore()).toMatchObject({ skipped: 4, grouped: 0, groupErrors: 2 });
    failOn = null;
    expect(await importStore()).toMatchObject({ grouped: 4, notGrouped: 0, groupErrors: 0 });
    expect(await groups()).toHaveLength(2);
  });

  it("carries on after a batch that ran out of time", async () => {
    store([tee(SM)], [tee([[5, "S"], [6, "M"]], { id: 2 })]);
    let clock = 0;
    const slow = () => (clock += 40_000);
    const first = await importStore(null, slow);
    expect(first).toMatchObject({ grouped: 2, done: false, nextCursor: "1" });
    expect(await importStore(first.nextCursor)).toMatchObject({ grouped: 2, done: true });
    expect(await groups()).toHaveLength(2);
  });

  it("says when it could read only some of the variants", async () => {
    store([{ ...tee(SM), variantsCount: { count: 60 } }, tee([[5, "S"], [6, "M"]], { id: 2 })]);
    expect(await importStore()).toMatchObject({ grouped: 4, notGrouped: 0, partlyRead: 1 });
  });

  it("does not group anything for a member who cannot change products", async () => {
    await product("SKU-1");
    await product("SKU-2");
    store([tee(SM)]);
    expect(await importStore(null, undefined, client("authenticated", VIEWER), context(VIEWER, "VIEWER"))).toMatchObject({ grouped: 0, groupErrors: 1 });
    expect(await groups()).toEqual([]);
  });

  it("reads a page in a few requests, however many variants it has", async () => {
    const pages = Array.from({ length: 20 }, (_, p) => tee(Array.from({ length: 5 }, (_, v): Variant => [p * 10 + v + 1, `v${v}`]), { id: p + 1 }));
    store(pages);
    await importStore();
    statements = [];
    expect(await importStore()).toMatchObject({ skipped: 100, grouped: 0 });
    expect(statements.length).toBeLessThan(10);
  });
});

describe("groups the merchant changed by hand", () => {
  const imported = async (variants: Variant[] = SM) => {
    store([tee(variants)]);
    await importStore();
    return (await groups())[0].id;
  };

  it("keeps a price the merchant saved at the same moment", async () => {
    await imported();
    store([tee(SML)]);
    let changed = false;
    before = async (sql) => {
      if (changed || !sql.includes("save_product_group")) return;
      changed = true;
      await query("update public.products set price = 111 where sku = 'SKU-1'");
    };
    expect(await importStore()).toMatchObject({ created: 1, grouped: 1, notGrouped: 0, groupErrors: 0 });
    expect(await query("select price::int from public.products where sku = 'SKU-1'")).toEqual([{ price: 111 }]);
    expect(await members()).toHaveLength(3);
  });

  it("gives up and counts it when the group keeps changing", async () => {
    await imported();
    store([tee(SML)]);
    before = async (sql) => {
      if (sql.includes("save_product_group")) await query("update public.products set price = price + 1 where sku = 'SKU-1'");
    };
    expect(await importStore()).toMatchObject({ created: 1, grouped: 0, notGrouped: 1, groupErrors: 0 });
    expect(statements.filter((sql) => sql.includes("save_product_group"))).toHaveLength(3); // the first import, then two tries
    expect(await query("select price::int from public.products where sku = 'SKU-1'")).toEqual([{ price: 501 }]);
  });

  it("keeps the merchant's names, values and other products when it adds a variant", async () => {
    const id = await imported();
    await product("OTHER", "Other");
    await editGroup(id, "My tee", [{ name: "size", values: ["Small", "M", "Free"] }], [
      ["OTHER", { size: "Free" }], ["SKU-1", { size: "Small" }], ["SKU-2", { size: "M" }],
    ]);
    store([tee(SML)]);
    expect(await importStore()).toMatchObject({ created: 1, grouped: 1 });
    expect(await groups()).toMatchObject([{ name: "My tee", options: [{ name: "size", values: ["Small", "M", "L", "Free"] }] }]);
    expect(await members()).toEqual([["OTHER", "Free"], ["SKU-1", "Small"], ["SKU-2", "M"], ["SKU-3", "L"]]);
  });

  it("leaves out only the variant whose options the merchant gave to another product", async () => {
    const id = await imported();
    await product("OTHER", "Other");
    await editGroup(id, "Tee", [{ name: "Size", values: ["S", "M", "L"] }], [["SKU-1", { Size: "S" }], ["SKU-2", { Size: "M" }], ["OTHER", { Size: "L" }]]);
    store([tee([...SML, [4, "XL"]])]);
    expect(await importStore()).toMatchObject({ created: 2, failed: 0, grouped: 1, notGrouped: 1 });
    expect(await members()).toEqual([["SKU-1", "S"], ["SKU-2", "M"], ["OTHER", "L"], ["SKU-4", "XL"]]);
  });

  it("leaves a group with different options alone", async () => {
    const id = await imported();
    const options = [{ name: "Size", values: ["S", "M"] }, { name: "Fit", values: ["Slim"] }];
    await editGroup(id, "Tee", options, [["SKU-1", { Size: "S", Fit: "Slim" }], ["SKU-2", { Size: "M", Fit: "Slim" }]]);
    store([tee(SML)]);
    expect(await importStore()).toMatchObject({ created: 1, grouped: 0, notGrouped: 1 });
    await sync(tee([[1, "Small"], [2, "M"], [3, "L"]]));
    expect(await groups()).toMatchObject([{ options }]);
    expect(await members()).toEqual([["SKU-1", "Slim/S"], ["SKU-2", "Slim/M"]]);
  });

  it("never takes a product out of another group", async () => {
    await importedEarlier(SML);
    const mine = await editGroup(null, "Mine", [{ name: "Pack", values: ["One"] }], [["SKU-1", { Pack: "One" }]]);
    store([tee(SML)]);
    expect(await importStore()).toMatchObject({ grouped: 0, notGrouped: 1 });
    expect(await groups()).toMatchObject([{ id: mine, name: "Mine", source: null }]);
    expect(await members()).toEqual([["SKU-1", "One"]]);
  });

  it("does not report a store product whose products are all in the merchant's own group", async () => {
    await importedEarlier(SM);
    await editGroup(null, "Mine", [{ name: "Pack", values: ["One", "Two"] }], [["SKU-1", { Pack: "One" }], ["SKU-2", { Pack: "Two" }]]);
    store([tee(SM)]);
    expect(await importStore()).toMatchObject({ skipped: 2, grouped: 0, notGrouped: 0, groupErrors: 0 });
    // Options the store cannot send as a group change nothing about that.
    store([tee([[1, "S"], [2, "x".repeat(61)]])]);
    expect(await importStore()).toMatchObject({ skipped: 2, grouped: 0, notGrouped: 0 });
    store([tee([[1, "S"], [2, "M"], [3, "L"]])]);
    expect(await importStore()).toMatchObject({ created: 1, grouped: 0, notGrouped: 1 });
  });

  it("groups again after an ungroup only when the merchant imports again", async () => {
    await ungroupVariants(merchant, context(), await imported());
    expect(await groups()).toEqual([]);
    await sync(tee(SML));
    await sync(tee(SML));
    expect(await groups()).toEqual([]);
    expect(await importStore()).toMatchObject({ grouped: 2 });
  });
});

describe("grouping during live sync", () => {
  it("leaves existing ungrouped products alone", async () => {
    await importedEarlier();
    expect(await sync(tee(SM))).toMatchObject({ created: 0, updated: 2, grouped: 0 });
    expect(await sync(tee(SML))).toMatchObject({ created: 1, updated: 2, grouped: 0 });
    expect(await sync(tee([...SML, [4, "XL"], [5, "XXL"]]))).toMatchObject({ created: 2, grouped: 0 });
    expect(await groups()).toEqual([]);
    expect(mocks.logInfo).toHaveBeenCalledWith("products.group.skipped", expect.objectContaining({ reason: expect.stringContaining("already in PostBus") }));
  });

  it("leaves a lone product that gains a second variant alone, and logs why", async () => {
    await sync(tee([[1, "S"]]));
    expect(await sync(tee(SM))).toMatchObject({ created: 1, grouped: 0 });
    expect(await groups()).toEqual([]);
    expect(mocks.logInfo).toHaveBeenCalledWith("products.group.skipped", expect.objectContaining({ externalProductId: "1" }));
  });

  it("groups every variant after a run that stopped halfway", async () => {
    mocks.failCreate.add("SKU-2");
    await expect(sync(tee(SML))).rejects.toThrow("Could not save");
    expect(await members()).toEqual([]);
    mocks.failCreate.clear();
    expect(await sync(tee(SML))).toMatchObject({ created: 2, updated: 1, grouped: 3 });
    expect(await members()).toEqual([["SKU-1", "S"], ["SKU-2", "M"], ["SKU-3", "L"]]);
    expect(await groups()).toHaveLength(1);
  });

  it("groups every variant once when two runs overlap", async () => {
    const runs = await Promise.allSettled([sync(tee(SML)), sync(tee(SML))]);
    if (runs.some((run) => run.status === "rejected")) await sync(tee(SML)); // the queue tries again
    expect(await groups()).toHaveLength(1);
    expect(await members()).toEqual([["SKU-1", "S"], ["SKU-2", "M"], ["SKU-3", "L"]]);
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it("never regroups after the merchant ungroups", async () => {
    await sync(tee(SM));
    await ungroupVariants(merchant, context(), (await groups())[0].id);
    await sync(tee(SM));
    await sync(tee(SML));
    expect(await groups()).toEqual([]);
    expect(await query("select 1 from public.products where group_id is not null")).toEqual([]);
  });

  it("groups a product it has just created, and adds later variants to it", async () => {
    expect(await sync(tee(SM))).toMatchObject({ created: 2, grouped: 2 });
    expect(await sync(tee([[1, "S"], [3, "XS"], [2, "M"]]))).toMatchObject({ created: 1, grouped: 1 });
    expect(await groups()).toMatchObject([{ source: "shopify", options: [{ name: "Size", values: ["S", "XS", "M"] }] }]);
    expect(await members()).toEqual([["SKU-1", "S"], ["SKU-2", "M"], ["SKU-3", "XS"]]);
  });

  it("does not put back a variant the merchant took out of the group", async () => {
    await sync(tee(SML));
    const [group] = await groups();
    await editGroup(group.id, "Tee", [{ name: "Size", values: ["S", "M"] }], [["SKU-1", { Size: "S" }], ["SKU-2", { Size: "M" }]]);
    expect(await sync(tee(SML))).toMatchObject({ grouped: 0 });
    expect(await groupStoreItems(service, ORG, "shopify", mapShopifyProduct(tee(SML)), await idsOf(SML), "sync")).toBe(0);
    expect(await members()).toHaveLength(2);
  });

  it("follows option values and titles renamed in the store", async () => {
    await sync(tee([[1, "S", "Red"], [2, "M", "Red"]], { options: ["Size", "Colour"] }));
    await sync(tee([[1, "Small", "Red"], [2, "M", "Red"]], { options: ["Size", "Colour"], title: "New tee" }));
    expect(await groups()).toMatchObject([
      { name: "New tee", options: [{ name: "Size", values: ["Small", "M"] }, { name: "Colour", values: ["Red"] }] },
    ]);
    expect((await members()).map((row) => row[0])).toEqual(["SKU-1", "SKU-2"]);
    expect(await query("select option_values from public.products order by sku")).toEqual([
      { option_values: { Size: "Small", Colour: "Red" } }, { option_values: { Size: "M", Colour: "Red" } },
    ]);
  });

  it("follows two values swapped in the store", async () => {
    await sync(tee(SM));
    await sync(tee([[1, "M"], [2, "S"]]));
    expect(await members()).toEqual([["SKU-1", "M"], ["SKU-2", "S"]]);
  });

  it("keeps names and values the merchant changed when the store renames its own", async () => {
    await sync(tee(SM));
    const [group] = await groups();
    await editGroup(group.id, "My tee", [{ name: "Size", values: ["Little", "M"] }], [["SKU-1", { Size: "Little" }], ["SKU-2", { Size: "M" }]]);
    await sync(tee([[1, "Small"], [2, "Medium"]], { title: "New tee" }));
    expect(await groups()).toMatchObject([{ name: "My tee", options: [{ name: "Size", values: ["Little", "Medium"] }] }]);
    expect(await members()).toEqual([["SKU-1", "Little"], ["SKU-2", "Medium"]]);
  });

  it("keeps syncing products and stock when grouping fails", async () => {
    failOn = /product_groups|save_product_group/;
    expect(await sync(tee(SM))).toMatchObject({ created: 2, grouped: 0 });
    expect(await query("select 1 from public.products")).toHaveLength(2);
    expect(mocks.logError).toHaveBeenCalledWith("products.group.failed", expect.anything());
  });

  it("finishes the group on the next webhook when the save failed", async () => {
    failOn = /save_product_group/;
    expect(await sync(tee(SM))).toMatchObject({ created: 2, grouped: 0 });
    failOn = null;
    expect(await sync(tee(SM))).toMatchObject({ created: 0, grouped: 2 });
    expect(await groups()).toHaveLength(1);
  });

  const ageGroup = (hours: number) => query("update public.product_groups set created_at = now() - make_interval(hours => $1)", [hours]);

  it("finishes a half-built group within a day, and later leaves its products alone", async () => {
    failOn = /save_product_group/;
    await sync(tee(SM));
    failOn = null;
    await ageGroup(25);
    expect(await sync(tee(SM))).toMatchObject({ updated: 2, grouped: 0 });
    expect(await sync(tee(SML))).toMatchObject({ created: 1, grouped: 0 });
    expect(await members()).toEqual([]);
    await ageGroup(23);
    expect(await sync(tee(SML))).toMatchObject({ grouped: 3 });
  });

  it("starts the day again when an old empty group gets its first products", async () => {
    failOn = /save_product_group/;
    await sync(tee(SM));
    await query("delete from public.products");
    await ageGroup(48);
    failOn = null;
    mocks.failCreate.add("SKU-2");
    await expect(sync(tee(SM))).rejects.toThrow("Could not save");
    mocks.failCreate.clear();
    expect(await sync(tee(SM))).toMatchObject({ created: 1, updated: 1, grouped: 2 });
    expect(await groups()).toHaveLength(1);
  });

  it("looks for a store product's variants in a few requests, and finds SKUs in another case", async () => {
    const many = Array.from({ length: 30 }, (_, i): Variant => [i + 1, `v${i}`]);
    const lookups = async (find: () => Promise<unknown>) => {
      let count = 0;

      before = async (sql) => {
        if (/^insert into public\.(product_groups|products)|create_inventory_product/.test(sql)) before = null;
        else count += 1;
      };
      await find();
      return count;
    };
    expect(await lookups(() => sync(tee(many)))).toBeLessThan(10);
    await query("delete from public.product_groups");
    await query("delete from public.products");
    await product("sKu-30", "Mine");
    expect(await sync(tee(many))).toMatchObject({ created: 29, updated: 1, grouped: 0 });
    expect(await groups()).toEqual([]);

    const odd = (id: number) => `A"b\\C%_,(${id})`;
    await product(odd(102).toLowerCase(), "Mine too");
    expect(await sync(tee([[101, "S"], [102, "M"]], { id: 2, sku: odd }))).toMatchObject({ created: 1, updated: 1, grouped: 0 });
    // "_" and "%" are not wildcards.
    await product("BXC-202", "Not the same");
    expect(await sync(tee([[201, "S"], [202, "M"]], { id: 3, sku: (id) => `B_C-${id}` }))).toMatchObject({ created: 2, grouped: 2 });
  });

  it("still updates links the way it did", async () => {
    await sync(tee(SM));
    expect(await query("select external_variant_id from public.product_store_links order by 1")).toEqual([{ external_variant_id: "1" }, { external_variant_id: "2" }]);
  });

  it("saves nothing when nothing changed", async () => {
    await sync(tee(SM));
    statements = [];
    await sync(tee(SM));
    expect(statements.filter((sql) => sql.includes("save_product_group"))).toEqual([]);
  });
});

describe("a different store that reuses a product id", () => {
  const shirt = (first: number, sku: string, name: string) =>
    mapWooProduct(
      { id: 55, name, type: "variable", attributes: [{ name: "Size", variation: true, options: ["S", "M", "L"] }] },
      { weightUnit: "kg", dimensionUnit: "cm" },
      ["S", "M"].map((option, index) => ({ id: first + index, sku: `${sku}-${option}`, price: "100", attributes: [{ name: "Size", option }] }))
    );
  const expectApart = async () => {
    expect(await groups()).toMatchObject([
      { name: "Old shirt", source: null, external_product_id: null, options: [{ name: "Size", values: ["S", "M"] }] },
      { name: "New mug", source: "woocommerce", external_product_id: "55" },
    ]);
    const [older, newer] = await groups();
    expect(await members(older.id)).toEqual([["OLD-S", "S"], ["OLD-M", "M"]]);
    expect(await members(newer.id)).toEqual([["NEW-S", "S"], ["NEW-M", "M"]]);
  };

  it("keeps the two products apart when importing", async () => {
    for (const [first, sku, name] of [[1, "OLD", "Old shirt"], [100, "NEW", "New mug"]] as const) {
      const items = await shirt(first, sku, name);
      const ids = new Map<string, string>();
      for (const item of items) ids.set(item.externalId, await product(item.sku, item.name));
      expect(await groupStoreItems(merchant, ORG, "woocommerce", items, ids, "import")).toBe(2);
      expect(await groupStoreItems(merchant, ORG, "woocommerce", items, ids, "import")).toBe(0);
    }
    await expectApart();
  });

  it("keeps the two products apart during live sync", async () => {
    await applyStoreItems(service, ORG, "woocommerce", await shirt(1, "OLD", "Old shirt"));
    await applyStoreItems(service, ORG, "woocommerce", await shirt(100, "NEW", "New mug"));
    await expectApart();
  });
});

describe("SKUs during live sync", () => {
  const skus = async () => (await query<{ sku: string }>("select sku from public.products order by sku")).map((row) => row.sku);
  const mug = (sku: string) =>
    mapWooProduct({ id: 55, name: "Mug", type: "simple", sku, price: "100" }, { weightUnit: "kg", dimensionUnit: "cm" });

  it("keeps a SKU added in PostBus when Shopify has none", async () => {
    await sync(tee([[1, "S"]], { sku: () => "" }));
    expect(await skus()).toEqual(["SHOPIFY-1"]);
    await query("update public.products set sku = 'MINE'");
    expect(await sync(tee([[1, "S"]], { sku: () => "" }))).toMatchObject({ created: 0, updated: 1 });
    expect(await skus()).toEqual(["MINE"]);
  });

  it("keeps a SKU added in PostBus when WooCommerce has none", async () => {
    await applyStoreItems(service, ORG, "woocommerce", await mug(""));
    await query("update public.products set sku = 'MINE'");
    await applyStoreItems(service, ORG, "woocommerce", await mug(""));
    expect(await skus()).toEqual(["MINE"]);
  });

  it("follows a real SKU added in the store", async () => {
    await applyStoreItems(service, ORG, "woocommerce", await mug(""));
    await applyStoreItems(service, ORG, "woocommerce", await mug("REAL"));
    expect(await skus()).toEqual(["REAL"]);
  });
});
