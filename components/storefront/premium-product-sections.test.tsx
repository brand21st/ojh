// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreviewModeProvider } from "@/components/storefront/preview-mark";
import { StoreApp } from "@/components/storefront/store-app";
import type { StorePayload, StoreProduct } from "@/components/storefront/store-types";
import { AUTO_PRODUCTS } from "@/modules/storefront/layout/premium";
import { makeSection, normalizeStoreLayout, type LayoutSection } from "@/modules/storefront/layout/schema";
import { withoutMissing } from "@/modules/storefront/references";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { hasVariants } from "@/modules/storefront/variants";
import { loadParts } from "@/components/storefront/store-parts";

beforeAll(() => loadParts());

const [base] = marketplaceFixture.products.items;
const tee = marketplaceFixture.products.items.find(hasVariants)!;
const product = (id: string, over: Partial<StoreProduct> = {}): StoreProduct => ({ ...base, group: undefined, id, slug: id, name: `Name ${id}`, price: 899, compareAtPrice: null, discountPercent: null, bestSeller: false, onHand: 8, inStock: true, imageUrls: [`/${id}.jpg`], ...over });
const auto = [1, 2, 3, 4, 5, 6, 7].map((n) => product(`auto-${n}`));

type Over = Partial<StorePayload> & { own?: Record<string, StoreProduct[]>; featured?: StoreProduct[]; auto?: StoreProduct[] };
function home(sections: LayoutSection[], { own = {}, featured = [], auto: newest = auto, ...over }: Over = {}): StorePayload {
  return {
    ...marketplaceFixture,
    workspace: "demo",
    categories: [],
    slides: [],
    bundles: [],
    pageSlugs: [],
    featuredProductIds: [],
    products: { ...marketplaceFixture.products, items: [], featured, bestSellers: [], related: [] },
    sectionProducts: { ...own, [AUTO_PRODUCTS]: newest },
    layout: { ...normalizeStoreLayout({ sections: [] })!, motion: "lively", sections: [...sections, makeSection("catalog", "catalog")] },
    ...over,
  };
}
const onPage = (sections: LayoutSection[], over: Over = {}): StorePayload => ({
  ...home([], over),
  page: { kind: "custom", slug: "sale", content: { title: "Diwali sale", sections, seoTitle: "", seoDescription: "", showInFooter: false, noindex: false } },
});
const app = (store: StorePayload, editing = false): ReactNode => (
  <QueryClientProvider client={new QueryClient()}>
    <PreviewModeProvider value={editing ? { edit: true, selectedId: null } : null}>
      <StoreApp workspace="demo" basePath="/store/demo" initialStore={store} />
    </PreviewModeProvider>
  </QueryClientProvider>
);
/** The page as the server sends it. */
function sent(store: StorePayload, editing = false) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(app(store, editing));
  return root;
}

const srcOf = (img: Element) => decodeURIComponent(/url=([^&]+)/.exec(img.getAttribute("src") ?? "")?.[1] ?? img.getAttribute("src") ?? "");
const photosIn = (scope: Element) => [...scope.querySelectorAll("img")].map(srcOf);
const preloads = (root: Element) => [...root.querySelectorAll("link[rel=preload][as=image]")].map((link) => /url=([^&]+)/.exec(decodeURIComponent(link.getAttribute("imagesrcset") ?? ""))?.[1]);
const at = (root: ParentNode, id: string) => root.querySelector<HTMLElement>(`#section-${id}`)!;
const button = (scope: Element, name: string) => [...scope.querySelectorAll("button")].find((one) => one.textContent === name)!;
const names = (scope: Element) => [...scope.querySelectorAll("article > a")].map((link) => link.getAttribute("aria-label")!.replace("View ", ""));

/** The ids in these tests are not UUIDs, which makeSection would take out. */
const settle = <T extends "product_spotlight" | "shop_look">(type: T, id: string, over: object): LayoutSection => {
  const section = makeSection(type, id);
  return { ...section, settings: { ...section.settings, ...over } };
};
const spot = (over = {}) => settle("product_spotlight", "spot", over);
const point = (productId: string | null, over = {}) => ({ id: "", x: 20, y: 30, productId, ...over });
const look = (points: Array<ReturnType<typeof point>>, over = {}) => settle("shop_look", "look", { imageUrl: "/room.jpg", points, ...over });
const featuredList = (display: "rail" | "grid" | "tall", autoFill = false) => makeSection("featured_products", "picks", { display, autoFill });

const PLACES = [["the home page", home], ["a store page", onPage]] as const;

describe("product spotlight", () => {
  const shown = (store: StorePayload) => at(sent(store), "spot");
  const picks = [product("pick-1"), product("pick-2")];

  it.each(PLACES)("shows the chosen product, else the first featured, else the newest with a photo, on %s", (_, make) => {
    const lists: Over = make === onPage ? { own: { spot: [product("mine")], picks } } : { own: { spot: [product("mine")] }, featured: picks };
    const sections = (over = {}) => [spot(over), featuredList("rail")];
    expect(photosIn(shown(make(sections({ productId: "mine" }), lists)))).toEqual(["/mine.jpg"]);
    expect(photosIn(shown(make(sections(), lists)))).toEqual(["/pick-1.jpg"]);
    expect(photosIn(shown(make(sections())))).toEqual(["/auto-1.jpg"]);
    expect(shown(make(sections(), { auto: [] }))).toBeNull();
  });

  it("a chosen product that is gone falls back the same way, without the words and photo written for it", () => {
    const gone = spot({ productId: "gone", title: "One bottle", body: "Six ingredients", imageUrl: "/bottle.jpg" });
    const section = shown(home([gone], { own: { spot: [] } }));
    expect(section.textContent).toContain("Name auto-1");
    expect(section.textContent).not.toMatch(/One bottle|Six ingredients/);
    expect(photosIn(section)).toEqual(["/auto-1.jpg"]);
  });

  it("stays so once the design is saved, however often, until there is a product again", () => {
    const words = { title: "One bottle", body: "Six ingredients", imageUrl: "/bottle.jpg" };
    const uuid = "70000000-0000-4000-8000-000000000001";
    /** What a save or publish does with the sections, twice. */
    const saved = (section: LayoutSection) => [1, 2].reduce((sections) => normalizeStoreLayout(JSON.parse(JSON.stringify({ sections: withoutMissing(sections, { products: new Set(), categories: new Set() }) })))!.sections, [section]).filter((one) => one.type === "product_spotlight");
    for (const [, make] of PLACES) {
      const removed = shown(make(saved(makeSection("product_spotlight", "spot", { ...words, productId: uuid }))));
      expect(removed.textContent).toContain("Name auto-1");
      expect(removed.textContent).not.toMatch(/One bottle|Six ingredients/);
      expect(photosIn(removed)).toEqual(["/auto-1.jpg"]);
      expect(shown(make(saved(makeSection("product_spotlight", "spot", words)))).textContent).toContain("One bottle");
    }
    expect(shown(home([spot({ ...words, productId: "oil", productRemoved: true })], { own: { spot: [product("oil")] } })).textContent).toContain("One bottle");
  });

  it("the seller's heading, text and photo go with the product's name and live price", () => {
    const own = { spot: [product("oil", { name: "Face oil", price: 899, compareAtPrice: 1199 })] };
    const section = shown(home([spot({ productId: "oil", title: "One bottle", body: "Six ingredients", imageUrl: "/bottle.jpg", imageAlt: "The bottle" })], { own }));
    expect(section.querySelector("h2")?.textContent).toBe("One bottle");
    for (const text of ["Six ingredients", "Face oil", "₹899"]) expect(section.textContent).toContain(text);
    expect(section.querySelector("del")?.textContent).toBe("₹1,199");
    expect(photosIn(section)).toEqual(["/bottle.jpg"]);
    expect(section.querySelector("img")?.alt).toBe("The bottle");
    const plain = shown(home([spot({ productId: "oil" })], { own }));
    expect(plain.querySelector("h2")?.textContent).toBe("Face oil");
    expect(plain.textContent!.split("Face oil")).toHaveLength(2);
  });

  it("a product without a photo gets no empty box", () => {
    const section = shown(home([spot({ productId: "bare" })], { own: { spot: [product("bare", { imageUrls: [] })] } }));
    expect(section.querySelector("img, svg.lucide-package")).toBeNull();
    expect(button(section, "Add to cart").disabled).toBe(false);
  });

  it("sold out says so and can't be added", () => {
    const section = shown(home([spot({ productId: "gone" })], { own: { spot: [product("gone", { inStock: false, onHand: 0 })] } }));
    expect(button(section, "Sold out").disabled).toBe(true);
    expect(section.textContent).toContain("Out of stock");
  });

  it("price, stock and button never wait for an animation", () => {
    const root = sent(home([spot({ productId: "a", title: "Words", body: "More" }), look([point("a")])], { own: { spot: [product("a", { onHand: 2 })], look: [product("a", { onHand: 2 })] } }));
    for (const id of ["spot", "look"]) {
      const section = at(root, id);
      expect(section.querySelector("[data-reveal]"), id).not.toBeNull();
      for (const text of ["₹899", "Only 2 left", "Add to cart"]) {
        const holder = [...section.querySelectorAll("*")].filter((one) => one.textContent === text).pop()!;
        expect(holder.closest("[data-reveal]"), `${id} ${text}`).toBeNull();
      }
    }
  });
});

describe("shop the look", () => {
  const products = [product("chair", { name: "Tan chair" }), product("planter", { name: "Brass planter", price: 2499 })];
  const shown = (section: LayoutSection, make: typeof home = home) => at(sent(make([section], { own: { look: products } })), "look");
  const points = (section: Element) => [...section.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];

  it.each(PLACES)("has a point for each product that is there, the first one open, on %s", (_, make) => {
    const section = shown(look([point("gone"), point(null), point("chair"), point("planter", { x: 70 })]), make);
    expect(points(section).map((one) => [one.getAttribute("aria-label"), one.getAttribute("aria-pressed")])).toEqual([["Tan chair", "true"], ["Brass planter", "false"]]);
    expect(section.textContent).toContain("Tan chair");
    expect(section.textContent).not.toContain("Brass planter");
  });

  it("is hidden without a photo or without a product, and only an editor is told", () => {
    for (const section of [look([point("gone"), point(null)]), look([]), look([point("chair")], { imageUrl: "" })]) {
      expect(shown(section)).toBeNull();
      expect(sent(home([section], { own: { look: products } })).textContent).not.toContain("Shop the look");
      expect(sent(home([section], { own: { look: products } }), true).textContent).toContain("Add a photo");
    }
  });
});

describe("featured products", () => {
  const shown = (store: StorePayload) => [...sent(store).querySelectorAll("section")].find((section) => section.getAttribute("aria-labelledby") === "featured-head");

  it.each(["rail", "grid", "tall"] as const)("the %s shows the picks, else the newest when it fills itself, else nothing", (display) => {
    const picks = [product("one"), product("two"), product("three")];
    for (const make of [home, onPage]) {
      const lists = make === onPage ? { own: { picks } } : { featured: picks };
      expect(names(shown(make([featuredList(display, true)], lists))!)).toEqual(["Name one", "Name two", "Name three"]);
      expect(names(shown(make([featuredList(display, true)]))!).slice(0, 6)).toEqual(auto.slice(0, 6).map((one) => one.name));
      expect(shown(make([featuredList(display)]))).toBeUndefined();
      expect(shown(make([featuredList(display, true)], { auto: [] }))).toBeUndefined();
    }
  });

  it.each(["rail", "grid", "tall"] as const)("filling itself, the %s calls only a real best seller one", (display) => {
    const list = (bestSeller: boolean) => shown(home([featuredList(display, true)], { auto: [product("a", { bestSeller }), product("b"), product("c"), product("d")] }))!.textContent!.match(/Best seller/g);
    expect(list(false)).toBeNull();
    expect(list(true)).toHaveLength(1);
  });

  it("tall cards are a row that the keyboard can scroll, with the tile's price, stock and button", () => {
    const section = shown(home([featuredList("tall")], { featured: [product("a", { price: 899, compareAtPrice: 1199 }), product("b", { inStock: false, onHand: 0 }), tee] }))!;
    const row = section.querySelector("[role=region]")!;
    expect([row.getAttribute("tabindex"), row.getAttribute("aria-label")]).toEqual(["0", "Featured picks"]);
    const [first, second, third] = section.querySelectorAll("article");
    expect(first.querySelector("del")?.textContent).toBe("₹1,199");
    expect(button(first, "Add to cart").disabled).toBe(false);
    expect(button(second, "Sold out").disabled).toBe(true);
    expect(button(third, "Choose options").disabled).toBe(false);
    expect(third.textContent).toContain("From ₹499");
  });

  it("below a spotlight it leaves that product out, above one it does not", () => {
    const listed = (sections: LayoutSection[], over: Over = {}) => { const section = shown(home(sections, over)); return section && names(section); };
    const list = featuredList("grid", true);
    const chosen = { own: { spot: [product("auto-3")] } };
    expect(listed([spot({ productId: "auto-3" }), list], chosen)).not.toContain("Name auto-3");
    expect(listed([list, spot({ productId: "auto-3" })], chosen)).toContain("Name auto-3");
    expect(listed([{ ...spot({ productId: "auto-3" }), visible: false }, list], chosen)).toContain("Name auto-3");
    // The spotlight chooses a product itself: the first pick, else the newest.
    expect(listed([spot(), list])).toEqual(auto.slice(1).map((one) => one.name));
    expect(listed([spot(), list], { featured: [product("one"), product("two")] })).toEqual(["Name two"]);
    expect(listed([spot(), list], { featured: [product("one")] })).toBeUndefined();
    // A variant in the spotlight is the same product as the card of its group.
    expect(listed([spot({ productId: tee.group!.variantIds[1] }), list], { own: { spot: [product(tee.group!.variantIds[1])] }, featured: [tee, product("two")] })).toEqual(["Name two"]);
  });

  it("one tall card would leave the row empty, so it is the wide card", () => {
    const section = shown(home([featuredList("tall")], { featured: [product("a")] }))!;
    expect(section.querySelector("[role=region]")).toBeNull();
    expect(section.querySelector("article")?.hasAttribute("data-wide")).toBe(true);
  });
});

it("the first section with photos loads them first", () => {
  const first = (...args: Parameters<typeof home>) => preloads(sent(home(...args)));
  expect(first([spot(), featuredList("tall", true)])).toEqual(["/auto-1.jpg"]);
  expect(first([look([point("a")]), spot()], { own: { look: [product("a")] } })).toEqual(["/room.jpg"]);
  expect(first([look([point("gone")]), featuredList("tall", true)])).toEqual(["/auto-1.jpg", "/auto-2.jpg", "/auto-3.jpg", "/auto-4.jpg"]);
});

describe("in the browser", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    // happy-dom loads no pictures and calls every one complete.
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    localStorage.clear();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const open = async (store: StorePayload) => {
    await act(async () => root.render(app(store)));
    // The saved cart is read just after the page is there.
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  };
  const click = (element: HTMLElement) => act(async () => element.click());
  const client = new QueryClient();
  const cart = () => host.querySelector("button[aria-label^='Open cart']")!.getAttribute("aria-label");

  it.each(PLACES)("spotlight, look and tall cards add to the same cart, on %s", async (_, make) => {
    const lists: Over = make === onPage ? { own: { spot: [product("a")], look: [product("b")], picks: [product("c"), product("d")] } } : { own: { spot: [product("a")], look: [product("b")] }, featured: [product("c"), product("d")] };
    await open(make([spot({ productId: "a" }), look([point("b")]), featuredList("tall")], lists));
    await click(button(at(host, "spot"), "Add to cart"));
    await click(button(at(host, "look"), "Add to cart"));
    await click(button(host.querySelector("article")!, "Add to cart"));
    expect(cart()).toBe("Open cart, 3 items");
    expect(at(host, "spot").textContent).toContain("1 in cart");
    await click(at(host, "spot").querySelector("button[aria-label^='Increase']")!);
    expect(cart()).toBe("Open cart, 4 items");
    await click(at(host, "look").querySelector("button[aria-label^='Decrease']")!);
    expect(button(at(host, "look"), "Add to cart")).toBeDefined();
  });

  it("a product with options opens them instead of going in the cart", async () => {
    await open(home([spot({ productId: tee.id })], { own: { spot: [tee] } }));
    await click(button(at(host, "spot"), "Choose options"));
    expect(host.querySelector("h1")?.textContent).toBe("Block print tee");
    expect(cart()).toBe("Open cart, 0 items");
  });

  it("a point opens its product, also when points have no ids or share a product", async () => {
    await open(home([look([point("a"), point("b"), point("b", { x: 80 })])], { own: { look: [product("a"), product("b", { price: 2499 })] } }));
    const points = [...at(host, "look").querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
    await click(points[2]);
    expect(points.map((one) => one.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
    expect(at(host, "look").textContent).toContain("₹2,499");
    expect(at(host, "look").textContent).not.toContain("₹899");
  });

  /** An editor's preview, where the design changes while it is open. */
  const preview = async (...sections: LayoutSection[]) => {
    await act(async () => root.render(<QueryClientProvider client={client}><StoreApp workspace="demo" preview={home(sections, { own: { look: [product("a"), product("b", { price: 2499 })] } })} /></QueryClientProvider>));
  };

  it("choosing a point tells a screen reader which product is shown now", async () => {
    await preview(look([point("a"), point("b")]));
    const status = at(host, "look").querySelector("[role=status]")!;
    expect(status.textContent).toBe("");
    await click(at(host, "look").querySelectorAll<HTMLElement>("button[aria-pressed]")[1]);
    expect(status.textContent).toBe("Name b, ₹2,499");
  });

  it("when the open point goes, the first one is open and its product is the one added", async () => {
    await preview(look([point("a"), point("b")]));
    await click(at(host, "look").querySelectorAll<HTMLElement>("button[aria-pressed]")[1]);
    await preview(look([point("a")]));
    expect([...at(host, "look").querySelectorAll("button[aria-pressed]")].map((one) => one.getAttribute("aria-pressed"))).toEqual(["true"]);
    await click(button(at(host, "look"), "Add to cart"));
    expect(cart()).toBe("Open cart, 1 items");
    expect(at(host, "look").textContent).toContain("Name a");
    expect(at(host, "look").textContent).toContain("1 in cart");
  });

  it("points pulse in a section that had nothing to show at first", async () => {
    const reports = new Map<Element, () => void>();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private report: (entries: object[]) => void) {}
      observe(target: Element) { reports.set(target, () => this.report([{ target, isIntersecting: true, boundingClientRect: target.getBoundingClientRect() }])); }
      unobserve() {}
      disconnect() {}
    });
    await preview(look([]));
    expect(at(host, "look")).toBeNull();
    await preview(look([point("a")]));
    await act(async () => reports.get(at(host, "look"))?.());
    expect(at(host, "look").querySelector("[data-pulse]")).not.toBeNull();
  });

  it("the name opens the product here", async () => {
    await open(home([look([point("a")])], { own: { look: [product("a")] } }));
    const link = [...at(host, "look").querySelectorAll("a")].find((one) => one.textContent === "Name a")!;
    expect(link.getAttribute("href")).toBe("/store/demo/products/a");
    await click(link);
    expect(host.querySelector("h1")?.textContent).toBe("Name a");
  });

  it("a photo that fails: the spotlight takes the product's, the look goes", async () => {
    await open(home([spot({ productId: "a", imageUrl: "/broken.jpg" }), look([point("a")])], { own: { spot: [product("a")], look: [product("a")] } }));
    const fail = (id: string) => act(async () => void at(host, id).querySelector("img")!.dispatchEvent(new Event("error")));
    await fail("spot");
    expect(photosIn(at(host, "spot"))).toEqual(["/a.jpg"]);
    await fail("spot");
    expect(at(host, "spot").querySelector("img")).toBeNull();
    await fail("look");
    expect(at(host, "look")).toBeNull();
  });

  it("tall cards show an arrow only where there is more to see", async () => {
    let left = 0;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) { return this.querySelectorAll("article").length * 400; });
    vi.spyOn(HTMLElement.prototype, "scrollLeft", "get").mockImplementation(() => left);
    const arrows = () => [...host.querySelectorAll("button[aria-label^='Scroll ']")].map((one) => one.getAttribute("aria-label"));
    // The preview of an editor, where the products change while it is open.
    const show = (count: number) => act(async () => root.render(<QueryClientProvider client={client}><StoreApp workspace="demo" preview={home([featuredList("tall")], { featured: auto.slice(0, count) })} /></QueryClientProvider>));
    await show(4);
    expect(arrows()).toEqual(["Scroll Featured picks right"]);
    await show(2);
    expect(arrows()).toEqual([]);
    await show(4);
    left = 600;
    await act(async () => void host.querySelector("[role=region]")!.dispatchEvent(new Event("scroll")));
    expect(arrows()).toEqual(["Scroll Featured picks left"]);
  });
});
