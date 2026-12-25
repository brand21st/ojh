/** Store pages through the real table and its access rules on in-process PGlite. Never connects to a hosted project. */
import { readFileSync } from "node:fs";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { handleInventoryRoutes } from "@/lib/api/v1/inventory";
import { logError } from "@/lib/logger";
import { makeSection, type LayoutSection } from "../layout/schema";
import type { PageContent } from "./content";
import {
  createStorePage,
  deleteStorePage,
  discardStorePageDraft,
  duplicateStorePage,
  getStorePage,
  hideStorePage,
  listStorePages,
  publishStorePage,
  saveStorePageDraft,
  uploadStorePageImage,
  type StorePageState,
} from "./service";

vi.mock("@/lib/logger", async (original) => ({ ...(await original<typeof import("@/lib/logger")>()), logError: vi.fn(), logInfo: vi.fn(), logWarn: vi.fn() }));
vi.mock("./load-facts", () => ({ loadStoreFacts: async (_client: unknown, org: string) => ({ factsFor: org }) }));

const ORG = "50000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "50000000-0000-4000-8000-00000000000b";
const MANAGER = "60000000-0000-4000-8000-000000000001";
const VIEWER = "60000000-0000-4000-8000-000000000002";
const OTHER_OWNER = "60000000-0000-4000-8000-000000000003";
const MINE = "70000000-0000-4000-8000-00000000000a";
const THEIRS = "70000000-0000-4000-8000-000000000002";
const MY_CATEGORY = "80000000-0000-4000-8000-00000000000a";
const THEIR_CATEGORY = "80000000-0000-4000-8000-000000000002";

const STALE = "Someone else changed this page. Reload to see the latest version.";

const context = (userId: string, organizationId = ORG): TenantContext => ({
  userId, email: null, fullName: null, organizationId, organizationName: "Org", role: "MANAGER", permissions: [],
});
const ctx = context(MANAGER);

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null; count: number | null };
let db: PGlite;
/** Runs once, just before the next write of that kind reaches the table. */
let before: { op: string; run: () => Promise<unknown> } | null;
let failing: string | null;
const query = async <T = Row>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;

const sqlValue = (value: unknown) => (value && typeof value === "object" ? JSON.stringify(value) : value);

/** The PostgREST calls the service makes, run as the signed-in member so the table's own rules apply. */
class Query implements PromiseLike<Result> {
  private op = "select";
  private values: Row = {};
  private where: string[] = [];
  private params: unknown[] = [];
  private sort: string[] = [];
  private columns: string | null = null;
  private max = 1000;
  private single = false;
  private head = false;
  constructor(private table: string, private uid: string) {}
  select(columns = "*", options: { head?: boolean } = {}) { this.columns = columns; this.head = Boolean(options.head); return this; }
  insert(values: Row) { this.op = "insert"; this.values = values; return this; }
  update(values: Row) { this.op = "update"; this.values = values; return this; }
  delete() { this.op = "delete"; return this; }
  private filter(column: string, sql: (name: string, at: string) => string, value: unknown) {
    this.where.push(sql(column.startsWith("products.") ? `p.${column.slice(9)}` : `t.${column}`, `$${this.params.push(value)}`));
    return this;
  }
  eq(column: string, value: unknown) {
    // PostgREST compares with the text "null", which no timestamp or uuid accepts.
    if (value === null) throw new Error(`eq(${column}, null)`);
    return this.filter(column, (name, at) => `${name} = ${at}`, value);
  }
  in(column: string, values: unknown[]) { return this.filter(column, (name, at) => `${name} = any (${at})`, values); }
  is(column: string, value: null) { if (value !== null) throw new Error("is"); this.where.push(`t.${column} is null`); return this; }
  order(column: string, options: { ascending?: boolean } = {}) { this.sort.push(`t.${column} ${options.ascending === false ? "desc" : "asc"}`); return this; }
  limit(count: number) { this.max = count; return this; }
  maybeSingle() { this.single = true; return this; }
  private statement() {
    const where = this.where.length ? `where ${this.where.join(" and ")}` : "";
    const names = Object.keys(this.values);
    const at = () => names.map((name) => `$${this.params.push(sqlValue(this.values[name]))}`);
    const returning = this.columns ? `returning ${this.columns}` : "";
    if (this.op === "insert") return `insert into public.${this.table} (${names.join(", ")}) values (${at().join(", ")}) ${returning}`;
    if (this.op === "update") {
      const places = at();
      return `update public.${this.table} t set ${names.map((name, i) => `${name} = ${places[i]}`).join(", ")} ${where} ${returning}`;
    }
    if (this.op === "delete") return `delete from public.${this.table} t ${where} ${returning}`;
    const joined = this.columns?.includes("products!inner(id)");
    const columns = joined ? this.columns!.replace(/,\s*products!inner\(id\)/, "") : this.columns;
    return `select ${columns} from public.${this.table} t ${joined ? "join public.products p on p.id = t.product_id" : ""} ${where}
      ${this.sort.length ? `order by ${this.sort.join(", ")}` : ""} limit ${this.max}`;
  }
  private async run(): Promise<Result> {
    if (failing === this.table) return { data: null, error: { message: "boom" }, count: null };
    if (before?.op === this.op) {
      const { run } = before;
      before = null;
      await run();
    }
    try {
      const rows = await db.transaction(async (tx: Transaction) => {
        await tx.exec(`set local role authenticated; select set_config('test.uid', '${this.uid}', true);`);
        // As PostgREST returns them: plain JSON, so timestamps are text.
        return (await tx.query<Row>(this.statement(), this.params)).rows.map((row) =>
          Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Date ? value.toISOString().replace("Z", "+00:00") : value])));
      });
      return { data: this.head ? null : this.single ? rows[0] ?? null : this.columns ? rows : null, error: null, count: this.head ? rows.length : null };
    } catch (error) {
      return { data: null, error: { code: (error as { code?: string }).code, message: (error as Error).message }, count: null };
    }
  }
  then<A, B>(ok?: ((value: Result) => A | PromiseLike<A>) | null, bad?: ((reason: unknown) => B | PromiseLike<B>) | null) {
    return this.run().then(ok, bad);
  }
}

const uploads: Array<{ bucket: string; path: string }> = [];
const clientFor = (uid: string) =>
  ({
    from: (table: string) => new Query(table, uid),
    storage: { from: (bucket: string) => ({ upload: async (path: string) => { uploads.push({ bucket, path }); return { error: null }; } }) },
  }) as unknown as SupabaseClient;
const client = clientFor(MANAGER);

const content = (over: Partial<PageContent> = {}): PageContent => ({
  title: "Diwali sale",
  sections: [makeSection("rich_text", "text", { body: "Lamps and sweets" })],
  seoTitle: "",
  seoDescription: "",
  showInFooter: false,
  noindex: false,
  ...over,
});
const custom = (title = "Diwali sale", template: "blank" | "landing" = "blank") => createStorePage(client, ctx, { kind: "custom", title, template });
const save = (page: StorePageState, over: Partial<PageContent> = {}, slug = page.slug) =>
  saveStorePageDraft(client, ctx, page.id, { content: content(over), slug, expectedDraftUpdatedAt: page.draftUpdatedAt });
const publish = (page: StorePageState) => publishStorePage(client, ctx, page.id, { expectedDraftUpdatedAt: page.draftUpdatedAt });
const discard = (page: StorePageState) => discardStorePageDraft(client, ctx, page.id, { expectedDraftUpdatedAt: page.draftUpdatedAt });
const livePage = async (title?: string) => publish(await save(await custom(title)));
const row = async (id: string) => (await query("select * from public.storefront_pages where id = $1", [id]))[0];
const seedPages = (count: number) =>
  query(`insert into public.storefront_pages (organization_id, slug, kind, draft) select $1, 'p-' || n, 'custom', '{"title":"P"}' from generate_series(1, ${count}) n`, [ORG]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create type public.member_role as enum ('OWNER','ADMIN','MANAGER','OPERATOR','VIEWER');
    create table public.organizations(id uuid primary key, name text, city text, state text);
    create table public.organization_members(organization_id uuid, user_id uuid, role public.member_role);
    insert into public.organization_members values ('${ORG}', '${MANAGER}', 'MANAGER'), ('${ORG}', '${VIEWER}', 'VIEWER'), ('${OTHER_ORG}', '${OTHER_OWNER}', 'OWNER');
    create function public.is_org_member(org_id uuid) returns boolean language sql stable security definer set search_path = public as $$
      select exists (select 1 from public.organization_members where organization_id = org_id and user_id = auth.uid()) $$;
    create function public.inventory_writer(org_id uuid) returns boolean language sql stable security definer set search_path = public as $$
      select exists (select 1 from public.organization_members where organization_id = org_id and user_id = auth.uid() and role in ('OWNER','ADMIN','MANAGER')) $$;
    create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
    create table public.storefront_settings(organization_id uuid primary key references public.organizations(id) on delete cascade,
      store_name text, seo_description text, published_layout jsonb, footer jsonb, featured_product_ids uuid[] default '{}', updated_at timestamptz default now());
    create table public.products(id uuid primary key, organization_id uuid references public.organizations(id) on delete cascade, active boolean default true, store_visible boolean default true);
    create table public.product_categories(id uuid primary key, organization_id uuid references public.organizations(id) on delete cascade, name text, active boolean default true, sort_order integer default 0);
    create table public.product_category_members(organization_id uuid, product_id uuid references public.products(id) on delete cascade, category_id uuid references public.product_categories(id) on delete cascade);
    create table public.audit_logs(organization_id uuid references public.organizations(id) on delete cascade, actor_id uuid, action text, entity_type text, entity_id uuid, before jsonb, after jsonb);
    grant usage on schema public, auth to authenticated;
    grant all on all tables in schema public to authenticated;
  `);
  await db.exec(readFileSync("supabase/migrations/20261224130000_storefront_pages.sql", "utf8"));
}, 60000);

afterAll(async () => { vi.unstubAllEnvs(); await db?.close(); });

beforeEach(async () => {
  before = null;
  failing = null;
  uploads.length = 0;
  vi.mocked(logError).mockClear();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  await db.exec(`
    delete from public.organizations;
    insert into public.organizations values ('${ORG}', 'Kala Traders', 'Kochi', 'Kerala'), ('${OTHER_ORG}', 'Theirs', null, null);
    insert into public.storefront_settings (organization_id, store_name, seo_description, published_layout, footer, featured_product_ids)
      values ('${ORG}', 'Kala Ghar', 'Handmade lamps', '{"themeId":"classic"}', '{"enabled":true}', '{${MINE}}');
    insert into public.products (id, organization_id) values ('${MINE}', '${ORG}'), ('${THEIRS}', '${OTHER_ORG}');
    insert into public.product_categories (id, organization_id, name) values ('${MY_CATEGORY}', '${ORG}', 'Lamps'), ('${THEIR_CATEGORY}', '${OTHER_ORG}', 'Theirs');
  `);
});

describe("opening pages", () => {
  it("suggests About, Contact and FAQ until they are opened", async () => {
    expect(await listStorePages(client, ctx)).toEqual({
      pages: [],
      readyMade: [
        { kind: "about", title: "About us" },
        { kind: "contact", title: "Contact us" },
        { kind: "faq", title: "Questions and answers" },
      ],
    });
    const about = await createStorePage(client, ctx, { kind: "about" });
    expect(about).toMatchObject({ kind: "about", slug: "about", title: "About us", status: "draft", hasUnpublishedChanges: true, publishedAt: null, slugLocked: false });
    expect(about.draftUpdatedAt).toEqual(expect.any(String));
    expect(about.content.showInFooter).toBe(true);
    const text = (about.content.sections[0] as LayoutSection<"rich_text">).settings.body;
    expect(text).toBe("Handmade lamps. Kala Ghar is an online store based in Kochi, Kerala. We sell Lamps.");

    const { pages, readyMade } = await listStorePages(client, ctx);
    expect(pages).toEqual([{ id: about.id, kind: "about", slug: "about", title: "About us", status: "draft", hasUnpublishedChanges: true, publishedAt: null }]);
    expect(readyMade.map((page) => page.kind)).toEqual(["contact", "faq"]);
  });

  it("names up to three active categories", async () => {
    await query(`insert into public.product_categories (id, organization_id, name, active, sort_order)
      select gen_random_uuid(), $1, v.name, v.active, v.n from (values ('Old', false, 1), ('Diyas', true, 2), ('Bells', true, 3), ('Trays', true, 4)) v(name, active, n)`, [ORG]);
    const about = await createStorePage(client, ctx, { kind: "about" });
    expect((about.content.sections[0] as LayoutSection<"rich_text">).settings.body).toContain("We sell Lamps, Diyas and Bells.");
  });

  it("opening About twice at once makes one page", async () => {
    const others: StorePageState[] = [];
    before = { op: "insert", run: async () => others.push(await createStorePage(client, ctx, { kind: "about" })) };
    const mine = await createStorePage(client, ctx, { kind: "about" });
    expect(others.map((page) => page.id)).toEqual([mine.id]);
    expect((await createStorePage(client, ctx, { kind: "about" })).id).toBe(mine.id);
    expect(await query("select id from public.storefront_pages")).toHaveLength(1);
  });

  it("gives About a free address when another page took it", async () => {
    await save(await custom(), {}, "about");
    expect(await createStorePage(client, ctx, { kind: "about" })).toMatchObject({ kind: "about", slug: "about-2" });
  });

  it("starts a landing page from the first active category with products", async () => {
    const collection = async () => {
      const page = await custom("Sale", "landing");
      return (page.content.sections.find((section) => section.type === "collection") as LayoutSection<"collection">).settings.categoryId;
    };
    expect(await collection()).toBe(MY_CATEGORY);
    const stocked = "80000000-0000-4000-8000-000000000003";
    await query("insert into public.product_categories (id, organization_id, name, sort_order) values ($1, $2, 'Bells', 5)", [stocked, ORG]);
    await query("insert into public.product_category_members values ($1, $2, $3)", [ORG, MINE, stocked]);
    expect(await collection()).toBe(stocked);
    await query("update public.products set store_visible = false");
    expect(await collection()).toBe(MY_CATEGORY);
    await query("update public.product_categories set active = false");
    expect(await collection()).toBeNull();
  });

  it("checks the title of a new page", async () => {
    expect(await custom("  Diwali sale  ")).toMatchObject({ title: "Diwali sale", slug: "diwali-sale", kind: "custom" });
    expect((await custom("Diwali sale")).slug).toBe("diwali-sale-2");
    expect((await custom("a".repeat(80))).title).toHaveLength(80);
    await expect(custom("   ")).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "Give the page a title." });
    await expect(custom("a".repeat(81))).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "Keep the title to 80 characters or fewer." });
  });

  it("two pages with the same title made at once both get an address", async () => {
    before = { op: "insert", run: () => custom("Sale") };
    expect((await custom("Sale")).slug).toBe("sale-2");
  });

  it("the 31st page is refused", async () => {
    await seedPages(29);
    const last = await custom();
    await expect(custom()).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "You can have up to 30 pages." });
    await expect(createStorePage(client, ctx, { kind: "faq" })).rejects.toThrow("You can have up to 30 pages.");
    await expect(duplicateStorePage(client, ctx, last.id)).rejects.toThrow("You can have up to 30 pages.");
  });
});

describe("saving a draft", () => {
  it("a stale save is refused", async () => {
    const page = await custom();
    const saved = await save(page, { title: "First" });
    expect(saved).toMatchObject({ title: "First", status: "draft" });
    await expect(save(page, { title: "Second" })).rejects.toMatchObject({ code: "CONFLICT", message: STALE });
    await expect(publish(page)).rejects.toMatchObject({ code: "CONFLICT", message: STALE });
    expect((await getStorePage(client, ctx, page.id)).title).toBe("First");
  });

  it("two saves in the same millisecond still conflict", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T10:00:00.000Z") });
    try {
      const page = await custom();
      const first = await save(page, { title: "First" });
      const second = await save(first, { title: "Second" });
      expect(new Set([page.draftUpdatedAt, first.draftUpdatedAt, second.draftUpdatedAt]).size).toBe(3);
      await expect(save(first, { title: "Late" })).rejects.toThrow(STALE);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a save that lands between a save's read and write is not overwritten", async () => {
    const page = await custom();
    before = { op: "update", run: () => save(page, { title: "First" }) };
    await expect(save(page, { title: "Second" })).rejects.toThrow(STALE);
    expect((await getStorePage(client, ctx, page.id)).title).toBe("First");
  });

  it("a first draft over a live page with no draft time is conflict-safe", async () => {
    const live = await livePage();
    await query("update public.storefront_pages set draft_updated_at = null where id = $1", [live.id]);
    const page = await getStorePage(client, ctx, live.id);
    expect(page.draftUpdatedAt).toBeNull();
    before = { op: "update", run: () => save(page, { title: "First" }) };
    await expect(save(page, { title: "Second" })).rejects.toThrow(STALE);
    await expect(save(page, { title: "Third" })).rejects.toThrow(STALE);
    expect(await getStorePage(client, ctx, live.id)).toMatchObject({ title: "First", status: "live", hasUnpublishedChanges: true });
  });

  it("a page opened before someone else edited and published it can't undo their work", async () => {
    const opened = await livePage();
    await publish(await save(opened, { title: "Their title" }));
    await expect(save(opened, { title: "Old title" })).rejects.toThrow(STALE);
  });

  it("a taken address is refused", async () => {
    await custom("Offers");
    const page = await custom("Sale");
    await expect(save(page, {}, "offers")).rejects.toMatchObject({ code: "CONFLICT", message: "Another page already uses that address." });
    expect((await save(page, {}, "big-sale")).slug).toBe("big-sale");
  });

  it("a badly formed address is refused", async () => {
    const page = await custom("Sale");
    for (const slug of ["Big Sale", "", "a--b", "a".repeat(61)]) {
      await expect(save(page, {}, slug)).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("lowercase letters") });
    }
  });

  it.each([
    ["title", "title", 80],
    ["seoTitle", "Google title", 70],
    ["seoDescription", "Google description", 160],
  ])("text that is too long for %s is refused, not lost", async (field, name, max) => {
    const page = await save(await custom(), { [field]: `  ${"a".repeat(max)}  ` });
    expect(page.content).toMatchObject({ [field]: "a".repeat(max) });
    await expect(save(page, { [field]: "b".repeat(max + 1) })).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: `Keep the ${name} to ${max} characters or fewer.` });
    expect(await getStorePage(client, ctx, page.id)).toEqual(page);
  });

  it("content that is not a page is refused", async () => {
    const page = await custom();
    await expect(saveStorePageDraft(client, ctx, page.id, { content: "hello", slug: page.slug, expectedDraftUpdatedAt: page.draftUpdatedAt })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("products and categories that are gone", () => {
  const GONE = "90000000-0000-4000-8000-000000000001";
  const SECOND = "70000000-0000-4000-8000-000000000003";
  const video = (productIds: string[]) => ({ url: "https://youtu.be/x", caption: "Lamps", productIds });
  const sections = (products: string[], categories: string[]): LayoutSection[] => [
    makeSection("rich_text", "text", { body: "Lamps and sweets" }),
    makeSection("featured_products", "featured", { title: "Picks", display: "grid", productIds: products }),
    makeSection("video_shopping", "videos", { videos: [video(products), video([])] }),
    makeSection("collection", "collection", { categoryId: categories[0] ?? null, limit: 4 }),
    makeSection("category_grid", "grid", { categoryIds: categories }),
  ];
  const hidden = (list: LayoutSection[], id: string) => list.map((section) => (section.id === id ? { ...section, visible: false } : section));
  /** Puts ids in a draft that were fine when it was saved. */
  const store = (page: StorePageState, list: LayoutSection[]) =>
    query("update public.storefront_pages set draft = $2 where id = $1", [page.id, JSON.stringify(content({ sections: list }))]);

  beforeEach(() => query("insert into public.products (id, organization_id) values ($1, $2)", [SECOND, ORG]));

  it("are removed on save, with the rest kept in order", async () => {
    const saved = await save(await custom(), { sections: sections([SECOND, GONE, THEIRS, MINE], [THEIR_CATEGORY, MY_CATEGORY, GONE]) });
    const expected = sections([SECOND, MINE], [MY_CATEGORY]).map((section) =>
      section.type === "collection" ? makeSection("collection", "collection", { categoryId: null, limit: 4 }) : section);
    expect(saved.content).toEqual(content({ sections: expected }));
    expect((await row(saved.id)).draft).toEqual(saved.content);
  });

  it("leave a spotlight and a look point without a product, on save and on publish", async () => {
    const list = (product: string | null) => [
      makeSection("product_spotlight", "spotlight", { productId: product, productRemoved: !product, title: "New in" }),
      makeSection("shop_look", "look", { points: [{ id: "a", x: 10, y: 20, productId: product }, { id: "b", x: 30, y: 40, productId: MINE }] }),
    ];
    for (const id of [GONE, THEIRS]) {
      const once = await save(await custom(), { sections: list(id) });
      expect(once.content.sections).toEqual(list(null));
      const saved = await save(once, { sections: once.content.sections });
      expect(saved.content.sections).toEqual(list(null));
      await store(saved, list(id));
      expect((await publish(saved)).content.sections).toEqual(list(null));
    }
  });

  it("are removed on publish", async () => {
    const page = await custom();
    await store(page, sections([GONE, SECOND, THEIRS, MINE], [MY_CATEGORY, GONE, THEIR_CATEGORY]));
    const live = await publish(page);
    expect(live).toMatchObject({ status: "live", content: content({ sections: sections([SECOND, MINE], [MY_CATEGORY]) }) });
    expect((await row(page.id)).published).toEqual(live.content);
  });

  it("deleting a picked product or category does not block later edits", async () => {
    const live = await publish(await save(await custom(), { sections: sections([MINE, SECOND], [MY_CATEGORY]) }));
    await query("delete from public.products where id = $1", [MINE]);
    await query("delete from public.product_categories where id = $1", [MY_CATEGORY]);
    const saved = await saveStorePageDraft(client, ctx, live.id, { content: { ...live.content, title: "Still editable" }, slug: live.slug, expectedDraftUpdatedAt: live.draftUpdatedAt });
    expect(saved).toMatchObject({ title: "Still editable", hasUnpublishedChanges: true });
    expect((await publish(saved)).content.sections).toEqual(hidden(sections([SECOND], []), "grid"));
  });

  it("hides a category grid that lost every pick, because an empty one shows all categories", async () => {
    const page = await custom();
    const grid = (ids: string[]) => [makeSection("category_grid", "grid", { categoryIds: ids })];
    const saved = await save(page, { sections: grid([GONE, THEIR_CATEGORY]) });
    expect(saved.content.sections).toEqual(hidden(grid([]), "grid"));
    expect((await save(saved, { sections: grid([]) })).content.sections).toEqual(grid([]));
  });

  it("publish checks for a visible section after removing them", async () => {
    const page = await custom();
    await store(page, [makeSection("category_grid", "grid", { categoryIds: [GONE] })]);
    const start = await row(page.id);
    await expect(publish(page)).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "Show at least one section before publishing." });
    expect(await row(page.id)).toEqual(start);
  });

  it("stores ids in lowercase, however they were written, and still sees no changes", async () => {
    const list = sections([SECOND, MINE.toUpperCase()], [MY_CATEGORY.toUpperCase()]);
    const live = await publish(await save(await custom(), { sections: list }));
    expect(live.content.sections).toEqual(sections([SECOND, MINE], [MY_CATEGORY]));
    expect(await save(live, { sections: list })).toMatchObject({ status: "live", hasUnpublishedChanges: false });
  });

  it.each(["products", "product_categories"])("a failed %s lookup refuses the write and changes nothing", async (table) => {
    const page = await save(await custom(), { sections: sections([MINE], [MY_CATEGORY]) });
    const start = await row(page.id);
    failing = table;
    const failed = { code: "PROVIDER_ERROR", message: "Could not save the page. Try again." };
    await expect(save(page, { title: "New", sections: sections([MINE], [MY_CATEGORY]) })).rejects.toMatchObject(failed);
    await expect(publish(page)).rejects.toMatchObject(failed);
    expect(await row(page.id)).toEqual(start);
  });
});

describe("publishing", () => {
  it("publishing a page leaves storefront_settings byte-for-byte unchanged", async () => {
    const settings = async () => (await query<{ text: string }>("select row_to_json(s)::text as text from public.storefront_settings s order by organization_id")).map((entry) => entry.text);
    const start = await settings();
    await hideStorePage(client, ctx, (await livePage()).id);
    expect(await settings()).toEqual(start);
  });

  it("publish copies the draft, clears it, sets first_published_at once and writes an audit entry storefront.page_published", async () => {
    const live = await livePage();
    expect(live).toMatchObject({ status: "live", hasUnpublishedChanges: false, slugLocked: true, title: "Diwali sale" });
    const first = await row(live.id);
    expect(first.draft).toBeNull();
    expect(first.published).toEqual(content());
    expect(first.first_published_at).toEqual(first.published_at);
    expect(new Date(live.publishedAt!)).toEqual(first.published_at);

    await new Promise((done) => setTimeout(done, 5));
    const again = await publish(await save(live, { title: "Diwali offers" }));
    const second = await row(live.id);
    expect(second.first_published_at).toEqual(first.first_published_at);
    expect(Number(second.published_at)).toBeGreaterThan(Number(first.published_at));
    expect(again.title).toBe("Diwali offers");

    const audit = await query("select * from public.audit_logs");
    expect(audit).toHaveLength(2);
    expect(audit[1]).toMatchObject({ organization_id: ORG, actor_id: MANAGER, action: "storefront.page_published", entity_type: "storefront_page", entity_id: live.id, after: { slug: "diwali-sale", title: "Diwali offers" } });
  });

  it("a failed audit entry is logged and the page still goes live", async () => {
    failing = "audit_logs";
    const live = await livePage();
    expect((await getStorePage(client, ctx, live.id)).status).toBe("live");
    expect(logError).toHaveBeenCalledExactlyOnceWith("storefront.pages.audit_failed", { organizationId: ORG, pageId: live.id, message: "boom" });
  });

  it("shows unpublished changes only when they differ from the live copy", async () => {
    const live = await livePage();
    const same = await save(live);
    expect(same).toMatchObject({ status: "live", hasUnpublishedChanges: false });
    expect(await save(same, { title: "New" })).toMatchObject({ status: "live", hasUnpublishedChanges: true });
    expect((await listStorePages(client, ctx)).pages[0]).toMatchObject({ title: "New", status: "live", hasUnpublishedChanges: true });
  });

  it("a save that lands between a publish's read and write is not published or lost", async () => {
    const page = await save(await custom());
    before = { op: "update", run: () => save(page, { title: "Half written" }) };
    await expect(publish(page)).rejects.toMatchObject({ code: "CONFLICT", message: STALE });
    expect(await getStorePage(client, ctx, page.id)).toMatchObject({ status: "draft", title: "Half written" });
    expect(await query("select 1 from public.audit_logs")).toHaveLength(0);
  });

  it("needs changes, a title and a visible section", async () => {
    const live = await livePage();
    await expect(publish(live)).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "There are no changes to publish." });
    const untitled = await save(live, { title: " " });
    await expect(publish(untitled)).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "Give the page a title." });
    const hidden = await save(untitled, { sections: [{ ...makeSection("faq", "faq"), visible: false }] });
    await expect(publish(hidden)).rejects.toThrow("Show at least one section before publishing.");
  });

  it("the address cannot change after the first publish, even while hidden", async () => {
    const message = "This page's address can't change after it has been published.";
    const live = await livePage();
    await expect(save(live, {}, "new-address")).rejects.toMatchObject({ code: "VALIDATION_ERROR", message });
    const hidden = await hideStorePage(client, ctx, live.id);
    await expect(save(hidden, {}, "new-address")).rejects.toThrow(message);
    expect((await save(hidden, { title: "Same address" })).slug).toBe(live.slug);
  });
});

describe("hiding and discarding", () => {
  it("hide keeps the content and removes the published copy", async () => {
    const live = await livePage();
    const hidden = await hideStorePage(client, ctx, live.id);
    expect(hidden).toMatchObject({ status: "hidden", slugLocked: true, content: content() });
    expect(await row(live.id)).toMatchObject({ published: null, draft: content() });
    expect((await hideStorePage(client, ctx, live.id)).status).toBe("hidden");

    const back = await publish(hidden);
    expect(back).toMatchObject({ status: "live", slug: live.slug, content: content() });
  });

  it("hide keeps unpublished changes, including ones saved meanwhile", async () => {
    const draft = await save(await livePage(), { title: "Next year" });
    before = { op: "update", run: () => save(draft, { title: "Newer" }) };
    await expect(hideStorePage(client, ctx, draft.id)).rejects.toThrow(STALE);
    expect(await hideStorePage(client, ctx, draft.id)).toMatchObject({ status: "hidden", title: "Newer" });
  });

  it("discarding a never-published page's draft is refused", async () => {
    const page = await custom();
    await expect(discard(page)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const hidden = await hideStorePage(client, ctx, (await livePage("Sale")).id);
    await expect(discard(hidden)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect((await getStorePage(client, ctx, hidden.id)).content).toEqual(content());
  });

  it("discarding a live page's draft returns the live copy", async () => {
    const draft = await save(await livePage(), { title: "Not this" });
    const live = await discard(draft);
    expect(live).toMatchObject({ status: "live", title: "Diwali sale", hasUnpublishedChanges: false });
    expect((await row(draft.id)).draft).toBeNull();
    await expect(save(draft, { title: "Old tab" })).rejects.toThrow(STALE);
  });

  it("discard keeps what someone else saved since the page was opened", async () => {
    const opened = await save(await livePage(), { title: "Mine" });
    const theirs = await save(opened, { title: "Theirs" });
    await expect(discard(opened)).rejects.toMatchObject({ code: "CONFLICT", message: STALE });
    before = { op: "update", run: () => save(theirs, { title: "Newest" }) };
    await expect(discard(theirs)).rejects.toMatchObject({ code: "CONFLICT", message: STALE });
    expect(await getStorePage(client, ctx, opened.id)).toMatchObject({ title: "Newest", hasUnpublishedChanges: true });
  });

  it("discard after someone else published does not report success", async () => {
    const opened = await save(await livePage(), { title: "Mine" });
    await publish(opened);
    await expect(discard(opened)).rejects.toThrow(STALE);
  });

  it("discard accepts a page that has no draft time", async () => {
    const draft = await save(await livePage(), { title: "Not this" });
    await query("update public.storefront_pages set draft_updated_at = null where id = $1", [draft.id]);
    await expect(discard(draft)).rejects.toThrow(STALE);
    expect(await discard({ ...draft, draftUpdatedAt: null })).toMatchObject({ title: "Diwali sale" });
  });
});

describe("duplicating and deleting", () => {
  it('duplicate makes a custom page named "Copy of …" with a free address and showInFooter false', async () => {
    const about = await createStorePage(client, ctx, { kind: "about" });
    const copy = await duplicateStorePage(client, ctx, about.id);
    expect(copy).toMatchObject({ kind: "custom", title: "Copy of About us", slug: "copy-of-about-us", status: "draft", slugLocked: false });
    expect(copy.content).toEqual({ ...about.content, title: "Copy of About us", showInFooter: false });
    expect((await duplicateStorePage(client, ctx, about.id)).slug).toBe("copy-of-about-us-2");
    expect((await getStorePage(client, ctx, about.id)).content.showInFooter).toBe(true);
  });

  it("keeps the copy's title within 80 characters", async () => {
    const long = await custom(`${"a".repeat(71)}🪔 lamp`);
    const copy = await duplicateStorePage(client, ctx, long.id);
    expect(copy.title).toBe(`Copy of ${"a".repeat(71)}`);
  });

  it("deleting a page frees its address and brings the suggestion back", async () => {
    const about = await createStorePage(client, ctx, { kind: "about" });
    expect(await deleteStorePage(client, ctx, about.id)).toEqual({ deleted: true });
    await expect(deleteStorePage(client, ctx, about.id)).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    expect((await listStorePages(client, ctx)).readyMade).toHaveLength(3);
  });
});

describe("who can change a page", () => {
  it("another store can't reach it", async () => {
    const page = await livePage();
    for (const [other, tenant] of [[clientFor(OTHER_OWNER), context(OTHER_OWNER, OTHER_ORG)], [clientFor(OTHER_OWNER), context(OTHER_OWNER)], [client, context(MANAGER, OTHER_ORG)]] as const) {
      const missing = { code: "RESOURCE_NOT_FOUND", message: "Page not found." };
      await expect(getStorePage(other, tenant, page.id)).rejects.toMatchObject(missing);
      await expect(saveStorePageDraft(other, tenant, page.id, { content: content(), slug: page.slug, expectedDraftUpdatedAt: page.draftUpdatedAt })).rejects.toMatchObject(missing);
      await expect(hideStorePage(other, tenant, page.id)).rejects.toMatchObject(missing);
      await expect(deleteStorePage(other, tenant, page.id)).rejects.toMatchObject(missing);
    }
    expect((await getStorePage(client, ctx, page.id)).status).toBe("live");
  });

  it("a viewer can look but no write succeeds", async () => {
    const page = await save(await livePage(), { title: "Draft" });
    const viewer = clientFor(VIEWER);
    const as = context(VIEWER);
    expect((await getStorePage(viewer, as, page.id)).title).toBe("Draft");
    await expect(createStorePage(viewer, as, { kind: "faq" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(duplicateStorePage(viewer, as, page.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(saveStorePageDraft(viewer, as, page.id, { content: content(), slug: page.slug, expectedDraftUpdatedAt: page.draftUpdatedAt })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(publishStorePage(viewer, as, page.id, { expectedDraftUpdatedAt: page.draftUpdatedAt })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(hideStorePage(viewer, as, page.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(discardStorePageDraft(viewer, as, page.id, { expectedDraftUpdatedAt: page.draftUpdatedAt })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(deleteStorePage(viewer, as, page.id)).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    expect(await query("select 1 from public.audit_logs")).toHaveLength(1);
  });
});

describe("page images", () => {
  it("in a new section must be the store's own, on save and on publish", async () => {
    const refused = { code: "VALIDATION_ERROR", message: "Upload this photo to your store first. It is in the section “Scrolling photo strip”." };
    const strip = (url: string) => [makeSection("photo_strip", "strip", { photos: [{ url, alt: "", href: "" }] })];
    const { url } = await uploadStorePageImage(client, ctx, new File(["x"], "a.webp", { type: "image/webp" }));
    const page = await save(await custom(), { sections: strip(url) });
    expect(page.content.sections).toEqual(strip(url));

    const other = strip(url.replace(ORG, OTHER_ORG));
    await expect(save(page, { sections: other })).rejects.toMatchObject(refused);
    await query("update public.storefront_pages set draft = $2 where id = $1", [page.id, JSON.stringify(content({ sections: other }))]);
    await expect(publish(page)).rejects.toMatchObject(refused);
  });

  it("are stored beside the store's other images", async () => {
    const { url } = await uploadStorePageImage(client, ctx, new File(["x"], "a.webp", { type: "image/webp" }));
    expect(uploads).toEqual([{ bucket: "product-images", path: expect.stringMatching(new RegExp(`^${ORG}/storefront/page-\\d+\\.webp$`)) }]);
    expect(url).toBe(`https://example.supabase.co/storage/v1/object/public/product-images/${uploads[0].path}`);
  });

  it("must be a PNG, JPEG or WebP of 5 MB or less", async () => {
    await expect(uploadStorePageImage(client, ctx, new File(["x"], "a.svg", { type: "image/svg+xml" }))).rejects.toThrow("Upload a PNG, JPEG, or WebP image.");
    await expect(uploadStorePageImage(client, ctx, new File([new Uint8Array(5 * 1024 * 1024 + 1)], "a.png", { type: "image/png" }))).rejects.toThrow("Images must be 5 MB or smaller.");
    expect(uploads).toEqual([]);
  });
});

describe("routes", () => {
  const call = (method: string, path = "", body?: unknown, search: Record<string, string> = {}) => {
    const slugs = `inventory/storefront/pages${path}`.split("/");
    const isForm = body instanceof FormData;
    const request = new NextRequest(`http://localhost/api/v1/${slugs.join("/")}?${new URLSearchParams(search)}`, {
      method,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      headers: body === undefined || isForm ? {} : { "Content-Type": "application/json" },
    });
    return handleInventoryRoutes(request, client, ctx, `${method} ${slugs.join("/")}`, method, slugs) as Promise<never>;
  };

  it("cover a page's whole life", async () => {
    const page: StorePageState = await call("POST", "", { kind: "custom", title: "Sale", template: "blank" });
    expect(await call("GET", `/${page.id}`)).toEqual(page);
    const saved: StorePageState = await call("PUT", `/${page.id}/draft`, { content: content(), slug: "sale-1", expectedDraftUpdatedAt: page.draftUpdatedAt });
    const live: StorePageState = await call("POST", `/${page.id}/publish`, { expectedDraftUpdatedAt: saved.draftUpdatedAt });
    expect(live).toMatchObject({ status: "live", slug: "sale-1" });
    const other: StorePageState = await call("PUT", `/${page.id}/draft`, { content: content({ title: "Other" }), slug: "sale-1", expectedDraftUpdatedAt: live.draftUpdatedAt });
    const drop = (expected: string) => call("DELETE", `/${page.id}/draft`, undefined, { expectedDraftUpdatedAt: expected });
    await expect(drop(live.draftUpdatedAt!)).rejects.toThrow(STALE);
    await expect(drop("")).rejects.toThrow(STALE);
    expect(await drop(other.draftUpdatedAt!)).toMatchObject({ title: "Diwali sale" });
    expect(await call("POST", `/${page.id}/duplicate`)).toMatchObject({ title: "Copy of Diwali sale" });
    expect(await call("POST", `/${page.id}/hide`)).toMatchObject({ status: "hidden" });
    expect(await call("DELETE", `/${page.id}`)).toEqual({ deleted: true });
    expect(await call("GET")).toMatchObject({ pages: [{ title: "Copy of Diwali sale" }] });
  });

  it("read store facts and take an image before looking for an id", async () => {
    expect(await call("GET", "/facts")).toEqual({ factsFor: ORG });
    const form = new FormData();
    form.set("image", new File(["x"], "a.png", { type: "image/png" }));
    expect(await call("POST", "/image", form)).toEqual({ url: expect.stringContaining("/storefront/page-") });
    expect(uploads).toHaveLength(1);
    await expect(call("POST", "/image", new FormData())).rejects.toThrow("Choose an image to upload.");
  });

  it("refuse bad ids, bodies and unknown paths", async () => {
    const page = await custom();
    await expect(call("GET", "/not-an-id")).rejects.toMatchObject({ name: "ZodError" });
    await expect(call("POST", `/${page.id}/publish`, {})).rejects.toMatchObject({ name: "ZodError" });
    await expect(call("DELETE", `/${page.id}/draft`)).rejects.toMatchObject({ name: "ZodError" });
    await expect(call("DELETE", `/${page.id}/draft`, undefined, { expectedDraftUpdatedAt: "yesterday" })).rejects.toMatchObject({ name: "ZodError" });
    await expect(call("POST", "", { kind: "blog" })).rejects.toMatchObject({ name: "ZodError" });
    for (const [method, path] of [["PATCH", `/${page.id}`], ["POST", `/${page.id}/revert`], ["GET", `/${page.id}/draft/extra`], ["DELETE", ""]]) {
      await expect(call(method, path)).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    }
  });
});
