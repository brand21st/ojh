// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/hooks/use-api";
import { applyLayoutPreset, findLayout } from "@/modules/storefront/layout/layouts";
import { makeSection, normalizeStoreLayout, type LayoutSection, type StoreMotion } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { PreviewModeProvider } from "./preview-mark";
import { askedTab } from "./profile";
import { StoreApp } from "./store-app";
import type { StorePayload, StoreProduct } from "./store-types";
import { loadParts } from "@/components/storefront/store-parts";

beforeAll(() => loadParts());

const fixture = marketplaceFixture.products.items;
const plain = fixture[1];
const tee = fixture.find((item) => item.group)!;
const item = (id: string, over: Partial<StoreProduct> = {}): StoreProduct => ({ ...plain, id, slug: `slug-${id}`, name: `Item ${id}`, imageUrls: [`/${id}.jpg`], bestSeller: false, ...over });
const HOME = [
  item("h1", { compareAtPrice: 900 }), { ...tee, slug: "tee", imageUrls: ["/tee.jpg"], categoryIds: ["home"] },
  item("h2", { onHand: 0, inStock: false }), item("h3", { imageUrls: [] }), item("h4"),
];
const KITCHEN = [item("k1", { imageUrls: [], categoryIds: ["kitchen"] })];
const FEATURED = [item("f1"), item("f2", { onHand: 0, inStock: false }), item("f3", { imageUrls: [] }), { ...tee, slug: "tee", imageUrls: ["/tee.jpg"] }];
const BEST = [item("b1"), item("b2")];

let late: StorePayload | null;
let answers: Record<string, StoreProduct[] | Error>;
let hold: Promise<void> | null;
let asked: URLSearchParams[];
vi.mock("@/lib/hooks/use-api", async (original) => ({ ...(await original<typeof import("@/lib/hooks/use-api")>()), api: vi.fn() }));

const sections = (extra: LayoutSection[] = []): LayoutSection[] => [
  makeSection("hero", "hero", { style: "profile", subtitle: "Handmade in Kochi" }),
  makeSection("category_grid", "circles", { style: "round", title: "" }),
  makeSection("profile_tabs", "tabs"),
  makeSection("featured_products", "featured", { display: "grid", title: "New arrivals" }),
  makeSection("best_sellers", "best", { display: "grid", title: "Trending now" }),
  ...extra,
  makeSection("catalog", "catalog"),
];
function storeWith(over: Partial<StorePayload> = {}, list = sections([makeSection("rich_text", "story", { title: "Our story", body: "Made by hand." })]), motion: StoreMotion = "off"): StorePayload {
  return {
    ...marketplaceFixture,
    workspace: "demo",
    whatsappPhone: "9876543210",
    layout: { ...normalizeStoreLayout({ tokens: { mobileNav: true }, header: { showCategoryBar: false, menu: [{ label: "Everything", kind: "url", value: "#all-products" }, { label: "About us", kind: "section", value: "story" }, { label: "For the home", kind: "category", value: "home" }] } })!, sections: list, motion },
    products: { items: [...HOME, ...KITCHEN], page: 1, pageSize: 24, total: 40, related: [], featured: FEATURED, bestSellers: BEST },
    ...over,
  };
}

let host: HTMLDivElement;
let root: Root;
let reduced: boolean;
let visibility: DocumentVisibilityState;
let scrolled: Element[];

const wait = (ms = 20) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const app = (store: StorePayload, props: Partial<Parameters<typeof StoreApp>[0]> = {}) => (
  <QueryClientProvider client={new QueryClient()}><StoreApp workspace="demo" basePath="/store/demo" initialStore={store} {...props} /></QueryClientProvider>
);
async function open(store = storeWith(), props?: Partial<Parameters<typeof StoreApp>[0]>) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(app(store, props)));
  await wait();
}
const find = (name: string | RegExp, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLElement>("a, button")].filter((element) => !element.closest("[hidden]")).find((element) => {
    const text = (element.getAttribute("aria-label") ?? element.textContent)!.trim();
    return typeof name === "string" ? text === name : name.test(text);
  });
async function click(target: HTMLElement | undefined, init: MouseEventInit = {}) {
  if (!target) throw new Error("Nothing to click");
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}
const fill = (input: HTMLInputElement, text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const key = (name: string, target: Element = document.activeElement!) => act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); });
const circle = (name: string) => find(new RegExp(`^${name}`), document.querySelector("[data-category-grid]")!)!;
const dialog = () => document.querySelector<HTMLElement>("[role=dialog][aria-modal=true]");
const viewer = async () => {
  await vi.waitFor(async () => { await wait(5); if (!dialog()) throw new Error("No viewer"); }, { timeout: 5000 });
  return dialog()!;
};
const title = () => dialog()?.querySelector("h2")?.textContent ?? null;
async function openStory(name = "Home") {
  await click(circle(name));
  return viewer();
}
const back = async () => { await act(async () => window.history.back()); await wait(); };
const tab = () => document.querySelector("[role=tab][aria-selected=true]")?.textContent;
const shownPanels = () => [...document.querySelectorAll<HTMLElement>("[role=tabpanel]")].filter((panel) => !panel.hidden).map((panel) => panel.id.replace("store-panel-", ""));
const tabNamed = (name: string) => [...document.querySelectorAll<HTMLElement>("[role=tab]")].find((one) => one.textContent === name)!;
const cartCount = () => document.querySelector("[aria-label^='Open cart']")!.getAttribute("aria-label");
const grid = (id: string) => document.querySelector<HTMLElement>(`#${id} [data-photo-grid]`)!;
const loadPhoto = () => act(async () => { dialog()!.querySelector("[data-photo] img")!.dispatchEvent(new Event("load"));
  // next/image decodes the photo before it says it has loaded.
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
});
async function pointer(target: Element, from: [number, number], to: [number, number]) {
  const event = (type: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, clientY, pointerId: 1, isPrimary: true, pointerType: "touch" }));
  await act(async () => { event("pointerdown", from); event("pointerup", to); });
}
const photo = () => dialog()!.querySelector("[data-photo]")!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  vi.stubGlobal("scrollTo", vi.fn());
  scrolled = [];
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  // Everything has a box, or the focus handling finds nothing to focus.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
  // A photo has loaded only when a test says so.
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
  reduced = false;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion") && reduced, addEventListener: () => {}, removeEventListener: () => {} }));
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  localStorage.clear();
  sessionStorage.clear();
  window.history.pushState(null, "", "/store/demo");
  answers = { home: HOME, kitchen: KITCHEN, apparel: new Error("offline") };
  hold = null;
  late = null;
  asked = [];
  vi.mocked(api).mockReset().mockImplementation(async (path: string) => {
    const params = new URLSearchParams(path.split("?")[1]);
    if (late && path.startsWith("/api/v1/public/store?")) return late;
    if (!path.startsWith("/api/v1/public/store/products?")) return {};
    asked.push(params);
    const answer = answers[params.get("categoryId") ?? ""] ?? [...HOME, ...KITCHEN];
    await hold;
    if (answer instanceof Error) throw answer;
    return { items: answer, page: 1, pageSize: 24, total: answer.length, related: [], bestSellers: BEST };
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("category stories", () => {
  it("shows the photographed products of the tapped category, in stock first, and ends at the category", async () => {
    await open();
    const link = circle("Home");
    expect(link.getAttribute("href")).toBe("/store/demo/category/home");
    expect((await click(link, { ctrlKey: true })).defaultPrevented).toBe(false);
    await openStory();
    expect(asked[0].get("categoryId")).toBe("home");
    const seen = [title()];
    const states = [dialog()!.textContent!];
    for (let step = 0; step < 3; step += 1) {
      await click(find("Next", dialog()!));
      seen.push(title());
      states.push(dialog()!.textContent!);
    }
    expect(seen).toEqual(["Item h1", "Block print tee", "Item h4", "Item h2"]);
    expect(states[0]).toContain("₹450");
    expect(dialog()!.querySelector("del")).toBeNull();
    expect(states[3]).toContain("Sold out");
    await click(find("Next", dialog()!));
    const all = find("See all in Home", dialog()!)!;
    expect(all.getAttribute("href")).toBe("/store/demo/category/home");
    expect(find("Next", dialog()!)!.getAttribute("aria-disabled")).toBe("true");
    await click(all);
    await wait(350);
    expect(dialog()).toBeNull();
    expect(tab()).toBe("Shop");
    expect(document.querySelector("#catalog-head")!.textContent).toBe("Home");
    expect(window.location.search).toBe("?category=home");
    await back();
    expect([tab(), window.location.search, dialog()]).toEqual(["Home", "", null]);
  });

  it("shows the old price beside the price", async () => {
    await open();
    await openStory();
    expect(dialog()!.querySelector("del")!.textContent).toBe("₹900");
  });

  it("is at most 10 long", async () => {
    answers.home = Array.from({ length: 14 }, (_, index) => item(`n${index}`));
    await open();
    await openStory();
    expect(dialog()!.textContent).toContain("1 of 10");
  });

  it.each([["has no photos", "Kitchen", "kitchen"], ["can't be loaded", "Apparel", "apparel"]])("opens the category when it %s", async (_, name, id) => {
    await open();
    await click(circle(name));
    await vi.waitFor(async () => { await wait(); expect(tab()).toBe("Shop"); });
    expect(dialog()).toBeNull();
    expect(window.location.search).toBe(`?category=${id}`);
  });

  it("does not open over what the shopper went on to", async () => {
    let answer = () => {};
    hold = new Promise((resolve) => { answer = resolve; });
    await open();
    await click(circle("Home"));
    expect(circle("Home").getAttribute("aria-busy")).toBe("true");
    await click(tabNamed("Contact"));
    answer();
    await wait(50);
    expect(dialog()).toBeNull();
    expect([tab(), circle("Home").getAttribute("aria-busy")]).toEqual(["Contact", null]);
  });

  it.each([
    ["Back", true, async () => { await back(); }],
    ["a search without the tab row", false, () => fill(document.querySelector("input[type=search]")!, "lamp")],
  ])("does not open after %s", async (_, withTabs, leave) => {
    let answer = () => {};
    hold = new Promise((resolve) => { answer = resolve; });
    await open(storeWith({}, sections().filter((section) => withTabs || section.type !== "profile_tabs")));
    if (withTabs) await click(tabNamed("Shop"));
    await click(circle("Home"));
    expect(circle("Home").getAttribute("aria-busy")).toBe("true");
    await leave();
    answer();
    await wait(50);
    expect(dialog()).toBeNull();
    expect(window.location.search).not.toContain("category");
  });

  it("opens the next story when it is tapped while the last one is still closing", async () => {
    await open();
    await openStory();
    await click(find("Close", dialog()!));
    await click(circle("Home"));
    await wait(40);
    expect(title()).toBe("Item h1");
  });

  it("turns the ring grey once viewed, for this visit", async () => {
    await open();
    expect(circle("Home").hasAttribute("data-viewed")).toBe(false);
    await openStory();
    await click(find("Close", dialog()!));
    expect(circle("Home").hasAttribute("data-viewed")).toBe(true);
    await act(async () => root.unmount());
    host.remove();
    await open();
    expect([circle("Home"), circle("Kitchen")].map((one) => one.hasAttribute("data-viewed"))).toEqual([true, false]);
  });

  it("works when storage is blocked", async () => {
    await open();
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
    await openStory();
    await click(find("Close", dialog()!));
    expect(circle("Home").hasAttribute("data-viewed")).toBe(true);
  });

  it("goes on by tap, swipe and arrow keys, and closes with a swipe down", async () => {
    await open();
    await openStory();
    vi.spyOn(photo(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 400));
    await pointer(photo(), [200, 100], [200, 100]);
    expect(title()).toBe("Block print tee");
    await pointer(photo(), [40, 100], [40, 100]);
    expect(title()).toBe("Item h1");
    await pointer(photo(), [200, 100], [90, 110]);
    expect(title()).toBe("Block print tee");
    await pointer(photo(), [90, 100], [220, 110]);
    expect(title()).toBe("Item h1");
    await key("ArrowRight");
    expect(title()).toBe("Block print tee");
    await key("ArrowLeft");
    await key("ArrowLeft");
    expect(title()).toBe("Item h1");
    await pointer(photo(), [150, 100], [160, 260]);
    expect(dialog()).toBeNull();
  });
});

describe("moving on by itself", () => {
  const play = async (motion: StoreMotion) => {
    await open(storeWith({}, undefined, motion));
    await openStory();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await loadPhoto();
  };
  const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

  it("takes 5 seconds a slide, from when its photo is there, and stops at the last slide", async () => {
    await play("lively");
    await pass(4900);
    expect(title()).toBe("Item h1");
    await pass(200);
    expect(title()).toBe("Block print tee");
    await pass(9000);
    expect(title()).toBe("Block print tee");
    for (let slide = 0; slide < 3; slide += 1) { await loadPhoto(); await pass(5000); }
    expect(find("See all in Home", dialog()!)).toBeDefined();
    await pass(20_000);
    expect(find("See all in Home", dialog()!)).toBeDefined();
  });

  it.each([["Motion off", "off", false], ["reduced motion", "lively", true]] as const)("never happens with %s", async (_, motion, less) => {
    reduced = less;
    await play(motion);
    expect(find("Pause story", dialog()!)).toBeUndefined();
    await pass(30_000);
    expect(title()).toBe("Item h1");
  });

  it("waits while paused, held or in a hidden tab, and goes on with the time that was left", async () => {
    await play("gentle");
    await pass(3000);
    await click(find("Pause story", dialog()!));
    await pass(20_000);
    expect(title()).toBe("Item h1");
    await click(find("Play story", dialog()!));
    await pass(1000);
    visibility = "hidden";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await pass(20_000);
    expect(title()).toBe("Item h1");
    visibility = "visible";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await pass(500);
    await act(async () => { photo().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, isPrimary: true, clientX: 200, clientY: 100 })); });
    await pass(20_000);
    expect(title()).toBe("Item h1");
    await act(async () => { window.dispatchEvent(new PointerEvent("pointerup")); });
    await pass(600);
    expect(title()).toBe("Block print tee");
  });

  it("stops after Add to cart", async () => {
    await play("lively");
    await click(find("Add to cart", dialog()!));
    await pass(30_000);
    expect(title()).toBe("Item h1");
    expect(find("Play story", dialog()!)).toBeDefined();
  });
});

describe("closing", () => {
  it.each(["Escape", "Back", "Close"])("%s returns to the tapped circle or photo", async (how) => {
    await open();
    const steps = window.history.length;
    for (const opener of [() => circle("Home"), () => grid("section-featured").querySelector<HTMLElement>("a")!]) {
      await click(opener());
      await viewer();
      expect(dialog()!.contains(document.activeElement)).toBe(true);
      expect(document.body.style.overflow).toBe("hidden");
      if (how === "Escape") await key("Escape");
      else if (how === "Back") await back();
      else await click(find("Close", dialog()!));
      await wait(40);
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(opener());
      expect(document.body.style.overflow).toBe("");
      expect(window.history.state?.storefrontView).toBeUndefined();
      expect(tab()).toBe("Home");
    }
    expect(window.history.length).toBe(steps + 1);
  });

  it("keeps the focus inside", async () => {
    await open();
    await openStory();
    const inside = [...dialog()!.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")];
    inside.at(-1)!.focus();
    await key("Tab");
    expect(document.activeElement).toBe(inside[0]);
    await act(async () => { inside[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(inside.at(-1));
    // The button that had the focus goes with its slide.
    for (let step = 0; step < 4; step += 1) await key("ArrowRight");
    expect(dialog()!.contains(document.activeElement)).toBe(true);
  });

  it("a page reloaded inside a story goes back to the page", async () => {
    window.history.pushState({ storefrontView: true }, "");
    await open();
    await wait(40);
    expect(window.history.state?.storefrontView).toBeUndefined();
    expect(dialog()).toBeNull();
  });
});

describe("tabs", () => {
  const PARTS: Record<string, [string, string]> = { Home: ["home", "New arrivals"], Shop: ["shop", "All products"], Categories: ["categories", "Apparel"], Contact: ["contact", "+91 9876543210"] };

  it("show their part, and keep what is above them", async () => {
    await open();
    expect([...document.querySelectorAll("[role=tab]")].map((one) => one.textContent)).toEqual(Object.keys(PARTS));
    for (const [name, [panel, text]] of Object.entries(PARTS)) {
      await click(tabNamed(name));
      expect(tab()).toBe(name);
      expect(shownPanels()).toEqual([panel]);
      const shown = document.getElementById(`store-panel-${panel}`)!;
      expect(shown.textContent).toContain(text);
      expect(shown.getAttribute("aria-labelledby")).toBe(tabNamed(name).id);
      expect(tabNamed(name).getAttribute("aria-controls")).toBe(shown.id);
      expect(circle("Home")).toBeDefined();
      expect(document.querySelector("h1")!.closest("[hidden]")).toBeNull();
    }
    expect(document.getElementById("store-panel-home")!.querySelector("#all-products")).toBeNull();
  });

  it("move with the arrow keys", async () => {
    await open();
    tabNamed("Home").focus();
    for (const [name, expected] of [["ArrowRight", "Shop"], ["End", "Contact"], ["ArrowRight", "Home"], ["ArrowLeft", "Contact"], ["Home", "Home"]]) {
      await key(name);
      expect([tab(), document.activeElement!.textContent]).toEqual([expected, expected]);
    }
    expect([...document.querySelectorAll<HTMLElement>("[role=tab]")].map((one) => one.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it("go back one at a time, and stay after a reload", async () => {
    await open();
    await click(tabNamed("Shop"));
    expect(window.location.search).toBe("?tab=shop");
    await click(tabNamed("Shop"));
    await click(tabNamed("Contact"));
    expect(window.location.search).toBe("?tab=contact");
    await act(async () => root.unmount());
    host.remove();
    await open();
    expect(tab()).toBe("Contact");
    await back();
    expect(tab()).toBe("Shop");
    await back();
    expect([tab(), window.location.search]).toEqual(["Home", ""]);
  });

  it.each([
    ["Shop now", () => find("Shop now")!, "Shop", "all-products"],
    ["a link to all products", () => find("Everything")!, "Shop", "all-products"],
    ["View all", () => find("View all", document.querySelector("#section-featured")!)!, "Shop", "all-products"],
    ["the footer's link to all products", () => { const link = document.querySelector("footer")!.appendChild(document.createElement("a")); link.href = "/store/demo#all-products"; return link; }, "Shop", "all-products"],
    ["a menu category", () => find("For the home")!, "Shop", "all-products"],
    ["Shop in the bar on phones", () => find("Shop", document.querySelector("nav[aria-label='Quick navigation']")!)!, "Shop", "all-products"],
    ["Categories in the bar on phones", () => find("Categories", document.querySelector("nav[aria-label='Quick navigation']")!)!, "Categories", null],
  ])("%s opens the tab of its target", async (_, target, name, at) => {
    await open();
    await click(target());
    await wait(40);
    expect(tab()).toBe(name);
    if (at) expect(scrolled.at(-1)!.id).toBe(at);
    await back();
    expect(tab()).toBe("Home");
  });

  it("a link to a section opens Home", async () => {
    await open();
    await click(tabNamed("Shop"));
    await click(find("About us"));
    await wait(40);
    expect(tab()).toBe("Home");
    expect(scrolled.at(-1)!.id).toBe("section-story");
  });

  it.each([["#all-products", "Shop"], ["#section-story", "Home"], ["?q=lamp", "Shop"], ["?category=home", "Shop"], ["?tab=categories", "Categories"], ["?tab=nonsense", "Home"], ["?category=home&tab=home", "Home"]])("the address %s opens %s", async (rest, name) => {
    window.history.replaceState(null, "", `/store/demo${rest}`);
    await open();
    await wait(40);
    expect(tab()).toBe(name);
  });

  it.each([["?tab=contact", "Contact"], ["?category=home", "Shop"], ["?q=lamp", "Shop"], ["?category=home&tab=home", "Home"], ["", "Home"]])("a store that the browser loads itself opens the tab of %s and keeps the address", async (rest, name) => {
    window.history.replaceState(null, "", `/store/demo${rest}`);
    late = storeWith();
    await open(storeWith(), { initialStore: null });
    await wait(40);
    expect([tab(), window.location.search]).toEqual([name, rest]);
  });

  it("a menu link to a section above the tabs leaves the open product for it", async () => {
    const store = storeWith();
    store.layout = { ...store.layout!, header: { ...store.layout!.header, menu: [{ label: "Our categories", kind: "section", value: "circles" }] } };
    await open(store);
    await click(tabNamed("Shop"));
    await click(find("View Item h1"));
    expect(window.location.pathname).toBe("/store/demo/products/slug-h1");
    scrolled = [];
    await click(find("Our categories"));
    await wait(40);
    expect([window.location.pathname, window.location.search, tab()]).toEqual(["/store/demo", "?tab=shop", "Shop"]);
    expect(scrolled.at(-1)!.id).toBe("section-circles");
    // As after any link to a part of the page: first back to the list the product was opened from, then to Home.
    await back();
    expect([window.location.pathname, tab(), document.querySelector("#catalog-head") !== null]).toEqual(["/store/demo", "Shop", true]);
    await back();
    expect([window.location.pathname, tab()]).toEqual(["/store/demo", "Home"]);
    // With no product open the browser goes there itself.
    expect((await click(find("Our categories"))).defaultPrevented).toBe(false);
  });

  it("a search opens Shop once, and Back leaves it", async () => {
    await open();
    const input = document.querySelector<HTMLInputElement>("input[type=search]")!;
    for (const text of ["b", "br"]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    expect([tab(), window.location.search]).toEqual(["Shop", "?q=br"]);
    await wait(350);
    await click(tabNamed("Home"));
    expect(grid("section-featured").children).toHaveLength(FEATURED.length);
    expect(document.querySelector("dl")!.textContent).toContain("40");
    await back();
    await back();
    expect([tab(), window.location.search, input.value]).toEqual(["Home", "", ""]);
  });

  it.each([
    ["a menu category", async () => { await click(find("For the home")); }],
    ["the end of a story", async () => { await openStory(); for (let step = 0; step < 4; step += 1) await key("ArrowRight"); await click(find("See all in Home", dialog()!)); }],
  ])("%s stays in the address when Next writes its own back", async (_, choose) => {
    // As Next does: a step without its mark is told to its router, which writes that address again a moment later.
    window.history.replaceState({ __NA: true }, "");
    const replace = window.history.replaceState.bind(window.history);
    for (const name of ["pushState", "replaceState"] as const) {
      const own = window.history[name].bind(window.history);
      window.history[name] = (state, unused, url) => {
        own({ ...state, __NA: true }, unused, url);
        if (!state?.__NA && url) setTimeout(() => replace(window.history.state, "", url), 5);
      };
    }
    try {
      await open();
      await choose();
      await wait(60);
      expect([tab(), window.location.search]).toEqual(["Shop", "?category=home"]);
    } finally {
      Reflect.deleteProperty(window.history, "pushState");
      Reflect.deleteProperty(window.history, "replaceState");
    }
  });

  it("Shop shows everything again after a category", async () => {
    await open();
    await click(find("For the home"));
    await click(tabNamed("Home"));
    await click(tabNamed("Shop"));
    expect(document.querySelector("#catalog-head")!.textContent).toBe("All products");
  });

  it("leaves a product for a tab, and Back does not repeat a step", async () => {
    await open();
    await click(tabNamed("Shop"));
    await click(find("View Item h1"));
    expect(window.location.pathname).toBe("/store/demo/products/slug-h1");
    await click(find("Shop", document.querySelector("nav[aria-label='Quick navigation']")!));
    await wait();
    expect([tab(), window.location.pathname, window.location.search]).toEqual(["Shop", "/store/demo", "?tab=shop"]);
    await back();
    expect(tab()).toBe("Home");
  });

  it("a category's own page opens Shop, and counts the whole store or nothing", async () => {
    const list = { ...storeWith().products, items: HOME, total: HOME.length };
    await open(storeWith({ products: list, productTotal: 40 }), { initialCategoryId: "home" });
    expect(tab()).toBe("Shop");
    expect(document.querySelector("dl")!.textContent).toContain("40");
    await act(async () => root.unmount());
    host.remove();
    await open(storeWith({ products: list }), { initialCategoryId: "home" });
    expect(document.querySelector("dl")!.textContent).toBe("categories3");
  });

  it("leaves out Categories with fewer than 2, and Contact with nothing to show", async () => {
    await open(storeWith({ categories: marketplaceFixture.categories.slice(0, 1), whatsappPhone: null, footer: null, facts: null }));
    expect([...document.querySelectorAll("[role=tab]")].map((one) => one.textContent)).toEqual(["Home", "Shop"]);
    expect(find(/^Contact /)).toBeUndefined();
    expect(find(/WhatsApp/)).toBeUndefined();
  });

  it("Contact holds only what the store publishes", async () => {
    const footer = { ...marketplaceFixture.footer!, support: [{ label: "9000000000", href: "tel:9000000000" }], business: null, policies: [{ label: "Shipping policy", href: "/store/demo/shipping" }] };
    await open(storeWith({ whatsappPhone: null, footer }));
    await click(tabNamed("Contact"));
    const panel = document.getElementById("store-panel-contact")!;
    expect([...panel.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["Phone9000000000", "tel:9000000000"], ["Shipping policy", "/store/demo/shipping"]]);
    expect(panel.querySelector("address")).toBeNull();
  });

  it("Categories shows up to 6 photos of each, and View all opens the category", async () => {
    const many = Array.from({ length: 8 }, (_, index) => item(`c${index}`, index ? {} : { onHand: 0, inStock: false }));
    await open(storeWith({ sectionProducts: { "tabs:home": many } }));
    await click(tabNamed("Categories"));
    const panel = document.getElementById("store-panel-categories")!;
    expect([...panel.querySelectorAll("h2")].map((one) => one.textContent)).toEqual(["Apparel", "Home", "Kitchen"]);
    const home = panel.querySelectorAll("section")[1];
    expect([...home.querySelectorAll("[data-photo-grid] img")].map((img) => img.getAttribute("alt"))).toEqual(["Item c1", "Item c2", "Item c3", "Item c4", "Item c5", "Item c6"]);
    // Nothing was loaded for Kitchen, so it shows what the page knows.
    expect(panel.querySelectorAll("section")[2].textContent).toContain("Item k1");
    const all = find("View all Home", home)!;
    expect(all.getAttribute("href")).toBe("/store/demo/category/home");
    await click(all);
    expect([tab(), document.querySelector("#catalog-head")!.textContent]).toEqual(["Shop", "Home"]);
    await back();
    expect(tab()).toBe("Categories");
  });
});

describe("the server's HTML", () => {
  it("holds every tab, so the page reads as one without JavaScript, and hydrates", async () => {
    const html = renderToString(app(storeWith()));
    for (const text of ["New arrivals", "Trending now", "Our story", "All products", "Item h1", "/store/demo/category/apparel", "Get in touch"]) expect(html).toContain(text);
    const panels = html.match(/<div role="tabpanel"[^>]*>/g)!;
    expect(panels).toHaveLength(4);
    expect(panels.join()).not.toContain("hidden");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    host = document.body.appendChild(document.createElement("div"));
    host.innerHTML = html;
    await act(async () => { root = hydrateRoot(host, app(storeWith())); });
    await wait();
    expect(errors).not.toHaveBeenCalled();
    expect(shownPanels()).toEqual(["home"]);
  });
});

describe("a page loaded on another tab", () => {
  it("has that tab in the server's HTML, and hydrates without passing through Home", async () => {
    window.history.replaceState(null, "", "/store/demo?tab=contact");
    const page = app(storeWith(), { initialTab: "contact" });
    const html = renderToString(page);
    host = document.body.appendChild(document.createElement("div"));
    host.innerHTML = html;
    expect(tab()).toBe("Contact");
    expect([...host.querySelectorAll("[role=tabpanel]:not([data-away])")].map((panel) => panel.id)).toEqual(["store-panel-contact"]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const seen = new Set([tab()]);
    const watch = new MutationObserver(() => seen.add(tab()));
    watch.observe(host, { subtree: true, attributes: true, childList: true });
    await act(async () => { root = hydrateRoot(host, page); });
    await wait(40);
    watch.disconnect();
    expect(errors).not.toHaveBeenCalled();
    expect([...seen]).toEqual(["Contact"]);
    expect(window.location.search).toBe("?tab=contact");
  });

  it.each([
    [{ tab: "contact" }, "contact"], [{ q: "lamp" }, "shop"], [{ category: "home" }, "shop"], [{ category: "home", tab: "home" }, "home"],
    [{}, "home"], [{ tab: "nonsense" }, "home"], [{ tab: "__proto__" }, "home"], [{ tab: ["contact", "shop"] }, "contact"], [{ tab: [] }, "home"], [{ q: undefined }, "home"],
  ])("asked for as %j is %s", (params, expected) => {
    expect(askedTab(storeWith(), params)).toBe(expected);
  });

  it("is only for a profile with tabs, and a category's own page starts in Shop", () => {
    expect(askedTab(storeWith(), {}, false)).toBe("shop");
    expect(askedTab(storeWith(), { tab: "home" }, false)).toBe("home");
    const without = [storeWith({}, sections().filter((section) => section.type !== "profile_tabs")), storeWith({}, sections().filter((section) => section.type !== "hero")), storeWith({ marketplace: false }), null];
    expect(without.map((store) => askedTab(store, { tab: "contact" }))).toEqual([undefined, undefined, undefined, undefined]);
    // The tab was turned off for want of anything to show.
    expect(askedTab(storeWith({ categories: [] }), { tab: "categories" })).toBe("home");
  });
});

it("the viewer puts white behind the photo itself, once its shape is known, and not around it", async () => {
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(300);
  vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(400);
  await open();
  await openStory();
  const shape = () => (photo() as HTMLElement).style.getPropertyValue("--photo-ratio");
  expect(shape()).toBe("");
  await loadPhoto();
  expect(shape()).toBe("0.75");
  await click(find("Next", dialog()!));
  expect(shape()).toBe("");
});

describe("the photo grid", () => {
  it("has three columns, and long names do not widen it or the viewer", () => {
    const rule = (file: string, name: string) => new RegExp(`^\\.${name} \\{([^}]*)\\}`, "m").exec(readFileSync(`components/storefront/${file}.module.css`, "utf8"))![1];
    expect(rule("profile", "photos")).toContain("grid-template-columns: repeat(3, minmax(0, 1fr));");
    for (const name of ["screen", "details"]) expect(rule("product-viewer", name)).toContain("grid-template-columns: minmax(0, 1fr);");
  });

  it.each([1, 2, 7])("puts %i products in a grid of three with their prices", async (count) => {
    const items = Array.from({ length: count }, (_, index) => item(`p${index}`, { price: 100 + index }));
    await open(storeWith({ products: { ...storeWith().products, featured: items, bestSellers: [] } }));
    const tiles = [...grid("section-featured").querySelectorAll<HTMLElement>("a")];
    expect(tiles.map((tile) => [tile.getAttribute("href"), tile.querySelector("img")!.alt, tile.textContent])).toEqual(items.map(({ slug, name, price }) => [`/store/demo/products/${slug}`, name, `₹${price}`]));
    expect(document.querySelector("#section-featured article")).toBeNull();
  });

  it("marks sold out, and names a product without a photo", async () => {
    await open();
    const text = [...grid("section-featured").querySelectorAll("a")].map((tile) => tile.textContent);
    expect(text).toEqual(["₹450", "₹450Sold out", "Item f3₹450", "From ₹499"]);
  });

  it("opens a quick view that goes through its own row, without bars or a story's end", async () => {
    await open(storeWith({}, undefined, "lively"));
    await click(find(/^₹450Sold out$/, grid("section-featured")));
    await viewer();
    expect(title()).toBe("Item f2");
    expect(find(/story$/, dialog()!)).toBeUndefined();
    const seen = [];
    for (let step = 0; step < 4; step += 1) { await click(find("Next", dialog()!)); seen.push(title()); }
    expect(seen).toEqual(["Item f3", "Block print tee", "Block print tee", "Block print tee"]);
  });

  it("View details opens the product, and Back returns to the page, not to the quick view", async () => {
    await open();
    await click(find("₹450", grid("best-sellers")));
    await viewer();
    vi.mocked(fetch).mockClear();
    await click(find(/^View details/, dialog()!));
    expect(dialog()).toBeNull();
    expect(window.location.pathname).toBe("/store/demo/products/slug-b1");
    expect(document.querySelector("h1")!.textContent).toBe("Item b1");
    // The quick view was already counted.
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/events"))).toEqual([]);
    await back();
    expect([window.location.pathname, dialog(), tab()]).toEqual(["/store/demo", null, "Home"]);
  });
});

describe("buying", () => {
  const openers = [["a story", () => circle("Home")], ["the quick view", () => find("₹450", grid("best-sellers"))!]] as const;
  it.each(openers)("from %s changes the cart and says so", async (_, opener) => {
    await open();
    await click(opener());
    await viewer();
    await click(find("Add to cart", dialog()!));
    expect(cartCount()).toBe("Open cart, 1 items");
    expect(dialog()!.querySelector("[role=status]")!.textContent).toMatch(/^Added to cart: Item/);
    expect(dialog()!.textContent).toContain("1 in cart");
  });

  it("no longer says so once the product is taken out, or another one shows", async () => {
    await open(storeWith({}, undefined, "lively"));
    await openStory();
    const said = () => dialog()!.querySelector("[role=status]")!.textContent;
    await click(find("Add to cart", dialog()!));
    expect(said()).toBe("Added to cart: Item h1");
    await click(find(/^(Decrease|Remove)/, dialog()!));
    expect(said()).toBe("");
    await click(find("Add to cart", dialog()!));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await loadPhoto();
    await click(find("Play story", dialog()!));
    await act(async () => { vi.advanceTimersByTime(5100); });
    expect([title(), said()]).toEqual(["Block print tee", ""]);
  });

  it("keeps the keyboard's place when Add to cart turns into a counter, and back", async () => {
    await open();
    await openStory();
    find("Add to cart", dialog()!)!.focus();
    await click(find("Add to cart", dialog()!));
    expect(document.activeElement!.getAttribute("aria-label")).toMatch(/^Increase/);
    find(/^(Decrease|Remove)/, dialog()!)!.focus();
    await click(find(/^(Decrease|Remove)/, dialog()!));
    expect(document.activeElement).toBe(find("Add to cart", dialog()!));
  });

  it("never skips a product's options", async () => {
    await open();
    await openStory();
    await click(find("Next", dialog()!));
    await click(find("Choose options for Block print tee", dialog()!));
    expect([cartCount(), dialog(), window.location.pathname]).toEqual(["Open cart, 0 items", null, "/store/demo/products/tee"]);
    await back();
    expect([window.location.pathname, tab()]).toEqual(["/store/demo", "Home"]);
  });

  it("can't add what is sold out", async () => {
    await open();
    await click(find("₹450Sold out", grid("section-featured")));
    await viewer();
    const button = find("Sold out", dialog()!) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await click(button);
    expect(cartCount()).toBe("Open cart, 0 items");
  });
});

describe("in the builder's preview", () => {
  it("nothing changes the address, asks the store or records a visit", async () => {
    const [push, replace] = [vi.spyOn(window.history, "pushState"), vi.spyOn(window.history, "replaceState")];
    await open(storeWith(), { initialStore: undefined, preview: storeWith(), basePath: undefined });
    await openStory();
    expect(title()).toBe("Item h1");
    await click(find("Add to cart", dialog()!));
    await key("Escape");
    expect(dialog()).toBeNull();
    for (const name of ["Shop", "Contact", "Categories", "Home"]) { await click(tabNamed(name)); expect(tab()).toBe(name); }
    await click(find("₹450", grid("best-sellers")));
    await viewer();
    await click(find(/^View details/, dialog()!));
    expect(document.querySelector("h1")!.textContent).toBe("Item b1");
    expect([push, replace].map((spy) => spy.mock.calls.length)).toEqual([0, 0]);
    expect(api).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(Object.keys(sessionStorage)).toEqual([]);
  });

  it("an order can be tried and nothing is sent", async () => {
    await open(storeWith(), { initialStore: undefined, preview: storeWith(), basePath: undefined });
    await openStory();
    await click(find("Add to cart", dialog()!));
    await key("Escape");
    await click(find("Open cart, 1 items"));
    await vi.waitFor(async () => { await wait(5); await click(find(/^Proceed to checkout/)); });
    await vi.waitFor(async () => { await wait(5); if (!document.querySelector("input[type=tel]")) throw new Error("No checkout"); });
    await fill(document.querySelector("input[type=tel]")!, "9876543210");
    await click(find("Continue"));
    const place = await vi.waitFor(async () => {
      await wait(5);
      const button = find(/^Place order/) as HTMLButtonElement | undefined;
      if (!button) throw new Error("No checkout");
      return button;
    }, { timeout: 5000 });
    expect(place.disabled).toBe(true);
    await click(place);
    await act(async () => { place.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await wait(50);
    expect(api).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(cartCount()).toBe("Open cart, 1 items");
  });

  it("a section picked in the editor opens its tab", async () => {
    const show = (edit: boolean, selectedId: string | null) => act(async () => root.render(<PreviewModeProvider value={{ edit, selectedId }}>{app(storeWith(), { initialStore: undefined, preview: storeWith(), basePath: undefined })}</PreviewModeProvider>));
    await open(storeWith());
    await show(false, null);
    await click(tabNamed("Contact"));
    await show(true, null);
    expect(tab()).toBe("Home");
    await show(true, "catalog");
    expect(tab()).toBe("Shop");
    await show(true, "best");
    expect(tab()).toBe("Home");
    await show(true, "circles");
    expect(tab()).toBe("Home");
  });
});

describe("a store without the tab row, or without the header", () => {
  it("keeps one page with stories and photos", async () => {
    await open(storeWith({}, sections().filter((section) => section.type !== "profile_tabs")));
    expect(document.querySelector("[role=tab], [role=tabpanel]")).toBeNull();
    expect(document.querySelector("#all-products")).not.toBeNull();
    await openStory();
    for (let step = 0; step < 4; step += 1) await key("ArrowRight");
    await click(find("See all in Home", dialog()!));
    await wait(350);
    expect([document.querySelector("#catalog-head")!.textContent, window.location.search]).toEqual(["Home", "?category=home"]);
    await back();
    expect(window.location.search).toBe("");
    expect(circle("Home")).toBeDefined();
  });

  it("the tab row of another layout marks the part in view", async () => {
    const list = sections().map((section) => (section.id === "hero" ? makeSection("hero", "hero", { style: "split" }) : section));
    await open(storeWith({}, list));
    const row = document.querySelector("nav[aria-label='Store sections']")!;
    const current = () => row.querySelector("[aria-current]")!.textContent;
    expect([current(), row.querySelectorAll("[aria-current]").length]).toEqual(["Home", 1]);
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(9000);
    vi.stubGlobal("innerHeight", 800);
    const show = async (scrollY: number, tops: Record<string, number>) => {
      vi.stubGlobal("scrollY", scrollY);
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const top = this.id === "all-products" ? tops.shop : this.matches("footer") ? tops.contact : this.matches("[data-category-grid]") ? tops.categories : -5000;
        return new DOMRect(0, top, 300, 700);
      });
      await act(async () => { window.dispatchEvent(new Event("scroll")); });
      return current();
    };
    expect(await show(0, { categories: 0, shop: 3000, contact: 5000 })).toBe("Home");
    expect(await show(400, { categories: 50, shop: 3000, contact: 5000 })).toBe("Categories");
    expect(await show(3000, { categories: -3000, shop: 100, contact: 3000 })).toBe("Shop");
    expect(await show(6000, { categories: -6000, shop: -3000, contact: 200 })).toBe("Contact");
    expect(await show(1200, { categories: -900, shop: 1500, contact: 4000 })).toBe("Home");
    // Reloaded partway down.
    await show(3000, { categories: -3000, shop: 100, contact: 3000 });
    await act(async () => root.unmount());
    host.remove();
    await open(storeWith({}, list));
    expect(document.querySelector("nav[aria-label='Store sections'] [aria-current]")!.textContent).toBe("Shop");
  });
});

it("the layout in the gallery gives this page", async () => {
  const layout = applyLayoutPreset(null, findLayout("profile")!);
  await open(storeWith({ layout }));
  expect(document.querySelectorAll("[role=tab]")).toHaveLength(4);
  expect(document.querySelectorAll("[data-photo-grid]").length).toBeGreaterThanOrEqual(2);
});
