import { describe, expect, it } from "vitest";
import type { CoverRecord } from "@/modules/storefront/cover-model";
import { DEFAULT_FOOTER_CONFIG } from "@/modules/storefront/footer";
import {
  buildStorefrontPreview,
  isPreviewModeMessage,
  isPreviewSelectMessage,
  isStorePreviewMessage,
  previewProduct,
  STORE_PREVIEW_MESSAGE,
  STORE_PREVIEW_MODE,
  STORE_PREVIEW_SELECT,
  type StorefrontPreviewSettings,
} from "@/modules/storefront/preview";
import { makeSection, normalizeStoreLayout, type LayoutSection } from "@/modules/storefront/layout/schema";
import type { StoreFacts } from "@/modules/storefront/pages/facts";
import type { ProductRecord } from "@/types/api";

const NOW = new Date("2026-10-26T10:00:00.000Z");

function cover(id: string, patch: Partial<CoverRecord> = {}): CoverRecord {
  return {
    id, name: null, imageUrl: `https://cdn.example/${id}.jpg`, imagePath: `${id}.jpg`, mobileImageUrl: null, mobileImagePath: null,
    title: id, subtitle: null, hook: null, description: null, ctaLabel: null, ctaHref: null, offerBadge: null, discountPercent: null,
    coverType: "homepage_hero", status: "PUBLISHED", textPosition: "left", overlayStrength: 40, textColor: "#ffffff",
    desktopFocal: { x: 50, y: 50 }, mobileFocal: { x: 50, y: 50 }, luminance: null, startsAt: null, endsAt: null,
    sourceAssetId: null, aiAssetId: null, festival: null, preset: null, sortOrder: 0, enabled: true, ...patch,
  };
}

function product(id: string, patch: Partial<ProductRecord> = {}): ProductRecord {
  return {
    id, name: id, sku: id.toUpperCase(), price: 100, weightGrams: 200, active: true, prepaidEnabled: true, codEnabled: true,
    codAdvancePercent: 0, onHand: 5, reserved: 0, optionValues: {}, variantPosition: 0, ...patch,
  };
}

function settings(patch: Partial<StorefrontPreviewSettings> = {}): StorefrontPreviewSettings {
  return {
    storeName: "Samanga", logoUrl: null, accentColor: "#E11D48", seoTitle: null, seoDescription: null,
    featuredProductIds: [], slides: [], workspace: "samanga", footer: DEFAULT_FOOTER_CONFIG, ...patch,
  };
}

describe("storefront preview payload", () => {
  it("shows only the covers the live store would show, in display order", () => {
    const store = buildStorefrontPreview({
      settings: settings({
        slides: [
          cover("archived", { status: "ARCHIVED", sortOrder: 0 }),
          cover("second", { sortOrder: 2 }),
          cover("draft", { status: "DRAFT", sortOrder: 1 }),
          cover("disabled", { enabled: false }),
          cover("scheduled", { startsAt: "2026-11-01T00:00:00.000Z" }),
          cover("expired", { endsAt: "2026-10-01T00:00:00.000Z" }),
          cover("first", { sortOrder: 1 }),
        ],
      }),
      products: [],
      categories: [],
      bundles: [],
      now: NOW,
    });
    expect(store.slides.map((slide) => slide.id)).toEqual(["first", "second"]);
  });

  it("applies unsaved drafts and falls back to saved values when a draft is blank", () => {
    const theme = { version: 1 as const, secondaryColor: "#0f766e", font: "manrope" as const };
    const store = buildStorefrontPreview({
      settings: settings(),
      products: [],
      categories: [],
      bundles: [],
      drafts: { storeName: "  ", accentColor: "#1d4ed8", theme, footer: { ...DEFAULT_FOOTER_CONFIG, enabled: false } },
    });
    expect(store.storeName).toBe("Samanga");
    expect(store.accentColor).toBe("#1d4ed8");
    expect(store.theme).toEqual(theme);
    expect(store.footer).toBeNull();
  });

  it("keeps the live store layout and autoplay setting", () => {
    const store = buildStorefrontPreview({
      settings: settings({ marketplace: false, coverAutoplay: true }),
      products: [],
      categories: [],
      bundles: [],
    });
    expect(store.marketplace).toBe(false);
    expect(store.coverAutoplay).toBe(true);
    expect(store.published).toBe(true);
  });

  it("carries the saved delivery charges", () => {
    const delivery = { version: 1 as const, charge: 60, freeAbove: 999, codFee: 40 };
    const store = buildStorefrontPreview({ settings: settings({ delivery }), products: [], categories: [], bundles: [] });
    expect(store.delivery).toEqual(delivery);
  });

  it("drops compare-at prices that are not above the price, like the public catalog", () => {
    expect(previewProduct(product("a", { price: 500, compareAtPrice: 400 }))).toMatchObject({ compareAtPrice: null, discountPercent: null });
    expect(previewProduct(product("b", { price: 750, compareAtPrice: 1000 }))).toMatchObject({ compareAtPrice: 1000, discountPercent: 25 });
    expect(previewProduct(product("c", { onHand: 0 }))).toMatchObject({ inStock: false, returnAvailable: true });
  });

  it("orders featured products as selected and keeps them out of best sellers", () => {
    const store = buildStorefrontPreview({
      settings: settings({ featuredProductIds: ["c", "missing", "a"] }),
      products: [product("a", { bestSeller: true }), product("b", { bestSeller: true }), product("c")],
      categories: [
        { id: "cat-1", name: "Apparel", slug: "apparel", active: true },
        { id: "cat-2", name: "Hidden", slug: "hidden", active: false },
      ],
      bundles: [],
    });
    expect(store.products.featured?.map((item) => item.id)).toEqual(["c", "a"]);
    expect(store.products.bestSellers?.map((item) => item.id)).toEqual(["b"]);
    const page = { kind: "custom" as const, slug: "sale", content: { title: "Sale", sections: [], seoTitle: "", seoDescription: "", showInFooter: false, noindex: false } };
    const onPage = buildStorefrontPreview({ settings: settings({ featuredProductIds: ["a"] }), products: [product("a", { bestSeller: true })], categories: [], bundles: [], drafts: { page } });
    expect(onPage.products.bestSellers?.map((item) => item.id)).toEqual(["a"]);
    expect(store.categories.map((category) => category.id)).toEqual(["cat-1"]);
  });

  it("shows one card per group, like the live store", () => {
    const group = { id: "tee", name: "Tee", options: [{ name: "Size", values: ["S", "M", "L", "XL"] }] };
    const size = (value: string, variantPosition: number, patch: Partial<ProductRecord> = {}) =>
      product(`tee-${value}`, { group, optionValues: { Size: value }, variantPosition, ...patch });
    const tops = "11111111-1111-4111-8111-111111111111";
    const layout = normalizeStoreLayout({ sections: [makeSection("collection", "col", { categoryId: tops, limit: 2 })] });
    const store = buildStorefrontPreview({
      settings: settings({ featuredProductIds: ["tee-L", "mug", "tee-M"] }),
      // Newest first, as the dashboard loads them.
      products: [
        size("L", 2, { categoryIds: [tops], bestSeller: true }),
        product("mug", { categoryIds: [tops], bestSeller: true }),
        size("M", 1, { categoryIds: [tops], imageUrls: ["m.jpg"] }),
        size("S", 0, { categoryIds: [tops], onHand: 0 }),
        product("cap", { bestSeller: true, categoryIds: [tops] }),
        product("solo", { group: { id: "solo", name: "Solo", options: group.options }, optionValues: { Size: "S" } }),
      ],
      productTotal: 120,
      categories: [{ id: tops, name: "Tops", slug: "tops", active: true }],
      bundles: [{ id: "set", name: "Set", pricingMode: "PERCENT", priceValue: 10, published: true, sortOrder: 0, items: [{ productId: "tee-L", quantity: 1 }, { productId: "mug", quantity: 1 }] }],
      drafts: { layout },
    });
    expect(store.products.items.map((item) => item.id)).toEqual(["tee-M", "mug", "cap", "solo"]);
    expect(store.products.total).toBe(118);
    expect(store.products.items[0].group).toMatchObject({ id: "tee", name: "Tee", options: [{ name: "Size", values: ["S", "M", "L"] }] });
    expect(store.products.items[0].group?.variants.map((variant) => variant.id)).toEqual(["tee-S", "tee-M", "tee-L"]);
    expect(store.products.items[0].bestSeller).toBe(true);
    expect(store.products.items[3]).not.toHaveProperty("group");
    expect(store.products.featured?.map((item) => item.id)).toEqual(["tee-L", "mug"]);
    expect(store.products.featured?.[0].imageUrls).toEqual(["m.jpg"]);
    expect(store.products.bestSellers?.map((item) => item.id)).toEqual(["cap"]);
    expect(store.sectionProducts?.col.map((item) => item.id)).toEqual(["tee-M", "mug"]);
    expect(store.bundles?.[0].components[0].product).toMatchObject({ id: "tee-L", name: "Tee - L" });
    expect(store.products.items[3].name).toBe("Solo - S");
    expect(store.bundles?.[0].components[0].product).not.toHaveProperty("group");
    expect(store.bundles?.[0].components[0].product.imageUrls).toEqual(["m.jpg"]);
  });

  it("keeps a sold-out product pinned to a video, and says the group is in stock", () => {
    const [s, m] = ["11111111-1111-4111-8111-000000000001", "11111111-1111-4111-8111-000000000002"];
    const group = { id: "tee", name: "Tee", options: [{ name: "Size", values: ["S", "M"] }] };
    const layout = normalizeStoreLayout({ sections: [makeSection("video_shopping", "vid", { videos: [{ url: "https://youtu.be/aaaaaaaaaaa", caption: "", productIds: [s] }] })] });
    const store = buildStorefrontPreview({
      settings: settings(),
      products: [product(s, { group, optionValues: { Size: "S" }, onHand: 0 }), product(m, { group, optionValues: { Size: "M" }, variantPosition: 1, lowStockThreshold: 9 })],
      categories: [], bundles: [], drafts: { layout },
    });
    expect(store.sectionProducts?.vid).toMatchObject([{ id: s, inStock: false, group: { inStock: true, optionCount: 1 } }]);
    expect(store.products.items[0]).toMatchObject({ id: m, lowStockThreshold: 9 });
  });

  it("never uses a product shoppers can't see, not even its photo in a group", () => {
    const group = { id: "tee", name: "Tee", options: [{ name: "Size", values: ["S", "M"] }] };
    const lamps = { id: "cat", name: "Lamps", slug: "lamps", active: true };
    const layout = normalizeStoreLayout({ sections: [makeSection("photo_strip", "strip")] });
    const photo = (name: string) => ({ imageUrls: [name], categoryIds: ["cat"] });
    const store = buildStorefrontPreview({
      settings: settings(),
      products: [
        product("hidden", { ...photo("hidden.jpg"), storeVisible: false }),
        product("inactive", { ...photo("inactive.jpg"), active: false }),
        product("s", { ...photo("s.jpg"), group, optionValues: { Size: "S" }, storeVisible: false }),
        product("m", { group, optionValues: { Size: "M" }, variantPosition: 1 }),
        product("mug", photo("mug.jpg")),
      ],
      productTotal: 5,
      categories: [lamps],
      bundles: [],
      drafts: { layout },
    });
    expect(store.products.items.map((item) => item.id)).toEqual(["m", "mug"]);
    expect(store.products.total).toBe(2);
    expect(store.sectionProducts?.auto.map((item) => item.id)).toEqual(["mug"]);
    expect(store.categories).toEqual([expect.objectContaining({ id: "cat", photoUrl: "mug.jpg" })]);
  });

  it("hides bundles the live store would hide", () => {
    const bundle = (id: string, items: Array<{ productId: string; quantity: number }>, published = true) => ({
      id, name: id, pricingMode: "PERCENT" as const, priceValue: 10, published, sortOrder: 0, items,
    });
    const store = buildStorefrontPreview({
      settings: settings(),
      products: [product("a"), product("b"), product("low", { onHand: 1 })],
      categories: [],
      bundles: [
        bundle("ok", [{ productId: "a", quantity: 1 }, { productId: "b", quantity: 2 }]),
        bundle("draft", [{ productId: "a", quantity: 1 }, { productId: "b", quantity: 1 }], false),
        bundle("short-stock", [{ productId: "a", quantity: 1 }, { productId: "low", quantity: 2 }]),
        bundle("not-visible", [{ productId: "a", quantity: 1 }, { productId: "gone", quantity: 1 }]),
      ],
    });
    expect(store.bundles?.map((item) => item.id)).toEqual(["ok"]);
    expect(store.bundles?.[0].total).toBe(270);
  });
});

describe("storefront preview of pages", () => {
  const [a, b, c] = [1, 2, 3].map((n) => `11111111-1111-4111-8111-00000000000${n}`);
  const input = { products: [product(a), product(b), product(c)], categories: [], bundles: [] };
  const facts: StoreFacts = {
    contact: { whatsapp: "9876543210", phone: "9876543210", email: "hello@samanga.example", addressLines: ["Kochi"] },
    delivery: { version: 1, charge: 60, freeAbove: null, codFee: 0 }, cod: "all", prepaid: "all", codAdvance: false, onlinePayment: false, returnsPolicy: false,
  };
  const page = (sections: LayoutSection[]) => ({
    kind: "custom" as const, slug: "sale", content: { title: "Sale", sections, seoTitle: "", seoDescription: "", showInFooter: false, noindex: false },
  });
  const layout = normalizeStoreLayout({ sections: [makeSection("featured_products", "picks", { productIds: [a] }), makeSection("faq", "faq")] })!;

  it("has the live store's page links", () => {
    const pageLinks = [{ slug: "about", title: "About us", showInFooter: true }, { slug: "sale", title: "Sale", showInFooter: false }];
    const store = buildStorefrontPreview({ ...input, settings: settings({ pageLinks }) });
    expect(store.pageSlugs).toEqual(["about", "sale"]);
    expect(store.footer?.pages).toEqual([{ label: "About us", href: "/store/samanga/pages/about" }]);
    const plain = buildStorefrontPreview({ ...input, settings: settings() });
    expect(plain).toMatchObject({ pageSlugs: [], page: null, facts: null, footer: { pages: [] } });
  });

  it("shows a draft page with its own featured products and always in the marketplace look", () => {
    const draft = page([makeSection("featured_products", "own", { productIds: [c, "11111111-1111-4111-8111-000000000009", b, c] })]);
    const store = buildStorefrontPreview({ ...input, settings: settings({ marketplace: false, featuredProductIds: [a] }), drafts: { layout, page: draft }, facts });
    expect(store).toMatchObject({ marketplace: true, page: draft, layout, facts: null });
    expect(store.sectionProducts).toEqual({ own: [expect.objectContaining({ id: c }), expect.objectContaining({ id: b })] });
    expect(store.products.featured?.map((item) => item.id)).toEqual([a]);
    const bare = buildStorefrontPreview({ ...input, settings: settings({ marketplace: false, featuredProductIds: [a] }), drafts: { page: page([makeSection("featured_products", "own")]) } });
    expect(bare).toMatchObject({ marketplace: true, layout: null, sectionProducts: { own: [] } });
  });

  it("carries only the facts its sections show", () => {
    const contact = page([makeSection("contact_details", "contact", { showPhone: false })]);
    expect(buildStorefrontPreview({ ...input, settings: settings(), drafts: { page: contact }, facts }).facts).toEqual({ ...facts, contact: { ...facts.contact, phone: null } });
    const home = buildStorefrontPreview({ ...input, settings: settings(), drafts: { layout }, facts });
    expect(home.facts).toEqual({ ...facts, contact: { whatsapp: null, phone: null, email: null, addressLines: [] } });
    expect(home.sectionProducts).toEqual({});
    expect(buildStorefrontPreview({ ...input, settings: settings(), drafts: { layout } }).facts).toBeNull();
  });
});

describe("storefront preview messages", () => {
  it("accepts only well-formed preview payloads", () => {
    const store = buildStorefrontPreview({ settings: settings(), products: [], categories: [], bundles: [] });
    expect(isStorePreviewMessage({ type: STORE_PREVIEW_MESSAGE, store })).toBe(true);
    expect(isStorePreviewMessage({ type: "other", store })).toBe(false);
    expect(isStorePreviewMessage({ type: STORE_PREVIEW_MESSAGE, store: { storeName: "x" } })).toBe(false);
    expect(isStorePreviewMessage(null)).toBe(false);
    expect(isStorePreviewMessage("postbus:store-preview")).toBe(false);
  });

  it("accepts only well-formed mode messages", () => {
    const type = STORE_PREVIEW_MODE;
    expect(type).toBe("postbus:store-preview-mode");
    for (const good of [{ edit: true, selectedId: "hero" }, { edit: false, selectedId: null }]) expect(isPreviewModeMessage({ type, ...good })).toBe(true);
    for (const bad of [{}, { edit: true }, { edit: "yes", selectedId: null }, { edit: true, selectedId: 4 }]) expect(isPreviewModeMessage({ type, ...bad })).toBe(false);
    for (const bad of [null, "x", { type: "other", edit: true, selectedId: null }]) expect(isPreviewModeMessage(bad)).toBe(false);
  });

  it("accepts only well-formed selections", () => {
    const type = STORE_PREVIEW_SELECT;
    expect(type).toBe("postbus:store-preview-select");
    for (const target of [{ area: "section", id: "hero" }, { area: "header" }, { area: "footer" }]) expect(isPreviewSelectMessage({ type, target })).toBe(true);
    for (const target of [undefined, null, "header", {}, { area: "sidebar" }, { area: "section" }, { area: "section", id: "" }, { area: "section", id: 4 }]) expect(isPreviewSelectMessage({ type, target })).toBe(false);
    for (const bad of [null, "x", { type: "other", target: { area: "header" } }]) expect(isPreviewSelectMessage(bad)).toBe(false);
  });
});
