/** What the public store shows, read through the real SQL on in-process PGlite. Never connects to a hosted project. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { orIlike } from "@/lib/api/filters";
import { makeSection, normalizeStoreLayout, type StoreLayout } from "@/modules/storefront/layout/schema";
import {
  getPublicProduct,
  getPublicProductBySlug,
  listPublicProducts,
  loadLayoutSectionProducts,
  loadPublicProductCards,
  loadPublicProductsByIds,
  loadPublicStorefront,
} from "@/modules/storefront/public";
import { catalogClient, createCatalogDb, type CatalogProbe } from "@/modules/storefront/public-catalog.testkit";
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
let client: SupabaseClient;
const probe: CatalogProbe = { reads: [], failing: null };
const query = async <T = Row>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;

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
const groupReads = () => probe.reads.filter((name) => name === "product_groups").length;

beforeAll(async () => {
  db = await createCatalogDb();
  client = await catalogClient(db, probe);
  state.client = client;
}, 60000);

afterAll(async () => { await db?.close(); });

beforeEach(async () => {
  await db.exec(`truncate public.organizations, public.orders, public.order_line_items cascade; insert into public.organizations values ('${ORG}'), ('${OTHER_ORG}');`);
  probe.reads = [];
  probe.failing = null;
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
    probe.reads = [];
    await list({ q: "none" });
    expect(probe.reads.filter((name) => name === "public_store_catalog_page")).toHaveLength(1);
  });

  it("reports a failed read instead of showing an empty store", async () => {
    await product({ name: "Mug" });
    for (const name of ["public_store_catalog_page", "products"]) {
      probe.failing = name;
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
    probe.reads = [];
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
    probe.reads = [];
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
    probe.reads = [];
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
    probe.reads = [];
    const sections = await loadLayoutSectionProducts(client, ORG, layout, [big, mugs]);
    expect(sections.rings.map((item) => item.group?.name ?? item.name).sort()).toEqual(["Mug", "Ring 1", "Ring 2", "Ring 3", "Ring 4", "Ring 5", "Ring 6", "Ring 7"]);
    expect(ids(sections.mugs)).toEqual([mug]);
    expect(sections[`rows:${big}`]).toHaveLength(8);
    expect(ids(sections[`rows:${mugs}`])).toEqual([mug]);
    expect(probe.reads.filter((name) => name === "public_store_catalog_page")).toHaveLength(2);

    // The same number of products without groups: one read, as before.
    await query("update public.products set group_id = null");
    probe.reads = [];
    await loadLayoutSectionProducts(client, ORG, layout, [big, mugs]);
    expect(probe.reads).toEqual(["product_category_members", "products"]);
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
    probe.failing = "product_groups";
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
