import { describe, expect, it } from "vitest";
import { AUTO_PRODUCTS, completeSteps, completeTestimonials, completeTiles, FESTIVE_TEXT, isSampleReview, needsAutoProducts, pickAutoProducts, withAutoProducts } from "./premium";
import { makeSection, normalizeSections, normalizeStoreLayout, SECTION_LABELS, SECTION_TYPES, SINGLETON_SECTIONS, storeLayoutSchema, type LayoutSection, type SectionType } from "./schema";

const uuid = "00000000-0000-4000-8000-000000000001";
const photo = "https://cdn.example/a.jpg";
const saved = <T extends SectionType>(type: T, settings: unknown) => normalizeSections([{ id: "a", type, settings }])[0].settings as LayoutSection<T>["settings"];

describe("saved settings for motion and looks", () => {
  it("a design saved before them loads as it was, with motion off", () => {
    const before = {
      themeId: "aurum",
      layoutId: "lookbook",
      tokens: { accent: "#123456", font: "inter", density: "compact" },
      sections: [
        { id: "h", type: "hero", visible: true, settings: { title: "Hi", subtitle: "", ctaLabel: "", style: "split", imageUrl: "" } },
        { id: "f", type: "featured_products", visible: false, settings: { title: "Picks", display: "grid", productIds: [uuid] } },
        { id: "c", type: "countdown", visible: true, settings: { eyebrow: "Drop", title: "Soon", body: "", endsAt: "2026-12-31T00:00:00Z", ctaLabel: "Go", ctaHref: "/sale" } },
        { id: "catalog", type: "catalog", visible: true, settings: { title: "All products" } },
      ],
    };
    const layout = normalizeStoreLayout(before)!;
    expect(layout).toMatchObject({ themeId: "aurum", layoutId: "lookbook", motion: "off" });
    expect(layout.tokens).toMatchObject({ ...before.tokens, scale: "standard" });
    const [hero, featured, countdown, catalog] = before.sections;
    expect(layout.sections).toEqual([
      { ...hero, settings: { ...hero.settings, photos: [] } },
      { ...featured, settings: { ...featured.settings, autoFill: false } },
      { ...countdown, settings: { ...countdown.settings, style: "standard", endsAtAuto: false } },
      catalog,
    ]);
  });

  it("marks a countdown's saved end date as automatic when it has seconds, unless the mark is saved too", () => {
    const [whole, seconds] = ["2027-08-20T10:15:00.000Z", "2027-08-20T10:15:42.317Z"];
    const load = (settings: object) => normalizeStoreLayout({ sections: [{ id: "c", type: "countdown", settings }] })!.sections[0].settings;
    expect(load({ endsAt: seconds })).toMatchObject({ endsAt: seconds, endsAtAuto: true });
    expect(load({ endsAt: whole })).toMatchObject({ endsAt: whole, endsAtAuto: false });
    expect(load({ endsAt: seconds, endsAtAuto: false })).toMatchObject({ endsAt: seconds, endsAtAuto: false });
    expect(load({ endsAt: whole, endsAtAuto: true })).toMatchObject({ endsAt: whole, endsAtAuto: true });
    for (const endsAt of [null, "soon", undefined]) expect(load({ endsAt, endsAtAuto: true })).toMatchObject({ endsAt: null, endsAtAuto: false });
  });

  it("loading a design again gives the same text, so an unchanged store has nothing to publish", () => {
    const once = (raw: unknown) => JSON.stringify(normalizeStoreLayout(raw));
    const saved: Array<Partial<Record<SectionType, unknown>>> = [{}, { countdown: { endsAt: "2027-08-20T10:15:42.317Z" } }, { countdown: { title: "Soon", endsAt: "2027-08-20T10:15:00.000Z" } }];
    for (const settings of saved) {
      const layout = once({ sections: SECTION_TYPES.map((type) => ({ id: type, type, visible: true, settings: settings[type] ?? {} })) });
      expect(JSON.parse(layout).sections).toHaveLength(SECTION_TYPES.length);
      expect(once(JSON.parse(layout))).toBe(layout);
    }
  });

  it("keeps known motion levels and scales, and falls back for others", () => {
    const parse = (motion: unknown, scale: unknown) => {
      const layout = storeLayoutSchema.parse({ motion, tokens: { scale }, sections: [] });
      return [layout.motion, layout.tokens.scale];
    };
    expect(parse("gentle", "display")).toEqual(["gentle", "display"]);
    expect(parse("lively", "standard")).toEqual(["lively", "standard"]);
    expect(parse("fast", "huge")).toEqual(["off", "standard"]);
    expect(parse(null, null)).toEqual(["off", "standard"]);
  });

  it("only true means that a spotlight's product was removed", () => {
    for (const [value, kept] of [[true, true], [false, false], ["yes", false], [undefined, false]]) expect(saved("product_spotlight", { productRemoved: value }).productRemoved).toBe(kept);
  });

  it("keeps the new styles of older sections", () => {
    expect(saved("hero", { style: "moving", photos: [{ url: photo, alt: "Saree" }] })).toMatchObject({ style: "moving", photos: [{ url: photo, alt: "Saree" }] });
    expect(saved("hero", { style: "duo" }).style).toBe("duo");
    expect(saved("featured_products", { display: "tall", autoFill: true })).toMatchObject({ display: "tall", autoFill: true });
    expect(saved("countdown", { style: "festive" }).style).toBe("festive");
    expect(saved("countdown", { style: "neon" }).style).toBe("standard");
  });
});

describe("the new sections", () => {
  const defaults = {
    photo_strip: ["Scrolling photo strip", { title: "", photos: [] }],
    scrolling_words: ["Big scrolling words", { words: [] }],
    product_spotlight: ["Product spotlight", { productId: null, productRemoved: false, title: "", body: "", imageUrl: "", imageAlt: "" }],
    before_after: ["Before and after", { title: "See the difference", beforeUrl: "", beforeAlt: "", beforeLabel: "Before", afterUrl: "", afterAlt: "", afterLabel: "After" }],
    shop_look: ["Shop the look", { title: "Shop the look", imageUrl: "", imageAlt: "", points: [] }],
    tile_mosaic: ["Tile mosaic", { title: "", tiles: [] }],
    story_steps: ["Story steps", { title: "", steps: [] }],
  } as const;

  it.each(Object.entries(defaults) as Array<[keyof typeof defaults, (typeof defaults)[keyof typeof defaults]]>)("%s starts empty, has its name, and can be used more than once", (type, [label, settings]) => {
    expect(makeSection(type).settings).toEqual(settings);
    expect(SECTION_LABELS[type].label).toBe(label);
    expect(SINGLETON_SECTIONS).not.toContain(type);
  });

  it("keeps half-written rows, because the seller is still typing", () => {
    expect(saved("story_steps", { steps: [{ title: "One" }] }).steps).toEqual([{ imageUrl: "", imageAlt: "", title: "One", body: "" }]);
    expect(saved("testimonials", { items: [{ name: "", quote: "" }] }).items).toEqual([{ name: "", quote: "", rating: 5, location: "" }]);
    expect(saved("hero", { photos: [{}] }).photos).toEqual([{ url: "", alt: "" }]);
    expect(saved("photo_strip", { photos: [{ alt: "Loom" }] }).photos).toEqual([{ url: "", alt: "Loom", href: "" }]);
    expect(saved("tile_mosaic", { tiles: [{ label: "Silk" }] }).tiles).toEqual([{ imageUrl: "", imageAlt: "", label: "Silk", href: "" }]);
    expect(saved("shop_look", { points: [{ id: "p1", x: 10, y: 20 }] }).points).toEqual([{ id: "p1", x: 10, y: 20, productId: null }]);
    expect(saved("scrolling_words", { words: ["Silk", ""] }).words).toEqual(["Silk", ""]);
  });

  it("stops every list at its limit", () => {
    const rows = Array.from({ length: 20 }, () => ({}));
    expect(saved("hero", { photos: rows }).photos).toHaveLength(5);
    expect(saved("photo_strip", { photos: rows }).photos).toHaveLength(12);
    expect(saved("shop_look", { points: rows }).points).toHaveLength(5);
    expect(saved("tile_mosaic", { tiles: rows }).tiles).toHaveLength(6);
    expect(saved("story_steps", { steps: rows }).steps).toHaveLength(5);
    const words = Array.from({ length: 9 }, (_, i) => `Word ${i}`);
    expect(saved("scrolling_words", { words }).words).toEqual(words.slice(0, 8));
  });

  it("leaves out what is not a row, without losing the rest of the section", () => {
    const step = { imageUrl: photo, imageAlt: "", title: "Weave", body: "By hand" };
    expect(saved("story_steps", { title: "How", steps: [null, "junk", [], step] })).toEqual({ title: "How", steps: [step] });
    expect(saved("scrolling_words", { words: [3, null, "Silk"] }).words).toEqual(["Silk"]);
    expect(saved("photo_strip", { title: "Loom", photos: "junk" })).toEqual({ title: "Loom", photos: [] });
  });

  it("keeps points inside the photo", () => {
    const point = (x: unknown, y: unknown) => {
      const [{ x: left, y: top }] = saved("shop_look", { points: [{ id: "p", x, y }] }).points;
      return [left, top];
    };
    expect(point(140, -5)).toEqual([100, 0]);
    expect(point(12.5, 100)).toEqual([12.5, 100]);
    expect(point("left", undefined)).toEqual([50, 50]);
    expect(saved("shop_look", { points: [{ id: "p", x: 1, y: 1, productId: uuid }, { id: "q", x: 1, y: 1, productId: "nope" }] }).points.map((p) => p.productId)).toEqual([uuid, null]);
  });

  it.each(["javascript:alert(1)", "data:image/svg+xml,boom", " JavaScript:alert(1)"])("never stores %s as a link or photo", (bad) => {
    const stored = [
      saved("hero", { photos: [{ url: bad }] }).photos[0].url,
      saved("photo_strip", { photos: [{ url: bad }] }).photos[0].url,
      saved("photo_strip", { photos: [{ url: photo, href: bad }] }).photos[0].href,
      saved("product_spotlight", { imageUrl: bad }).imageUrl,
      saved("before_after", { beforeUrl: bad }).beforeUrl,
      saved("before_after", { afterUrl: bad }).afterUrl,
      saved("shop_look", { imageUrl: bad }).imageUrl,
      saved("tile_mosaic", { tiles: [{ imageUrl: bad }] }).tiles[0].imageUrl,
      saved("tile_mosaic", { tiles: [{ href: bad }] }).tiles[0].href,
      saved("story_steps", { steps: [{ imageUrl: bad }] }).steps[0].imageUrl,
    ];
    expect(stored).toEqual(stored.map(() => ""));
  });
});

describe("what counts as finished", () => {
  const sample = { name: "Customer", quote: "Lovely quality and quick delivery!" };

  it("knows the sample review only by its exact words", () => {
    expect(isSampleReview(sample)).toBe(true);
    expect(isSampleReview({ ...sample, name: "Asha" })).toBe(false);
    expect(isSampleReview({ ...sample, quote: "Lovely quality and quick delivery" })).toBe(false);
  });

  it("shows reviews with a name and a quote, without the sample", () => {
    const real = { name: "Asha", quote: "Great", rating: 4 };
    expect(completeTestimonials([{ ...real, name: "" }, { ...sample, rating: 5 }, real, { ...real, quote: " " }])).toEqual([real]);
  });

  it("shows steps with a photo and a title, and tiles with a photo and a label", () => {
    const step = { imageUrl: photo, title: "Weave", body: "" };
    expect(completeSteps([step, { ...step, imageUrl: "" }, { ...step, title: " " }])).toEqual([step]);
    const tile = { imageUrl: photo, label: "Silk", href: "" };
    expect(completeTiles([{ ...tile, label: "" }, tile, { ...tile, imageUrl: "" }])).toEqual([tile]);
  });

  it("has neutral festive words", () => {
    expect(FESTIVE_TEXT).toEqual({ title: "Festive picks are here", ctaLabel: "Shop now" });
  });
});

describe("automatic products", () => {
  const tile = { imageUrl: photo, imageAlt: "", label: "Lamps", href: "" };
  it.each([
    ["a moving hero", makeSection("hero", "a", { style: "moving" }), true],
    ["a two-photo hero", makeSection("hero", "a", { style: "duo" }), true],
    ["another hero", makeSection("hero", "a", { style: "split" }), false],
    ["an empty photo strip", makeSection("photo_strip", "a"), true],
    ["a photo strip with only empty rows", makeSection("photo_strip", "a", { photos: [{ url: "", alt: "Lamp", href: "" }] }), true],
    ["a photo strip with photos", makeSection("photo_strip", "a", { photos: [{ url: photo, alt: "", href: "" }] }), false],
    ["a spotlight without a product", makeSection("product_spotlight", "a"), true],
    ["a spotlight with a product", makeSection("product_spotlight", "a", { productId: uuid }), false],
    ["a mosaic of unfinished tiles", makeSection("tile_mosaic", "a", { tiles: [{ ...tile, label: "" }] }), true],
    ["a mosaic with a finished tile", makeSection("tile_mosaic", "a", { tiles: [tile, { ...tile, imageUrl: "" }] }), false],
    ["featured products that fill themselves", makeSection("featured_products", "a", { autoFill: true }), true],
    ["featured products", makeSection("featured_products", "a"), false],
    ["a section that never falls back", makeSection("shop_look", "a"), false],
  ])("%s", (_, section, needed) => {
    expect(needsAutoProducts([section], 0)).toBe(needed);
    expect(needsAutoProducts([{ ...section, visible: false }], 0)).toBe(false);
  });

  it("a spotlight whose product is gone falls back too", () => {
    const section = makeSection("product_spotlight", "a", { productId: uuid });
    const auto = (found: object[]) => withAutoProducts<{ imageUrls: string[] }>({ a: found as Array<{ imageUrls: string[] }> }, { sections: [section], isPage: false, featured: [], newest: [{ imageUrls: [photo] }] })[AUTO_PRODUCTS];
    expect(auto([])).toHaveLength(1);
    expect(auto([{ imageUrls: [] }])).toBeUndefined();
  });

  it("featured picks stop the filling", () => {
    expect(needsAutoProducts([makeSection("featured_products", "a", { autoFill: true })], 1)).toBe(false);
  });

  it("takes products with a photo, in order, up to the limit", () => {
    const items = [1, 2, 3, 4].map((id) => ({ id, imageUrls: id === 2 ? [] : [photo] }));
    expect(pickAutoProducts(items).map((item) => item.id)).toEqual([1, 3, 4]);
    expect(pickAutoProducts(items, 2).map((item) => item.id)).toEqual([1, 3]);
  });
});
