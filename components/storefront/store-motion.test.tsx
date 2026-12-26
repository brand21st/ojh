// @vitest-environment happy-dom
import { act, createRef, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreApp } from "@/components/storefront/store-app";
import { MotionContext, PauseButton, useLoop, type StoreMotionHandle } from "@/components/storefront/store-motion";
import { useStoreMotion } from "@/components/storefront/store-arrivals";
import type { StorePayload, StoreProductDetail } from "@/components/storefront/store-types";
import { makeSection, normalizeStoreLayout, type StoreMotion } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import market from "./marketplace.module.css";
import { loadParts } from "@/components/storefront/store-parts";

beforeAll(() => loadParts());

const SCREEN = 800;
let scrolled = 0;
let reduced: boolean;
let mediaChanged: Set<() => void>;
let watchers: FakeObserver[];

/** Answers like a browser: `look` reports every watched element whose answer changed. */
class FakeObserver {
  watched = new Map<Element, boolean | null>();
  constructor(private report: IntersectionObserverCallback, readonly options: IntersectionObserverInit = {}) { watchers.push(this); }
  observe(element: Element) { if (!this.watched.has(element)) this.watched.set(element, null); }
  unobserve(element: Element) { this.watched.delete(element); }
  disconnect() { this.watched.clear(); }
  look() {
    const above = parseInt(this.options.rootMargin ?? "0");
    const changed = [...this.watched].flatMap(([target, before]) => {
      const boundingClientRect = target.getBoundingClientRect();
      const isIntersecting = boundingClientRect.top < SCREEN && boundingClientRect.bottom > -above;
      if (isIntersecting === before) return [];
      this.watched.set(target, isIntersecting);
      return [{ target, isIntersecting, boundingClientRect }];
    });
    if (changed.length) this.report(changed as unknown as IntersectionObserverEntry[], this as unknown as IntersectionObserver);
  }
}
const scrollTo = (top: number) => act(async () => { scrolled = top; watchers.forEach((one) => one.look()); });
const watchedCount = () => watchers.reduce((count, one) => count + one.watched.size, 0);

let host: HTMLDivElement;
let root: Root;
const at = (id: string) => document.getElementById(id)!;
const waiting = () => [...document.querySelectorAll("[data-wait]")].map((item) => item.id);
const arriving = () => [...document.querySelectorAll("[data-arrive]")].map((item) => `${item.id}: ${item.getAttribute("data-arrive")}`);
const render = (node: React.ReactNode) => act(async () => root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scrolled = 0;
  reduced = false;
  mediaChanged = new Set();
  watchers = [];
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.stubGlobal("innerHeight", SCREEN);
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() { return query.includes("reduced-motion") && reduced; },
    addEventListener: (_: string, listener: () => void) => mediaChanged.add(listener),
    removeEventListener: (_: string, listener: () => void) => mediaChanged.delete(listener),
  }));
  // An element is where its closest data-top says it is, 100 high.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, Number(this.closest<HTMLElement>("[data-top]")?.dataset.top ?? 0) - scrolled, 300, 100);
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const Heading = ({ id, top, text = id }: { id: string; top: number; text?: string }) => <div id={id} data-top={top} className={market.sectionHead}>{text}</div>;
let motion: StoreMotionHandle;
function Page({ level = "gentle", contentKey = "home", children }: { level?: StoreMotion; contentKey?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const handle = useStoreMotion(ref, level, contentKey);
  return <div ref={(element) => { ref.current = element; motion = handle; }}>{children}</div>;
}
const page = (
  <>
    <section id="section-a"><Heading id="a" top={100} /></section>
    <section id="section-b"><Heading id="b" top={1000} /><p id="b2" data-reveal="" data-top={1000} /><div id="b3" data-reveal="photo" data-top={1000} /></section>
    <section id="section-c"><Heading id="c" top={3000} /></section>
  </>
);

describe("sections arriving", () => {
  it("waits only with what is below the screen, and shows it when it is reached, one after another", async () => {
    vi.useFakeTimers();
    await render(<Page>{page}</Page>);
    expect(waiting()).toEqual(["b", "b2", "b3", "c"]);
    await scrollTo(0);
    expect(waiting()).toEqual(["b", "b2", "b3", "c"]);
    await scrollTo(500);
    expect(waiting()).toEqual(["c"]);
    expect(arriving()).toEqual(["b: rise 0", "b2: rise 1", "b3: photo 2"]);
    await act(async () => vi.advanceTimersByTime(1500));
    expect(arriving()).toEqual([]);
    await scrollTo(0);
    await scrollTo(500);
    expect(arriving()).toEqual([]);
    // Nothing that has been shown is still watched.
    expect(watchedCount()).toBe(1);
  });

  it("delays at most four steps", async () => {
    await render(<Page><section>{[1, 2, 3, 4, 5, 6, 7].map((n) => <Heading key={n} id={`h${n}`} top={1000} />)}</section></Page>);
    await scrollTo(500);
    expect(arriving().map((text) => text.split(" ").at(-1))).toEqual(["0", "1", "2", "3", "4", "4", "4"]);
  });

  it("a page opened halfway shows everything above", async () => {
    scrolled = 2000;
    await render(<Page>{page}</Page>);
    expect(waiting()).toEqual(["c"]);
  });

  it("a jump past a section shows it, without playing it out of sight", async () => {
    await render(<Page>{page}</Page>);
    await scrollTo(0);
    await scrollTo(2900);
    expect(waiting()).toEqual([]);
    expect(arriving()).toEqual(["c: rise 0"]);
    // Inside the preview frame the margin above the screen only counts with the document as root.
    expect(watchers[0].options.root).toBe(document);
  });

  it("changed text and content that comes later hide nothing; a new section waits, and what was shown does not", async () => {
    await render(<Page>{page}</Page>);
    await scrollTo(500);
    await render(<Page><section id="section-b"><Heading id="b" top={1000} text="New words" /></section><section id="section-c"><Heading id="c" top={3000} /></section><Heading id="later" top={4000} /></Page>);
    expect(at("later").hasAttribute("data-wait")).toBe(false);
    await scrollTo(0);
    await render(<Page contentKey="home+d"><section id="section-c"><Heading id="c" top={3000} /></section><Heading id="later" top={4000} /><Heading id="d" top={5000} /></Page>);
    expect(at("d").hasAttribute("data-wait")).toBe(true);
    expect(watchedCount()).toBe(document.querySelectorAll("[data-wait]").length);
  });

  it("coming back to a page that was seen shows all of it", async () => {
    await render(<Page>{page}</Page>);
    await render(<Page contentKey="product"><Heading id="related" top={1500} /></Page>);
    expect(waiting()).toEqual(["related"]);
    await render(<Page>{page}</Page>);
    expect(waiting()).toEqual([]);
  });

  it("the All products section is left alone", async () => {
    await render(<Page><section id="all-products"><Heading id="head" top={2000} /><article className={market.product} data-top={2000} /></section></Page>);
    await act(async () => motion.play(null));
    expect(document.querySelector("[data-wait], [data-arrive]")).toBeNull();
  });

  it("a row that scrolls sideways arrives as a whole", async () => {
    await render(<Page><div data-top={1000} id="rail" style={{ overflowX: "auto" }}><article className={market.product} id="one" /><article className={market.product} id="two" /></div></Page>);
    expect(waiting()).toEqual(["one", "two"]);
    expect([...watchers[0].watched.keys()]).toEqual([at("rail")]);
    await scrollTo(500);
    expect(arriving()).toEqual(["one: tile 0", "two: tile 1"]);
  });

  it("the keyboard landing on something that waits shows it", async () => {
    await render(<Page><div id="card" data-reveal="" data-top={2000}><a id="link" href="#x">Go</a></div></Page>);
    expect(waiting()).toEqual(["card"]);
    await act(async () => at("link").focus());
    expect(waiting()).toEqual([]);
  });

  it("off and reduced motion set nothing and watch nothing", async () => {
    await render(<Page level="off">{page}</Page>);
    reduced = true;
    await render(<Page level="lively">{page}</Page>);
    await act(async () => motion.play(null));
    expect(waiting()).toEqual([]);
    expect(arriving()).toEqual([]);
    expect(watchers).toEqual([]);
  });

  it("everything shows when the device turns reduced motion on, when it goes away, and without an observer", async () => {
    await render(<Page>{page}</Page>);
    expect(waiting()).toHaveLength(4);
    await act(async () => { reduced = true; mediaChanged.forEach((tell) => tell()); });
    expect(waiting()).toEqual([]);
    expect(watchedCount()).toBe(0);
    await act(async () => { reduced = false; mediaChanged.forEach((tell) => tell()); });
    expect(waiting()).toEqual(["b", "b2", "b3", "c"]);
    const elements = [...host.querySelectorAll("*")];
    await render(null);
    expect(elements.some((element) => element.hasAttribute("data-wait"))).toBe(false);
    expect(watchedCount()).toBe(0);
    vi.stubGlobal("IntersectionObserver", undefined);
    await render(<Page>{page}</Page>);
    expect(waiting()).toEqual([]);
  });

  it("everything shows when watching fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(FakeObserver.prototype, "observe").mockImplementation(function (this: FakeObserver, element) {
      if (element.id === "c") throw new Error("no");
      this.watched.set(element, null);
    });
    await render(<Page>{page}</Page>);
    expect(waiting()).toEqual([]);
    expect(watchedCount()).toBe(0);
    expect(logged).toHaveBeenCalledTimes(1);
    // It has given up for good: nothing would rescue what waits from now on.
    await render(<Page contentKey="more"><Heading id="d" top={5000} /></Page>);
    expect(waiting()).toEqual([]);
    await act(async () => motion.play(null));
    expect(waiting()).toEqual([]);
    expect(watchedCount()).toBe(0);
  });

  it("everything shows in a browser that refuses to watch the document", async () => {
    vi.stubGlobal("IntersectionObserver", class { constructor(_: unknown, options: IntersectionObserverInit) { if (options.root === document) throw new TypeError("root"); } });
    await render(<Page>{page}</Page>);
    await act(async () => motion.play(null));
    expect(host.textContent).toContain("a");
    expect(waiting()).toEqual([]);
  });

  it("stops watching what is removed without a new content key", async () => {
    await render(<Page>{page}</Page>);
    await render(<Page><section id="section-b"><Heading id="b" top={1000} /></section></Page>);
    await scrollTo(500);
    expect(watchedCount()).toBe(0);
  });

  it("play replays one section, or everything from the top of the screen down", async () => {
    vi.useFakeTimers();
    await render(<Page>{page}</Page>);
    await scrollTo(2900);
    await scrollTo(500);
    await act(async () => vi.advanceTimersByTime(1500));
    await act(async () => motion.play("b"));
    expect(arriving()).toEqual(["b: rise 0", "b2: rise 1", "b3: photo 2"]);
    expect(waiting()).toEqual([]);
    await act(async () => vi.advanceTimersByTime(1500));
    await act(async () => motion.play(null));
    expect(arriving()).toEqual(["b: rise 0", "b2: rise 1", "b3: photo 2"]);
    expect(waiting()).toEqual(["c"]);
    await act(async () => motion.play("missing"));
  });

  it("play of a section above leaves it visible and plays it once it is on screen", async () => {
    vi.useFakeTimers();
    await render(<Page>{page}</Page>);
    await scrollTo(2900);
    await act(async () => vi.advanceTimersByTime(1500));
    await act(async () => motion.play("b"));
    expect([waiting(), arriving()]).toEqual([[], []]);
    await scrollTo(500);
    expect(arriving()).toHaveLength(3);
  });
});

describe("the store", () => {
  const sections = [makeSection("hero", "hero", { title: "Hi" }), makeSection("best_sellers", "best", { title: "Best" }), makeSection("catalog", "catalog")];
  const layout = (level: StoreMotion) => normalizeStoreLayout({ motion: level, sections, header: { announcement: { enabled: true, text: "Free delivery", style: "marquee" } } })!;
  const store = (level: StoreMotion): StorePayload => ({ ...marketplaceFixture, workspace: "demo", layout: layout(level) });
  const onPage = (level: StoreMotion): StorePayload => ({ ...store(level), page: { kind: "custom", slug: "sale", content: { title: "Sale", sections: [makeSection("rich_text", "text", { title: "Hello", body: "You" })], seoTitle: "", seoDescription: "", showInFooter: false, noindex: false } } });
  const product = marketplaceFixture.products.items[0] as StoreProductDetail;
  const app = (shown: StorePayload, initialProduct?: StoreProductDetail) => <QueryClientProvider client={new QueryClient()}><StoreApp workspace="demo" basePath="/store/demo" initialStore={shown} initialProduct={initialProduct} /></QueryClientProvider>;

  it("home, a page and a product carry the design's level, and nothing waits in the server's page", () => {
    for (const markup of [app(store("lively")), app(onPage("lively")), app(store("lively"), product)].map((node) => renderToStaticMarkup(node))) {
      expect(markup).toContain('data-motion="lively"');
      expect(markup).not.toMatch(/data-wait|data-arrive/);
    }
    for (const markup of [app(store("off")), app(onPage("off")), app({ ...store("lively"), marketplace: false })].map((node) => renderToStaticMarkup(node))) expect(markup).not.toMatch(/data-motion|data-still|Pause/);
  });

  it("no price or Add to cart button is ever inside something hidden", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 5000, 300, 100));
    await render(<StoreApp preview={store("lively")} workspace="demo" />);
    const hidden = [...document.querySelectorAll('[data-wait="rise"], [data-wait="photo"]')];
    expect(document.querySelectorAll('[data-wait="tile"]').length).toBeGreaterThan(0);
    expect(hidden.length).toBeGreaterThan(0);
    for (const element of hidden) expect(element.querySelector(`.${market.price}, .${market.add}`)).toBeNull();
    // What premium.module.css hides in a tile.
    for (const tile of document.querySelectorAll('[data-wait="tile"]')) expect(tile.querySelector(":scope > a:first-child > :first-child")!.parentElement!.className).toBe(market.productImage);
    expect(document.querySelector("#all-products [data-wait]")).toBeNull();
  });

  it("after an order the store is simply there again", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 5000, 300, 100));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, message: "", data: { state: { status: "PAID", amountPaise: 10000 } } })));
    // Read right after the store opens, as after a payment on another page.
    sessionStorage.setItem("postbus-store-receipt:demo", JSON.stringify({ orderNumber: "7", total: 100, advanceAmount: 0, codAmount: 0, paymentMethod: "Prepaid", returnPolicy: "None", onlinePayment: { orderId: "o", token: "t" } }));
    const waited = vi.fn();
    const watch = new MutationObserver((changes) => { if (changes.some(({ target }) => (target as Element).hasAttribute("data-wait"))) waited(); });
    watch.observe(host, { attributeFilter: ["data-wait"], subtree: true });
    await render(app(store("lively")));
    const next = () => [...document.querySelectorAll("button")].find((one) => one.textContent === "Continue shopping");
    await vi.waitFor(async () => { await act(async () => {}); expect(next()).toBeDefined(); });
    expect(waited).toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.map(([path]) => path)).toEqual(["/api/v1/public/store/payment"]);
    await act(async () => next()!.click());
    expect(document.querySelector("#all-products")).not.toBeNull();
    expect(document.querySelectorAll("[data-wait], [data-arrive]")).toHaveLength(0);
    watch.disconnect();
  });

  it("the scrolling announcement can be paused, stops off screen, and shows no button when it stands still", async () => {
    const bar = () => document.querySelector(`.${market.marquee}`)!;
    const button = () => bar().querySelector("button");
    await render(<StoreApp preview={store("off")} workspace="demo" />);
    expect(button()).toBeNull();
    await scrollTo(0);
    expect(bar().hasAttribute("data-still")).toBe(false);
    expect(button()!.getAttribute("aria-label")).toBe("Pause announcement");
    await act(async () => button()!.click());
    expect(bar().hasAttribute("data-still")).toBe(true);
    expect(button()!.getAttribute("aria-label")).toBe("Play announcement");
    await act(async () => button()!.click());
    expect(bar().hasAttribute("data-still")).toBe(false);
    await scrollTo(1000);
    expect(bar().hasAttribute("data-still")).toBe(true);
    await act(async () => { reduced = true; mediaChanged.forEach((tell) => tell()); });
    expect(button()).toBeNull();
  });
});

describe("useLoop", () => {
  const box = createRef<HTMLDivElement>();
  let loop: ReturnType<typeof useLoop>;
  function Loop() {
    const current = useLoop(box);
    return <div ref={(element) => { box.current = element; loop = current; }} data-top={0}><PauseButton paused={current.paused} onToggle={current.toggle} label="photos" /></div>;
  }
  const show = (level: StoreMotion) => render(<MotionContext value={level}><Loop /></MotionContext>);

  it("moves on screen, and stops on toggle, off screen and in reduced motion", async () => {
    await show("gentle");
    expect(loop.moving).toBe(false);
    await scrollTo(0);
    expect(loop).toMatchObject({ moving: true, paused: false, available: true });
    await act(async () => document.querySelector("button")!.click());
    expect(loop).toMatchObject({ moving: false, paused: true, available: true });
    await act(async () => loop.toggle());
    expect(loop.moving).toBe(true);
    await scrollTo(2000);
    expect(loop).toMatchObject({ moving: false, paused: false });
    await scrollTo(0);
    expect(loop.moving).toBe(true);
    await act(async () => { reduced = true; mediaChanged.forEach((tell) => tell()); });
    expect(loop).toMatchObject({ moving: false, available: false });
  });

  it("stops while the tab is in the background, without counting as paused", async () => {
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const switchTo = (value: DocumentVisibilityState) => act(async () => { state.mockReturnValue(value); document.dispatchEvent(new Event("visibilitychange")); });
    try {
      await show("gentle");
      await scrollTo(0);
      await switchTo("hidden");
      expect(loop).toMatchObject({ moving: false, paused: false, available: true });
      await switchTo("visible");
      expect(loop.moving).toBe(true);
    } finally {
      state.mockRestore();
    }
  });

  it("does not move or watch in a store with Motion off", async () => {
    await show("off");
    await scrollTo(0);
    expect(loop).toMatchObject({ moving: false, available: false });
    expect(watchers).toEqual([]);
  });
});
