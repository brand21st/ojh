import { describe, expect, it } from "vitest";
import {
  MAX_MENU_LINKS,
  MAX_SECTIONS,
  layoutCategoryRowIds,
  defaultSections,
  isProfileHome,
  layoutCollectionCategoryIds,
  layoutProductIds,
  makeSection,
  normalizeSections,
  normalizeStoreLayout,
  profileCategoryIds,
  storeLayoutSchema,
  type LayoutSection,
  type StoreLayout,
} from "./schema";
import { AI_THEMES, BUSINESS_CATEGORIES, BUSINESS_CATEGORY_IDS, STORE_THEMES, findTheme, hasMerchantContent, installTheme, isRecommended, recommendThemes } from "./themes";
import { applyLayoutPreset, findLayout, isLayoutRecommended, recommendLayouts, STORE_LAYOUTS } from "./layouts";
import { FESTIVE_TEXT, PREMIUM_TITLES } from "./premium";
import { videoEmbed } from "./video";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("store layout schema", () => {
  it("default sections reproduce today's marketplace home order", () => {
    expect(defaultSections().map((s) => s.type)).toEqual(["hero", "trust_badges", "category_grid", "featured_products", "bundles", "best_sellers", "catalog"]);
  });

  it("drops unknown types, duplicate ids and duplicate singletons", () => {
    const sections = normalizeSections([
      { id: "a", type: "hero" },
      { id: "b", type: "hero" },
      { id: "a", type: "rich_text" },
      { id: "c", type: "evil_script" },
      { id: "d", type: "collection" },
      { id: "e", type: "collection" },
    ]);
    expect(sections.map((s) => `${s.id}:${s.type}`)).toEqual(["a:hero", "d:collection", "e:collection", "catalog:catalog"]);
  });

  it("always keeps a visible catalog", () => {
    expect(normalizeSections([]).map((s) => s.type)).toEqual(["catalog"]);
    expect(normalizeSections([{ id: "cat", type: "catalog", visible: false }])[0].visible).toBe(true);
  });

  it("caps the number of sections", () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, type: "rich_text" }));
    const sections = normalizeSections(many);
    expect(sections).toHaveLength(MAX_SECTIONS);
    expect(sections.at(-1)?.type).toBe("catalog");
  });

  it("falls back to defaults for bad settings instead of failing the whole layout", () => {
    const [section] = normalizeSections([{ id: "p", type: "promo_banner", settings: { title: 42, ctaHref: "javascript:alert(1)", tone: "neon" } }]);
    expect(section.settings).toMatchObject({ title: "Limited time offer", ctaHref: "", tone: "accent" });
  });

  it("keeps good menu links beside a bad one, up to the limit", () => {
    const menu = (raw: unknown) => storeLayoutSchema.parse({ header: { menu: raw }, sections: [] }).header.menu;
    const good = Array.from({ length: MAX_MENU_LINKS + 2 }, (_, i) => ({ label: `Link ${i}`, kind: "url", value: `/x${i}` }));
    expect(menu([good[0], { ...good[1], label: "" }, { ...good[1], value: " " }, null, { ...good[1], kind: "page" }, good[2]])).toEqual([good[0], good[2]]);
    expect(menu([{ label: "", kind: "url", value: "/x" }, ...good])).toEqual(good.slice(0, MAX_MENU_LINKS));
    for (const raw of [undefined, null, "menu", { 0: good[0] }]) expect(menu(raw)).toEqual([]);
  });

  it("rejects script and data URLs in links", () => {
    const layout = storeLayoutSchema.parse({ header: { announcement: { enabled: true, text: "Hi", href: "data:text/html,boom" } }, sections: [] });
    expect(layout.header.announcement.href).toBe("");
  });

  it("normalizes tokens and keeps hex colours valid", () => {
    const layout = normalizeStoreLayout({ tokens: { accent: "red", font: "comic-sans" } });
    expect(layout?.tokens.accent).toBe("#E11D48");
    expect(layout?.tokens.font).toBe("geist");
    expect(normalizeStoreLayout(null)).toBeNull();
    expect(normalizeStoreLayout("nope")).toBeNull();
  });

  it("collects referenced product and category ids from visible sections only", () => {
    const layout = storeLayoutSchema.parse({
      sections: [
        makeSection("video_shopping", "v1", { videos: [{ url: "https://youtu.be/abcdefghijk", caption: "", productIds: [uuid(1), uuid(2)] }] }),
        { ...makeSection("video_shopping", "v2", { videos: [{ url: "https://youtu.be/abcdefghijk", caption: "", productIds: [uuid(3)] }] }), visible: false },
        makeSection("collection", "c1", { categoryId: uuid(9) }),
      ],
    });
    expect(layoutProductIds(layout)).toEqual([uuid(1), uuid(2)]);
    expect(layoutCollectionCategoryIds(layout)).toEqual([uuid(9)]);
  });

  it("collects the products of visible spotlights and look points", () => {
    const point = (id: string, productId: string | null) => ({ id, x: 1, y: 1, productId });
    const sections = [
      makeSection("product_spotlight", "a", { productId: uuid(1) }),
      makeSection("product_spotlight", "b"),
      makeSection("shop_look", "c", { points: [point("1", uuid(2)), point("2", null), point("3", uuid(1))] }),
      { ...makeSection("product_spotlight", "d", { productId: uuid(3) }), visible: false },
      { ...makeSection("shop_look", "e", { points: [point("1", uuid(4))] }), visible: false },
    ];
    expect(layoutProductIds({ sections })).toEqual([uuid(1), uuid(2)]);
  });

  const video = { url: "https://youtu.be/abcdefghijk", caption: "Demo", productIds: [uuid(1)] };
  const badge = { title: "Fast", body: "Ships today" };
  describe.each([
    ["video_shopping", "videos", 8, video, { ...video, url: "" }, { url: video.url }, { url: video.url, caption: "", productIds: [] }],
    ["trust_badges", "items", 4, badge, { ...badge, title: "" }, { title: "Fast" }, { title: "Fast", body: "" }],
  ] as const)("the list of %s", (type, key, max, good, bad, short, filled) => {
    const saved = (value: unknown) => (normalizeSections([{ id: "a", type, settings: { [key]: value } }])[0].settings as Record<string, unknown>)[key];

    it("leaves out only the rows that can't be used", () => {
      expect(saved([bad, good, "junk", null, good, bad])).toEqual([good, good]);
      expect(saved([bad])).toEqual([]);
    });

    it("keeps valid rows as they are, up to the most it can hold", () => {
      expect(saved(Array(max).fill(good))).toEqual(Array(max).fill(good));
      expect(saved([short])).toEqual([filled]);
      expect(saved([bad, ...Array(max + 1).fill(good)])).toEqual(Array(max).fill(good));
    });

    it("is empty when it is not a list", () => {
      for (const value of [undefined, null, "junk", 3, { 0: good }]) expect(saved(value)).toEqual([]);
      expect((makeSection(type).settings as Record<string, unknown>)[key]).toEqual([]);
    });
  });

  it("reviews are kept while half-written, up to the most the list can hold", () => {
    const saved = (items: unknown) => (normalizeSections([{ id: "a", type: "testimonials", settings: { items } }])[0].settings as { items: unknown[] }).items;
    const review = { name: "Asha", quote: "Lovely.", rating: 4, location: "Kochi" };
    expect(saved([{ ...review, name: " " }, "junk", null, { name: " Asha ", quote: "Lovely." }])).toEqual([{ ...review, name: "" }, { name: "Asha", quote: "Lovely.", rating: 5, location: "" }]);
    expect(saved(Array(13).fill(review))).toEqual(Array(12).fill(review));
    for (const value of [undefined, null, "junk", 3, { 0: review }]) expect(saved(value)).toEqual([]);
  });

  it("the home layout still normalizes to the same sections", () => {
    const saved = JSON.parse(JSON.stringify(defaultSections()));
    expect(normalizeSections(saved)).toEqual(defaultSections());
    const old = normalizeSections([{ id: "h", type: "hero", settings: { style: "covers" } }, { id: "f", type: "featured_products" }]);
    expect(old.map((s) => s.settings)).toEqual([
      { title: "", subtitle: "", ctaLabel: "", style: "covers", imageUrl: "", photos: [] },
      { title: "Featured picks", display: "rail", productIds: [], autoFill: false },
      { title: "All products" },
    ]);
  });

  it("the home page accepts contact details, questions and image with text", () => {
    const sections = normalizeSections([
      { id: "c", type: "contact_details" },
      { id: "q", type: "faq", settings: { items: [{ question: "Open?" }, "junk"], autoReturns: false } },
      { id: "i", type: "image_text", settings: { side: "top" } },
      { id: "i2", type: "image_text", settings: { side: "right" } },
    ]);
    expect(sections.map((s) => s.type)).toEqual(["contact_details", "faq", "image_text", "image_text", "catalog"]);
    expect(sections[0].settings).toEqual({ title: "Get in touch", body: "", showWhatsapp: true, showPhone: true, showEmail: true, showAddress: true });
    expect(sections[1].settings).toEqual({
      title: "Questions and answers",
      items: [{ question: "Open?", answer: "" }],
      autoDelivery: true,
      autoPayment: true,
      autoTracking: true,
      autoReturns: false,
    });
    expect(sections[2].settings).toEqual({ title: "", body: "", imageUrl: "", imageAlt: "", side: "left", ctaLabel: "", ctaHref: "" });
    expect(sections[3].settings).toMatchObject({ side: "right" });
  });
});

describe("themes", () => {
  it("has 20 business categories and every one has a dedicated theme", () => {
    expect(BUSINESS_CATEGORIES).toHaveLength(20);
    for (const category of BUSINESS_CATEGORY_IDS) {
      expect(STORE_THEMES.some((theme) => theme.id !== "classic" && theme.recommendedFor.includes(category))).toBe(true);
    }
  });

  it("every theme parses, has a catalog and unique id", () => {
    const ids = new Set<string>();
    for (const theme of STORE_THEMES) {
      expect(ids.has(theme.id)).toBe(false);
      ids.add(theme.id);
      expect(theme.sections).toContain("catalog");
      expect(storeLayoutSchema.safeParse({ themeId: theme.id, tokens: theme.tokens, sections: [] }).success).toBe(true);
    }
  });

  it("recommends category themes first and keeps all themes available", () => {
    const list = recommendThemes("jewellery");
    expect(list).toHaveLength(STORE_THEMES.length);
    expect(isRecommended(list[0], "jewellery")).toBe(true);
    expect(recommendThemes(null)).toEqual(STORE_THEMES);
    expect(findTheme("missing").id).toBe("classic");
  });

  it("installing a theme never deletes merchant content", () => {
    const base = storeLayoutSchema.parse({
      sections: [
        makeSection("hero", "hero", { title: "Diwali drop" }),
        makeSection("testimonials", "reviews", { items: [{ name: "Asha", quote: "Great!", rating: 5, location: "" }] }),
        makeSection("video_shopping", "vids", { videos: [{ url: "https://youtu.be/abcdefghijk", caption: "Demo", productIds: [] }] }),
        makeSection("catalog", "catalog"),
      ],
    });
    const fresh = installTheme(base, findTheme("fresh-mart"), { applyLayout: true });
    expect(fresh.themeId).toBe("fresh-mart");
    expect(fresh.tokens.accent).toBe(findTheme("fresh-mart").tokens.accent);
    const hero = fresh.sections.find((s) => s.type === "hero");
    expect(hero?.id).toBe("hero");
    expect((hero?.settings as { title: string }).title).toBe("Diwali drop");
    // Fresh Mart has no testimonials or video sections: they are kept, hidden.
    expect(fresh.sections.find((s) => s.id === "reviews")).toMatchObject({ visible: false });
    expect(fresh.sections.find((s) => s.id === "vids")).toMatchObject({ visible: false });
    expect(fresh.sections.at(-1)?.type).toBe("catalog");
  });

  it("keeps written questions, image with text and contact details when a theme is applied", () => {
    const filled = [
      makeSection("faq", "faq", { items: [{ question: "Open?", answer: "Yes" }] }),
      makeSection("image_text", "story", { body: "Made in Kochi" }),
      makeSection("image_text", "photo", { imageUrl: "https://cdn.example/a.jpg" }),
      makeSection("contact_details", "contact"),
    ];
    expect(filled.map(hasMerchantContent)).toEqual([true, true, true, true]);
    expect(hasMerchantContent(makeSection("faq"))).toBe(false);
    expect(hasMerchantContent(makeSection("image_text"))).toBe(false);
    const next = installTheme(storeLayoutSchema.parse({ sections: filled }), findTheme("fresh-mart"), { applyLayout: true });
    for (const { id, settings } of filled) expect(next.sections.find((s) => s.id === id)).toMatchObject({ visible: false, settings });
  });

  const photo = "https://cdn.example/a.jpg";
  const review = { name: "", quote: "", rating: 5, location: "" };
  it.each<[string, LayoutSection]>([
    ["hero title", makeSection("hero", "a", { title: "Woven in Kerala" })],
    ["hero subtitle", makeSection("hero", "a", { subtitle: "Since 1950" })],
    ["hero photo", makeSection("hero", "a", { photos: [{ url: photo, alt: "" }] })],
    ["trust badge", makeSection("trust_badges", "a", { items: [{ title: "Fast", body: "" }] })],
    ["countdown title", makeSection("countdown", "a", { title: "Onam sale" })],
    ["countdown text", makeSection("countdown", "a", { body: "Until Sunday" })],
    ["countdown end date", makeSection("countdown", "a", { endsAt: "2027-01-01T00:00:00Z" })],
    ["review name", makeSection("testimonials", "a", { items: [{ ...review, name: "Asha" }] })],
    ["review quote", makeSection("testimonials", "a", { items: [{ ...review, quote: "Lovely" }] })],
    ["strip photo", makeSection("photo_strip", "a", { photos: [{ url: photo, alt: "", href: "" }] })],
    ["scrolling word", makeSection("scrolling_words", "a", { words: ["", "Handmade"] })],
    ["spotlight product", makeSection("product_spotlight", "a", { productId: uuid(1) })],
    ["spotlight title", makeSection("product_spotlight", "a", { title: "Our favourite" })],
    ["spotlight text", makeSection("product_spotlight", "a", { body: "Six yards" })],
    ["spotlight photo", makeSection("product_spotlight", "a", { imageUrl: photo })],
    ["before photo", makeSection("before_after", "a", { beforeUrl: photo })],
    ["after photo", makeSection("before_after", "a", { afterUrl: photo })],
    ["before label", makeSection("before_after", "a", { beforeLabel: "Day 1" })],
    ["after label", makeSection("before_after", "a", { afterLabel: "Day 30" })],
    ["look photo", makeSection("shop_look", "a", { imageUrl: photo })],
    ["look point", makeSection("shop_look", "a", { points: [{ id: "1", x: 10, y: 10, productId: null }] })],
    ["tile photo", makeSection("tile_mosaic", "a", { tiles: [{ imageUrl: photo, imageAlt: "", label: "", href: "" }] })],
    ["tile label", makeSection("tile_mosaic", "a", { tiles: [{ imageUrl: "", imageAlt: "", label: "Sarees", href: "" }] })],
    ["step photo", makeSection("story_steps", "a", { steps: [{ imageUrl: photo, imageAlt: "", title: "", body: "" }] })],
    ["step title", makeSection("story_steps", "a", { steps: [{ imageUrl: "", imageAlt: "", title: "We weave", body: "" }] })],
    ["step text", makeSection("story_steps", "a", { steps: [{ imageUrl: "", imageAlt: "", title: "", body: "By hand" }] })],
  ])("keeps a section with a written %s, hidden, when a theme does not use it", (_name, section) => {
    expect(hasMerchantContent(section)).toBe(true);
    const theme = { ...findTheme("fresh-mart"), sections: ["catalog" as const] };
    const next = installTheme(storeLayoutSchema.parse({ sections: [section] }), theme, { applyLayout: true });
    expect(next.sections.find((s) => s.id === "a")).toMatchObject({ visible: false });
  });

  it.each<[string, LayoutSection]>([
    ...(["hero", "trust_badges", "countdown", "testimonials", "photo_strip", "scrolling_words", "product_spotlight", "before_after", "shop_look", "tile_mosaic", "story_steps"] as const)
      .map((type): [string, LayoutSection] => [`fresh ${type}`, makeSection(type)]),
    ["festive countdown", makeSection("countdown", "a", { style: "festive", title: FESTIVE_TEXT.title })],
    ["countdown with only an automatic end date", makeSection("countdown", "a", { endsAt: "2027-01-01T00:00:00Z", endsAtAuto: true })],
    ["sample review", makeSection("testimonials", "a", { items: [{ ...review, name: "Customer", quote: "Lovely quality and quick delivery!" }] })],
    ["blank review", makeSection("testimonials", "a", { items: [review] })],
    ["blank strip row", makeSection("photo_strip", "a", { photos: [{ url: "", alt: "", href: "" }] })],
    ["blank tile", makeSection("tile_mosaic", "a", { tiles: [{ imageUrl: "", imageAlt: "", label: "", href: "" }] })],
    ["blank step", makeSection("story_steps", "a", { steps: [{ imageUrl: "", imageAlt: "", title: "", body: "" }] })],
    ["blank words", makeSection("scrolling_words", "a", { words: ["", ""] })],
    ["retitled empty strip", makeSection("photo_strip", "a", { title: "From our studio" })],
    ["retitled empty mosaic", makeSection("tile_mosaic", "a", { title: "Shop the season" })],
    ["retitled empty steps", makeSection("story_steps", "a", { title: "How it is made" })],
    ["retitled empty before and after", makeSection("before_after", "a", { title: "Look" })],
    ["retitled empty look", makeSection("shop_look", "a", { title: "Look" })],
  ])("a %s is not something the merchant wrote", (_name, section) => {
    expect(hasMerchantContent(section)).toBe(false);
  });

  it("style-only install keeps sections and can keep brand colours", () => {
    const base = storeLayoutSchema.parse({ tokens: { accent: "#123456", secondary: "#654321" }, sections: defaultSections() });
    const next = installTheme(base, findTheme("couture"), { keepBrandColors: true });
    expect(next.sections).toEqual(base.sections);
    expect(next.tokens.accent).toBe("#123456");
    expect(next.tokens.headingFont).toBe("playfair");
  });
});

describe("videoEmbed", () => {
  it("turns YouTube and Vimeo links into privacy embeds", () => {
    expect(videoEmbed("https://www.youtube.com/watch?v=dQw4w9WgXcQ")?.embedUrl).toContain("youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(videoEmbed("https://youtu.be/dQw4w9WgXcQ")?.provider).toBe("youtube");
    expect(videoEmbed("https://youtube.com/shorts/dQw4w9WgXcQ")?.provider).toBe("youtube");
    expect(videoEmbed("https://vimeo.com/76979871")?.embedUrl).toBe("https://player.vimeo.com/video/76979871?dnt=1");
  });

  it("rejects anything else", () => {
    expect(videoEmbed("https://evil.example/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(videoEmbed("javascript:alert(1)")).toBeNull();
    expect(videoEmbed("not a url")).toBeNull();
  });
});

describe("reference-style themes (Verdant, Aurum, Mono, Atelier)", () => {
  it("apply their presentation without touching merchant text", () => {
    const base = storeLayoutSchema.parse({
      sections: [makeSection("hero", "hero", { title: "Monsoon edit" }), makeSection("category_grid", "cats", { title: "Browse" }), makeSection("catalog", "catalog")],
    });
    const mono = installTheme(base, findTheme("mono"), { applyLayout: true });
    const hero = mono.sections.find((s) => s.type === "hero")!.settings as { style: string; title: string };
    const grid = mono.sections.find((s) => s.type === "category_grid")!.settings as { style: string; title: string; eyebrow: string };
    expect(hero).toMatchObject({ style: "statement", title: "Monsoon edit" });
    expect(grid).toMatchObject({ style: "rows", title: "Browse", eyebrow: "Curated for you" });
    expect(mono.tokens.header).toBe("inline");
  });

  it("seed a starter menu only when the merchant has none", () => {
    const empty = installTheme(storeLayoutSchema.parse({ sections: defaultSections() }), findTheme("aurum"), { applyLayout: true });
    expect(empty.header.menu[0]).toEqual({ label: "Shop all", kind: "section", value: "catalog" });
    const own = storeLayoutSchema.parse({ header: { menu: [{ label: "Sale", kind: "url", value: "https://example.com" }] }, sections: [] });
    expect(installTheme(own, findTheme("aurum"), { applyLayout: true }).header.menu).toEqual(own.header.menu);
  });

  it("Atelier gives a new countdown an end date and a scrolling ticker; Verdant turns on the phone tab bar", () => {
    const atelier = installTheme(null, findTheme("atelier"), { applyLayout: true });
    const countdown = atelier.sections.find((s) => s.type === "countdown")!.settings as { endsAt: string | null };
    expect(countdown.endsAt && new Date(countdown.endsAt).getTime()).toBeGreaterThan(Date.now());
    expect(atelier.header.announcement.style).toBe("marquee");
    expect(atelier.tokens.header).toBe("split");
    expect(installTheme(null, findTheme("verdant")).tokens.mobileNav).toBe(true);
  });

  it("category rows pick at most 4 categories, defaulting to the active ones", () => {
    const layout = storeLayoutSchema.parse({ sections: [makeSection("category_grid", "rows", { style: "rows" }), makeSection("catalog", "catalog")] });
    expect(layoutCategoryRowIds(layout, [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)])).toEqual({ rows: [uuid(1), uuid(2), uuid(3), uuid(4)] });
  });

  it("only a visible profile header makes a profile home, whose tab row lists every category", () => {
    const of = (style: "profile" | "split", { hero = true, tabs = true } = {}) => storeLayoutSchema.parse({ sections: [{ ...makeSection("hero", "hero", { style }), visible: hero }, { ...makeSection("profile_tabs", "tabs"), visible: tabs }, makeSection("catalog", "catalog")] });
    expect([of("profile"), of("split"), of("profile", { hero: false }), null].map(isProfileHome)).toEqual([true, false, false, false]);
    const all = [1, 2, 3, 4, 5, 6].map(uuid);
    expect(profileCategoryIds(of("profile"), all)).toEqual({ tabs: all });
    for (const layout of [of("split"), of("profile", { hero: false }), of("profile", { tabs: false }), null]) expect(profileCategoryIds(layout, all)).toEqual({});
    expect(profileCategoryIds(of("profile"), all.slice(0, 1))).toEqual({});
  });

  it("older layouts without the new fields still parse", () => {
    const layout = normalizeStoreLayout({ tokens: { header: "classic" }, header: { announcement: { enabled: true, text: "Hi" } }, sections: [{ id: "h", type: "hero", settings: { style: "covers" } }] });
    expect(layout?.tokens.mobileNav).toBe(false);
    expect(layout?.header.announcement.style).toBe("static");
  });
});

describe("premium looks", () => {
  const LOOKS: Array<[id: string, sections: string[]]> = [
    ["cinema", ["hero", "scrolling_words", "featured_products", "tile_mosaic", "photo_strip", "catalog"]],
    ["runway", ["scrolling_words", "featured_products", "shop_look", "photo_strip", "catalog"]],
    ["maison", ["hero", "story_steps", "featured_products", "product_spotlight", "catalog"]],
    ["spotlight", ["product_spotlight", "scrolling_words", "story_steps", "featured_products", "catalog"]],
    ["living", ["tile_mosaic", "shop_look", "before_after", "featured_products", "catalog"]],
    ["utsav", ["countdown", "tile_mosaic", "featured_products", "photo_strip", "catalog"]],
  ];
  const ids = LOOKS.map(([id]) => id);
  const settingsOf = (layout: { sections: LayoutSection[] }, type: LayoutSection["type"]) => layout.sections.find((s) => s.type === type)?.settings;
  const withCountdown = (settings: object) => storeLayoutSchema.parse({ sections: [makeSection("countdown", "drop", settings), makeSection("catalog", "catalog")] });

  it("are 6 of the 21 themes, and the AI builder is offered only the other 15", () => {
    expect(STORE_THEMES).toHaveLength(21);
    expect(STORE_THEMES.filter((theme) => theme.premium).map((theme) => theme.id)).toEqual(ids);
    expect(AI_THEMES).toEqual(STORE_THEMES.filter((theme) => !ids.includes(theme.id)));
  });

  it.each(LOOKS)("%s installs its sections in order, large type and plain cards", (id, sections) => {
    const layout = installTheme(null, findTheme(id), { applyLayout: true });
    expect(layout.themeId).toBe(id);
    expect(layout.sections.map((s) => s.type)).toEqual(sections);
    const radius = ["spotlight", "living", "utsav"].includes(id) ? "pill" : "sharp";
    expect(layout.tokens).toMatchObject({ scale: "display", card: "plain", header: "inline", radius });
    expect(settingsOf(layout, "featured_products")).toMatchObject({ autoFill: true });
  });

  it("set the styles of their sections, also over another look's", () => {
    let layout = installTheme(null, findTheme("cinema"), { applyLayout: true });
    expect(settingsOf(layout, "hero")).toMatchObject({ style: "moving" });
    const displays = ids.map((id) => {
      layout = installTheme(layout, findTheme(id), { applyLayout: true });
      return (settingsOf(layout, "featured_products") as { display: string }).display;
    });
    expect(displays).toEqual(["grid", "tall", "grid", "rail", "grid", "grid"]);
    expect(settingsOf(installTheme(null, findTheme("maison"), { applyLayout: true }), "hero")).toMatchObject({ style: "duo" });
  });

  it("no theme changes motion, and an older theme brings back the standard scale", () => {
    const base = storeLayoutSchema.parse({ motion: "gentle", tokens: { scale: "display" }, sections: [] });
    for (const theme of STORE_THEMES) {
      const next = installTheme(base, theme, { applyLayout: true });
      expect(next.motion).toBe("gentle");
      expect(next.tokens.scale).toBe(theme.premium ? "display" : "standard");
    }
  });

  it("Utsav makes a festive countdown without inventing an end date, and keeps the seller's", () => {
    expect(settingsOf(installTheme(null, findTheme("utsav"), { applyLayout: true }), "countdown")).toMatchObject({ style: "festive", endsAt: null });
    const endsAt = "2027-08-20T00:00:00Z";
    expect(settingsOf(installTheme(withCountdown({ endsAt, title: "Onam sale" }), findTheme("utsav")), "countdown")).toMatchObject({ style: "festive", endsAt, title: "Onam sale" });
  });

  it("a countdown without an end date gets one from an older theme only, and never when festive", () => {
    const endAfter = (id: string, settings: object) => (settingsOf(installTheme(withCountdown(settings), findTheme(id)), "countdown") as { endsAt: string | null }).endsAt;
    const days = (new Date(endAfter("atelier", {})!).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeCloseTo(7, 2);
    expect(endAfter("atelier", { style: "festive" })).toBeNull();
    for (const id of ids) expect(endAfter(id, {})).toBeNull();
  });

  const countdownAfter = (start: StoreLayout | null, ...themes: string[]) =>
    settingsOf(themes.reduce<StoreLayout | null>((layout, id) => installTheme(layout, findTheme(id), { applyLayout: true }), start)!, "countdown");

  it("an automatic end date is marked, and goes with a festive or premium look", () => {
    const dated = installTheme(null, findTheme("atelier"), { applyLayout: true });
    expect(settingsOf(dated, "countdown")).toMatchObject({ endsAt: expect.any(String), endsAtAuto: true });
    expect(countdownAfter(dated, "utsav")).toMatchObject({ style: "festive", endsAt: null, endsAtAuto: false });
    expect(settingsOf(installTheme(dated, findTheme("runway")), "countdown")).toMatchObject({ style: "standard", endsAt: null, endsAtAuto: false });
    expect(countdownAfter(dated, "atelier")).toEqual(settingsOf(dated, "countdown"));
  });

  it("keeps the seller's end date under the built-in title through every theme", () => {
    const endsAt = "2027-08-20T00:00:00.000Z";
    expect(countdownAfter(withCountdown({ endsAt }), "runway")).toMatchObject({ endsAt });
    expect(countdownAfter(withCountdown({ endsAt }), "runway", "atelier")).toMatchObject({ endsAt, endsAtAuto: false });
    expect(countdownAfter(withCountdown({ endsAt }), "utsav")).toMatchObject({ endsAt, style: "festive" });
  });

  it("tells saved dates without a mark apart by their seconds", () => {
    expect(countdownAfter(withCountdown({ endsAt: "2027-08-20T10:15:00.000Z" }), "utsav")).toMatchObject({ endsAt: "2027-08-20T10:15:00.000Z" });
    for (const endsAt of ["2027-08-20T10:15:42.000Z", "2027-08-20T10:15:00.317Z"]) expect(countdownAfter(withCountdown({ endsAt }), "utsav")).toMatchObject({ endsAt: null });
  });

  it("an older theme after a premium one shows only picked products again, and no tall cards", () => {
    const featured = (from: string, to: string, applyLayout: boolean) => settingsOf(installTheme(installTheme(null, findTheme(from), { applyLayout: true }), findTheme(to), { applyLayout }), "featured_products");
    for (const applyLayout of [true, false]) {
      expect(featured("runway", "classic", applyLayout)).toMatchObject({ display: "grid", autoFill: false });
      expect(featured("spotlight", "mono", applyLayout)).toMatchObject({ display: "rail", autoFill: false });
    }
  });

  it("an older theme after another older one leaves featured products as they are", () => {
    const own = storeLayoutSchema.parse({ themeId: "nest", sections: [makeSection("featured_products", "f", { display: "tall", autoFill: true })] });
    expect(settingsOf(installTheme(own, findTheme("classic"), { applyLayout: true }), "featured_products")).toMatchObject({ display: "tall", autoFill: true });
  });
});

describe("layout library", () => {
  const filled = () =>
    storeLayoutSchema.parse({
      tokens: { accent: "#123456" },
      header: { menu: [{ label: "Sale", kind: "url", value: "https://example.com" }] },
      sections: [
        makeSection("hero", "hero", { title: "Diwali drop", style: "covers" }),
        makeSection("category_grid", "cats", { title: "Browse", categoryIds: [uuid(1)] }),
        makeSection("testimonials", "reviews", { items: [{ name: "Asha", quote: "Great!", rating: 5, location: "" }] }),
        makeSection("promo_banner", "promo", { body: "15% off", ctaHref: "#all-products" }),
        makeSection("catalog", "catalog"),
      ],
    });

  it("has unique ids, and every layout ends with a catalog and parses under every theme", () => {
    expect(new Set(STORE_LAYOUTS.map((l) => l.id)).size).toBe(STORE_LAYOUTS.length);
    for (const preset of STORE_LAYOUTS) {
      expect(preset.blocks.at(-1)?.type).toBe("catalog");
      for (const theme of STORE_THEMES) {
        const layout = applyLayoutPreset(installTheme(null, theme), preset);
        expect(storeLayoutSchema.safeParse(layout).success).toBe(true);
        expect(layout.sections.filter((s) => s.type === "catalog")).toHaveLength(1);
        expect(new Set(layout.sections.map((s) => s.id)).size).toBe(layout.sections.length);
        expect(layout.tokens).toEqual(theme.tokens);
      }
    }
  });

  it("never touches tokens and records the layout id", () => {
    const base = filled();
    const next = applyLayoutPreset(base, findLayout("catalog-first")!);
    expect(next.tokens).toEqual(base.tokens);
    expect(next.themeId).toBe(base.themeId);
    expect(next.layoutId).toBe("catalog-first");
    expect(next.header.menu).toEqual(base.header.menu);
  });

  it("keeps filled-in sections it doesn't use (hidden) and reuses content by type", () => {
    const next = applyLayoutPreset(filled(), findLayout("catalog-first")!);
    expect(next.sections.filter((s) => s.visible).map((s) => s.type)).toEqual(["hero", "trust_badges", "catalog"]);
    expect(next.sections.find((s) => s.id === "reviews")).toMatchObject({ visible: false });
    expect(next.sections.find((s) => s.id === "promo")).toMatchObject({ visible: false });
    expect((next.sections.find((s) => s.id === "hero")!.settings as { title: string }).title).toBe("Diwali drop");
  });

  it("applies styles to reused sections without overwriting their text, and titles fresh ones", () => {
    const next = applyLayoutPreset(filled(), findLayout("category-explorer")!);
    const grids = next.sections.filter((s) => s.type === "category_grid").map((s) => s.settings as { style: string; title: string; categoryIds: string[] });
    expect(grids).toHaveLength(2);
    expect(grids[0]).toMatchObject({ style: "round", title: "Browse", categoryIds: [uuid(1)] });
    expect(grids[1]).toMatchObject({ style: "rows", title: "Top picks in every category", categoryIds: [] });
  });

  it("replaces built-in default titles but keeps the merchant's own", () => {
    const base = storeLayoutSchema.parse({ sections: [makeSection("featured_products", "featured"), makeSection("best_sellers", "best", { title: "Our hits" }), makeSection("catalog", "catalog")] });
    const next = applyLayoutPreset(base, findLayout("quick-reorder")!);
    expect((next.sections.find((s) => s.id === "featured")!.settings as { title: string }).title).toBe("Featured picks");
    expect((next.sections.find((s) => s.id === "best")!.settings as { title: string }).title).toBe("Our hits");
    const lookbook = applyLayoutPreset(base, findLayout("lookbook")!);
    expect((lookbook.sections.find((s) => s.id === "featured")!.settings as { title: string }).title).toBe("New arrivals");
  });

  it("Profile layout builds the social-profile page and keeps older layouts on rails", () => {
    const next = applyLayoutPreset(installTheme(null, findTheme("aurum")), findLayout("profile")!);
    const visible = next.sections.filter((s) => s.visible);
    expect(visible.map((s) => s.type)).toEqual(["hero", "category_grid", "profile_tabs", "featured_products", "best_sellers", "catalog"]);
    expect(visible[0].settings).toMatchObject({ style: "profile" });
    expect(visible[1].settings).toMatchObject({ style: "round", title: "" });
    expect(visible[3].settings).toMatchObject({ display: "grid", title: "New arrivals" });
    expect(visible[4].settings).toMatchObject({ display: "grid", title: "Trending now" });
    expect(next.tokens).toEqual(findTheme("aurum").tokens);
    expect(next.header.showCategoryBar).toBe(false);
    expect(applyLayoutPreset(next, findLayout("gallery")!).header.showCategoryBar).toBe(false);
    const old = normalizeSections([{ id: "f", type: "featured_products", settings: { title: "Picks" } }, { id: "t", type: "profile_tabs" }, { id: "t2", type: "profile_tabs" }]);
    expect(old[0].settings).toMatchObject({ display: "rail" });
    expect(old.filter((s) => s.type === "profile_tabs")).toHaveLength(1);
  });

  it("theme install after a layout respects the 'use theme layout' switch", () => {
    const withLayout = applyLayoutPreset(filled(), findLayout("lookbook")!);
    const styleOnly = installTheme(withLayout, findTheme("mono"));
    expect(styleOnly.layoutId).toBe("lookbook");
    expect(styleOnly.sections.map((s) => s.type)).toEqual(withLayout.sections.map((s) => s.type));
    expect(installTheme(withLayout, findTheme("mono"), { applyLayout: true }).layoutId).toBe("");
  });

  it("gives a new countdown an end date and switches the announcement to a ticker", () => {
    const next = applyLayoutPreset(null, findLayout("offer-led")!);
    const countdown = next.sections.find((s) => s.type === "countdown")!.settings as { endsAt: string | null };
    expect(new Date(countdown.endsAt!).getTime()).toBeGreaterThan(Date.now());
    expect(countdown).toMatchObject({ endsAtAuto: true });
    expect(next.header.announcement.style).toBe("marquee");
  });

  it("recommends layouts for the business category first", () => {
    expect(recommendLayouts("grocery")[0].recommendedFor).toContain("grocery");
    expect(recommendLayouts(null)).toEqual(STORE_LAYOUTS);
    expect(isLayoutRecommended(findLayout("minimal")!, "grocery")).toBe(false);
  });
});

describe("premium layouts", () => {
  const PREMIUM = ["cinema", "runway", "maison", "spotlight", "living", "utsav"];
  const apply = (start: StoreLayout | null, ...ids: string[]) => ids.reduce<StoreLayout | null>((layout, id) => applyLayoutPreset(layout, findLayout(id)!), start)!;
  const store = (...sections: LayoutSection[]) => storeLayoutSchema.parse({ sections: [...sections, makeSection("catalog", "catalog")] });
  const visible = (layout: StoreLayout) => layout.sections.filter((s) => s.visible);
  const settingsOf = (layout: StoreLayout, type: LayoutSection["type"]) => layout.sections.find((s) => s.type === type)?.settings as Record<string, unknown>;

  it("are 6 of the 17 layouts, each with the look of the same name and the look's sections", () => {
    expect(STORE_LAYOUTS).toHaveLength(17);
    const premium = STORE_LAYOUTS.filter((layout) => layout.premium);
    expect(premium.map((layout) => layout.id)).toEqual(PREMIUM);
    for (const layout of premium) {
      const look = findTheme(layout.look);
      expect(look).toMatchObject({ id: layout.id, name: layout.name, premium: true, recommendedFor: layout.recommendedFor });
      expect(layout.blocks.map((block) => block.type)).toEqual(look.sections);
      const [fromLayout, fromLook] = [apply(null, layout.id), installTheme(null, look, { applyLayout: true })];
      for (const [type, keys] of [["hero", ["style"]], ["featured_products", ["display", "autoFill"]], ["countdown", ["style", "endsAt"]]] as const) {
        for (const key of keys) expect(settingsOf(fromLayout, type)?.[key]).toEqual(settingsOf(fromLook, type)?.[key]);
      }
    }
    expect(STORE_LAYOUTS.filter((layout) => !layout.premium && layout.look)).toEqual([]);
  });

  it.each<[string, string, string[], Array<[type: string, settings: object]>]>([
    ["cinema", "brand", ["ethnic", "fashion"], [["hero", { style: "moving" }], ["scrolling_words", {}], ["featured_products", { display: "grid", title: "New arrivals", autoFill: true }], ["tile_mosaic", { title: "Explore the store" }], ["photo_strip", {}]]],
    ["runway", "brand", ["fashion", "sports"], [["scrolling_words", {}], ["featured_products", { display: "tall", title: "New in", autoFill: true }], ["shop_look", { title: "Shop the look" }], ["photo_strip", {}]]],
    ["maison", "brand", ["jewellery", "gifts"], [["hero", { style: "duo" }], ["story_steps", {}], ["featured_products", { display: "grid", title: "The collection", autoFill: true }], ["product_spotlight", {}]]],
    ["spotlight", "single-product", ["beauty", "wellness", "ayurveda"], [["product_spotlight", {}], ["scrolling_words", {}], ["story_steps", {}], ["featured_products", { display: "rail", title: "More from the store", autoFill: true }]]],
    ["living", "browse", ["home-decor", "furniture", "kitchen"], [["tile_mosaic", { title: "" }], ["shop_look", { title: "Shop this room" }], ["before_after", {}], ["featured_products", { display: "grid", title: "More to explore", autoFill: true }]]],
    ["utsav", "offer", ["gifts", "food", "handicrafts"], [["countdown", { style: "festive", title: "Festive picks are here", endsAt: null }], ["tile_mosaic", { title: "Pick a gift" }], ["featured_products", { display: "grid", title: "Festive picks", autoFill: true }], ["photo_strip", {}]]],
  ])("%s arranges its sections in order and turns motion on", (id, goal, recommendedFor, blocks) => {
    expect(findLayout(id)).toMatchObject({ goal, recommendedFor });
    const layout = apply(null, id);
    expect(layout).toMatchObject({ layoutId: id, motion: "lively" });
    expect(layout.sections.map((s) => s.type)).toEqual([...blocks.map(([type]) => type), "catalog"]);
    blocks.forEach(([, settings], index) => expect(layout.sections[index].settings).toMatchObject(settings));
  });

  it("an older layout leaves motion as it is", () => {
    for (const motion of ["off", "gentle", "lively"]) expect(apply(storeLayoutSchema.parse({ motion, sections: [] }), "minimal").motion).toBe(motion);
  });

  it("take the look's colours, fonts and header only when asked, and can keep the brand colours", () => {
    const base = storeLayoutSchema.parse({ themeId: "nest", tokens: { accent: "#123456", secondary: "#654321", font: "inter" }, sections: [] });
    for (const id of PREMIUM) {
      const preset = findLayout(id)!;
      const { tokens } = findTheme(id);
      for (const options of [undefined, { keepBrandColors: true }]) {
        expect(applyLayoutPreset(base, preset, options)).toMatchObject({ themeId: "nest", tokens: base.tokens, header: { menu: [] } });
      }
      const matched = applyLayoutPreset(base, preset, { look: true });
      expect(matched).toMatchObject({ themeId: id, tokens });
      expect(matched.header.menu[0]).toMatchObject({ label: "Shop all" });
      expect(applyLayoutPreset(base, preset, { look: true, keepBrandColors: true })).toMatchObject({ themeId: id, tokens: { ...tokens, accent: "#123456", secondary: "#654321" } });
    }
    expect(applyLayoutPreset(base, findLayout("minimal")!, { look: true })).toMatchObject({ themeId: "nest", tokens: base.tokens });
  });

  it("Runway keeps a written hero, hidden, and Cinema shows the same text again", () => {
    const words = { title: "Woven in Kerala", subtitle: "Since 1950" };
    const runway = apply(store(makeSection("hero", "hero", words)), "runway");
    expect(runway.sections.find((s) => s.id === "hero")).toMatchObject({ visible: false, settings: words });
    expect(visible(apply(runway, "cinema"))[0]).toMatchObject({ id: "hero", settings: { ...words, style: "moving" } });
  });

  it("no premium layout leaves an end date nobody set, and every one keeps the seller's", () => {
    const endsAt = "2027-08-20T10:15:00.000Z";
    for (const id of PREMIUM) {
      expect(settingsOf(apply(store(makeSection("countdown", "drop", { body: "Until Sunday" })), "offer-led", id), "countdown")).toMatchObject({ endsAt: null, endsAtAuto: false, body: "Until Sunday" });
      expect(settingsOf(apply(store(makeSection("countdown", "drop", { endsAt, title: "Onam sale" })), id), "countdown")).toMatchObject({ endsAt, endsAtAuto: false, title: "Onam sale" });
    }
    expect(settingsOf(apply(null, "offer-led", "utsav"), "countdown")).toMatchObject({ style: "festive", title: FESTIVE_TEXT.title });
  });

  it("Offer led after Utsav is a standard countdown with its 7 days again, or with the seller's date", () => {
    const own = store(makeSection("countdown", "drop", { endsAt: "2027-08-20T10:15:00.000Z" }));
    const paths = [apply(null, "utsav", "offer-led"), apply(installTheme(null, findTheme("utsav"), { applyLayout: true }), "offer-led"), apply(installTheme(apply(null, "utsav"), findTheme("atelier"), { applyLayout: true }), "offer-led")];
    for (const layout of paths) {
      const countdown = settingsOf(layout, "countdown");
      expect(countdown).toMatchObject({ style: "standard", title: "Ends soon", endsAtAuto: true });
      expect((new Date(countdown.endsAt as string).getTime() - Date.now()) / 86_400_000).toBeCloseTo(7, 2);
    }
    expect(settingsOf(apply(own, "utsav", "offer-led"), "countdown")).toMatchObject({ style: "standard", endsAt: "2027-08-20T10:15:00.000Z", endsAtAuto: false });
  });

  it("an older layout after a premium one or its look shows only picked products again, and no tall cards", () => {
    const featured = (start: StoreLayout) => settingsOf(apply(start, "video-first"), "featured_products");
    const nest = findTheme("nest");
    for (const start of [apply(null, "runway"), installTheme(null, findTheme("runway"), { applyLayout: true })]) expect(featured(start)).toMatchObject({ display: "grid", autoFill: false });
    expect(featured(apply(null, "spotlight"))).toMatchObject({ display: "rail", autoFill: false });
    const own = store(makeSection("featured_products", "f", { display: "tall", autoFill: true }));
    expect(featured(own)).toMatchObject({ display: "tall", autoFill: true });
    expect(settingsOf(installTheme(apply(null, "runway"), nest, { applyLayout: true }), "featured_products")).toMatchObject({ display: "grid", autoFill: false });
    // Colours and fonts alone leave the layout in place, so it still fills itself.
    expect(settingsOf(installTheme(applyLayoutPreset(null, findLayout("runway")!, { look: true }), nest), "featured_products")).toMatchObject({ display: "tall", autoFill: true });
  });

  it("titles that a layout supplied go with it, and the seller's stay", () => {
    const titleAfter = (type: LayoutSection["type"], ...ids: string[]) => settingsOf(apply(null, ...ids), type).title;
    expect(titleAfter("featured_products", "spotlight", "cinema")).toBe("New arrivals");
    expect(titleAfter("featured_products", "hero-product", "cinema")).toBe("New arrivals");
    expect(titleAfter("shop_look", "living", "runway")).toBe("Shop the look");
    expect(titleAfter("tile_mosaic", "utsav", "living")).toBe("");
    expect(titleAfter("featured_products", "spotlight", "lookbook")).toBe("New arrivals");
    expect(titleAfter("featured_products", "spotlight", "video-first")).toBe("Featured picks");
    expect(titleAfter("featured_products", "lookbook", "hero-product")).toBe("New arrivals");
    const own = store(makeSection("featured_products", "f", { title: "Amma's choice" }), makeSection("tile_mosaic", "t", { title: "By occasion", tiles: [{ imageUrl: "https://cdn.example/a.jpg", imageAlt: "", label: "Haldi", href: "" }] }));
    for (const id of PREMIUM) {
      const next = apply(own, id, "video-first");
      expect(settingsOf(next, "featured_products").title).toBe("Amma's choice");
      expect(settingsOf(next, "tile_mosaic").title).toBe("By occasion");
    }
  });

  it("applying any layout twice gives the same result as once", () => {
    const own = store(
      makeSection("hero", "hero", { title: "Woven in Kerala" }),
      makeSection("countdown", "drop", { body: "Until Sunday" }),
      makeSection("scrolling_words", "words", { words: ["Silk"] }),
      makeSection("shop_look", "look", { imageUrl: "https://cdn.example/a.jpg" })
    );
    for (const start of [null, own, apply(own, "utsav"), apply(own, "offer-led")]) {
      for (const preset of STORE_LAYOUTS) {
        for (const look of [false, true]) {
          const once = applyLayoutPreset(start, preset, { look });
          expect(applyLayoutPreset(once, preset, { look })).toEqual(once);
        }
      }
    }
  });

  it("titles that a premium layout supplied go with it when an older theme is installed, and the seller's stay", () => {
    const atelier = (start: StoreLayout) => installTheme(start, findTheme("atelier"), { applyLayout: true });
    for (const id of PREMIUM) expect(settingsOf(atelier(apply(null, id)), "featured_products").title).toBe("Featured picks");
    expect(settingsOf(apply(atelier(apply(null, "spotlight")), "hero-product"), "featured_products").title).toBe("Our bestseller");
    expect(settingsOf(atelier(installTheme(apply(null, "spotlight"), findTheme("maison"), { applyLayout: true })), "featured_products").title).toBe("Featured picks");
    expect(settingsOf(atelier(apply(null, "utsav")), "countdown").title).toBe("Ends soon");
    const own = store(makeSection("featured_products", "f", { title: "Amma's choice" }));
    expect(settingsOf(atelier(apply(own, "spotlight")), "featured_products").title).toBe("Amma's choice");
    // Lookbook supplied this one, and stays in place when only the look changes.
    const lookbook = installTheme(apply(null, "lookbook"), findTheme("cinema"));
    expect(settingsOf(installTheme(lookbook, findTheme("nest")), "featured_products")).toMatchObject({ title: "New arrivals", autoFill: false });
  });

  it("a premium look tried on and taken off again changes no title", () => {
    for (const title of ["New arrivals", "The collection", "New in"]) {
      for (const layoutId of ["", "lookbook", "runway"]) {
        const own = storeLayoutSchema.parse({ themeId: "nest", layoutId, sections: [makeSection("featured_products", "f", { title }), makeSection("tile_mosaic", "t", { title: "Pick a gift" })] });
        const tried = installTheme(own, findTheme("cinema"));
        const back = installTheme(tried, findTheme("nest"));
        for (const layout of [tried, back]) {
          expect(settingsOf(layout, "featured_products").title).toBe(title);
          expect(settingsOf(layout, "tile_mosaic").title).toBe("Pick a gift");
        }
        // A premium layout stays in place when only the look changes, and still fills itself.
        expect(settingsOf(back, "featured_products").autoFill).toBe(layoutId === "runway");
      }
    }
  });

  it("titles a premium layout supplied go when a premium theme brings its own structure; without such a layout they are the seller's", () => {
    const install = (start: StoreLayout, id: string) => installTheme(start, findTheme(id), { applyLayout: true });
    expect(settingsOf(install(apply(null, "living"), "runway"), "shop_look").title).toBe("Shop the look");
    expect(settingsOf(install(apply(null, "living"), "runway"), "featured_products")).toMatchObject({ title: "Featured picks", display: "tall", autoFill: true });
    const own = install(store(makeSection("featured_products", "f", { title: "New arrivals" })), "cinema");
    for (const next of [own, install(own, "runway"), install(own, "atelier"), apply(own, "video-first")]) expect(settingsOf(next, "featured_products").title).toBe("New arrivals");
  });

  it("the premium titles listed for clearing are the ones the layouts use", () => {
    const used: Record<string, string[]> = {};
    for (const block of STORE_LAYOUTS.filter((layout) => layout.premium).flatMap((layout) => layout.blocks)) if ("title" in block && block.title) (used[block.type] ??= []).push(block.title);
    expect(PREMIUM_TITLES).toEqual(used);
  });
});

describe("what the seller has when the design changes", () => {
  const apply = (start: StoreLayout, ...ids: string[]) => ids.reduce((layout, id) => applyLayoutPreset(layout, findLayout(id)!), start);
  const byId = (layout: StoreLayout, id: string) => layout.sections.find((s) => s.id === id);

  it("a grid of chosen categories is kept, hidden, and comes back with its title", () => {
    const settings = { title: "Our weaves", categoryIds: [uuid(1), uuid(2)] };
    const base = storeLayoutSchema.parse({ sections: [makeSection("category_grid", "cats", settings), makeSection("catalog", "catalog")] });
    for (const preset of STORE_LAYOUTS.filter((layout) => layout.premium)) {
      const during = apply(base, preset.id);
      expect(byId(during, "cats")).toMatchObject({ visible: false, settings });
      expect(byId(apply(during, "category-explorer"), "cats")).toMatchObject({ visible: true, settings });
    }
    expect(byId(apply(base, "minimal"), "cats")).toMatchObject({ visible: false, settings });
    expect(byId(installTheme(base, findTheme("couture"), { applyLayout: true }), "cats")).toMatchObject({ visible: false, settings });
    expect(hasMerchantContent(makeSection("category_grid", "a", { title: "Our weaves" }))).toBe(false);
  });

  describe.each([28, 30])("with %i sections", (count) => {
    const written = Array.from({ length: count - 2 }, (_, n) => makeSection("rich_text", `text-${n}`, { body: `Text ${n}` }));
    const full = storeLayoutSchema.parse({ sections: [makeSection("hero", "hero", { title: "Diwali drop" }), ...written, makeSection("catalog", "catalog", { title: "Everything we make" })] });
    const changes: Array<[string, (layout: StoreLayout) => StoreLayout, string[]]> = [
      ...STORE_LAYOUTS.map((preset): [string, (layout: StoreLayout) => StoreLayout, string[]] => [`layout ${preset.id}`, (layout) => applyLayoutPreset(layout, preset), preset.blocks.map((block) => block.type)]),
      ...STORE_THEMES.map((theme): [string, (layout: StoreLayout) => StoreLayout, string[]] => [`theme ${theme.id}`, (layout) => installTheme(layout, theme, { applyLayout: true }), theme.sections]),
    ];

    it.each(changes)("%s leaves out its own empty sections, never the seller's", (_, change, plan) => {
      const next = change(full);
      expect(next.sections.length).toBeLessThanOrEqual(30);
      for (const { id, settings } of written) expect(byId(next, id)?.settings).toEqual(settings);
      expect(byId(next, "hero")?.settings).toMatchObject({ title: "Diwali drop" });
      expect(next.sections.at(-1)).toMatchObject({ id: "catalog", visible: true, settings: { title: "Everything we make" } });
      const added = next.sections.filter((s) => !full.sections.some((own) => own.id === s.id)).map((s) => s.type);
      // The first ones of the design are those that fit.
      const missing = plan.filter((type, index) => !["hero", "catalog"].includes(type) && !(type === "rich_text" && plan.indexOf(type) === index));
      expect(added).toEqual(missing.slice(0, 30 - count));
      expect(change(next)).toEqual(next);
    });

    it("the sections that fit still get the layout's styles", () => {
      const styles = (id: string) => apply(full, id).sections.filter((s) => s.visible).map((s) => { const own = s.settings as Record<string, unknown>; return [s.type, own.style ?? own.display ?? ""]; });
      const some = count === 28;
      expect(styles("cinema")).toEqual([["hero", "moving"], ...(some ? [["scrolling_words", ""], ["featured_products", "grid"]] : []), ["catalog", ""]]);
      expect(styles("category-explorer")).toEqual([["hero", "covers"], ...(some ? [["category_grid", "round"], ["best_sellers", "rail"]] : []), ["catalog", ""]]);
    });
  });
});

describe("older layouts on a store that never had a premium design", () => {
  const start = () =>
    storeLayoutSchema.parse({
      themeId: "nest",
      motion: "gentle",
      tokens: { accent: "#123456" },
      header: { menu: [{ label: "Sale", kind: "url", value: "https://example.com" }] },
      sections: [
        makeSection("hero", "hero", { title: "Diwali drop", style: "split" }),
        makeSection("category_grid", "cats", { title: "Our weaves", categoryIds: [uuid(1)], style: "mosaic" }),
        makeSection("featured_products", "picks", { title: "New arrivals", display: "tall", autoFill: true }),
        makeSection("countdown", "drop", { style: "festive", body: "Until Sunday" }),
        makeSection("testimonials", "reviews", { items: [{ name: "Asha", quote: "Great!", rating: 5, location: "" }] }),
        makeSection("catalog", "catalog", { title: "Everything" }),
      ],
    });
  /** One line per section: "-" when hidden, its id (type for a new one), style, title and what else a layout can set. */
  const lines = (layout: StoreLayout) => {
    const own = start().sections.map((s) => s.id);
    return layout.sections.map(({ id, type, visible, settings }) => {
      const { style, display, layout: videos, title, eyebrow, autoFill, endsAt } = settings as Record<string, unknown>;
      const days = typeof endsAt === "string" ? `${Math.round((new Date(endsAt).getTime() - Date.now()) / 86_400_000)} days` : "";
      return [`${visible ? "" : "-"}${own.includes(id) ? id : type}`, style ?? display ?? videos, title && `"${title}"`, type === "category_grid" && eyebrow, autoFill && "autoFill", days].filter(Boolean).join(" ");
    });
  };
  const hero = (style: string) => `hero ${style} "Diwali drop"`;
  const picks = 'picks tall "New arrivals" autoFill';
  const [cats, drop, reviews, catalog] = ['-cats mosaic "Our weaves"', '-drop festive "Ends soon"', '-reviews "What customers say"', 'catalog "Everything"'];

  it.each<[string, string[]]>([
    ["catalog-first", [hero("covers"), "trust_badges", cats, drop, reviews, catalog]],
    ["category-explorer", [hero("covers"), 'cats round "Our weaves"', 'best_sellers rail "Best sellers"', 'category_grid rows "Top picks in every category" Browse', drop, reviews, catalog]],
    ["lookbook", [hero("statement"), picks, 'video_shopping reels "Style it"', 'cats rows "Our weaves" Curated for you', 'reviews "What customers say"', drop, catalog]],
    ["brand-story", [hero("intro"), "rich_text", picks, 'reviews "What customers say"', "trust_badges", cats, drop, catalog]],
    ["offer-led", ['drop standard "Ends soon" 7 days', 'promo_banner "Limited time offer"', hero("covers"), 'bundles "Better together"', 'best_sellers rail "Best sellers"', cats, reviews, catalog]],
    ["video-first", [hero("split"), 'video_shopping reels "Watch and shop"', picks, 'upsell "You may also like"', 'reviews "What customers say"', cats, drop, catalog]],
    ["hero-product", [hero("split"), picks, "trust_badges", "rich_text", 'reviews "What customers say"', 'upsell "Goes well with"', cats, drop, catalog]],
    ["quick-reorder", ['best_sellers rail "Buy again"', 'cats tiles "Our weaves"', 'bundles "Combo packs"', picks, '-hero split "Diwali drop"', drop, reviews, catalog]],
    ["gallery", [hero("covers"), 'cats photo "Our weaves" Explore', picks, "rich_text", 'reviews "What customers say"', drop, catalog]],
    ["profile", [hero("profile"), 'cats round "Our weaves"', "profile_tabs", 'picks grid "New arrivals" autoFill', 'best_sellers grid "Trending now"', drop, reviews, catalog]],
    ["minimal", [hero("intro"), cats, drop, reviews, catalog]],
  ])("%s", (id, expected) => {
    const base = start();
    const next = applyLayoutPreset(base, findLayout(id)!);
    expect(lines(next)).toEqual(expected);
    expect(next).toMatchObject({ themeId: "nest", layoutId: id, motion: "gentle", tokens: base.tokens });
    expect(next.header).toEqual({ ...base.header, showCategoryBar: id !== "profile", announcement: { ...base.header.announcement, style: id === "offer-led" ? "marquee" : "static" } });
  });

  it("covers every older layout", () => {
    expect(STORE_LAYOUTS.filter((layout) => !layout.premium)).toHaveLength(11);
  });
});
