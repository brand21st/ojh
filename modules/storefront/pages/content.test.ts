import { describe, expect, it } from "vitest";
import { makeSection, SECTION_TYPES, type LayoutSection } from "../layout/schema";
import {
  MAX_PAGE_SECTIONS,
  PAGE_SECTION_TYPES,
  freeSlug,
  isAutomaticSlug,
  isPageSlug,
  normalizePageContent,
  normalizePageSections,
  pageHeadingFromHero,
  pagePath,
  pageSeo,
  pageSlugFromHref,
  publishProblem,
  slugFromTitle,
  withoutUnfinishedRows,
  type PageContent,
} from "./content";

const store = { storeName: "Tekiom", logoUrl: "https://cdn.example/logo.png" };
const page = (patch: Partial<PageContent> = {}): PageContent => ({
  title: "About us",
  sections: [],
  seoTitle: "",
  seoDescription: "",
  showInFooter: false,
  noindex: false,
  ...patch,
});
const hidden = (section: LayoutSection): LayoutSection => ({ ...section, visible: false });

describe("page sections", () => {
  it("a page never gets a product grid", () => {
    expect(normalizePageSections([])).toEqual([]);
    expect(normalizePageSections("nope")).toEqual([]);
    const sections = normalizePageSections([{ id: "c", type: "catalog" }, { id: "p", type: "profile_tabs" }, { id: "t", type: "rich_text" }]);
    expect(sections.map((s) => s.id)).toEqual(["t"]);
    expect(PAGE_SECTION_TYPES).toEqual(SECTION_TYPES.filter((type) => type !== "catalog" && type !== "profile_tabs"));
  });

  it("cover and profile heroes become intro on a page", () => {
    const style = (value?: string) => normalizePageSections([{ id: "h", type: "hero", settings: { title: "Hi", style: value } }])[0].settings;
    expect(style("covers")).toMatchObject({ title: "Hi", style: "intro" });
    expect(style("profile")).toMatchObject({ style: "intro" });
    expect(style(undefined)).toMatchObject({ style: "intro" });
    expect(style("split")).toMatchObject({ style: "split" });
  });

  it("keeps at most 20 sections and 30 questions", () => {
    const blocked = Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, type: "catalog" }));
    const many = Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, type: "rich_text" }));
    const sections = normalizePageSections([...blocked, ...many]);
    expect(sections).toHaveLength(MAX_PAGE_SECTIONS);
    expect(sections[0].id).toBe("t0");
    const items = Array.from({ length: 35 }, (_, i) => ({ question: `Q${i}`, answer: `A${i}` }));
    const [faq] = normalizePageSections([{ id: "f", type: "faq", settings: { items } }]) as LayoutSection<"faq">[];
    expect(faq.settings.items).toEqual(items.slice(0, 30));
  });

  it("keeps the home page's singleton and duplicate id rules", () => {
    const sections = normalizePageSections([
      { id: "a", type: "hero" },
      { id: "b", type: "hero" },
      { id: "f1", type: "faq" },
      { id: "f2", type: "faq" },
      { id: "f2", type: "rich_text" },
    ]);
    expect(sections.map((s) => s.id)).toEqual(["a", "f1", "f2"]);
  });

  it("drops javascript: from ctaHref and imageUrl", () => {
    const [section] = normalizePageSections([{ id: "i", type: "image_text", settings: { ctaHref: "javascript:alert(1)", imageUrl: "javascript:alert(1)" } }]);
    expect(section.settings).toMatchObject({ ctaHref: "", imageUrl: "" });
    const [hero] = normalizePageSections([{ id: "h", type: "hero", settings: { imageUrl: "javascript:alert(1)" } }]);
    expect(hero.settings).toMatchObject({ imageUrl: "" });
  });
});

describe("page content", () => {
  it("fills missing fields and rejects anything that isn't an object", () => {
    expect(normalizePageContent({ title: "  About us " })).toEqual(page());
    expect(normalizePageContent({ title: "Sale", showInFooter: true, noindex: true, extra: 1 })).toEqual(page({ title: "Sale", showInFooter: true, noindex: true }));
    for (const raw of [null, undefined, "x", 4, []]) expect(normalizePageContent(raw)).toBeNull();
  });

  it("is unchanged when normalized twice", () => {
    const once = normalizePageContent({ title: "A", sections: [{ id: "h", type: "hero" }, { id: "f", type: "faq", settings: { items: [{ question: "Q" }] } }] });
    expect(normalizePageContent(JSON.parse(JSON.stringify(once)))).toEqual(once);
  });

  it("knows when the hero is the main heading", () => {
    const hero = makeSection("hero", "h");
    const text = makeSection("rich_text", "t");
    expect(pageHeadingFromHero(page({ sections: [hero, text] }))).toBe(true);
    expect(pageHeadingFromHero(page({ sections: [hidden(text), hero] }))).toBe(true);
    expect(pageHeadingFromHero(page({ sections: [text, hero] }))).toBe(false);
    expect(pageHeadingFromHero(page({ sections: [hidden(hero), text] }))).toBe(false);
    expect(pageHeadingFromHero(page())).toBe(false);
  });

  it("says why a page can't be published", () => {
    const text = makeSection("rich_text", "t");
    expect(publishProblem(page({ title: " ", sections: [text] }))).toBe("Give the page a title.");
    expect(publishProblem(page())).toBe("Show at least one section before publishing.");
    expect(publishProblem(page({ sections: [hidden(text)] }))).toBe("Show at least one section before publishing.");
    expect(publishProblem(page({ sections: [text] }))).toBeNull();
  });
});

describe("page addresses", () => {
  it("accepts only lowercase letters, digits and single inner hyphens", () => {
    for (const slug of ["about", "diwali-sale-2026", "a".repeat(60)]) expect(isPageSlug(slug)).toBe(true);
    for (const slug of ["", "About", "-a", "a-", "a--b", "a/b", "a b", "about\n", "a".repeat(61)]) expect(isPageSlug(slug)).toBe(false);
  });

  it("suggests a slug from the title", () => {
    expect(slugFromTitle("Diwali Sale 2026!")).toBe("diwali-sale-2026");
    expect(slugFromTitle("Café menu")).toBe("cafe-menu");
    expect(slugFromTitle("ദീപാവലി")).toBe("page");
    expect(slugFromTitle(`${"a".repeat(59)} sale`)).toBe("a".repeat(59));
  });

  it("knows an address made from the title, also with the number a taken address gets", () => {
    const long = "a".repeat(60);
    for (const [slug, title] of [["sale", "Sale"], ["sale-2", "Sale"], ["top-10", "Top 10"], ["page-3", "ദീപാവലി"], [freeSlug(long, [long]), long]]) expect(isAutomaticSlug(slug, title)).toBe(true);
    for (const [slug, title] of [["about", "About us"], ["sale-now", "Sale"], ["sale-", "Sale"], ["", "Sale"]]) expect(isAutomaticSlug(slug, title)).toBe(false);
  });

  it("finds a free slug within 60 characters", () => {
    expect(freeSlug("about", [])).toBe("about");
    expect(freeSlug("about", ["about", "about-2"])).toBe("about-3");
    const long = "a".repeat(60);
    expect(freeSlug(long, [long])).toBe(`${"a".repeat(58)}-2`);
    const hyphen = `${"a".repeat(57)}-bc`;
    expect(isPageSlug(freeSlug(hyphen, [hyphen]))).toBe(true);
  });

  it("reads the slug back from a page link", () => {
    expect(pagePath("about")).toBe("/pages/about");
    for (const href of ["/pages/about", "/pages/about#x", "/pages/about?y=1", "/pages/about/"]) expect(pageSlugFromHref(href)).toBe("about");
    for (const href of ["/pages/", "/pages/About", "/pages/a/b", "https://x.com/pages/about", "/category/a", ""]) expect(pageSlugFromHref(href)).toBeNull();
  });
});

describe("page SEO", () => {
  it("falls back to the title, first visible text and first image", () => {
    const seo = pageSeo(
      page({
        sections: [
          hidden(makeSection("rich_text", "x", { body: "Hidden" })),
          makeSection("rich_text", "t", { title: "Heading only" }),
          makeSection("image_text", "i", { body: "We sell\n\nphone  cases.", imageUrl: "https://cdn.example/a.jpg" }),
          makeSection("promo_banner", "p", { body: "Later", imageUrl: "https://cdn.example/b.jpg" }),
        ],
      }),
      store
    );
    expect(seo).toEqual({ title: "About us · Tekiom", description: "We sell phone cases.", image: "https://cdn.example/a.jpg" });
  });

  it("cuts long text to 160 characters at a word", () => {
    const describe = (body: string) => pageSeo(page({ sections: [makeSection("rich_text", "t", { body })] }), store).description;
    expect(describe("handmade ".repeat(40))).toBe("handmade ".repeat(17).trim());
    expect(describe(`${"a".repeat(80)} ${"b".repeat(79)} more`)).toBe(`${"a".repeat(80)} ${"b".repeat(79)}`);
    expect(describe("x".repeat(200))).toBe("x".repeat(160));
  });

  it("uses a hero subtitle, or the first written answer", () => {
    const faq = makeSection("faq", "f", { items: [{ question: "Open?", answer: "" }, { question: "Where?", answer: "Kochi." }] });
    expect(pageSeo(page({ sections: [faq] }), store).description).toBe("Kochi.");
    expect(pageSeo(page({ sections: [makeSection("hero", "h", { subtitle: "Up to half off" }), faq] }), store).description).toBe("Up to half off");
  });

  it("shares only images with a full web address, and never half a question", () => {
    const banner = (id: string, imageUrl: string) => makeSection("promo_banner", id, { imageUrl });
    const image = (urls: string[], logoUrl: string | null = null) => pageSeo(page({ sections: urls.map((url, i) => banner(`b${i}`, url)) }), { storeName: "Tekiom", logoUrl }).image;
    expect(image(["#", "/", "/pages/about", "https://cdn.example/b.jpg"])).toBe("https://cdn.example/b.jpg");
    expect(image(["#"], store.logoUrl)).toBe(store.logoUrl);
    expect(image(["#"], "/logo.png")).toBeNull();
    const faq = makeSection("faq", "f", { items: [{ question: "", answer: "Half written" }, { question: "Where?", answer: "Kochi." }] });
    expect(pageSeo(page({ sections: [faq] }), store).description).toBe("Kochi.");
  });

  it("prefers the merchant's own words, then the logo, then nothing", () => {
    expect(pageSeo(page({ seoTitle: "Our story", seoDescription: "Since the start" }), store)).toEqual({ title: "Our story", description: "Since the start", image: store.logoUrl });
    expect(pageSeo(page(), { storeName: "Tekiom", logoUrl: null })).toMatchObject({ description: "", image: null });
  });
});

it("leaves out only the unfinished row of a list, which would otherwise be emptied when stored", () => {
  const video = { url: "https://youtu.be/abc", caption: "", productIds: [] };
  const review = { name: "Asha", quote: "Lovely.", rating: 5, location: "" };
  const badge = { title: "Fast", body: "" };
  const question = { question: "Half", answer: "" };
  const content = page({
    sections: [
      makeSection("video_shopping", "v", {}), makeSection("testimonials", "t", {}), makeSection("trust_badges", "b", {}), makeSection("faq", "f", { items: [question] }), makeSection("rich_text", "r", { body: "Hi" }),
    ].map((section) => ({
      ...section,
      settings: {
        ...section.settings,
        ...(section.id === "v" ? { videos: [video, { ...video, url: "youtu" }] } : section.id === "t" ? { items: [review, { ...review, quote: " " }] } : section.id === "b" ? { items: [{ title: "", body: "x" }, badge] } : {}),
      },
    })) as LayoutSection[],
  });
  const stored = normalizePageContent(withoutUnfinishedRows(content))!.sections.map((section) => section.settings as { items?: unknown[]; videos?: unknown[]; body?: string });
  expect(stored.map((settings) => settings.videos ?? settings.items ?? settings.body)).toEqual([[video], [review], [badge], [question], "Hi"]);
});
