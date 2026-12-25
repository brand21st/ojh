// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StorefrontPreviewPane } from "@/components/store-builder/parts";
import { StoreApp } from "@/components/storefront/store-app";
import { StorePreviewFrame } from "@/components/storefront/store-preview-frame";
import type { StorePayload } from "@/components/storefront/store-types";
import { AUTO_PRODUCTS } from "@/modules/storefront/layout/premium";
import { makeSection, normalizeStoreLayout, type LayoutSection } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { STORE_PREVIEW_MESSAGE, STORE_PREVIEW_MODE, STORE_PREVIEW_PLAY, STORE_PREVIEW_READY, STORE_PREVIEW_SELECT, type PreviewTarget } from "@/modules/storefront/preview";
import { loadParts } from "@/components/storefront/store-parts";

beforeAll(() => loadParts());

const faq = makeSection("faq", "faq", { title: "Help", items: [{ question: "Gift wrap?", answer: "Yes." }] });
const sections = [
  makeSection("hero", "hero", { style: "split", title: "Light up" }),
  makeSection("best_sellers", "best", { title: "Best sellers" }),
  makeSection("video_shopping", "videos", { videos: [{ url: "https://youtu.be/aaaaaaaaaaa", caption: "How", productIds: [] }] }),
  faq,
  makeSection("testimonials", "empty"),
  makeSection("catalog", "catalog"),
];
const layoutOf = (list: LayoutSection[]) => normalizeStoreLayout({
  tokens: { mobileNav: true }, header: { announcement: { enabled: true, text: "Free delivery", href: "/shipping" } }, sections: list,
})!;
const store: StorePayload = { ...marketplaceFixture, workspace: "demo", layout: layoutOf(sections) };
const pageOf = (list: LayoutSection[]): StorePayload => ({ ...store, page: { kind: "custom", slug: "sale", content: { title: "Sale", sections: list, seoTitle: "", seoDescription: "", showInFooter: false, noindex: false } } });

let host: HTMLDivElement;
let root: Root;
const ownParent = Object.getOwnPropertyDescriptor(window, "parent");
const parent = { postMessage: vi.fn() };
const scrollTo = vi.fn();
const opened = vi.fn();
const element = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const named = (name: string | RegExp, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLElement>("button, a, summary")].find((item) => { const text = item.getAttribute("aria-label") ?? item.textContent!; return typeof name === "string" ? text === name : name.test(text); });
const mark = (id: string) => element(`[data-preview-section="${id}"]`);
const area = (name: string) => element(`[data-preview-area="${name}"]`);
async function fire(target: EventTarget, event: Event) {
  await act(async () => { target.dispatchEvent(event); });
  return event;
}
const click = (target: EventTarget) => fire(target, new MouseEvent("click", { bubbles: true, cancelable: true }));
const press = (target: EventTarget, key: string) => fire(target, new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
const post = (data: unknown, over: { origin?: string; source?: unknown } = {}) =>
  fire(window, new MessageEvent("message", { data, origin: window.location.origin, source: parent as unknown as Window, ...over } as MessageEventInit));
const send = (next: StorePayload = store) => post({ type: STORE_PREVIEW_MESSAGE, store: next });
const mode = (edit: boolean, selectedId: string | null = null) => post({ type: STORE_PREVIEW_MODE, edit, selectedId });
const sent = () => parent.postMessage.mock.calls.filter(([data]) => data.type === STORE_PREVIEW_SELECT).map(([data]) => data.target as PreviewTarget);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("open", opened);
  vi.stubGlobal("scrollTo", scrollTo);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  if (ownParent) Object.defineProperty(window, "parent", ownParent);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const mock of [parent.postMessage, scrollTo, opened]) mock.mockReset();
});

describe("the framed store", () => {
  beforeEach(async () => {
    Object.defineProperty(window, "parent", { configurable: true, value: parent });
    await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><StorePreviewFrame /></QueryClientProvider>));
  });

  it("in Edit, clicking a product sends its section and does not open the product or add to cart", async () => {
    await mode(true);
    await send();
    await click(named(/^View /, mark("best"))!);
    await click(named("Add to cart", mark("best"))!);
    expect(sent()).toEqual([{ area: "section", id: "best" }, { area: "section", id: "best" }]);
    expect(parent.postMessage.mock.calls.every(([, origin]) => origin === window.location.origin)).toBe(true);
    expect(document.querySelector("h1")!.textContent).toBe("Light up");
    expect(named(/^Open cart/)!.getAttribute("aria-label")).toBe("Open cart, 0 items");
  });

  it("in Edit, nothing in the store reacts: links, forms, questions, videos and bars", async () => {
    await mode(true);
    await send();
    await click(named("Free delivery")!);
    const summary = element("summary");
    expect((await click(summary)).defaultPrevented).toBe(true);
    await click(named(/^Play video/)!);
    await click(named("Cart, 0 items")!);
    expect(document.querySelector("iframe, [role=dialog]")).toBeNull();
    expect(opened).not.toHaveBeenCalled();
    expect(sent()).toEqual([{ area: "header" }, { area: "section", id: "faq" }, { area: "section", id: "videos" }]);
    const submit = await fire(element("[role=search]"), new Event("submit", { bubbles: true, cancelable: true }));
    expect(submit.defaultPrevented).toBe(true);
    expect((await fire(summary, new MouseEvent("mousedown", { bubbles: true, cancelable: true }))).defaultPrevented).toBe(true);
    expect((await fire(named("Free delivery")!, new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }))).defaultPrevented).toBe(true);
    expect(sent()).toHaveLength(3);
  });

  it("in Edit, the keyboard starts nothing, but Tab and scrolling keys still work", async () => {
    await mode(true);
    await send();
    const add = named("Add to cart", mark("best"))!;
    for (const key of ["Enter", " "]) expect((await press(add, key)).defaultPrevented).toBe(true);
    for (const key of ["Tab", "PageDown", "ArrowDown"]) expect((await press(add, key)).defaultPrevented).toBe(false);
    expect((await press(document.body, " ")).defaultPrevented).toBe(false);
    const search = element("input[type=search]");
    await act(async () => search.focus());
    expect(document.activeElement).not.toBe(search);
    expect(sent()).toEqual([]);
  });

  it("in Edit, scrolling is left alone", async () => {
    await mode(true);
    await send();
    for (const type of ["wheel", "touchstart", "touchmove", "touchend", "pointerdown"]) {
      expect((await fire(mark("best").firstElementChild!, new Event(type, { bubbles: true, cancelable: true }))).defaultPrevented).toBe(false);
    }
    expect(sent()).toEqual([]);
  });

  it("in Browse, clicking behaves as today and sends nothing", async () => {
    await mode(false);
    await send();
    await click(named("Add to cart", mark("best"))!);
    expect(named(/^Open cart/)!.getAttribute("aria-label")).toBe("Open cart, 1 items");
    await click(named(/^View /, mark("best"))!);
    expect(document.querySelector("h1")!.textContent).not.toBe("Light up");
    expect(opened).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
    expect(document.querySelector("[data-editing], [data-selected]")).toBeNull();
  });

  it("in Browse, products in the premium sections open here, and a link to another page in a new tab", async () => {
    const items = store.products.items.filter((item) => !item.group && item.inStock).map((item) => ({ ...item, imageUrls: ["/p.jpg"] }));
    const list = [makeSection("product_spotlight", "spot"), makeSection("catalog", "catalog")];
    await mode(false);
    await send({ ...store, layout: layoutOf(list), products: { ...store.products, items, featured: [] }, sectionProducts: { [AUTO_PRODUCTS]: items } });
    await click(named("Free delivery")!);
    expect(opened).toHaveBeenCalledTimes(1);
    await click(named(`View ${items[0].name}`, mark("spot"))!);
    expect(document.querySelector("h1")!.textContent).toBe(items[0].name);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("in Browse, Shop above an open product goes back to the store here", async () => {
    await mode(false);
    await send();
    await click(named(/^View /, mark("best"))!);
    expect(document.querySelector("h1")!.textContent).not.toBe("Light up");
    await click(named("Shop", element("[aria-label=Breadcrumb]"))!);
    expect(document.querySelector("h1")!.textContent).toBe("Light up");
    expect(opened).not.toHaveBeenCalled();
  });

  it("a profile store's stories, photos and tabs work in Browse, and nothing leaves the page or records a visit", async () => {
    const list = [
      makeSection("hero", "hero", { style: "profile" }), makeSection("category_grid", "circles", { style: "round" }), makeSection("profile_tabs", "tabs"),
      makeSection("best_sellers", "best", { display: "grid" }), makeSection("catalog", "catalog"),
    ];
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const items = store.products.items.map((item) => ({ ...item, imageUrls: ["/p.jpg"] }));
    const { href } = window.location;
    const viewer = async () => { await vi.waitFor(async () => { await act(() => new Promise((done) => setTimeout(done, 5))); if (!document.querySelector("[role=dialog]")) throw new Error("No viewer"); }, { timeout: 5000 }); return element("[role=dialog]"); };
    await mode(false);
    await send({ ...store, layout: layoutOf(list), products: { ...store.products, items, bestSellers: items.slice(0, 3) } });
    expect((await click(element("[data-category-grid] a"))).defaultPrevented).toBe(true);
    await click(named("Close", await viewer())!);
    const name = element("[data-photo-grid] a img").getAttribute("alt");
    expect((await click(element("[data-photo-grid] a"))).defaultPrevented).toBe(true);
    const quick = await viewer();
    expect(quick.getAttribute("aria-label")).toBe("Quick view");
    await click(named(/^View details/, quick)!);
    expect(document.querySelector("h1")!.textContent).toBe(name);
    await act(async () => window.dispatchEvent(new PopStateEvent("popstate")));
    expect(opened).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
    expect(window.location.href).toBe(href);
  });

  it("clicking the header or footer sends that area", async () => {
    await mode(true);
    await send();
    await click(element("header"));
    await click(element("nav[aria-label='Product categories'] button"));
    await click(element("footer p"));
    expect(sent()).toEqual([{ area: "header" }, { area: "header" }, { area: "footer" }]);
    expect(area("footer").dataset.previewLabel).toBe("Footer");
  });

  it("on a website page the header and footer do not look selectable", async () => {
    await mode(true);
    await send(pageOf([faq]));
    expect(area("header").dataset.previewLabel).toBeUndefined();
    expect(area("footer").dataset.previewLabel).toBeUndefined();
    await click(element("summary"));
    expect(sent()).toEqual([{ area: "section", id: "faq" }]);
  });

  it("switching to Edit returns from a product, the cart, filters and a playing video, and keeps the cart", async () => {
    await mode(false);
    await send();
    await click(named(/^Play video/)!);
    expect(document.querySelector("iframe")).not.toBeNull();
    await click(named("Filters")!);
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    await mode(true);
    expect(document.querySelector("iframe, [role=dialog]")).toBeNull();
    await mode(false);
    expect(document.querySelector("iframe, [role=dialog]")).toBeNull();
    await click(named("Add to cart", mark("best"))!);
    await click(named("Kitchen")!);
    expect(document.querySelector("[data-preview-section=best]")).toBeNull();
    await click(named(/^View /)!);
    await click(named(/^Open cart/)!);
    await vi.waitFor(async () => { await act(async () => {}); expect(document.querySelector("[role=dialog]")).not.toBeNull(); });
    await mode(true);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(document.querySelector("h1")!.textContent).toBe("Light up");
    expect(mark("best")).not.toBeNull();
    expect(document.body.style.overflow).not.toBe("hidden");
    expect(named(/^Open cart/)!.getAttribute("aria-label")).toBe("Open cart, 1 items");
  });

  describe("scrolling to a section", () => {
    const at = (id: string, top: number, height = 200) => vi.spyOn(mark(id).firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(10, top, 300, height));

    it("selecting a section scrolls the preview to it", async () => {
      await mode(true);
      await send();
      at("faq", 900);
      const own = vi.spyOn(Element.prototype, "scrollIntoView");
      await mode(true, "faq");
      expect(scrollTo).toHaveBeenCalledTimes(1);
      expect(scrollTo.mock.lastCall![0]).toMatchObject({ behavior: "smooth" });
      expect(scrollTo.mock.lastCall![0].top).toBeGreaterThan(800);
      // It would move the dashboard around the frame too.
      expect(own).not.toHaveBeenCalled();
      expect(mark("faq").hasAttribute("data-selected")).toBe(true);
      await send({ ...store });
      await mode(true, "faq");
      expect(scrollTo).toHaveBeenCalledTimes(1);
    });

    it("does not animate when the visitor asked for less motion", async () => {
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
      await mode(true);
      await send();
      at("faq", 900);
      await mode(true, "faq");
      expect(scrollTo.mock.lastCall![0].behavior).toBe("instant");
    });

    it("a section clicked in the preview does not make it jump; choosing it in the list later does", async () => {
      await mode(true);
      await send();
      at("faq", 900);
      await click(element("summary"));
      await mode(true, "faq");
      expect(scrollTo).not.toHaveBeenCalled();
      await mode(true, null);
      await mode(true, "faq");
      expect(scrollTo).toHaveBeenCalledTimes(1);
    });

    it("waits for a section that is added at the same time, and gives up when another one is clicked", async () => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 900, 300, 200));
      const added = makeSection("rich_text", "new", { title: "New", body: "Text" });
      await mode(true);
      await send();
      await mode(true, "new");
      expect(scrollTo).not.toHaveBeenCalled();
      await send({ ...store, layout: layoutOf([...sections, added]) });
      expect(scrollTo).toHaveBeenCalledTimes(1);
      await mode(true, "empty");
      await click(element("summary"));
      await send({ ...store, layout: layoutOf(sections.map((section) => (section.id === "empty" ? makeSection("testimonials", "empty", { items: [{ name: "Asha", quote: "Good", rating: 5, location: "" }] }) : section))) });
      expect(scrollTo).toHaveBeenCalledTimes(1);
    });
  });

  describe("motion", () => {
    const moving: StorePayload = { ...store, layout: { ...store.layout!, motion: "lively" } };
    const playing = () => [...new Set([...document.querySelectorAll("[data-arrive]")].map((item) => item.closest<HTMLElement>("[data-preview-section]")?.dataset.previewSection))];
    const settle = () => { for (const item of document.querySelectorAll("[data-arrive]")) item.removeAttribute("data-arrive"); };

    beforeEach(() => {
      vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 100, 300, 200));
    });

    it("plays a section once when it is selected or added, and not for typing or when it is selected again", async () => {
      await mode(true);
      await send(moving);
      expect(playing()).toEqual([]);
      await mode(true, "best");
      expect(playing()).toEqual(["best"]);
      settle();
      await send({ ...moving });
      await mode(true, null);
      await mode(true, "best");
      expect(playing()).toEqual([]);
      const added = makeSection("rich_text", "new", { title: "New", body: "Text" });
      await mode(true, "new");
      await send({ ...moving, layout: { ...moving.layout!, sections: [...moving.layout!.sections, added] } });
      expect(playing()).toEqual(["new"]);
    });

    it("plays when the editor asks, for a section or the screen, and only the editor", async () => {
      await mode(true);
      await send(moving);
      const message = { type: STORE_PREVIEW_PLAY, sectionId: null };
      await post(message, { origin: "https://evil.example" });
      await post(message, { source: window });
      await post({ type: STORE_PREVIEW_PLAY });
      expect(playing()).toEqual([]);
      await post({ ...message, sectionId: "best" });
      expect(playing()).toEqual(["best"]);
      settle();
      await post(message);
      expect(playing()).toContain("best");
    });

    it("when nothing on the screen can move, playing the screen goes to the first section that can", async () => {
      await mode(true);
      await send(moving);
      const message = { type: STORE_PREVIEW_PLAY, sectionId: null };
      await post(message);
      expect(playing().length).toBeGreaterThan(0);
      expect(scrollTo).not.toHaveBeenCalled();
      settle();
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 900, 300, 200));
      await post(message);
      expect(playing()).toEqual([]);
      expect(scrollTo).toHaveBeenCalledTimes(1);
      await send();
      await post(message);
      expect(scrollTo).toHaveBeenCalledTimes(1);
    });

    it("plays nothing in a store with Motion off", async () => {
      await mode(true, "best");
      await send();
      await post({ type: STORE_PREVIEW_PLAY, sectionId: null });
      expect(playing()).toEqual([]);
    });
  });

  it("pointing at a section shows its name, without covering all of a small one", async () => {
    await mode(true, "faq");
    await send();
    const label = () => element("[data-preview-name]");
    vi.spyOn(mark("best").firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 300, 100, 200));
    vi.spyOn(mark("faq").firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 500, 300, 200));
    const over = (target: Element) => fire(target, new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    await over(named(/^View /, mark("best"))!);
    expect(label().textContent).toBe("Best sellers");
    expect(label().hidden).toBe(false);
    expect(parseFloat(label().style.maxWidth)).toBeLessThan(100);
    await over(document.body);
    expect(label().textContent).toBe("Help");
    await mode(false, "faq");
    expect(document.querySelector("[data-preview-name]")).toBeNull();
  });

  it("messages from another origin or window are ignored", async () => {
    await post({ type: STORE_PREVIEW_MODE, edit: true, selectedId: null }, { origin: "https://evil.example" });
    await post({ type: STORE_PREVIEW_MODE, edit: true, selectedId: null }, { source: window });
    await send();
    expect(document.querySelector("[data-editing]")).toBeNull();
    await click(element("header"));
    expect(sent()).toEqual([]);
  });

  it("without a mode message, as in the gallery, there is nothing extra in the markup", async () => {
    await send();
    expect(host.innerHTML).toContain("Light up");
    expect(host.innerHTML).not.toMatch(/data-preview|data-editing|data-selected/);
  });
});

it("the public store has no edit attributes in its markup", () => {
  for (const shown of [store, pageOf([faq])]) {
    const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><StoreApp workspace="demo" basePath="/store/demo" initialStore={shown} /></QueryClientProvider>);
    expect(html).toContain("Gift wrap?");
    expect(html).not.toMatch(/data-preview|data-editing|data-selected|previewMark/);
  }
});

describe("the preview pane", () => {
  const onSelect = vi.fn();
  const frame = () => element("iframe") as HTMLIFrameElement;
  let posted: Array<{ type: string; edit?: boolean; selectedId?: string | null }>;
  const render = async (props: Partial<Parameters<typeof StorefrontPreviewPane>[0]> = {}) => {
    await act(async () => root.render(<StorefrontPreviewPane store={store} published onSelect={onSelect} {...props} />));
    const content = { postMessage: (data: (typeof posted)[number]) => posted.push(data) };
    if (!("faked" in frame())) Object.defineProperties(frame(), { contentWindow: { configurable: true, value: content }, faked: { value: true } });
  };
  const fromFrame = (data: unknown, over = {}) => post(data, { source: frame().contentWindow, ...over });
  const modes = () => posted.filter((data) => data.type === STORE_PREVIEW_MODE).map(({ edit, selectedId }) => [edit, selectedId]);
  const pressed = (name: string) => named(name)?.getAttribute("aria-pressed");

  beforeEach(() => {
    posted = [];
    onSelect.mockReset();
  });

  it("starts in Edit and tells the frame each time it is ready", async () => {
    await render({ selectedId: "faq" });
    expect(element("[aria-label='Preview mode']").getAttribute("role")).toBe("group");
    expect([pressed("Edit"), pressed("Browse")]).toEqual(["true", "false"]);
    expect(modes()).toEqual([]);
    await fromFrame({ type: STORE_PREVIEW_READY });
    expect(modes().at(-1)).toEqual([true, "faq"]);
    // The mode comes first, so the store never shows without it.
    expect(posted[0].type).toBe(STORE_PREVIEW_MODE);
    await click(named("Browse")!);
    expect(modes().at(-1)).toEqual([false, "faq"]);
    expect([pressed("Edit"), pressed("Browse")]).toEqual(["false", "true"]);
    posted = [];
    await fromFrame({ type: STORE_PREVIEW_READY });
    expect(modes()).toEqual([[false, "faq"]]);
    await click(named("Restart preview")!);
    expect(pressed("Browse")).toBe("true");
  });

  it("typing sends the store again, not the mode", async () => {
    await render();
    await fromFrame({ type: STORE_PREVIEW_READY });
    posted = [];
    await render({ store: { ...store } });
    expect(posted.map((data) => data.type)).toEqual([STORE_PREVIEW_MESSAGE]);
    await render({ selectedId: "faq" });
    expect(modes()).toEqual([[true, "faq"]]);
  });

  it("sends each play request once, after the store, and waits until the frame is ready", async () => {
    const plays = () => posted.filter((data) => data.type === STORE_PREVIEW_PLAY);
    await render({ playRequest: { id: 1, sectionId: null } });
    expect(posted).toEqual([]);
    await fromFrame({ type: STORE_PREVIEW_READY });
    expect(plays()).toEqual([{ type: STORE_PREVIEW_PLAY, sectionId: null }]);
    expect(posted.at(-1)!.type).toBe(STORE_PREVIEW_PLAY);
    await render({ store: { ...store }, playRequest: { id: 1, sectionId: null } });
    expect(plays()).toHaveLength(1);
    await render({ store: { ...store }, playRequest: { id: 2, sectionId: "faq" } });
    expect(posted.slice(-2).map((data) => data.type)).toEqual([STORE_PREVIEW_MESSAGE, STORE_PREVIEW_PLAY]);
    expect(plays().at(-1)).toEqual({ type: STORE_PREVIEW_PLAY, sectionId: "faq" });
  });

  it("messages from another origin or window are ignored", async () => {
    await render();
    const message = { type: STORE_PREVIEW_SELECT, target: { area: "header" } };
    await fromFrame(message, { origin: "https://evil.example" });
    await fromFrame(message, { source: window });
    await fromFrame({ type: STORE_PREVIEW_SELECT, target: { area: "elsewhere" } });
    expect(onSelect).not.toHaveBeenCalled();
    await fromFrame(message);
    expect(onSelect.mock.calls).toEqual([[{ area: "header" }]]);
    await click(named("Browse")!);
    await fromFrame(message);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("finishes the field being typed in before the selection changes the form", async () => {
    const order: string[] = [];
    await act(async () => root.render(<><input id="typing" onBlur={() => order.push("blur")} /><StorefrontPreviewPane store={store} published onSelect={() => order.push("select")} /></>));
    Object.defineProperty(frame(), "contentWindow", { value: { postMessage() {} } });
    element("#typing").focus();
    await fromFrame({ type: STORE_PREVIEW_SELECT, target: { area: "header" } });
    expect(order).toEqual(["blur", "select"]);
  });

  it("panes without onSelect show no switch and stay in Browse", async () => {
    await render({ onSelect: undefined });
    await fromFrame({ type: STORE_PREVIEW_READY });
    expect(named("Edit")).toBeUndefined();
    expect(named("Browse")).toBeUndefined();
    expect(posted.length).toBeGreaterThan(0);
    expect(modes()).toEqual([]);
  });
});
