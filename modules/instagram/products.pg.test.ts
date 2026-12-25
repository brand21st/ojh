import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";
import { loadPublicProductDetails } from "@/modules/storefront/public";
import { catalogClient, createCatalogDb, type CatalogProbe } from "@/modules/storefront/public-catalog.testkit";

/** Real product, store and click tables, read through the store's own code. */
vi.mock("@/lib/auth/urls", async (original) => ({ ...(await original<object>()), publicAppOrigin: () => "https://www.postbus.in" }));

import { buildCards, createClick, searchProducts } from "@/modules/instagram/products";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "40000000-0000-4000-8000-00000000000b";
const MISSING = "40000000-0000-4000-8000-0000000000ff";
const STORE = "https://www.postbus.in/store/demo";
const CLICK = /^https:\/\/www\.postbus\.in\/ig\/([A-Za-z0-9_-]{16})$/;

let pg: PGlite;
let admin: SupabaseClient;
let chatId: string;
let clock = 0;
let inserts: number;
let logs: string[];
const probe: CatalogProbe = { reads: [], failing: null };
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const clicks = () => rows<{ code: string; organization_id: string; chat_id: string | null; product_id: string }>("select code, organization_id, chat_id, product_id from instagram_clicks");

type NewProduct = { org?: string; price?: number; was?: number; stock?: number; photos?: string[] };
async function product(name: string, { org = ORG, price = 499, was, stock = 5, photos = [] }: NewProduct = {}) {
  clock += 1;
  const [{ id }] = await rows<{ id: string }>("select public.create_inventory_product($1, $2, $3, $4, 200, true, true, 0, $5) as id", [org, name, `SKU-${clock}`, price, stock]);
  await rows("update products set public_slug = $2, image_urls = $3, compare_at_price = $4, created_at = $5 where id = $1", [
    id, `item-${clock}`, photos, was ?? null, new Date(Date.UTC(2026, 0, 1, 0, clock)).toISOString(),
  ]);
  return id;
}
async function group(name: string, option: string, members: Array<[string, string]>) {
  const [{ id }] = await rows<{ id: string }>("insert into product_groups (organization_id, name, options) values ($1, $2, $3::jsonb) returning id", [
    ORG, name, JSON.stringify([{ name: option, values: members.map(([value]) => value) }]),
  ]);
  for (const [position, [value, productId]] of members.entries()) {
    await rows("update products set group_id = $1, option_values = $2::jsonb, variant_position = $3 where id = $4", [id, JSON.stringify({ [option]: value }), position, productId]);
  }
}
async function category(name: string, productIds: string[], active = true) {
  const [{ id }] = await rows<{ id: string }>("insert into product_categories (organization_id, name, slug, active) values ($1, $2::text, md5($2::text), $3) returning id", [ORG, name, active]);
  for (const productId of productIds) await rows("insert into product_category_members (product_id, category_id, organization_id) values ($1, $2, $3)", [productId, id, ORG]);
}
async function tee() {
  const S = await product("Tee S", { price: 499, stock: 0 });
  const M = await product("Tee M", { price: 599, was: 799 });
  const L = await product("Tee L", { price: 599 });
  await group("Cotton Tee", "Size", [["S", S], ["M", M], ["L", L]]);
  return { S, M, L };
}
const hide = (id: string) => rows("update products set store_visible = false where id = $1", [id]);
const slug = async (id: string) => (await rows<{ public_slug: string }>("select public_slug from products where id = $1", [id]))[0].public_slug;
const search = (q: Parameters<typeof searchProducts>[2] = {}) => searchProducts(admin, ORG, q);
const names = async (q: Parameters<typeof searchProducts>[2] = {}) => (await search(q)).map((fact) => fact.name);
const cards = (productIds: string[], over: { chatId?: string | null; max?: number } = {}) => buildCards(admin, { organizationId: ORG, chatId, productIds, ...over });
const titles = async (productIds: string[], over: { max?: number } = {}) => (await cards(productIds, over)).map((card) => card.title);

beforeAll(async () => {
  pg = await createCatalogDb();
  await pg.exec(`
    alter table organizations add column name text, add column slug text;
    create table profiles(id uuid primary key);
    create table customer_order_links(id uuid primary key default gen_random_uuid(), organization_id uuid, status text,
      public_workspace text, public_code text, expires_at timestamptz, created_at timestamptz default now());
  `);
  await pg.exec(readFileSync("supabase/migrations/20261227090000_instagram_automation.sql", "utf8"));
  const catalog = await catalogClient(pg, probe);
  const other = createPgSupabase(pg, []);
  const fromCatalog = new Set(["products", "product_groups", "product_categories", "product_category_members"]);
  admin = {
    from(table: string) {
      if (fromCatalog.has(table)) return catalog.from(table);
      if (table === "instagram_clicks") inserts += 1;
      return other.from(table);
    },
    rpc: catalog.rpc,
  } as unknown as SupabaseClient;
}, 60_000);
afterAll(() => pg.close());
beforeEach(async () => {
  await pg.exec(`
    truncate organizations, customer_order_links cascade;
    insert into organizations (id, name, slug) values ('${ORG}', 'Demo Shop', 'demo'), ('${OTHER_ORG}', 'Rival', 'rival');
    insert into customer_order_links (organization_id, status, public_workspace) values ('${ORG}', 'ACTIVE', 'demo'), ('${OTHER_ORG}', 'ACTIVE', 'rival');
    insert into storefront_settings (organization_id, store_name, published) values ('${ORG}', 'Demo', true);
  `);
  chatId = (await rows<{ id: string }>(`
    with c as (insert into instagram_connections (organization_id, ig_user_id) values ('${ORG}', '1784') returning id)
    insert into instagram_chats (organization_id, connection_id, customer_igsid) select '${ORG}', id, '125' from c returning id`))[0].id;
  probe.reads = [];
  probe.failing = null;
  inserts = 0;
  logs = [];
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((line) => void logs.push(String(line)));
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://files.example.com");
  vi.stubEnv("STOREFRONT_SUBDOMAINS_ENABLED", "false");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("cards", () => {
  it("skips hidden, inactive, out-of-stock and other workspaces' products", async () => {
    const hidden = await product("Hidden");
    await hide(hidden);
    const inactive = await product("Inactive");
    await rows("update products set active = false where id = $1", [inactive]);
    const soldOut = await product("Sold out", { stock: 0 });
    const theirs = await product("Theirs", { org: OTHER_ORG });
    const mug = await product("Mug");
    const bell = await product("Bell");
    // The AI chooses the ids, so some may not be ids at all.
    expect(await titles([hidden, bell, inactive, soldOut, theirs, MISSING, "not-an-id", mug.toUpperCase(), mug])).toEqual(["Bell", "Mug"]);
    expect((await clicks()).map((click) => click.product_id).sort()).toEqual([mug, bell].sort());
    expect(await cards([theirs, "x'),id.neq.("])).toEqual([]);
    expect(await cards([])).toEqual([]);
  });

  it("shows a size group once with its price range", async () => {
    const { S, M, L } = await tee();
    const result = await cards([L, S, M]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ title: "Cotton Tee", subtitle: "From ₹499 · In stock" });
    expect((await clicks()).map((click) => click.product_id)).toEqual([L]);
  });

  it("opens a size that can be bought when the chosen one is sold out", async () => {
    const { S, M } = await tee();
    expect((await cards([S], { chatId: null }))[0].url).toBe(`${STORE}/products/${await slug(M)}`);
  });

  it("cuts long names to 80 characters", async () => {
    const [card] = await cards([await product(`Kasavu ${"saree ".repeat(30)}`)]);
    expect(card.title.length).toBeLessThanOrEqual(80);
    expect(card.title).toMatch(/^Kasavu saree .*…$/);
  });

  it("never leaves the title empty", async () => {
    expect(await titles([await product("\u200b\u2060")])).toEqual(["View product"]);
  });

  it("leaves the image out when the product has none", async () => {
    const none = await product("None");
    const own = await product("Own", { photos: ["org/a b.jpg"] });
    expect((await cards([none, own])).map((card) => card.imageUrl)).toEqual([
      null, "https://files.example.com/storage/v1/object/public/product-images/org/a%20b.jpg",
    ]);
    for (const base of ["", "http://localhost:54321"]) {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", base);
      expect((await cards([own]))[0].imageUrl).toBeNull();
    }
  });

  it("shows the old price only where the store does", async () => {
    const sale = await product("Sale", { price: 499, was: 999 });
    const wrong = await product("Wrong", { price: 499, was: 450 });
    expect((await cards([sale, wrong])).map((card) => card.subtitle)).toEqual(["₹499 (was ₹999) · In stock", "₹499 · In stock"]);
  });

  it("creates a different code for each card", async () => {
    const ids = [await product("A one"), await product("B two"), await product("C three")];
    const codes = (await cards(ids)).map((card) => CLICK.exec(card.url)![1]);
    expect(new Set(codes).size).toBe(3);
    const saved = await clicks();
    expect(codes.map((code) => saved.find((click) => click.code === code))).toEqual(
      ids.map((id, i) => ({ code: codes[i], organization_id: ORG, chat_id: chatId, product_id: id }))
    );
    expect(inserts).toBe(1);
  });

  it("links straight to the store when the clicks cannot be saved", async () => {
    const mug = await product("Mug");
    const [card] = await cards([mug], { chatId: MISSING });
    expect(card).toMatchObject({ title: "Mug", url: `${STORE}/products/${await slug(mug)}` });
    expect(await clicks()).toEqual([]);
    expect(logs.join()).toContain("instagram.clicks_not_saved");
  });

  it("creates no click for Try it", async () => {
    const mug = await product("Mug");
    expect((await cards([mug], { chatId: null }))[0].url).toBe(`${STORE}/products/${await slug(mug)}`);
    expect(inserts).toBe(0);
  });

  it("uses the store's own address once stores have one", async () => {
    vi.stubEnv("STOREFRONT_SUBDOMAINS_ENABLED", "true");
    const mug = await product("Mug");
    expect(new URL((await cards([mug], { chatId: null }))[0].url)).toMatchObject({ pathname: `/products/${await slug(mug)}`, host: expect.stringMatching(/^demo\./) });
  });

  it("sends 5 cards at most, and fewer when asked", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i += 1) ids.push(await product(`Item ${i}`, { stock: i ? 5 : 0 }));
    expect(await titles(ids)).toEqual(["Item 1", "Item 2", "Item 3", "Item 4", "Item 5"]);
    expect(await titles(ids, { max: 9 })).toHaveLength(5);
    expect(await titles(ids, { max: 2 })).toEqual(["Item 1", "Item 2"]);
    expect(await titles(ids, { max: 0 })).toEqual([]);
  });

  it("shows nothing from a store that is closed", async () => {
    const mug = await product("Mug");
    await rows("update storefront_settings set published = false");
    expect(await cards([mug])).toEqual([]);
    expect(await search()).toEqual([]);
  });

  it("reports a failed read instead of having no products", async () => {
    const mug = await product("Mug");
    probe.failing = "public_store_catalog_page";
    await expect(search({ query: "mug" })).rejects.toThrow();
    probe.failing = "products";
    await expect(cards([mug])).rejects.toThrow();
    await expect(loadPublicProductDetails(admin, ORG, [mug])).rejects.toThrow("boom");
  });
});

describe("createClick", () => {
  it("saves one click with a 16-character code", async () => {
    const mug = await product("Mug");
    const code = await createClick(admin, { organizationId: ORG, chatId, productId: mug });
    expect(code).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(await clicks()).toEqual([{ code, organization_id: ORG, chat_id: chatId, product_id: mug }]);
  });

  it("gives no code when it was not saved", async () => {
    await expect(createClick(admin, { organizationId: ORG, chatId, productId: MISSING })).rejects.toThrow("23503");
  });
});

describe("search", () => {
  it("gives the facts a visitor sees", async () => {
    const { M } = await tee();
    const mug = await product("Mug", { price: 120.5, was: 200, stock: 0 });
    expect(await search()).toEqual([
      {
        id: M, name: "Cotton Tee", price: "From ₹499", amounts: [499, 599, 799], inStock: true,
        options: ["S: ₹499, out of stock", "M: ₹599 (was ₹799), in stock", "L: ₹599, in stock"],
      },
      { id: mug, name: "Mug", price: "₹120.50 (was ₹200)", amounts: [120.5, 200], inStock: false, options: [] },
    ]);
  });

  it("leaves hidden sizes out of the options and prices", async () => {
    const { S, L } = await tee();
    await hide(S);
    expect((await search({ query: "tee" }))[0]).toMatchObject({ price: "₹599 (was ₹799)", amounts: [599, 799], options: ["M: ₹599 (was ₹799), in stock", "L: ₹599, in stock"] });
    await hide(L);
    expect(await search({ query: "tee" })).toEqual([expect.objectContaining({ name: "Cotton Tee - M", price: "₹599 (was ₹799)", options: [] })]);
  });

  it("never lists hidden products or another workspace's", async () => {
    await hide(await product("Hidden mug"));
    await product("Their mug", { org: OTHER_ORG });
    await product("Our mug");
    expect(await names({ query: "mug" })).toEqual(["Our mug"]);
    expect(await names()).toEqual(["Our mug"]);
  });

  it("matches words in any order and case, best match first", async () => {
    await product("Red Cotton Kurti");
    await product("Silk Kurti");
    await product("Brass Bell");
    expect(await names({ query: "KURTI, cotton" })).toEqual(["Red Cotton Kurti", "Silk Kurti"]);
    expect(await names({ query: "kurti hai kya?" })).toEqual(["Silk Kurti", "Red Cotton Kurti"]);
    expect(await names({ query: "bell" })).toEqual(["Brass Bell"]);
    expect(await names({ query: "laptop" })).toEqual([]);
  });

  it("finds misspelt words and other forms of a word", async () => {
    await product("Cotton Kurti");
    await product("Jhumka Earrings");
    await product("Blue T-Shirt");
    await product("കസവ് സാരി");
    for (const [query, name] of [["kurthis", "Cotton Kurti"], ["earings", "Jhumka Earrings"], ["tshirt", "Blue T-Shirt"], ["സാരികൾ", "കസവ് സാരി"], ["സാരി ഉണ്ടോ", "കസവ് സാരി"]]) {
      expect(await names({ query })).toEqual([name]);
    }
  });

  it("lists products in stock first, but keeps the best match", async () => {
    await product("Red Kurti", { stock: 0 });
    for (let i = 0; i < 9; i += 1) await product(`Kurti ${i}`);
    const found = await search({ query: "red kurti" });
    expect(found).toHaveLength(8);
    expect(found.map((fact) => fact.inStock)).toEqual([...Array(7).fill(true), false]);
    expect(found[7].name).toBe("Red Kurti");
  });

  it("finds the right product in a large store", async () => {
    await product("Cotton Kurti");
    await product("Kurti in stock");
    for (let i = 0; i < 60; i += 1) await product(`Kurti ${i}`, { stock: 0 });
    for (let i = 0; i < 60; i += 1) await product(`Cotton ${i}`, { stock: 0 });
    expect((await names({ query: "kurti cotton" }))[0]).toBe("Cotton Kurti");
    expect((await names({ query: "kurti" })).slice(0, 2).sort()).toEqual(["Cotton Kurti", "Kurti in stock"]);
  }, 30_000);

  it("filters by category and price", async () => {
    const red = await product("Red Kasavu", { price: 1500 });
    const blue = await product("Blue Kasavu", { price: 900 });
    const mug = await product("Red Mug", { price: 200 });
    await category("Sarees", [red, blue]);
    await category("Women", [red]);
    await category("Men", [mug]);
    await category("Old season", [blue], false);
    expect(await names({ category: "saree" })).toEqual(["Blue Kasavu", "Red Kasavu"]);
    expect(await names({ category: "Sarees", query: "red" })).toEqual(["Red Kasavu"]);
    expect(await names({ category: "men" })).toEqual(["Red Mug"]);
    expect(await names({ category: "season" })).toEqual(["Blue Kasavu"]); // The store's search reads closed categories too.
    expect(await names({ query: "sarees", priceMax: 1000 })).toEqual(["Blue Kasavu"]);
    expect(await names({ priceMin: 1000 })).toEqual(["Red Kasavu"]);
    // Not a category here, so it is searched as a word.
    expect(await names({ category: "Mugs" })).toEqual(["Red Mug"]);
    expect(await names({ category: "Shoes" })).toEqual([]);
  });

  it("treats the words as plain text and cuts a long query", async () => {
    await product("Mug");
    await product("100% cotton_bag");
    for (const query of ["%", "_", "*", "?!", "\\", "👗", "zz%", "x'),id.neq.(", "zz,active.eq.false"]) expect(await names({ query })).toEqual([]);
    for (const query of ["", "   "]) expect(await names({ query })).toHaveLength(2);
    expect(await names({ query: "100% cotton" })).toEqual(["100% cotton_bag"]);
    probe.reads = [];
    expect(await names({ query: `mug ${Array.from({ length: 5000 }, (_, i) => `w${i}`).join(" ")}` })).toEqual(["Mug"]);
    expect(probe.reads.filter((name) => name === "public_store_catalog_page").length).toBeLessThan(20);
  });
});
