/** Published pages as shoppers get them, read from the real table on in-process PGlite. Never connects to a hosted project. */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { logError } from "@/lib/logger";
import { pageStructuredData, storeSitemap } from "../host-seo";
import { makeSection, normalizeStoreLayout, type LayoutSection } from "../layout/schema";
import { loadLayoutSectionProducts, loadPublicStorefront } from "../public";
import { pageSeo, type PageContent, type PageKind } from "./content";
import { getPublicStorePage, loadPublishedPageLinks } from "./public";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ hasAdminClient: () => true, createAdminClient: () => state.client }));
vi.mock("@/lib/logger", async (original) => ({ ...(await original<typeof import("@/lib/logger")>()), logError: vi.fn() }));
vi.mock("@/modules/storefront/bundles", () => ({ listStoreBundles: async () => [] }));
vi.mock("@/modules/storefront/coupons/service", () => ({ findAutoApplyCoupon: async () => null, publicCouponSummary: () => null }));
vi.mock("@/modules/products/recommendations", () => ({ listProductRecommendations: async () => new Map() }));
vi.mock("@/modules/merchant-payments/checkout", () => ({ storefrontOnlinePaymentProvider: async () => null }));

const ORG = "50000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "50000000-0000-4000-8000-00000000000b";
const id = (n: number) => `70000000-0000-4000-8000-00000000000${n}`;
const [LAMP, BELL, TRAY, HIDDEN, OLD, GONE] = [1, 2, 3, 4, 5, 6].map(id);
const DRAFT_ONLY = "draft-only-marker";

type Row = Record<string, unknown>;
let db: PGlite;
let failing: string | null;
let reads: Array<{ table: string; columns: string }>;
const query = async <T = Row>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;

/** The parts of a select list between top-level commas. */
function fields(columns: string) {
  const parts = [""];
  let depth = 0;
  for (const char of columns) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && !depth) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim());
}

/** One field as PostgREST reads it: `*`, `column`, `alias:column->key`, or an embedded table. */
function fieldSql(field: string) {
  if (field === "*") return "t.*";
  const embed = /^(\w+)(?:!\w+)?\(/.exec(field)?.[1];
  if (embed === "inventory_balances") return "jsonb_build_object('on_hand', 5) as inventory_balances";
  if (embed === "products") return "(select to_jsonb(p) from public.products p where p.id = t.product_id) as products";
  if (embed) return `null as ${embed}`;
  const [, alias, column, arrow, key] = /^(?:(\w+):)?(\w+)(?:(->>?)(\w+))?$/.exec(field)!;
  return `t.${column}${arrow ? `${arrow}'${key}'` : ""} as "${alias ?? key ?? column}"`;
}

/** The PostgREST calls the public store makes, for a store whose products have no variants. */
class Query implements PromiseLike<unknown> {
  private where: string[] = [];
  private params: unknown[] = [];
  private sort: string[] = [];
  private max = 1000;
  private single = false;
  private count = false;
  private columns = "*";
  constructor(private table: string) {}
  select(columns: string, options: { count?: string } = {}) { this.columns = columns; this.count = Boolean(options.count); reads.push({ table: this.table, columns }); return this; }
  /** Rows read inside other rows are null here (see fieldSql), so their filters, order and limit have nothing to act on. */
  private test(column: string, operator: string, value: unknown) { if (!column.includes(".")) this.where.push(`t.${column} ${operator.replace("?", `$${this.params.push(value)}`)}`); return this; }
  eq(column: string, value: unknown) { return this.test(column, "= ?", value); }
  neq(column: string, value: unknown) { return this.test(column, "<> ?", value); }
  gt(column: string, value: unknown) { return this.test(column, "> ?", value); }
  in(column: string, values: unknown[]) { return this.test(column, "= any (?)", values); }
  not(column: string, operator: string, value: unknown) {
    if (operator !== "is" || value !== null) throw new Error("not");
    this.where.push(`t.${column} is not null`);
    return this;
  }
  order(column: string, options: { ascending?: boolean; referencedTable?: string } = {}) { if (!options.referencedTable) this.sort.push(`t.${column} ${options.ascending === false ? "desc" : "asc"}`); return this; }
  limit(count: number, options: { referencedTable?: string } = {}) { if (!options.referencedTable) this.max = count; return this; }
  maybeSingle() { this.single = true; return this; }
  private async run() {
    if (failing === this.table) return { data: null, error: { message: "boom" }, count: null };
    try {
      const rows = await query<{ row: Row }>(
        `select to_jsonb(r) as row from (select ${fields(this.columns).map(fieldSql).join(", ")} from public.${this.table} t
          where ${this.where.join(" and ") || "true"} ${this.sort.length ? `order by ${this.sort.join(", ")}` : ""} limit ${this.max}) r`, this.params);
      if (this.count) return { data: null, error: null, count: rows.length };
      return { data: this.single ? rows[0]?.row ?? null : rows.map(({ row }) => row), error: null, count: null };
    } catch (error) {
      return { data: null, error: { message: (error as Error).message }, count: null };
    }
  }
  then<A, B>(ok?: ((value: unknown) => A | PromiseLike<A>) | null, bad?: ((reason: unknown) => B | PromiseLike<B>) | null) { return this.run().then(ok, bad); }
}

const client = {
  from: (table: string) => new Query(table),
  rpc: async (name: string) => ({
    data: name === "public_store_catalog_page" ? await query("select id as product_id, count(*) over () as total_count from public.products where organization_id = $1 and active and store_visible order by id", [ORG]) : [],
    error: null,
  }),
} as unknown as SupabaseClient;

const content = (over: Partial<PageContent> = {}): PageContent => ({
  title: "Diwali sale",
  sections: [makeSection("rich_text", "text", { body: "Lamps and sweets" })],
  seoTitle: "",
  seoDescription: "",
  showInFooter: true,
  noindex: false,
  ...over,
});
async function page(slug: string, over: { kind?: PageKind; org?: string; published?: unknown; draft?: unknown } = {}) {
  const published = "published" in over ? over.published : content();
  await query("insert into public.storefront_pages (organization_id, slug, kind, published, draft, published_at) values ($1, $2, $3, $4, $5, '2026-12-20T10:00:00Z')", [
    over.org ?? ORG, slug, over.kind ?? "custom", published === null ? null : JSON.stringify(published), over.draft ? JSON.stringify(over.draft) : null]);
}
const design = (sections: LayoutSection[]) => query("update public.storefront_settings set published_layout = $1", [JSON.stringify(normalizeStoreLayout({ sections }))]);
const home = () => loadPublicStorefront(client, { kind: "path", workspace: "kala" });
const open = (slug: string) => getPublicStorePage(client, "kala", slug);
const names = (items: Array<{ name: string }> | undefined) => items?.map((item) => item.name);
const missing = { code: "RESOURCE_NOT_FOUND" };

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    set timezone to 'UTC';
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.organizations(id uuid primary key, name text, slug text, phone text, line1 text, line2 text, city text, state text, pincode text);
    create function public.is_org_member(org_id uuid) returns boolean language sql stable as $$ select false $$;
    create function public.inventory_writer(org_id uuid) returns boolean language sql stable as $$ select false $$;
    create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
    create table public.customer_order_links(id uuid default gen_random_uuid(), organization_id uuid, status text, expires_at timestamptz, public_workspace text, public_code text, created_at timestamptz default now());
    create table public.storefront_settings(organization_id uuid primary key, store_name text, published boolean default true, published_layout jsonb, draft_layout jsonb, footer jsonb, featured_product_ids uuid[] default '{}', delivery jsonb);
    create table public.organization_policies(organization_id uuid);
    create table public.invoice_settings(organization_id uuid, business_email text);
    create table public.products(id uuid primary key, organization_id uuid, name text, sku text, public_slug text, price numeric default 100, compare_at_price numeric, description text, weight_grams integer default 100,
      prepaid_enabled boolean default true, cod_enabled boolean default true, cod_advance_percent integer default 0, return_available boolean default true, low_stock_threshold integer default 5, image_urls text[] default '{}',
      created_at timestamptz default '2026-01-01', updated_at timestamptz default '2026-01-01', group_id uuid, option_values jsonb default '{}', variant_position integer default 0, active boolean default true, store_visible boolean default true);
    create table public.product_categories(id uuid primary key, organization_id uuid, name text, slug text, description text, image_path text, sort_order integer default 0, active boolean default true, created_at timestamptz default '2026-01-01', updated_at timestamptz default '2026-01-01');
    create table public.product_category_members(organization_id uuid, product_id uuid, category_id uuid);
  `);
  await db.exec(readFileSync("supabase/migrations/20261224130000_storefront_pages.sql", "utf8"));
  state.client = client;
}, 60000);

afterAll(async () => { await db?.close(); });

beforeEach(async () => {
  failing = null;
  reads = [];
  vi.mocked(logError).mockClear();
  await db.exec(`
    truncate public.organizations, public.customer_order_links, public.storefront_settings, public.invoice_settings, public.products, public.product_categories, public.product_category_members cascade;
    insert into public.organizations (id, name, slug, phone, city, state) values ('${ORG}', 'Kala Traders', 'kala', '9876543210', 'Kochi', 'Kerala'), ('${OTHER_ORG}', 'Theirs', 'theirs', null, null, null);
    insert into public.customer_order_links (organization_id, status, public_workspace, public_code) values ('${ORG}', 'ACTIVE', 'kala', '4821');
    insert into public.storefront_settings (organization_id, store_name, featured_product_ids) values ('${ORG}', 'Kala Ghar', '{${BELL}}');
    insert into public.invoice_settings values ('${ORG}', 'hello@kala.example');
    insert into public.products (id, organization_id, name, public_slug, active, store_visible) values
      ('${LAMP}', '${ORG}', 'Lamp', 'lamp', true, true), ('${BELL}', '${ORG}', 'Bell', 'bell', true, true), ('${TRAY}', '${ORG}', 'Tray', 'tray', true, true),
      ('${HIDDEN}', '${ORG}', 'Hidden', 'hidden', true, false), ('${OLD}', '${ORG}', 'Old', 'old', false, true);
  `);
});

const CATEGORY = "80000000-0000-4000-8000-000000000001";
async function lampCategory() {
  await query("insert into public.product_categories (id, organization_id, name, slug) values ($1, $2, 'Lamps', 'lamps')", [CATEGORY, ORG]);
  await query("insert into public.product_category_members values ($1, $2, $3)", [ORG, LAMP, CATEGORY]);
}

describe("a store without pages", () => {
  it("gets exactly this payload", async () => {
    await lampCategory();
    const sections = [
      makeSection("hero", "hero"),
      makeSection("category_grid", "rows", { style: "rows" }),
      makeSection("collection", "lamps", { categoryId: CATEGORY }),
      makeSection("video_shopping", "videos", { videos: [{ url: "https://youtu.be/aaaaaaaaaaa", caption: "", productIds: [TRAY] }] }),
      makeSection("featured_products", "picks", { productIds: [TRAY] }),
      makeSection("catalog", "catalog"),
    ];
    await design(sections);
    const { layout, ...store } = await home();
    expect(layout).toEqual(normalizeStoreLayout({ sections }));
    expect(store).toMatchInlineSnapshot(`
      {
        "accentColor": "#E11D48",
        "bundles": [],
        "categories": [
          {
            "active": true,
            "createdAt": "2026-01-01T00:00:00+00:00",
            "description": null,
            "id": "80000000-0000-4000-8000-000000000001",
            "imagePath": null,
            "imageUrl": null,
            "name": "Lamps",
            "productCount": 0,
            "productIds": [],
            "slug": "lamps",
            "sortOrder": 0,
            "updatedAt": "2026-01-01T00:00:00+00:00",
          },
        ],
        "coverAutoplay": false,
        "delivery": {
          "charge": 0,
          "codFee": 0,
          "freeAbove": null,
          "version": 1,
        },
        "facts": null,
        "featuredProductIds": [
          "70000000-0000-4000-8000-000000000002",
        ],
        "footer": {
          "appearance": {
            "accentColor": "#E11D48",
            "backgroundColor": "#18181b",
            "borderColor": "#3f3f46",
            "headingColor": "#fafafa",
            "layout": "columns",
            "textColor": "#d4d4d8",
          },
          "brand": {
            "logoUrl": null,
            "name": "Kala Ghar",
            "tagline": null,
          },
          "business": {
            "lines": [
              "Kochi, Kerala",
              "India",
            ],
            "name": "Kala Traders",
          },
          "copyrightName": "Kala Ghar",
          "pages": [],
          "policies": [],
          "poweredBy": true,
          "shop": [
            {
              "href": "/store/kala#all-products",
              "label": "All Products",
            },
            {
              "href": "/store/kala/category/lamps",
              "label": "Lamps",
            },
            {
              "href": "/store/kala#best-sellers",
              "label": "Best Sellers",
            },
          ],
          "social": [],
          "support": [
            {
              "href": "tel:9876543210",
              "label": "9876543210",
            },
            {
              "href": "mailto:hello@kala.example",
              "label": "hello@kala.example",
            },
            {
              "external": true,
              "href": "https://wa.me/919876543210",
              "label": "WhatsApp",
            },
          ],
          "trust": [
            {
              "label": "Secure Checkout",
            },
            {
              "label": "Prepaid",
            },
            {
              "label": "COD",
            },
            {
              "href": "/track",
              "label": "Order Tracking",
            },
          ],
        },
        "logoUrl": null,
        "marketplace": true,
        "onlinePayment": false,
        "onlinePaymentProvider": null,
        "page": null,
        "pageSlugs": [],
        "products": {
          "bestSellers": [],
          "featured": [
            {
              "codAdvancePercent": 0,
              "codEnabled": true,
              "compareAtPrice": null,
              "createdAt": "2026-01-01T00:00:00+00:00",
              "description": null,
              "discountPercent": null,
              "id": "70000000-0000-4000-8000-000000000002",
              "imageUrls": [],
              "inStock": true,
              "lowStockThreshold": 5,
              "name": "Bell",
              "onHand": 5,
              "prepaidEnabled": true,
              "price": 100,
              "returnAvailable": true,
              "sku": "",
              "slug": "bell",
              "weightGrams": 100,
            },
          ],
          "items": [
            {
              "bestSeller": false,
              "categoryIds": [
                "80000000-0000-4000-8000-000000000001",
              ],
              "codAdvancePercent": 0,
              "codEnabled": true,
              "compareAtPrice": null,
              "createdAt": "2026-01-01T00:00:00+00:00",
              "crossSellIds": [],
              "description": null,
              "discountPercent": null,
              "id": "70000000-0000-4000-8000-000000000001",
              "imageUrls": [],
              "inStock": true,
              "lowStockThreshold": 5,
              "name": "Lamp",
              "onHand": 5,
              "prepaidEnabled": true,
              "price": 100,
              "returnAvailable": true,
              "sku": "",
              "slug": "lamp",
              "upsellIds": [],
              "weightGrams": 100,
            },
            {
              "bestSeller": false,
              "categoryIds": [],
              "codAdvancePercent": 0,
              "codEnabled": true,
              "compareAtPrice": null,
              "createdAt": "2026-01-01T00:00:00+00:00",
              "crossSellIds": [],
              "description": null,
              "discountPercent": null,
              "id": "70000000-0000-4000-8000-000000000002",
              "imageUrls": [],
              "inStock": true,
              "lowStockThreshold": 5,
              "name": "Bell",
              "onHand": 5,
              "prepaidEnabled": true,
              "price": 100,
              "returnAvailable": true,
              "sku": "",
              "slug": "bell",
              "upsellIds": [],
              "weightGrams": 100,
            },
            {
              "bestSeller": false,
              "categoryIds": [],
              "codAdvancePercent": 0,
              "codEnabled": true,
              "compareAtPrice": null,
              "createdAt": "2026-01-01T00:00:00+00:00",
              "crossSellIds": [],
              "description": null,
              "discountPercent": null,
              "id": "70000000-0000-4000-8000-000000000003",
              "imageUrls": [],
              "inStock": true,
              "lowStockThreshold": 5,
              "name": "Tray",
              "onHand": 5,
              "prepaidEnabled": true,
              "price": 100,
              "returnAvailable": true,
              "sku": "",
              "slug": "tray",
              "upsellIds": [],
              "weightGrams": 100,
            },
          ],
          "page": 1,
          "pageSize": 12,
          "related": [],
          "total": 3,
        },
        "promo": null,
        "published": true,
        "sectionProducts": {
          "lamps": [
            {
              "codAdvancePercent": 0,
              "codEnabled": true,
              "compareAtPrice": null,
              "createdAt": "2026-01-01T00:00:00+00:00",
              "description": null,
              "discountPercent": null,
              "id": "70000000-0000-4000-8000-000000000001",
              "imageUrls": [],
              "inStock": true,
              "lowStockThreshold": 5,
              "name": "Lamp",
              "onHand": 5,
              "prepaidEnabled": true,
              "price": 100,
              "returnAvailable": true,
              "sku": "",
              "slug": "lamp",
              "weightGrams": 100,
            },
          ],
          "rows:80000000-0000-4000-8000-000000000001": [
            {
              "codAdvancePercent": 0,
              "codEnabled": true,
              "compareAtPrice": null,
              "createdAt": "2026-01-01T00:00:00+00:00",
              "description": null,
              "discountPercent": null,
              "id": "70000000-0000-4000-8000-000000000001",
              "imageUrls": [],
              "inStock": true,
              "lowStockThreshold": 5,
              "name": "Lamp",
              "onHand": 5,
              "prepaidEnabled": true,
              "price": 100,
              "returnAvailable": true,
              "sku": "",
              "slug": "lamp",
              "weightGrams": 100,
            },
          ],
          "videos": [
            {
              "codAdvancePercent": 0,
              "codEnabled": true,
              "compareAtPrice": null,
              "createdAt": "2026-01-01T00:00:00+00:00",
              "description": null,
              "discountPercent": null,
              "id": "70000000-0000-4000-8000-000000000003",
              "imageUrls": [],
              "inStock": true,
              "lowStockThreshold": 5,
              "name": "Tray",
              "onHand": 5,
              "prepaidEnabled": true,
              "price": 100,
              "returnAvailable": true,
              "sku": "",
              "slug": "tray",
              "weightGrams": 100,
            },
          ],
        },
        "seoDescription": null,
        "seoTitle": null,
        "slides": [],
        "storeName": "Kala Ghar",
        "theme": {
          "font": "geist",
          "secondaryColor": "#0f766e",
          "version": 1,
        },
        "tracking": {
          "clarity": {
            "delivery": "direct",
            "enabled": false,
            "id": "",
          },
          "ga4": {
            "delivery": "direct",
            "enabled": false,
            "id": "",
          },
          "gtm": {
            "enabled": false,
            "id": "",
          },
          "meta": {
            "delivery": "direct",
            "enabled": false,
            "id": "",
          },
          "version": 1,
        },
        "whatsappPhone": null,
        "workspace": "kala",
      }
    `);
  });
});

describe("section products", () => {
  it("a failed read is logged and leaves the sections empty", async () => {
    await lampCategory();
    failing = "products";
    expect(await loadLayoutSectionProducts(client, ORG, { sections: [makeSection("collection", "lamps", { categoryId: CATEGORY })] })).toEqual({ lamps: [] });
    expect(logError).toHaveBeenCalledExactlyOnceWith("storefront.sections.read_failed", { organizationId: ORG, message: "boom" });
  });
});

describe("page links", () => {
  it("list published pages in About, Contact, FAQ, then title order", async () => {
    await page("winter", { published: content({ title: "winter sale" }) });
    await page("questions", { kind: "faq", published: content({ title: "A to Z of buying" }) });
    await page("contact", { kind: "contact", published: content({ title: "Contact us" }) });
    await page("autumn", { published: content({ title: "Autumn sale", showInFooter: false }) });
    await page("about", { kind: "about", published: content({ title: "Who we are" }) });
    await page("draft", { published: null, draft: content({ title: "Draft" }) });
    await page("theirs", { org: OTHER_ORG });
    expect(await loadPublishedPageLinks(client, ORG)).toEqual([
      { slug: "about", title: "Who we are", showInFooter: true },
      { slug: "contact", title: "Contact us", showInFooter: true },
      { slug: "questions", title: "A to Z of buying", showInFooter: true },
      { slug: "autumn", title: "Autumn sale", showInFooter: false },
      { slug: "winter", title: "winter sale", showInFooter: true },
    ]);
    const store = await home();
    expect(store.pageSlugs).toEqual(["about", "contact", "questions", "autumn", "winter"]);
    expect(store.footer?.pages).toEqual([
      { label: "Who we are", href: "/store/kala/pages/about" },
      { label: "Contact us", href: "/store/kala/pages/contact" },
      { label: "A to Z of buying", href: "/store/kala/pages/questions" },
      { label: "winter sale", href: "/store/kala/pages/winter" },
    ]);
  });

  it("follow the footer switch", async () => {
    await page("about");
    await query(`update public.storefront_settings set footer = '{"sections":{"pages":false}}'`);
    const store = await home();
    expect(store.footer?.pages).toEqual([]);
    expect(store.pageSlugs).toEqual(["about"]);
  });

  it("leave out a published copy that is not a page", async () => {
    await page("list", { published: [] });
    await page("null", { published: "null" });
    await query("update public.storefront_pages set published = 'null'::jsonb where slug = 'null'");
    expect(await loadPublishedPageLinks(client, ORG)).toEqual([]);
  });

  it("a failed read or a missing table is unknown, not empty, and the store still loads", async () => {
    await page("about");
    const plain = await home();
    failing = "storefront_pages";
    const store = await home();
    expect(store).toEqual({ ...plain, pageSlugs: [], footer: { ...plain.footer, pages: [] } });
    expect(names(store.products.items)).toEqual(["Lamp", "Bell", "Tray"]);
    expect(logError).toHaveBeenCalledWith("storefront.pages.links_failed", { organizationId: ORG, message: "boom" });

    failing = null;
    await db.exec("alter table public.storefront_pages rename to moved");
    try {
      expect((await home()).pageSlugs).toEqual([]);
    } finally {
      await db.exec("alter table public.moved rename to storefront_pages");
    }
    expect(await loadPublishedPageLinks({ from: () => { throw new Error("offline"); } } as never, ORG)).toBeUndefined();
  });
});

describe("a public page", () => {
  it("comes with the store around it", async () => {
    await page("diwali", { draft: content({ title: "Next draft" }) });
    const found = await open("diwali");
    expect(found).toMatchObject({ kind: "custom", content: content() });
    expect(found.store).toMatchObject({
      marketplace: true, published: true, layout: null, storeName: "Kala Ghar", pageSlugs: ["diwali"], facts: null,
      page: { kind: "custom", slug: "diwali", content: content() },
      footer: { pages: [{ label: "Diwali sale", href: "/store/kala/pages/diwali" }] },
    });
    expect(found.store.tracking).toBeDefined();
    expect((await home()).page).toBeNull();
  });

  it("draft text never appears in getPublicStorePage or loadPublicStorefront output", async () => {
    const draft = content({ title: DRAFT_ONLY, seoTitle: DRAFT_ONLY, sections: [makeSection("faq", "faq", { title: DRAFT_ONLY })] });
    await page("about", { kind: "about", draft });
    await page("contact", { kind: "contact", published: null, draft });
    expect(JSON.stringify(await open("about"))).not.toContain(DRAFT_ONLY);
    expect(JSON.stringify(await home())).not.toContain(DRAFT_ONLY);
    await storeSitemap("kala", ORG);
    const selected = reads.filter((read) => read.table === "storefront_pages").map((read) => read.columns);
    expect(selected.length).toBeGreaterThan(3);
    for (const columns of selected) expect(columns).not.toMatch(/draft|\*/);
  });

  it("hidden sections stay out, and search engines get the same text as with them", async () => {
    const hidden = (section: LayoutSection) => ({ ...section, visible: false });
    const saved = content({ sections: [
      hidden(makeSection("image_text", "secret", { title: "Secret launch", body: "Secret text", imageUrl: "https://img.example/secret.jpg" })),
      makeSection("faq", "faq", { items: [{ question: "Do you gift wrap?", answer: "Yes, for free." }] }),
      hidden(makeSection("faq", "more", { items: [{ question: "Secret question?", answer: "Secret answer" }] })),
      makeSection("rich_text", "text", { body: "Lamps and sweets" }),
    ] });
    await page("faq", { kind: "faq", published: saved });
    const result = await open("faq");
    expect(result.content.sections.map((section) => section.id)).toEqual(["faq", "text"]);
    expect(result.store.page!.content).toEqual(result.content);
    expect(JSON.stringify(result)).not.toMatch(/secret/i);
    expect(pageSeo(result.content, result.store)).toEqual(pageSeo(saved, result.store));
    const structured = (shown: PageContent) => pageStructuredData({ kind: "faq", content: shown, facts: result.store.facts ?? null, storeName: "Kala Ghar", url: "https://a.example/pages/faq", storeUrl: "https://a.example" });
    expect(structured(result.content)).toEqual(structured(saved));
  });

  it("hidden, unpublished and unknown pages are not found", async () => {
    await page("hidden", { published: null, draft: content() });
    await page("theirs", { org: OTHER_ORG });
    for (const slug of ["hidden", "theirs", "unknown", "Hidden", "../about", ""]) await expect(open(slug)).rejects.toMatchObject(missing);
    await expect(getPublicStorePage(client, "nobody", "hidden")).rejects.toMatchObject(missing);
    expect(logError).not.toHaveBeenCalled();
  });

  it("pages of a store that is not public are not found", async () => {
    await page("about");
    await query("update public.storefront_settings set published = false");
    await expect(open("about")).rejects.toMatchObject(missing);
    expect(await home()).toMatchObject({ published: false, pageSlugs: [], footer: null, facts: null });
    await query("update public.storefront_settings set published = true");
    await query("update public.customer_order_links set status = 'DISABLED'");
    await expect(open("about")).rejects.toMatchObject(missing);
  });

  it("a published copy that is not a page is not found, and logged", async () => {
    await page("broken", { published: [] });
    await expect(open("broken")).rejects.toMatchObject(missing);
    expect(logError).toHaveBeenCalledExactlyOnceWith("storefront.pages.invalid_content", { organizationId: ORG, slug: "broken" });
  });

  it.each(["storefront_pages", "storefront_settings", "customer_order_links"])("a failed read of %s is an error, never not found", async (table) => {
    await page("about");
    failing = table;
    const error = await open("about").catch((reason) => reason);
    expect(error).toBeInstanceOf(Error);
    expect(error.code).not.toBe("RESOURCE_NOT_FOUND");
  });
});

describe("store facts", () => {
  const contact = (over = {}) => makeSection("contact_details", "contact", over);

  it("are absent from a store with no contact or FAQ section, and nothing is read for them", async () => {
    await design([makeSection("hero", "hero"), { ...contact(), visible: false }]);
    await page("sale");
    expect((await home()).facts).toBeNull();
    expect((await open("sale")).store.facts).toBeNull();
    expect(reads.some((read) => read.table === "storefront_settings" && read.columns === "delivery")).toBe(false);
  });

  it("follow the sections of what is being served", async () => {
    await page("contact", { kind: "contact", published: content({ sections: [contact({ showPhone: false })] }) });
    const { facts } = (await open("contact")).store;
    expect(facts?.contact).toEqual({ whatsapp: "9876543210", phone: null, email: "hello@kala.example", addressLines: ["Kochi, Kerala", "India"] });
    expect((await home()).facts).toBeNull();

    await design([makeSection("faq", "faq")]);
    expect((await home()).facts).toMatchObject({ cod: "all", contact: { whatsapp: null, email: null } });
    await page("sale");
    expect((await open("sale")).store.facts).toBeNull();
  });

  it("are left out when they can't be read, and the store still loads", async () => {
    await design([makeSection("faq", "faq")]);
    await page("contact", { kind: "contact", published: content({ sections: [contact()] }) });
    failing = "invoice_settings";
    expect(await home()).toMatchObject({ published: true, facts: null });
    expect((await open("contact")).store).toMatchObject({ published: true, facts: null });
    expect(logError).toHaveBeenCalledWith("storefront.facts.read_failed", expect.anything());
  });
});

describe("featured products", () => {
  const featured = (productIds: string[]) => makeSection("featured_products", "picks", { productIds });

  it("a page's come from its own list and leave store.products.featured unchanged", async () => {
    await page("sale", { published: content({ sections: [featured([TRAY, HIDDEN, LAMP, OLD, GONE, TRAY])] }) });
    const { store } = await open("sale");
    expect(names(store.sectionProducts?.picks)).toEqual(["Tray", "Lamp"]);
    expect(store.products.featured).toEqual((await home()).products.featured);
    expect(names(store.products.featured)).toEqual(["Bell"]);
  });

  it("an empty list gives an empty entry, never the store-wide list", async () => {
    await page("empty", { published: content({ sections: [featured([])] }) });
    await page("gone", { published: content({ sections: [featured([GONE])] }) });
    expect((await open("empty")).store.sectionProducts).toEqual({ picks: [] });
    expect((await open("gone")).store.sectionProducts).toEqual({ picks: [] });
  });

  it("the home page ignores a section's own list", async () => {
    await design([featured([TRAY])]);
    const store = await home();
    expect(store.sectionProducts).toEqual({});
    expect(names(store.products.featured)).toEqual(["Bell"]);
    expect(await loadLayoutSectionProducts(client, ORG, { sections: [{ ...featured([TRAY]), visible: false }] }, [], { pageFeatured: true })).toEqual({});
  });

  it("a page gets products for its own sections, not the home page's", async () => {
    await lampCategory();
    await design([makeSection("collection", "home", { categoryId: CATEGORY })]);
    await page("sale", { published: content({ sections: [makeSection("collection", "lamps", { categoryId: CATEGORY })] }) });
    expect(Object.keys((await home()).sectionProducts)).toEqual(["home"]);
    const { store } = await open("sale");
    expect(Object.keys(store.sectionProducts!)).toEqual(["lamps"]);
    expect(names(store.sectionProducts!.lamps)).toEqual(["Lamp"]);
    expect(store.layout?.sections[0].id).toBe("home");
  });
});

describe("the sitemap", () => {
  const urls = async () => (await storeSitemap("kala", ORG)).map((entry) => entry.url);

  it("lists published pages and skips noindex ones", async () => {
    await page("about", { kind: "about", draft: content({ noindex: true }) });
    await page("ads", { published: content({ noindex: true, showInFooter: false }) });
    await page("sale", { published: content({ showInFooter: false }) });
    await page("draft", { published: null, draft: content() });
    await page("theirs", { org: OTHER_ORG });
    const origin = (await urls())[0];
    expect((await urls()).filter((url) => url.includes("/pages/"))).toEqual([`${origin}/pages/about`, `${origin}/pages/sale`]);
    expect((await storeSitemap("kala", ORG)).find((entry) => entry.url.endsWith("/about"))?.lastModified).toEqual(new Date("2026-12-20T10:00:00Z"));
    await query("update public.storefront_settings set published = false");
    expect(await urls()).toEqual([]);
  });

  it("is otherwise the same when pages can't be read", async () => {
    const plain = await storeSitemap("kala", ORG);
    expect(plain).toHaveLength(4);
    await page("about");
    failing = "storefront_pages";
    expect(await storeSitemap("kala", ORG)).toEqual(plain);
    expect(logError).toHaveBeenCalledWith("storefront.pages.sitemap_failed", { organizationId: ORG, message: "boom" });
  });
});
