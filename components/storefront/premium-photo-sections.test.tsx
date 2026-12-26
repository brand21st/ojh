// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreviewModeProvider } from "@/components/storefront/preview-mark";
import { StoreApp } from "@/components/storefront/store-app";
import type { StorePayload, StoreProduct } from "@/components/storefront/store-types";
import { contrastRatio } from "@/modules/storefront/layout/contrast";
import { AUTO_PRODUCTS } from "@/modules/storefront/layout/premium";
import { makeSection, normalizeStoreLayout, type LayoutSection, type StoreMotion } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { loadParts } from "@/components/storefront/store-parts";

beforeAll(() => loadParts());

const [base] = marketplaceFixture.products.items;
const product = (n: number, over: Partial<StoreProduct> = {}): StoreProduct => ({ ...base, group: undefined, id: `auto-${n}`, slug: `auto-${n}`, name: `Auto ${n}`, imageUrls: [`/auto-${n}.jpg`], ...over });
const auto = [1, 2, 3, 4, 5, 6, 7].map((n) => product(n));
const category = (n: number, photo = true) => ({ id: `cat-${n}`, slug: `cat-${n}`, name: `Category ${n}`, imageUrl: photo ? `/cat-${n}.jpg` : null });
const photo = (name: string, over = {}) => ({ url: `/${name}.jpg`, alt: "", href: "", ...over });
const tile = (name: string, href = "") => ({ imageUrl: `/${name}.jpg`, imageAlt: "", label: name, href });

type Over = Partial<StorePayload> & { auto?: StoreProduct[]; motion?: StoreMotion };
function home(sections: LayoutSection[], { auto: newest = auto, motion = "lively", ...over }: Over = {}): StorePayload {
  return {
    ...marketplaceFixture,
    workspace: "demo",
    categories: [],
    slides: [{ id: "cover", imageUrl: "/cover.jpg", title: "Cover", subtitle: null, ctaLabel: null }],
    sectionProducts: { [AUTO_PRODUCTS]: newest },
    pageSlugs: [],
    layout: { ...normalizeStoreLayout({ sections: [] })!, motion, sections: [...sections, makeSection("catalog", "catalog")] },
    ...over,
  };
}
const onPage = (sections: LayoutSection[], over: Over = {}): StorePayload => ({
  ...home([], over),
  page: { kind: "custom", slug: "sale", content: { title: "Diwali sale", sections, seoTitle: "", seoDescription: "", showInFooter: false, noindex: false } },
});
const app = (store: StorePayload, basePath = "/store/demo", editing = false): ReactNode => (
  <QueryClientProvider client={new QueryClient()}>
    <PreviewModeProvider value={editing ? { edit: true, selectedId: null } : null}>
      <StoreApp workspace="demo" basePath={basePath} initialStore={store} />
    </PreviewModeProvider>
  </QueryClientProvider>
);
/** The page as the server sends it. */
function sent(store: StorePayload, { basePath, editing }: { basePath?: string; editing?: boolean } = {}) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(app(store, basePath, editing));
  return root;
}

const srcOf = (img: Element) => decodeURIComponent(/url=([^&]+)/.exec(img.getAttribute("src") ?? "")?.[1] ?? img.getAttribute("src") ?? "");
const photosIn = (scope: Element | null) => [...(scope?.querySelectorAll("img") ?? [])].map(srcOf);
const shownPhoto = (scope: Element) => photosIn(scope.querySelector("[data-state='on']"));
const at = (root: ParentNode, id: string) => root.querySelector<HTMLElement>(`#section-${id}`)!;
const preloads = (root: Element) => [...root.querySelectorAll("link[rel=preload][as=image]")].map((link) => decodeURIComponent(link.getAttribute("imagesrcset") ?? ""));
const hero = (style: "moving" | "duo", over = {}) => makeSection("hero", "hero", { style, ...over });
const strip = (over = {}) => makeSection("photo_strip", "strip", over);
const words = (...list: string[]) => makeSection("scrolling_words", "words", { words: list });
const mosaic = (over = {}) => makeSection("tile_mosaic", "tiles", over);
const own = (...names: string[]) => names.map((name) => photo(name));

describe("as the server sends it", () => {
  it.each(["moving", "duo"] as const)("the %s hero shows the seller's photos, else product photos, never covers", (style) => {
    expect(photosIn(at(sent(home([hero(style, { photos: own("one", "two", "three") })])), "hero"))).toEqual(style === "duo" ? ["/one.jpg", "/two.jpg"] : ["/one.jpg"]);
    for (const photos of [[], [{ url: "", alt: "" }]]) {
      const root = sent(home([hero(style, { photos })]));
      expect(photosIn(at(root, "hero"))[0]).toBe("/auto-1.jpg");
      expect(root.innerHTML).not.toContain("cover.jpg");
    }
  });

  it("the moving hero's first photo is visible and preloaded, and the headline is there", () => {
    const root = sent(home([hero("moving", { title: "Woven to be worn", photos: own("one", "two") })]));
    expect(shownPhoto(at(root, "hero"))).toEqual(["/one.jpg"]);
    expect(preloads(root)).toHaveLength(1);
    expect(preloads(root)[0]).toContain("/one.jpg");
    expect(root.querySelector("h1")?.textContent).toBe("Woven to be worn");
  });

  it.each(["moving", "duo"] as const)("the home page has one h1 with a %s hero: its title, or the store name", (style) => {
    const titles = (title: string) => [...sent(home([hero(style, { title })])).querySelectorAll("h1")].map((item) => item.textContent);
    expect(titles("Made slowly")).toEqual(["Made slowly"]);
    expect(titles("")).toEqual(["Samanga"]);
  });

  it("the two-photo hero with one photo shows one", () => {
    expect(photosIn(at(sent(home([hero("duo", { photos: own("one") })])), "hero"))).toEqual(["/one.jpg"]);
  });

  it.each(["moving", "duo"] as const)("without photos the %s hero is the headline and button on the brand colour", (style) => {
    const section = at(sent(home([hero(style, { title: "Made slowly", ctaLabel: "See it" })], { auto: [] })), "hero");
    expect(section.hasAttribute("data-blank")).toBe(true);
    expect(section.querySelector("img")).toBeNull();
    expect(section.querySelector("h1")?.textContent).toBe("Made slowly");
    expect([...section.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["See it"]);
  });

  it("a photo keeps the seller's description", () => {
    const section = at(sent(home([hero("duo", { photos: [{ url: "/one.jpg", alt: "Pearl necklace" }] })])), "hero");
    expect(section.querySelector("img")?.alt).toBe("Pearl necklace");
  });

  it("the strip repeats its photos only for the eye", () => {
    const section = at(sent(home([strip({ photos: ["one", "two", "three"].map((name) => photo(name, { href: `/category/${name}`, alt: name })) })])), "strip");
    const cells = [...section.querySelectorAll("li")];
    const real = cells.filter((cell) => !cell.hasAttribute("aria-hidden"));
    expect(cells.length).toBeGreaterThan(real.length);
    expect(real.map((cell) => cell.querySelector("a")?.getAttribute("href"))).toEqual(["/store/demo/category/one", "/store/demo/category/two", "/store/demo/category/three"]);
    expect(real.map((cell) => cell.querySelector("a")?.getAttribute("tabindex"))).toEqual([null, null, null]);
    for (const cell of cells.slice(3)) expect([cell.getAttribute("aria-hidden"), cell.querySelector("a")?.getAttribute("tabindex")]).toEqual(["true", "-1"]);
  });

  it("the strip needs 3 photos, and falls back to products that open", () => {
    expect(at(sent(home([strip({ photos: own("one", "two") })])), "strip")).toBeNull();
    expect(at(sent(home([strip()], { auto: auto.slice(0, 2) })), "strip")).toBeNull();
    const links = [...at(sent(home([strip()])), "strip").querySelectorAll("li:not([aria-hidden]) a")];
    expect(links).toHaveLength(7);
    expect([links[0].getAttribute("href"), links[0].getAttribute("aria-label")]).toEqual(["/store/demo/products/auto-1", "Auto 1"]);
  });

  it("without motion the strip and the words are shown once, all of them reachable", () => {
    const root = sent(home([strip({ photos: own("one", "two", "three") }), words("Silk", "Zari")], { motion: "off" }));
    expect(at(root, "strip").querySelectorAll("li")).toHaveLength(3);
    expect(at(root, "words").querySelectorAll("span")).toHaveLength(2);
  });

  it("the words are the seller's, else category names, and are read once", () => {
    const read = (store: StorePayload) => {
      const copy = at(sent(store), "words")?.cloneNode(true) as HTMLElement | null;
      copy?.querySelectorAll("[aria-hidden]").forEach((item) => item.remove());
      return copy?.textContent ?? null;
    };
    const categories = [category(1, false), category(2, false)];
    expect(read(home([words("Silk", " ", "Zari")], { categories }))).toBe("Silk, Zari");
    expect(read(home([words("", "")], { categories }))).toBe("Category 1, Category 2");
    expect(read(home([words()], { categories: categories.slice(1) }))).toBeNull();
  });

  it("tiles are the complete ones, else categories with a photo, else products", () => {
    const labels = (store: StorePayload) => [...(at(sent(store), "tiles")?.querySelectorAll("[data-tile]") ?? [])].map((item) => [item.textContent, item.getAttribute("href")]);
    const categories = [category(1), category(2, false), { ...category(3, false), photoUrl: "/of-product.jpg" }];
    const tiles = [tile("Haldi", "/category/haldi"), tile("Reception"), { ...tile("No photo"), imageUrl: "" }, tile("Blog", "https://blog.example/x")];
    expect(labels(home([mosaic({ tiles })], { categories }))).toEqual([["Haldi", "/store/demo/category/haldi"], ["Reception", null], ["Blog", "https://blog.example/x"]]);
    // On the home page a category filters the list below, so its tile is a button.
    expect(labels(home([mosaic()], { categories }))).toEqual([["Category 1", null], ["Category 3", null]]);
    expect(labels(onPage([mosaic()], { categories }))).toEqual([["Category 1", "/store/demo/category/cat-1"], ["Category 3", "/store/demo/category/cat-3"]]);
    expect(labels(home([mosaic()], { categories: categories.slice(0, 2) }))).toEqual(auto.slice(0, 6).map((item) => [item.name, `/store/demo/products/${item.slug}`]));
    expect(labels(home([mosaic({ tiles: tiles.slice(0, 1) })], { categories }))).toEqual([]);
    expect(labels(home([mosaic()], { auto: auto.slice(0, 1) }))).toEqual([]);
  });

  it("a tile's label can be read over any photo", () => {
    const css = readFileSync("components/storefront/premium.module.css", "utf8");
    const [, space, bottom, top, end] = /\.tile:has\(\.tilePhoto\) \.tileLabel \{ padding-top: (\d+)px; background: linear-gradient\(0deg, rgb\(0 0 0 \/ ([.\d]+)\), rgb\(0 0 0 \/ ([.\d]+)\) calc\(100% - (\d+)px\), transparent\)/.exec(css)!.map(Number);
    // Tall letters and vowel signs of Indian scripts can reach a little above their line.
    expect(end).toBeLessThanOrEqual(space - 10);
    for (const shade of [bottom, top]) {
      const grey = Math.round(255 * (1 - shade)).toString(16).padStart(2, "0");
      expect(contrastRatio("#ffffff", `#${grey.repeat(3)}`)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("links are right on a store's own address, and a page that is not live gets none", () => {
    const store = home([mosaic({ tiles: [tile("About", "/pages/about"), tile("Hidden", "/pages/hidden"), tile("Haldi", "/category/haldi")] })], { pageSlugs: ["about"] });
    const links = (basePath: string) => [...at(sent(store, { basePath }), "tiles").querySelectorAll("[data-tile]")].map((item) => item.getAttribute("href"));
    expect(links("/store/demo")).toEqual(["/store/demo/pages/about", null, "/store/demo/category/haldi"]);
    expect(links("")).toEqual(["/pages/about", null, "/category/haldi"]);
  });

  it("the sections render on a store page without another h1, and a page's hero stays as it was", () => {
    const added = [strip({ title: "From our looms", photos: own("one", "two", "three") }), words("Silk", "Zari"), mosaic({ title: "Shop by occasion" })];
    const root = sent(onPage(added));
    for (const id of ["strip", "words", "tiles"]) expect(at(root, id), id).not.toBeNull();
    expect([...root.querySelectorAll("h1")].map((item) => item.textContent)).toEqual(["Diwali sale"]);
    expect([...root.querySelectorAll("h2")].map((item) => item.textContent)).toEqual(expect.arrayContaining(["From our looms", "Shop by occasion"]));
    expect(sent(onPage([hero("moving")])).innerHTML).toBe(sent(onPage([hero("moving", { style: "intro" })])).innerHTML);
  });

  it("only an editor sees where an empty section is, and what to add", () => {
    const store = home([strip({ photos: own("one") }), words(), mosaic({ tiles: [tile("Haldi")] })], { auto: [] });
    expect(sent(store).textContent).not.toMatch(/Add at least|Scrolling photo strip/);
    const editor = sent(store, { editing: true });
    for (const name of ["Scrolling photo strip", "Big scrolling words", "Tile mosaic"]) expect(editor.textContent).toContain(name);
    expect(editor.textContent).toContain("Add at least 3 photos");
  });

  it("the first section that has photos loads them first", () => {
    const grid = (style: "tiles" | "rows", id: string) => makeSection("category_grid", id, { style });
    const plain = [category(1, false), category(2, false)];
    const loads = (sections: LayoutSection[], over: Over = {}) => preloads(sent(home(sections, over))).map((set) => /url=([^&]+)/.exec(set)?.[1]);
    expect(loads([grid("tiles", "grid"), mosaic()], { categories: plain })[0]).toBe("/auto-1.jpg");
    expect(loads([words("Silk"), strip({ photos: own("one", "two", "three", "four", "five") }), mosaic()])).toEqual(["/one.jpg", "/two.jpg", "/three.jpg"]);
    expect(loads([hero("moving"), mosaic({ tiles: [tile("a"), tile("b")] })], { auto: [] })).toEqual(["/a.jpg", "/b.jpg"]);
    const rows = { categories: [category(1), category(2)], sectionProducts: { "rows:cat-2": [product(8), product(9)] } };
    expect(loads([grid("rows", "rows"), mosaic()], rows)).toEqual(["/cat-2.jpg", "/auto-8.jpg", "/auto-9.jpg"]);
    expect(loads([grid("rows", "rows"), mosaic({ tiles: [tile("a"), tile("b")] })], { categories: plain })).toEqual(["/a.jpg", "/b.jpg"]);
  });
});

describe("in the browser", () => {
  let host: HTMLDivElement;
  let root: Root;
  let reduced: boolean;
  let look: (visible: boolean) => Promise<void>;

  beforeEach(() => {
    vi.useFakeTimers();
    reduced = false;
    const observers = new Set<{ report: IntersectionObserverCallback; watched: Set<Element> }>();
    vi.stubGlobal("IntersectionObserver", class {
      one = { report: this.report, watched: new Set<Element>() };
      constructor(private report: IntersectionObserverCallback) { observers.add(this.one); }
      observe(element: Element) { this.one.watched.add(element); }
      unobserve(element: Element) { this.one.watched.delete(element); }
      disconnect() { this.one.watched.clear(); }
    });
    look = (isIntersecting) => act(async () => {
      for (const { report, watched } of observers) if (watched.size) report([...watched].map((target) => ({ target, isIntersecting, boundingClientRect: target.getBoundingClientRect() })) as unknown as IntersectionObserverEntry[], null as never);
    });
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion") && reduced, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    // happy-dom loads no pictures and calls every one complete.
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(100);
    localStorage.clear();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    Reflect.deleteProperty(navigator, "connection");
  });

  const section = () => at(host, "hero");
  const open = async (store: StorePayload) => {
    await act(async () => root.render(app(store)));
    await look(true);
  };
  const image = (name: string) => [...section().querySelectorAll("img")].find((img) => srcOf(img) === `/${name}.jpg`)!;
  async function report(name: string, event: "load" | "error") {
    await act(async () => void image(name).dispatchEvent(new Event(event)));
  }
  const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  const pause = () => section().querySelector<HTMLButtonElement>("button[aria-label$='photos']");
  const three = home([hero("moving", { photos: own("one", "two", "three") })]);

  it("asks for the other photos once the first is there, then changes every 5 seconds", async () => {
    await open(three);
    expect(photosIn(section())).toEqual(["/one.jpg"]);
    await report("one", "load");
    expect(photosIn(section())).toEqual(["/one.jpg", "/two.jpg", "/three.jpg"]);
    await report("two", "load");
    await report("three", "load");
    await wait(4_900);
    expect(shownPhoto(section())).toEqual(["/one.jpg"]);
    await wait(200);
    expect(shownPhoto(section())).toEqual(["/two.jpg"]);
    await wait(5_000);
    expect(shownPhoto(section())).toEqual(["/three.jpg"]);
    await wait(5_000);
    expect(shownPhoto(section())).toEqual(["/one.jpg"]);
    // Only the photo on show and the one it covers move.
    expect(section().querySelectorAll("[data-state]")).toHaveLength(2);
  });

  it("never changes to a photo that is not there yet, and skips one that fails", async () => {
    await open(three);
    await report("one", "load");
    await wait(12_000);
    expect(shownPhoto(section())).toEqual(["/one.jpg"]);
    await report("two", "error");
    expect(photosIn(section())).toEqual(["/one.jpg", "/three.jpg"]);
    await report("three", "load");
    await wait(5_000);
    expect(shownPhoto(section())).toEqual(["/three.jpg"]);
  });

  it("shows the next photo when the first fails, and the brand colour when all do", async () => {
    await open(home([hero("moving", { title: "Woven", photos: own("one", "two") })]));
    await report("one", "error");
    expect(shownPhoto(section())).toEqual(["/two.jpg"]);
    await report("two", "error");
    expect(section().hasAttribute("data-blank")).toBe(true);
    expect(section().querySelector("h1")?.textContent).toBe("Woven");
  });

  it("stops when paused and off screen", async () => {
    await open(three);
    for (const name of ["one", "two", "three"]) await report(name, "load");
    await wait(3_000);
    await act(async () => pause()!.click());
    expect(pause()!.getAttribute("aria-label")).toBe("Play photos");
    await wait(20_000);
    expect(shownPhoto(section())).toEqual(["/one.jpg"]);
    await act(async () => pause()!.click());
    await look(false);
    await wait(20_000);
    expect(shownPhoto(section())).toEqual(["/one.jpg"]);
    await look(true);
    // It goes on from where it stopped.
    await wait(2_100);
    expect(shownPhoto(section())).toEqual(["/two.jpg"]);
  });

  it.each(["motion off", "reduced motion", "data saver", "one photo"])("is one still photo without a pause button: %s", async (why) => {
    reduced = why === "reduced motion";
    if (why === "data saver") Object.defineProperty(navigator, "connection", { value: { saveData: true }, configurable: true });
    await open(home([hero("moving", { photos: own("one", ...(why === "one photo" ? [] : ["two"])) })], { motion: why === "motion off" ? "off" : "lively" }));
    await report("one", "load");
    await wait(20_000);
    expect(photosIn(section())).toEqual(["/one.jpg"]);
    expect(pause()).toBeNull();
    expect(section().hasAttribute("data-moving")).toBe(false);
  });

  it("the strip and the words can each be paused", async () => {
    await open(home([strip(), words("Silk", "Zari")]));
    for (const [id, name] of [["strip", "photos"], ["words", "words"]]) {
      const moving = () => at(host, id).querySelector("[data-moving]");
      expect(moving(), id).not.toBeNull();
      await act(async () => at(host, id).querySelector<HTMLButtonElement>(`button[aria-label='Pause ${name}']`)!.click());
      expect(moving(), id).toBeNull();
    }
  });

  it("a row that Tab has scrolled goes back when focus leaves its links", async () => {
    await open(home([strip()]));
    const box = at(host, "strip").querySelector<HTMLElement>("[data-ready]")!;
    const [first, second] = box.querySelectorAll<HTMLElement>("li a");
    await act(async () => first.focus());
    box.scrollLeft = 120;
    await act(async () => second.focus());
    expect(box.scrollLeft).toBe(120);
    await act(async () => box.querySelector("button")!.focus());
    expect(box.scrollLeft).toBe(0);
  });

  it("a strip photo that fails leaves, with its repeats; a tile that fails keeps its label", async () => {
    await open(home([strip({ photos: own("one", "two", "three", "four") }), mosaic({ tiles: [tile("Haldi"), tile("Reception")] })]));
    await act(async () => void [...at(host, "strip").querySelectorAll("img")].find((img) => srcOf(img) === "/two.jpg")!.dispatchEvent(new Event("error")));
    expect(new Set(photosIn(at(host, "strip")))).toEqual(new Set(["/one.jpg", "/three.jpg", "/four.jpg"]));
    await act(async () => void at(host, "tiles").querySelector("img")!.dispatchEvent(new Event("error")));
    expect(photosIn(at(host, "tiles"))).toEqual(["/Reception.jpg"]);
    expect(at(host, "tiles").textContent).toContain("Haldi");
  });

  it("a product tile opens the product here, and a category tile filters the list", async () => {
    await open(home([mosaic()]));
    await act(async () => at(host, "tiles").querySelector<HTMLElement>("[data-tile]")!.click());
    expect(host.querySelector("h1")?.textContent).toBe("Auto 1");
    await act(async () => root.unmount());
    root = createRoot(host);
    await open(home([mosaic()], { categories: [category(1), category(2)] }));
    await act(async () => at(host, "tiles").querySelector<HTMLElement>("[data-tile]")!.click());
    expect(host.querySelector("#catalog-head")?.textContent).toBe("Category 1");
  });
});
