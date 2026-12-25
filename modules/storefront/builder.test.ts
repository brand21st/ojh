import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { DEFAULT_FOOTER_CONFIG } from "./footer";
import { defaultSections, makeSection, storeLayoutSchema, type LayoutSection, type StoreLayout } from "./layout/schema";
import { buildStorefrontPreview, type StorefrontPreviewSettings } from "./preview";
import { getStoreBuilderState, layoutFromLegacy, legacyColumnsFromDraft, listStoreLayoutVersions, parseDraft, publishStoreDraft, restoreStoreLayoutVersion, saveStoreDraft, type StoreDraft } from "./builder";
import { storeBuilderLegacyRedirects } from "@/lib/dashboard/legacy-redirects";

const org = "10000000-0000-4000-8000-000000000001";
const ctx: TenantContext = { userId: "u1", email: null, fullName: null, organizationId: org, organizationName: "Org", role: "MANAGER", permissions: [] };

/** Minimal chainable Supabase stub: every query resolves to the queued result for its table. */
type Owned = { id: string; organization_id: string };
function fakeSupabase(rows: Record<string, unknown>, owned: { products?: Owned[]; product_categories?: Owned[]; failing?: string; snapshot?: unknown; versions?: unknown[] } = {}) {
  const calls: Array<{ table: string; op: string; payload?: unknown; filters: Array<[string, unknown]> }> = [];
  const rpc = vi.fn().mockResolvedValue({ data: new Date().toISOString(), error: null });
  const from = (table: string) => {
    const call = { table, op: "select", payload: undefined as unknown, filters: [] as Array<[string, unknown]> };
    calls.push(call);
    const builder: Record<string, unknown> = {};
    const chain = () => builder;
    let ids: unknown[] = [];
    // Only the filters the code really sent are applied, so a lookup that forgets the store finds other stores' rows.
    const found = () => (owned[table as "products" | "product_categories"] ?? [])
      .filter((row) => ids.includes(row.id) && call.filters.every(([column, value]) => row[column as keyof Owned] === value))
      .map(({ id }) => ({ id }));
    Object.assign(builder, {
      select: chain,
      eq: (column: string, value: unknown) => { call.filters.push([column, value]); return builder; },
      in: (_column: string, values: unknown[]) => { ids = values.map((id) => String(id).toLowerCase()); return builder; },
      order: chain,
      limit: chain,
      gte: chain,
      upsert: (payload: unknown) => { call.op = "upsert"; call.payload = payload; return builder; },
      update: (payload: unknown) => { call.op = "update"; call.payload = payload; return builder; },
      insert: (payload: unknown) => { call.op = "insert"; call.payload = payload; return Promise.resolve({ error: null }); },
      maybeSingle: () => Promise.resolve({ data: table === "storefront_settings" ? rows : table === "storefront_layout_versions" ? { snapshot: owned.snapshot } : null, error: null }),
      then: (resolve: (value: unknown) => void) => resolve(owned.failing === table ? { data: null, error: { message: "boom" } } : { data: table === "storefront_layout_versions" ? owned.versions ?? [] : found(), error: null, count: 0 }),
    });
    return builder;
  };
  return { client: { from, rpc } as unknown as SupabaseClient, calls, rpc };
}

describe("store builder draft helpers", () => {
  it("derives a classic-equivalent layout from legacy columns", () => {
    const layout = layoutFromLegacy({ accent_color: "#059669", theme: { secondaryColor: "#111111", font: "manrope" } });
    expect(layout.themeId).toBe("classic");
    expect(layout.tokens).toMatchObject({ accent: "#059669", secondary: "#111111", font: "manrope" });
    expect(layout.sections.map((s) => s.type)).toEqual(defaultSections().map((s) => s.type));
  });

  it("maps a draft back to valid legacy columns (fonts the classic store lacks fall back to geist)", () => {
    const draft = parseDraft({
      layout: { tokens: { accent: "#abcdef", secondary: "#123123", font: "poppins" }, sections: [] },
      footer: DEFAULT_FOOTER_CONFIG,
      featuredProductIds: [org, org],
    });
    const legacy = legacyColumnsFromDraft(draft);
    expect(legacy.accentColor).toBe("#ABCDEF");
    expect(legacy.theme).toEqual({ version: 1, secondaryColor: "#123123", font: "geist" });
    expect(legacy.featuredProductIds).toEqual([org]);
  });

  it("starts the editor from the live store when there is no draft", async () => {
    const { client } = fakeSupabase({ accent_color: "#2563EB", theme: {}, footer: {}, featured_product_ids: [org], draft_layout: null, published_layout: null });
    const state = await getStoreBuilderState(client, ctx);
    expect(state.draft.layout.tokens.accent).toBe("#2563EB");
    expect(state.draft.featuredProductIds).toEqual([org]);
    expect(state.hasUnpublishedChanges).toBe(false);
    expect(state.publishedLayout).toBeNull();
  });

  it("saving a draft writes only draft columns, never the live ones", async () => {
    const { client, calls } = fakeSupabase({ draft_layout: null, draft_updated_at: null });
    await saveStoreDraft(client, ctx, { layout: storeLayoutSchema.parse({ sections: [] }), footer: DEFAULT_FOOTER_CONFIG, featuredProductIds: [] });
    const write = calls.find((call) => call.table === "storefront_settings" && call.op === "upsert");
    expect(Object.keys(write?.payload as object).sort()).toEqual(["draft_layout", "draft_updated_at", "organization_id"]);
    expect((write?.payload as { organization_id: string }).organization_id).toBe(org);
  });

  it("rejects a stale draft save", async () => {
    const { client } = fakeSupabase({ draft_layout: {}, draft_updated_at: "2026-11-20T10:00:00.000Z" });
    await expect(
      saveStoreDraft(client, ctx, { layout: { sections: [] }, footer: DEFAULT_FOOTER_CONFIG, featuredProductIds: [], expectedDraftUpdatedAt: "2026-11-20T09:00:00.000Z" })
    ).rejects.toThrow(/changed this draft/);
  });

  describe("products, categories and photos", () => {
    const id = (n: number) => `30000000-0000-4000-8000-00000000000${n}`;
    const [mine, gone, theirs] = [id(1), id(2), id(3)];
    const [myCategory, goneCategory, theirCategory] = [id(4), id(5), id(6)];
    const otherOrg = "20000000-0000-4000-8000-000000000002";
    const owned = {
      products: [{ id: mine, organization_id: org }, { id: theirs, organization_id: otherOrg }],
      product_categories: [{ id: myCategory, organization_id: org }, { id: theirCategory, organization_id: otherOrg }],
    };
    const menuLink = (label: string, value: string) => ({ label, kind: "category" as const, value });
    const policy = { label: "Shipping", kind: "policy" as const, value: "shipping" };
    const design = (product: string, category: string) => ({
      layout: storeLayoutSchema.parse({
        header: { menu: [menuLink("Mine", myCategory), menuLink("Other", category), policy] },
        sections: [
          makeSection("featured_products", "featured", { productIds: [product, mine] }),
          makeSection("video_shopping", "video", { videos: [{ url: "https://youtu.be/x", caption: "", productIds: [product, mine] }] }),
          makeSection("product_spotlight", "spotlight", { productId: product, title: "New in" }),
          makeSection("shop_look", "look", { points: [{ id: "a", x: 10, y: 20, productId: product }, { id: "b", x: 30, y: 40, productId: mine }] }),
          makeSection("collection", "collection", { categoryId: category }),
          makeSection("category_grid", "grid", { categoryIds: [category, myCategory] }),
        ],
      }),
      footer: DEFAULT_FOOTER_CONFIG,
      featuredProductIds: [product, mine],
    });
    const expectClean = (layout: unknown) => {
      const { header, sections } = layout as StoreLayout;
      expect(header.menu).toEqual([menuLink("Mine", myCategory), policy]);
      expect(sections.map((section) => section.settings)).toMatchObject([
        { productIds: [mine] },
        { videos: [{ url: "https://youtu.be/x", productIds: [mine] }] },
        { productId: null, productRemoved: true, title: "New in" },
        { points: [{ id: "a", x: 10, y: 20, productId: null }, { id: "b", x: 30, y: 40, productId: mine }] },
        { categoryId: null },
        { categoryIds: [myCategory] },
        {},
      ]);
      expect(JSON.stringify(layout)).not.toMatch(new RegExp([gone, theirs, goneCategory, theirCategory].join("|")));
    };

    it.each([
      ["deleted", gone, goneCategory],
      ["another merchant's", theirs, theirCategory],
    ])("takes out %s products and categories on save and on publish", async (_name, product, category) => {
      const stored = design(product, category);
      const { client, calls, rpc } = fakeSupabase({ draft_layout: stored }, owned);
      await saveStoreDraft(client, ctx, stored);
      const saved = (calls.find((call) => call.op === "upsert")?.payload as { draft_layout: StoreDraft }).draft_layout;
      expectClean(saved.layout);
      expect(saved.featuredProductIds).toEqual([mine]);
      const again = fakeSupabase({ draft_layout: saved }, owned);
      await saveStoreDraft(again.client, ctx, parseDraft(saved)!);
      expect((again.calls.find((call) => call.op === "upsert")?.payload as { draft_layout: StoreDraft }).draft_layout.layout).toEqual(saved.layout);

      await publishStoreDraft(client, ctx, {});
      const sent = rpc.mock.calls[0][1];
      expectClean(sent.p_layout);
      expect(sent.p_featured_product_ids).toEqual([mine]);
    });

    it("keeps whether a countdown's end date was automatic, on save and on publish", async () => {
      // Both against what their seconds say, so the mark itself has to be saved.
      const stored = { layout: storeLayoutSchema.parse({ sections: [makeSection("countdown", "auto", { endsAt: "2027-08-20T10:15:00.000Z", endsAtAuto: true }), makeSection("countdown", "own", { endsAt: "2027-08-20T10:15:42.000Z", endsAtAuto: false })] }), footer: DEFAULT_FOOTER_CONFIG, featuredProductIds: [] };
      const marks = (layout: unknown) => (layout as StoreLayout).sections.slice(0, 2).map((section) => (section as LayoutSection<"countdown">).settings.endsAtAuto);
      const { client, calls, rpc } = fakeSupabase({ draft_layout: stored });
      await saveStoreDraft(client, ctx, stored);
      expect(marks((calls.find((call) => call.op === "upsert")?.payload as { draft_layout: StoreDraft }).draft_layout.layout)).toEqual([true, false]);
      await publishStoreDraft(client, ctx, {});
      expect(marks(rpc.mock.calls[0][1].p_layout)).toEqual([true, false]);
    });

    it("takes out a menu link whose category is not an id, without asking the database for it", async () => {
      const layout = storeLayoutSchema.parse({ header: { menu: [menuLink("Odd", "sarees"), policy] }, sections: [] });
      const { client, calls } = fakeSupabase({}, owned);
      await saveStoreDraft(client, ctx, { layout, footer: DEFAULT_FOOTER_CONFIG, featuredProductIds: [] });
      expect((calls.find((call) => call.op === "upsert")?.payload as { draft_layout: StoreDraft }).draft_layout.layout.header.menu).toEqual([policy]);
      expect(calls.some((call) => call.table === "product_categories")).toBe(false);
    });

    it.each(["products", "product_categories"])("a failed %s lookup refuses the save and the publish instead of emptying the design", async (failing) => {
      const stored = design(mine, myCategory);
      const { client, calls, rpc } = fakeSupabase({ draft_layout: stored }, { ...owned, failing });
      await expect(saveStoreDraft(client, ctx, stored)).rejects.toThrow("boom");
      await expect(publishStoreDraft(client, ctx, {})).rejects.toThrow("boom");
      expect(calls.some((call) => call.op === "upsert")).toBe(false);
      expect(rpc).not.toHaveBeenCalled();
    });

    it("restoring a version takes out everything that is gone", async () => {
      const { client, calls } = fakeSupabase({}, { ...owned, snapshot: design(gone, theirCategory) });
      await restoreStoreLayoutVersion(client, ctx, id(9));
      const restored = (calls.find((call) => call.op === "upsert")?.payload as { draft_layout: StoreDraft }).draft_layout;
      expectClean(restored.layout);
      expect(restored.featuredProductIds).toEqual([mine]);
    });

    describe("the digest that tells whether the draft is a version", () => {
      /** The database gives the keys back in its own order. */
      const reordered = (value: unknown): unknown => (Array.isArray(value) ? value.map(reordered)
        : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reordered(item)])) : value);
      const restoredAndListed = async (snapshot: unknown) => {
        const restoring = fakeSupabase({}, { ...owned, snapshot });
        await restoreStoreLayoutVersion(restoring.client, ctx, id(9));
        const { draft_layout } = restoring.calls.find((call) => call.op === "upsert")!.payload as { draft_layout: StoreDraft };
        const [version] = await listStoreLayoutVersions(fakeSupabase({}, { versions: [{ id: id(9), label: "published", snapshot: reordered(snapshot) }] }).client, ctx);
        return { draft: draft_layout, version, state: await getStoreBuilderState(fakeSupabase({ draft_layout: reordered(draft_layout) }).client, ctx) };
      };

      it.each([
        ["a design", design(mine, myCategory)],
        ["a classic store", { accentColor: "#059669", theme: { secondaryColor: "#111111", font: "manrope" }, footer: {}, featuredProductIds: [mine] }],
      ])("is the same after restoring %s", async (_name, snapshot) => {
        const { version, state } = await restoredAndListed(snapshot);
        expect(version.draftDigest).toMatch(/^[0-9a-f]{64}$/);
        expect(state.draftDigest).toBe(version.draftDigest);
      });

      it("differs when only words, the footer, the featured products or a deleted product differ", async () => {
        const { draft, version } = await restoredAndListed(design(mine, myCategory));
        const digest = async (changed: StoreDraft) => (await getStoreBuilderState(fakeSupabase({ draft_layout: changed }).client, ctx)).draftDigest;
        const words = { ...draft.layout, sections: draft.layout.sections.map((section) => (section.id === "spotlight" ? { ...section, settings: { ...section.settings, title: "New" } } : section)) as LayoutSection[] };
        for (const changed of [{ ...draft, layout: words }, { ...draft, footer: { ...draft.footer, backgroundColor: "#112233" } }, { ...draft, featuredProductIds: [] }]) expect(await digest(changed)).not.toBe(version.draftDigest);
        const stripped = await restoredAndListed(design(gone, myCategory));
        expect(stripped.state.draftDigest).not.toBe(stripped.version.draftDigest);
      });
    });

    it.each(["products", "product_categories"])("a failed %s lookup refuses the restore and keeps the draft", async (failing) => {
      const { client, calls } = fakeSupabase({}, { ...owned, failing, snapshot: design(mine, myCategory) });
      await expect(restoreStoreLayoutVersion(client, ctx, id(9))).rejects.toThrow("boom");
      expect(calls.some((call) => call.op === "upsert")).toBe(false);
    });

    it("refuses another site's photo in a new section, but not one stored in an older section", async () => {
      const photo = "https://example.com/a.jpg";
      const input = (section: LayoutSection) => ({ layout: storeLayoutSchema.parse({ sections: [section] }), footer: DEFAULT_FOOTER_CONFIG, featuredProductIds: [] });
      const added = input(makeSection("product_spotlight", "a", { imageUrl: photo }));
      const { client, calls, rpc } = fakeSupabase({ draft_layout: added });
      await expect(saveStoreDraft(client, ctx, added)).rejects.toThrow("Upload this photo to your store first.");
      await expect(publishStoreDraft(client, ctx, {})).rejects.toThrow("Upload this photo to your store first.");
      expect(calls.some((call) => call.op === "upsert")).toBe(false);
      expect(rpc).not.toHaveBeenCalled();

      await saveStoreDraft(client, ctx, input(makeSection("promo_banner", "a", { imageUrl: photo })));
      expect(calls.some((call) => call.op === "upsert")).toBe(true);
    });
  });

  it("publishes through the RPC with tenant-scoped arguments", async () => {
    const stored = { layout: storeLayoutSchema.parse({ sections: [] }), footer: DEFAULT_FOOTER_CONFIG, featuredProductIds: [] };
    const { client, rpc } = fakeSupabase({ draft_layout: stored, draft_updated_at: "2026-11-20T10:00:00.000Z" });
    await publishStoreDraft(client, ctx, { expectedDraftUpdatedAt: "2026-11-20T10:00:00.000Z" });
    expect(rpc).toHaveBeenCalledWith("publish_storefront_layout", expect.objectContaining({ p_organization_id: org, p_expected_draft_updated_at: "2026-11-20T10:00:00.000Z" }));
  });

  it("will not publish when there is no draft", async () => {
    const { client } = fakeSupabase({ draft_layout: null });
    await expect(publishStoreDraft(client, ctx, {})).rejects.toThrow(/no changes/);
  });
});

describe("draft preview", () => {
  const settings: StorefrontPreviewSettings = {
    storeName: "Kala", logoUrl: null, accentColor: "#E11D48", seoTitle: null, seoDescription: null,
    featuredProductIds: [], slides: [], workspace: "kala", footer: DEFAULT_FOOTER_CONFIG, marketplace: false, whatsappPhone: "9876543210",
  };

  it("renders the marketplace layout with draft tokens even when the env flag is off", () => {
    const layout = storeLayoutSchema.parse({ tokens: { accent: "#16a34a" }, sections: [], whatsappButton: { enabled: true } });
    const store = buildStorefrontPreview({ settings, products: [], categories: [], bundles: [], drafts: { layout } });
    expect(store.marketplace).toBe(true);
    expect(store.layout?.tokens.accent).toBe("#16a34a");
    expect(store.accentColor).toBe("#16a34a");
    expect(store.whatsappPhone).toBe("9876543210");
  });

  it("keeps the classic payload when there is no draft layout", () => {
    const store = buildStorefrontPreview({ settings, products: [], categories: [], bundles: [] });
    expect(store.marketplace).toBe(false);
    expect(store.layout).toBeNull();
    expect(store.whatsappPhone).toBeNull();
  });
});

describe("legacy inventory tab redirects", () => {
  it("sends the moved tabs to the Store Builder", () => {
    const redirects = storeBuilderLegacyRedirects();
    expect(redirects.map((r) => [r.has[0].value, r.destination])).toEqual([
      ["storefront", "/dashboard/store-builder/customize"],
      ["covers", "/dashboard/store-builder/marketing"],
      ["coupons", "/dashboard/store-builder/marketing"],
    ]);
    expect(redirects.every((r) => r.source === "/dashboard/inventory" && r.permanent === false)).toBe(true);
  });
});
