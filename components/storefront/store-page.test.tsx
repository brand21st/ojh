// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreApp } from "@/components/storefront/store-app";
import type { StorePayload } from "@/components/storefront/store-types";
import { api } from "@/lib/hooks/use-api";
import { pageStructuredData } from "@/modules/storefront/host-seo";
import { AUTO_PRODUCTS } from "@/modules/storefront/layout/premium";
import { makeSection, normalizeStoreLayout, type LayoutSection } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import type { StoreFacts } from "@/modules/storefront/pages/facts";

vi.mock("@/lib/hooks/use-api", async (original) => ({ ...(await original<typeof import("@/lib/hooks/use-api")>()), api: vi.fn(async () => ({})) }));

const [first, second, third] = marketplaceFixture.products.items;
const COVER = "/cover.jpg";
const facts: StoreFacts = {
  contact: { whatsapp: "9876543210", phone: "98765 43210", email: "hello@demo.example", addressLines: ["12 MG Road", "Kochi, Kerala"] },
  delivery: { version: 1, charge: 60, freeAbove: 999, codFee: 40 },
  cod: "all",
  prepaid: "all",
  codAdvance: false,
  onlinePayment: true,
  returnsPolicy: true,
};
const text = makeSection("rich_text", "text", { body: "Lamps and sweets" });

function page(sections: LayoutSection[], over: Partial<StorePayload> = {}): StorePayload {
  return {
    ...marketplaceFixture,
    workspace: "demo",
    slides: [{ id: "cover", imageUrl: COVER, title: "Cover", subtitle: null, ctaLabel: null }],
    pageSlugs: ["about", "sale"],
    facts: null,
    sectionProducts: {},
    page: { kind: "custom", slug: "sale", content: { title: "Diwali sale", sections, seoTitle: "", seoDescription: "", showInFooter: false, noindex: false } },
    ...over,
  };
}
const app = (store: StorePayload, basePath = "/store/demo") => (
  <QueryClientProvider client={new QueryClient()}>
    <StoreApp workspace="demo" basePath={basePath} initialStore={store} />
  </QueryClientProvider>
);
function show(store: StorePayload, basePath?: string) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(app(store, basePath));
  return root;
}
const link = (root: Element, name: string) => [...root.querySelectorAll("a")].find((item) => (item.getAttribute("aria-label") ?? item.textContent)?.trim() === name)?.getAttribute("href");
const headings = (root: Element) => [...root.querySelectorAll("h1")].map((item) => item.textContent);

describe("headings", () => {
  const hero = (style: "intro" | "split" | "statement", title = "Light up your home") => makeSection("hero", "hero", { style, title });

  it.each(["intro", "split", "statement"] as const)("a page has exactly one h1, with a %s hero first and without a hero", (style) => {
    expect(headings(show(page([hero(style), text])))).toEqual(["Light up your home"]);
    expect(headings(show(page([hero(style, "")])))).toEqual(["Diwali sale"]);
    expect(headings(show(page([text])))).toEqual(["Diwali sale"]);
    const later = show(page([text, hero(style)]));
    expect(headings(later)).toEqual(["Diwali sale"]);
    expect([...later.querySelectorAll("h2")].map((item) => item.textContent)).toContain("Light up your home");
    expect(headings(show(page([{ ...hero(style), visible: false }, text])))).toEqual(["Diwali sale"]);
  });

  it("a page whose sections all render nothing still says what it is", () => {
    expect(headings(show(page([makeSection("contact_details", "contact")])))).toEqual(["Diwali sale"]);
  });

  it("only a page keeps space between its last section and the footer", () => {
    const above = (store: StorePayload) => show(store).querySelector("[data-page]")?.nextElementSibling?.tagName;
    expect(above(page([text]))).toBe("FOOTER");
    expect(above({ ...page([text]), page: null })).toBeUndefined();
  });

  it("does not repeat the page title above the questions", () => {
    const store = page([makeSection("faq", "faq", { title: "diwali sale", items: [{ question: "Where?", answer: "Kochi." }] })]);
    expect([...show(store).querySelectorAll("h1, h2")].map((item) => item.textContent?.toLowerCase()).filter((title) => title === "diwali sale")).toHaveLength(1);
  });
});

describe("sections", () => {
  it("home-only and unknown sections render nothing on a page", () => {
    const root = show(page([makeSection("catalog", "catalog"), makeSection("profile_tabs", "tabs"), { ...text, id: "x", type: "later" } as never, text]));
    expect(root.querySelector("#all-products")).toBeNull();
    expect(root.querySelector("[aria-label='Store sections']")).toBeNull();
    expect(root.textContent).toContain("Lamps and sweets");
  });

  it("question text with <b> shows as text", () => {
    const root = show(page([makeSection("faq", "faq", { items: [{ question: "Is it <b>real</b>?", answer: "<script>alert(1)</script> Yes" }] })]));
    expect(root.querySelector("summary")?.textContent).toBe("Is it <b>real</b>?");
    expect(root.querySelector("details b, details script")).toBeNull();
    expect(root.querySelector("details")?.textContent).toContain("<script>alert(1)</script> Yes");
  });

  it("a page hero uses its own image, else a product photo, never the cover", () => {
    const photo = { ...first, imageUrls: ["/photo.jpg"] };
    const products = { ...marketplaceFixture.products, items: [photo], featured: [], bestSellers: [], related: [] };
    for (const style of ["intro", "split", "statement", "covers"] as const) {
      const own = show(page([makeSection("hero", "hero", { style, imageUrl: "https://cdn.example/own.jpg" })], { products })).innerHTML;
      expect(own).toContain("own.jpg");
      expect(own).not.toContain("photo.jpg");
      for (const imageUrl of ["", "#"]) {
        const other = show(page([makeSection("hero", "hero", { style, imageUrl })], { products })).innerHTML;
        expect(other).toContain("photo.jpg");
        expect(other).not.toContain("cover.jpg");
      }
    }
  });

  it("a page hero prefers a best seller's photo to an automatic product's", () => {
    const [auto, best] = [{ ...first, imageUrls: ["/auto.jpg"] }, { ...second, imageUrls: ["/best.jpg"] }];
    const products = { ...marketplaceFixture.products, items: [auto], featured: [], bestSellers: [best], related: [] };
    const html = show(page([makeSection("hero", "hero", { style: "split" })], { products, sectionProducts: { [AUTO_PRODUCTS]: [auto] } })).innerHTML;
    expect(html).toContain("best.jpg");
    expect(html).not.toContain("auto.jpg");
  });

  it("featured products show the page's own list, or nothing", () => {
    const section = makeSection("featured_products", "picks", { title: "Our picks", display: "grid" });
    const names = (root: Element) => [...root.querySelectorAll("article a[aria-label]")].map((item) => item.getAttribute("aria-label"));
    expect(names(show(page([section], { sectionProducts: { picks: [third, second] } })))).toEqual([`View Block print tee`, `View ${second.name}`]);
    const empty = show(page([section], { sectionProducts: { picks: [] } }));
    expect(names(empty)).toEqual([]);
    expect(empty.textContent).not.toContain("Our picks");
  });

  it("best sellers leave out only what the page's own picks already show", () => {
    const products = { ...marketplaceFixture.products, featured: [first], bestSellers: [first, second] };
    const best = makeSection("best_sellers", "best");
    expect(show(page([best], { products })).querySelectorAll("#best-sellers article")).toHaveLength(2);
    expect(show(page([makeSection("featured_products", "picks"), best], { products, sectionProducts: { picks: [second] } })).querySelectorAll("#best-sellers article")).toHaveLength(1);
  });
});

describe("contact details", () => {
  const contact = (over = {}) => makeSection("contact_details", "contact", over);
  const found = (root: Element) => [...root.querySelectorAll("#section-contact a")].map((item) => item.getAttribute("href"));

  it("contact links are tel:, mailto: and https://wa.me/91…", () => {
    const root = show(page([contact()], { facts }));
    expect(found(root)).toEqual(["https://wa.me/919876543210", "tel:9876543210", "mailto:hello@demo.example"]);
    expect(root.querySelector("address")?.textContent).toContain("12 MG Road");
  });

  it("leaves out missing and switched off values", () => {
    const some = { ...facts, contact: { ...facts.contact, email: null, addressLines: [] } };
    const root = show(page([contact({ showPhone: false })], { facts: some }));
    expect(found(root)).toEqual(["https://wa.me/919876543210"]);
    expect(root.querySelector("address")).toBeNull();
  });

  it("renders nothing with no values left", () => {
    const none = { ...facts, contact: { whatsapp: null, phone: null, email: null, addressLines: [] } };
    for (const store of [page([contact({ body: "Write to us" })], { facts: none }), page([contact()]), page([contact({ showWhatsapp: false, showPhone: false, showEmail: false, showAddress: false })], { facts })]) {
      expect(show(store).querySelector("#section-contact")).toBeNull();
    }
  });
});

describe("questions", () => {
  const items = [{ question: "Do you gift wrap?", answer: "Yes." }, { question: "No answer yet", answer: "" }, { question: "", answer: "No question yet" }];
  const questions = (root: Element) => [...root.querySelectorAll("summary")].map((item) => item.textContent);

  it.each([
    ["with facts", facts],
    ["without a returns policy", { ...facts, returnsPolicy: false }],
    ["without facts", null],
  ])("FAQPage lists exactly the questions on the page, %s", (_, known) => {
    const store = page([makeSection("faq", "one", { items, autoTracking: false }), { ...makeSection("faq", "two", { items }), visible: false }], { facts: known });
    store.page!.kind = "faq";
    const data = pageStructuredData({ kind: "faq", content: store.page!.content, facts: known, storeName: "Demo", url: "https://demo.example/pages/faq", storeUrl: "https://demo.example" });
    const listed = (data as unknown as { mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }> }).mainEntity;
    const root = show(store);
    expect(listed.map((item) => item.name)).toEqual(questions(root));
    listed.forEach((item, index) => expect(root.querySelectorAll("details")[index].textContent).toContain(item.acceptedAnswer.text));
    expect(questions(root)).toEqual(["Do you gift wrap?", ...(known ? ["How much is delivery?", "How can I pay?"] : []), ...(known?.returnsPolicy ? ["Can I return an item?"] : [])]);
  });

  it("the tracking answer links to /track on both the store path and a store subdomain; the returns answer links under the store", () => {
    const store = page([makeSection("faq", "faq")], { facts });
    expect(link(show(store), "Order tracking")).toBe("/track");
    expect(link(show(store), "Returns policy")).toBe("/store/demo/returns");
    expect(link(show(store, ""), "Order tracking")).toBe("/track");
    expect(link(show(store, ""), "Returns policy")).toBe("/returns");
  });

  it("no questions renders nothing", () => {
    expect(show(page([makeSection("faq", "faq", { items: items.slice(1) })])).querySelector("#section-faq")).toBeNull();
  });
});

describe("premium settings that the store does not draw yet", () => {
  const home = (sections: LayoutSection[]) => show({ ...page([]), page: null, layout: normalizeStoreLayout({ sections }) });

  it("a moving or two-photo hero is the branded intro, without the cover", () => {
    const html = (style: "intro" | "moving" | "duo" | "covers") => home([makeSection("hero", "hero", { style, title: "Woven" })]).innerHTML;
    expect(html("moving")).toBe(html("intro"));
    expect(html("duo")).toBe(html("intro"));
    expect(html("covers")).not.toBe(html("intro"));
  });

  it("tall featured products are the swipeable row", () => {
    const html = (display: "rail" | "tall") => home([makeSection("featured_products", "picks", { display })]).innerHTML;
    expect(html("rail")).toContain("Featured picks");
    expect(html("tall")).toBe(html("rail"));
  });

  it("the new sections draw nothing, on the home page and on a page", () => {
    const added = [
      makeSection("photo_strip", "a", { title: "Unseen" }),
      makeSection("scrolling_words", "b", { words: ["Unseen"] }),
      makeSection("product_spotlight", "c", { title: "Unseen" }),
      makeSection("before_after", "d", { title: "Unseen" }),
      makeSection("shop_look", "e", { title: "Unseen" }),
      makeSection("tile_mosaic", "f", { title: "Unseen" }),
      makeSection("story_steps", "g", { title: "Unseen" }),
    ];
    expect(home([text, ...added]).textContent).not.toContain("Unseen");
    expect(show(page([text, ...added])).textContent).not.toContain("Unseen");
  });
});

it("shoppers never see a half-written review", () => {
  const reviews = (...names: string[]) => makeSection("testimonials", "reviews", { title: "Reviews", items: names.map((name) => ({ name, quote: "Lovely lamps", rating: 5, location: "Kochi" })) });
  const root = show(page([reviews("", "Asha")]));
  expect(root.querySelectorAll("#section-reviews li")).toHaveLength(1);
  expect(root.querySelector("#section-reviews")!.textContent).toContain("Asha");
  expect(show(page([reviews("")])).querySelector("#section-reviews")).toBeNull();
});

describe("links", () => {
  const menu = (value: string, kind = "url") => ({ label: value, kind, value });
  const design = (links: unknown[]) => normalizeStoreLayout({ tokens: { mobileNav: true }, header: { announcement: { enabled: true, text: "Offer", href: "#all-products" }, menu: links } });

  it("View all and Shop buttons on a page link to the store home #all-products; a category opens /category/{slug}", () => {
    const store = page(
      [
        makeSection("hero", "hero", { style: "split", ctaLabel: "Shop now" }),
        makeSection("best_sellers", "best", { display: "grid" }),
        makeSection("category_grid", "grid", { eyebrow: "Browse" }),
        makeSection("category_grid", "photos", { style: "photo" }),
        makeSection("category_grid", "rows", { style: "rows" }),
        makeSection("countdown", "drop", { endsAt: "2099-01-01T00:00:00.000Z" }),
      ],
      { layout: design([menu("apparel", "category")]), sectionProducts: { "rows:apparel": [first] } }
    );
    for (const [basePath, home] of [["/store/demo", "/store/demo"], ["", ""]]) {
      const root = show(store, basePath);
      const catalog = `${home || "/"}#all-products`;
      for (const name of ["Shop now", "View all", "All products", "Shop", "Shop the drop", "Offer"]) {
        expect([name, link(root, name)]).toEqual([name, catalog]);
      }
      for (const name of ["Apparel", "Shop Apparel"]) expect(link(root, name)).toBe(`${home}/category/apparel`);
      expect([...root.querySelectorAll("button")].filter((button) => !button.closest("footer")).map((button) => button.textContent).filter((name) => /^(View all|Shop|Home|Categories|Apparel)$/.test(name!))).toEqual([]);
      expect(root.querySelector("nav[aria-label='Quick navigation'] a")?.getAttribute("href")).toBe(home || "/");
    }
  });

  it("anchors of this page stay on it; all others open the store home", () => {
    const cta = (id: string, ctaHref: string) => makeSection("promo_banner", id, { ctaLabel: id, ctaHref });
    const root = show(page([cta("here", "#section-text"), cta("away", "#section-offers"), text], { layout: design([menu("text", "section")]) }));
    expect(link(root, "here")).toBe("#section-text");
    expect(link(root, "away")).toBe("/store/demo#section-offers");
    // The header belongs to the store: its sections are those of the home page.
    expect(link(root, "text")).toBe("/store/demo#section-text");
  });

  it("a menu link to a page not in pageSlugs is not rendered; a normal web link is", () => {
    const layout = design([menu("/pages/about"), menu("/pages/hidden"), menu("/pages/Not A Page"), menu("https://demo.example/blog")]);
    for (const store of [page([text], { layout }), { ...page([text], { layout }), page: null }]) {
      const root = show(store);
      expect(link(root, "/pages/about")).toBe("/store/demo/pages/about");
      expect(link(show(store, ""), "/pages/about")).toBe("/pages/about");
      expect(link(root, "/pages/hidden")).toBeUndefined();
      expect(link(root, "/pages/Not A Page")).toBeUndefined();
      expect(link(root, "https://demo.example/blog")).toBe("https://demo.example/blog");
    }
    const none = show(page([text], { layout: design([menu("/pages/hidden")]), pageSlugs: undefined }));
    expect(none.querySelector("[aria-label='Store menu']")).toBeNull();
  });

  it("a button to a page that is not live is not rendered", () => {
    const cta = (id: string, ctaHref: string) => makeSection("image_text", id, { body: "Text", ctaLabel: id, ctaHref });
    const root = show(page([cta("live", "/pages/about"), cta("gone", "/pages/hidden"), makeSection("promo_banner", "promo", { ctaLabel: "promo", ctaHref: "/pages/hidden" })]));
    expect(link(root, "live")).toBe("/store/demo/pages/about");
    expect(root.textContent).toContain("live");
    expect(root.textContent).not.toMatch(/gone|promo/);
  });
});

describe("in the browser", () => {
  let host: HTMLDivElement;
  let root: Root;
  async function open(store: StorePayload) {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root.render(app(store)));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  }
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    vi.mocked(api).mockClear();
    localStorage.clear();
    window.history.replaceState(null, "", "/store/demo/pages/sale?utm_source=ad");
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("pressing Enter in search on a page goes to the store home with ?q=, and typing does not change the page address", async () => {
    await open(page([text]));
    const input = host.querySelector<HTMLInputElement>("input[type=search]")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "brass & lamp");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(input.value).toBe("brass & lamp");
    expect(window.location.pathname + window.location.search).toBe("/store/demo/pages/sale?utm_source=ad");
    expect(vi.mocked(api).mock.calls.filter(([path]) => String(path).includes("/store/products"))).toEqual([]);
    expect(host.textContent).toContain("Lamps and sweets");
    const form = input.form!;
    expect([form.getAttribute("action"), form.method.toLowerCase(), input.name]).toEqual(["/store/demo", "get", "q"]);
  });

  const styles = ["intro", "split", "statement"] as const;
  const ownHero = (style: (typeof styles)[number], over?: Partial<StorePayload>) =>
    page([makeSection("hero", "hero", { style, title: "Our story", imageUrl: "/own.jpg?v=2" })], { products: { ...marketplaceFixture.products, items: [], bestSellers: [] }, ...over });
  const heroImages = () => [...host.querySelectorAll<HTMLImageElement>("section[aria-labelledby='hero-title'] img, section[aria-labelledby='store-title'] img")];

  it.each(styles)("the page's own image in the %s hero may be on any host, and is replaced when it fails", async (style) => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    await open(ownHero(style));
    expect(heroImages().map((image) => image.getAttribute("src"))).toEqual(["/own.jpg?v=2"]);
    await act(async () => void heroImages()[0].dispatchEvent(new Event("error")));
    expect(heroImages()).toEqual([]);
    expect(host.querySelector("h1")?.textContent).toBe("Our story");
  });

  it.each(styles)("a product photo takes the place of the page's own image that failed before the %s hero was ready", async (style) => {
    // happy-dom calls an image that never loaded complete, like a browser does with one that failed.
    await open(ownHero(style, { products: { ...marketplaceFixture.products, items: [{ ...second, imageUrls: ["/lamp.jpg"] }], bestSellers: [] } }));
    expect(heroImages()).toHaveLength(1);
    expect(decodeURIComponent(heroImages()[0].getAttribute("src")!)).toContain("/lamp.jpg");
  });

  it("an image that fails to load leaves the text readable", async () => {
    // happy-dom never loads images, and calls them complete.
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    await open(page([makeSection("image_text", "story", { title: "Our story", body: "Made by hand.\n\nIn Kochi.", imageUrl: "https://cdn.example/a.jpg", imageAlt: "The workshop" })]));
    const section = host.querySelector("#section-story")!;
    expect(section.querySelector("img")?.alt).toBe("The workshop");
    await act(async () => void section.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(section.querySelector("img")).toBeNull();
    expect([...section.querySelectorAll("h2, p")].map((item) => item.textContent)).toEqual(["Our story", "Made by hand.", "In Kochi."]);
  });
});
