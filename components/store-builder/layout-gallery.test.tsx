// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionGlobalConfig } from "motion/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { LayoutGallery, sectionsToFill } from "@/components/store-builder/layout-gallery";
import { lookOf, WireBlock } from "@/components/store-builder/layout-wireframe";
import { thumbColors } from "@/components/store-builder/theme-tokens";
import { hiddenSections } from "@/components/storefront/section-content";
import type { StorePayload } from "@/components/storefront/store-types";
import type { StoreBuilderState, StoreDraft } from "@/modules/storefront/builder";
import { DEFAULT_FOOTER_CONFIG } from "@/modules/storefront/footer";
import { contrastRatio } from "@/modules/storefront/layout/contrast";
import { applyLayoutPreset, findLayout, recommendLayouts, STORE_LAYOUTS, type LayoutBlock } from "@/modules/storefront/layout/layouts";
import { defaultSections, makeSection, normalizeStoreLayout, SECTION_LABELS, SECTION_SETTINGS, SECTION_TYPES, storeLayoutSchema, type LayoutSection, type SectionType, type StoreLayout } from "@/modules/storefront/layout/schema";
import { findTheme, STORE_THEMES } from "@/modules/storefront/layout/themes";

const push = vi.hoisted(() => vi.fn());
/** The stores the preview was given, render by render. */
const shown = vi.hoisted(() => ({ list: [] as StorePayload[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/store-builder/parts", () => ({ StorefrontPreviewPane: ({ store }: { store: StorePayload }) => { shown.list.push(store); return null; } }));

MotionGlobalConfig.skipAnimations = true;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const product = (n: number, photo: boolean) => ({ id: uuid(n), name: `Product ${n}`, sku: `P${n}`, publicSlug: `p-${n}`, price: 100, weightGrams: 1, active: true, storeVisible: true, onHand: 5, reserved: 0, imageUrls: photo ? [`/p${n}.jpg`] : [], categoryIds: [], optionValues: {}, variantPosition: 0, prepaidEnabled: true, codEnabled: true });
const cover = { id: "c", imageUrl: "/cover.jpg", status: "PUBLISHED", enabled: true, startsAt: null, endsAt: null, sortOrder: 0 };
const BRAND = { accent: "#0369a1", secondary: "#f59e0b" };

let host: HTMLDivElement;
let root: Root;
let saves: StoreDraft[];
let answers: Record<string, unknown>;

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].findLast((item) => (item.getAttribute("aria-label") ?? item.textContent) === label);
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 0)); });
const click = async (label: string) => { await act(async () => button(label)!.click()); await settle(); };
const card = (name: string) => [...host.querySelectorAll("li")].find((item) => item.querySelector("h3")?.textContent === name)!;
const cards = () => [...host.querySelectorAll("li h3")].map((title) => title.textContent);
const apply = async (name: string) => { await act(async () => [...card(name).querySelectorAll("button")].find((item) => /^(Apply|Reapply)$/.test(item.textContent!))!.click()); await settle(); };
const dialog = () => document.querySelector<HTMLElement>("[role=dialog]")!;
const row = (type: SectionType) => [...dialog().querySelectorAll("ol li")].find((item) => item.textContent!.includes(SECTION_LABELS[type].label))?.textContent ?? "";
const isOn = (label: string) => button(label)!.getAttribute("aria-checked");
const swatches = () => [...dialog().querySelectorAll("dl > div")].map((side) => `${side.querySelector("dt")!.textContent}: ${side.querySelector("[role=img]")!.getAttribute("aria-label")} ${side.querySelector("dd > span:last-child")!.textContent}`);

async function open({ sections = defaultSections(), photos = true, live = false, category = null as string | null, products = 4 } = {}) {
  const layout = normalizeStoreLayout({ themeId: "aurum", tokens: { ...findTheme("aurum").tokens, ...BRAND }, sections })!;
  answers = {
    "/api/v1/me": { role: "OWNER" },
    "/api/v1/inventory/storefront": { storeName: "Demo", logoUrl: null, accentColor: BRAND.accent, seoTitle: null, seoDescription: null, featuredProductIds: [], slides: live ? [cover] : [], workspace: "demo", footer: DEFAULT_FOOTER_CONFIG, published: true, storeUrl: "#" },
    "/api/v1/inventory/storefront/builder": { draft: { layout, footer: DEFAULT_FOOTER_CONFIG, featuredProductIds: [] }, draftUpdatedAt: "s1", publishedLayout: null, publishedAt: null, hasUnpublishedChanges: true, businessCategory: category },
    "/api/v1/inventory/categories": [],
    "/api/v1/inventory/bundles": [],
    "/api/v1/products": { items: Array.from({ length: products }, (_, i) => product(i + 1, photos)), page: 1, pageSize: 100, total: products },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><LayoutGallery /></QueryClientProvider>));
  await settle();
  return layout;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  saves = [];
  shown.list = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.split("?")[0];
    if (init?.method === "PUT") {
      saves.push(JSON.parse(init.body as string));
      return Response.json({ success: true, data: { ...(answers["/api/v1/inventory/storefront/builder"] as StoreBuilderState), draft: saves.at(-1) }, errors: [] });
    }
    return path in answers ? Response.json({ success: true, data: answers[path], errors: [] }) : Response.json({ success: false, message: "No", errors: [] }, { status: 500 });
  }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the list", () => {
  it.each([null, "electronics", "jewellery"])("starts with the premium layouts, then keeps the order for %s", async (category) => {
    await open({ category });
    const order = recommendLayouts(category);
    expect(cards()).toEqual([...order.filter((layout) => layout.premium), ...order.filter((layout) => !layout.premium)].map((layout) => layout.name));
    expect(cards().slice(0, 6).sort()).toEqual(["Cinema", "Living", "Maison", "Runway", "Spotlight", "Utsav"]);
  });

  it("has a Premium filter with 6", async () => {
    await open();
    await click("Premium 6");
    expect(cards()).toHaveLength(6);
    expect(cards()).toContain("Utsav");
    await click("All layouts 17");
    expect(cards()).toHaveLength(17);
  });
});

describe("the drawings", () => {
  const options = (type: SectionType, key: string) => (z.toJSONSchema(SECTION_SETTINGS[type], { io: "input", unrepresentable: "any" }).properties![key] as { enum: string[] }).enum;
  const STYLED: Partial<Record<SectionType, [setting: string, block: string]>> = { hero: ["style", "style"], category_grid: ["style", "style"], video_shopping: ["layout", "style"], featured_products: ["display", "display"], best_sellers: ["display", "display"], countdown: ["style", "style"] };
  const blocks = SECTION_TYPES.flatMap((type) => {
    const [setting, key] = STYLED[type] ?? [];
    return setting && key ? options(type, setting).map((value) => ({ type, [key]: value }) as LayoutBlock) : [{ type } as LayoutBlock];
  });

  it("are different for every block type and style", () => {
    expect(blocks.length).toBe(7 + 5 + 2 + 3 + 2 + 2 + SECTION_TYPES.length - 6);
    const look = lookOf(findTheme("aurum").tokens);
    const drawn = blocks.map((block) => renderToStaticMarkup(<WireBlock block={block} look={look} />));
    expect(new Set(drawn).size).toBe(blocks.length);
  });

  it("of a premium layout has the colours it brings, and of another one those of the store", async () => {
    await open();
    const colours = (name: string) => card(name).querySelector<HTMLElement>("[aria-hidden][style*='--brand']")!.style.getPropertyValue("--brand");
    expect(colours("Maison")).toBe(findTheme("maison").tokens.accent);
    expect(colours("Minimal")).toBe(BRAND.accent);
  });

  it.each(STORE_THEMES.map((theme) => [theme.id, theme.tokens] as const))("the store name on a small picture of %s can be read", (_, tokens) => {
    const { bar, ink, card: cards_ } = thumbColors(tokens);
    // A light store's bar is white, partly see-through.
    expect(contrastRatio(ink, bar.startsWith("#") ? bar : tokens.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(ink, cards_)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("the preview", () => {
  it("shows the store's own products in the new layout, in motion, and Apply saves exactly that", async () => {
    const before = await open();
    expect(before.motion).toBe("off");
    await click("Preview the Runway layout");
    const store = shown.list.at(-1)!;
    expect(store.products.items.map((item) => item.name)).toContain("Product 1");
    expect(store.layout).toMatchObject({ layoutId: "runway", themeId: "runway", motion: "lively", tokens: findTheme("runway").tokens });
    await click("Keep my brand colours");
    const kept = shown.list.at(-1)!.layout!;
    expect(kept.tokens).toEqual({ ...findTheme("runway").tokens, ...BRAND });
    await click("Apply Runway");
    expect(isOn("Keep my brand colours")).toBe("true");
    await click("Apply to draft");
    expect(saves.map(({ layout }) => layout)).toEqual([JSON.parse(JSON.stringify(kept))]);
    expect(push).toHaveBeenCalledWith("/dashboard/store-builder/customize");
  });

  it("gives the keyboard back to what opened each window", async () => {
    await open();
    const press = async (item: HTMLElement) => { await act(async () => { item.focus(); item.click(); }); await settle(); };
    const escape = async () => { await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))); await settle(); };
    const picture = button("Preview the Cinema layout")!;
    await press(picture);
    await press(button("Apply Cinema")!);
    await escape();
    expect(document.activeElement).toBe(button("Apply Cinema"));
    await escape();
    expect(document.activeElement).toBe(picture);
  });

  it("of an older layout has no look options", async () => {
    await open();
    await click("Preview the Minimal layout");
    expect(button("Use the matching colours and fonts")).toBeUndefined();
    expect(shown.list.at(-1)!.layout).toMatchObject({ layoutId: "minimal", themeId: "aurum", motion: "off" });
  });
});

describe("the apply window of a premium layout", () => {
  it("takes the matching look unless that is turned off, and shows the colours side by side", async () => {
    const before = await open();
    await apply("Maison");
    const { tokens } = findTheme("maison");
    expect(isOn("Use the matching colours and fonts")).toBe("true");
    expect(isOn("Keep my brand colours")).toBe("false");
    expect(button("Keep my brand colours")!.disabled).toBe(false);
    expect(swatches()[0]).toContain(`Current: Colours: Accent ${BRAND.accent}`);
    expect(swatches()[1]).toBe(`New: Colours: Accent ${tokens.accent}, Secondary ${tokens.secondary}, Background ${tokens.background}, Text ${tokens.ink} Playfair Display and Manrope`);
    expect(dialog().textContent).toContain("Your colours and fonts change to match.");
    expect(dialog().textContent).not.toContain("stay the same");
    expect(dialog().textContent).toContain("Nothing you wrote is deleted");

    await click("Keep my brand colours");
    expect(swatches()[1]).toContain(`Accent ${BRAND.accent}, Secondary ${BRAND.secondary}, Background ${tokens.background}`);

    await click("Use the matching colours and fonts");
    expect(button("Keep my brand colours")!.disabled).toBe(true);
    expect(swatches()[1].replace("New", "Current")).toBe(swatches()[0]);
    expect(dialog().textContent).toContain("Your colours and fonts stay the same.");
    await click("Apply to draft");
    expect(saves[0].layout).toMatchObject({ layoutId: "maison", themeId: "aurum", motion: "lively", tokens: before.tokens });
  });

  it("starts from the usual choices again for the next layout", async () => {
    await open();
    await apply("Maison");
    await click("Use the matching colours and fonts");
    await click("Cancel");
    await apply("Cinema");
    expect(isOn("Use the matching colours and fonts")).toBe("true");
  });

  it("marks what stays hidden, by what is missing", async () => {
    await open({ photos: false });
    await apply("Cinema");
    expect(row("photo_strip")).toContain("Add photos after");
    expect(row("tile_mosaic")).toContain("Add photos after");
    expect(row("featured_products")).toContain("Add photos after");
    // Photos would not make words appear.
    expect(row("scrolling_words")).toContain("Fill in after");
    for (const type of ["hero", "catalog"] as const) expect(row(type)).not.toContain("after");
  });

  it("marks nothing that the store's photos and the seller's sections already fill", async () => {
    const steps = ["One", "Two"].map((title) => ({ imageUrl: "/s.jpg", imageAlt: "", title, body: "" }));
    await open({ sections: [...defaultSections(), makeSection("story_steps", "story", { steps })] });
    await apply("Maison");
    expect(row("story_steps")).not.toContain("after");
    expect(row("product_spotlight")).not.toContain("after");
    await click("Cancel");
    await apply("Living");
    expect(row("tile_mosaic")).not.toContain("after");
    expect(row("shop_look")).toContain("Add photos after");
    expect(row("before_after")).toContain("Add photos after");
  });

  it("marks nothing while the products could not be read, and says so", async () => {
    await open();
    delete answers["/api/v1/products"];
    await apply("Living");
    expect(dialog().textContent).not.toMatch(/Add photos after|Fill in after/);
    expect(dialog().querySelector("[role=status]")!.textContent).toContain("could not be read");
  });

  it("says that a live cover won’t show", async () => {
    await open({ live: true });
    await apply("Cinema");
    expect(dialog().textContent).toContain("Your live cover won’t show in this layout.");
  });

  it("does not mention covers to a store without a live one", async () => {
    await open();
    await apply("Cinema");
    expect(dialog().textContent).not.toMatch(/cover/i);
  });
});

it("an older layout keeps its window", async () => {
  await open({ live: true, photos: false });
  await apply("Brand story");
  expect(dialog().textContent).toContain("Your theme, colours and fonts stay the same, and customers keep seeing your current store until you publish. Nothing you wrote is deleted");
  expect(button("Use the matching colours and fonts")).toBeUndefined();
  expect(dialog().querySelector("dl")).toBeNull();
  expect(dialog().textContent).not.toMatch(/won’t show|Add photos after/);
  expect(row("rich_text")).toContain("Fill in after");
  await click("Apply to draft");
  expect(saves[0].layout).toMatchObject({ layoutId: "brand-story", themeId: "aurum", motion: "off" });
});

describe("what a premium layout would not show yet", () => {
  const payload = (sections: LayoutSection[], over: object = {}) => ({ layout: { sections } as unknown as StoreLayout, categories: [], featuredProductIds: [], products: { items: [{ id: "a", imageUrls: [] }], featured: [], total: 1 }, sectionProducts: {}, ...over }) as unknown as StorePayload;
  const look = { ...makeSection("shop_look", "look"), settings: { title: "", imageUrl: "/look.jpg", imageAlt: "", points: [{ id: "", x: 1, y: 1, productId: "far" }] } } as LayoutSection;

  it("is not sure about a product that was not read", () => {
    expect(hiddenSections(payload([look]))).toEqual(new Map([["look", "other"]]));
    expect(hiddenSections(payload([look], { products: { items: [], featured: [], total: 300 } })).size).toBe(0);
  });

  it("counts a list with only the product of the spotlight above it as empty, which photos don't change", () => {
    const { sections } = applyLayoutPreset(null, findLayout("spotlight")!);
    const one = { id: "a", name: "A", imageUrls: ["/a.jpg"] };
    const hidden = hiddenSections(payload(sections, { products: { items: [one], featured: [], total: 1 }, sectionProducts: { auto: [one] } }));
    const of = (type: SectionType) => hidden.get(sections.find((section) => section.type === type)!.id);
    expect([of("product_spotlight"), of("featured_products"), of("story_steps")]).toEqual([undefined, "other", "photos"]);
  });

  it("covers every section that premium layouts use", () => {
    const types = new Set(STORE_LAYOUTS.filter((layout) => layout.premium).flatMap((layout) => layout.blocks.map((block) => block.type)));
    const always: SectionType[] = ["hero", "catalog", "countdown"];
    const hidden = hiddenSections(payload([...types].map((type) => makeSection(type, `s-${type}`))));
    expect([...hidden.keys()].sort()).toEqual([...types].filter((type) => !always.includes(type)).map((type) => `s-${type}`).sort());
  });
});

describe("what an older layout still needs from the merchant", () => {
  const preset = { ...findLayout("minimal")!, blocks: [{ type: "testimonials" as const }, { type: "catalog" as const }], needsContent: ["testimonials" as const] };
  const review = { name: "Asha", quote: "Lovely", rating: 5, location: "" };
  const withReviews = (...items: Array<typeof review>) => storeLayoutSchema.parse({ sections: [makeSection("testimonials", "reviews", { items })] });

  it("asks for reviews until one can be shown to shoppers", () => {
    const sample = { ...review, name: "Customer", quote: "Lovely quality and quick delivery!" };
    for (const layout of [null, withReviews(), withReviews(sample), withReviews({ ...review, quote: "" })]) {
      expect(sectionsToFill(layout, preset)).toEqual(["testimonials"]);
    }
    expect(sectionsToFill(withReviews(sample, review), preset)).toEqual([]);
  });
});
