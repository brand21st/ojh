// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreviewModeProvider } from "@/components/storefront/preview-mark";
import { StoreApp } from "@/components/storefront/store-app";
import type { StorePayload } from "@/components/storefront/store-types";
import { contrastRatio, festiveGround } from "@/modules/storefront/layout/contrast";
import { FESTIVE_TEXT } from "@/modules/storefront/layout/premium";
import { makeSection, normalizeStoreLayout, type LayoutSection, type StoreMotion } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { loadParts } from "@/components/storefront/store-parts";

beforeAll(() => loadParts());

type Over = Partial<StorePayload> & { motion?: StoreMotion };
function home(sections: LayoutSection[], { motion = "lively", ...over }: Over = {}): StorePayload {
  return {
    ...marketplaceFixture,
    workspace: "demo",
    slides: [{ id: "cover", imageUrl: "/cover.jpg", title: "Cover", subtitle: null, ctaLabel: null }],
    sectionProducts: {},
    pageSlugs: [],
    layout: { ...normalizeStoreLayout({ sections: [] })!, motion, sections: [...sections, makeSection("catalog", "catalog")] },
    ...over,
  };
}
const onPage = (sections: LayoutSection[], over: Over = {}): StorePayload => ({
  ...home([], over),
  page: { kind: "custom", slug: "sale", content: { title: "Diwali sale", sections, seoTitle: "", seoDescription: "", showInFooter: false, noindex: false } },
});
const PLACES = [["the home page", home], ["a store page", onPage]] as const;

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
const at = (root: ParentNode, id: string) => root.querySelector<HTMLElement>(`#section-${id}`)!;
const preloads = (root: Element) => [...root.querySelectorAll("link[rel=preload][as=image]")].map((link) => /url=([^&]+)/.exec(decodeURIComponent(link.getAttribute("imagesrcset") ?? ""))?.[1]);

const compare = (over = {}) => makeSection("before_after", "compare", { beforeUrl: "/before.jpg", afterUrl: "/after.jpg", ...over });
const step = (name: string, over = {}) => ({ imageUrl: `/${name}.jpg`, imageAlt: "", title: `Title ${name}`, body: `Text ${name}`, ...over });
const story = (names: string[], over = {}) => makeSection("story_steps", "story", { steps: names.map((name) => step(name)), ...over });
const NOW = new Date("2026-10-20T06:00:00.000Z");
const inSeconds = (seconds: number) => new Date(NOW.getTime() + seconds * 1000).toISOString();
const festive = (over = {}) => makeSection("countdown", "sale", { style: "festive", ...over });

let host: HTMLDivElement;
let root: Root | null;
let watched: Array<{ report: IntersectionObserverCallback; options?: IntersectionObserverInit; items: Set<Element> }>;
let reduced: boolean;
const open = (store: StorePayload) => act(async () => { root = createRoot(host); root.render(app(store)); });
/** Says that these are on screen, or not, to everything that watches them. */
const look = (isIntersecting: boolean, ...items: Element[]) => act(async () => {
  for (const { report, items: own } of [...watched]) {
    const entries = items.filter((item) => own.has(item)).map((target) => ({ target, isIntersecting, boundingClientRect: target.getBoundingClientRect() }));
    if (entries.length) report(entries as unknown as IntersectionObserverEntry[], null as unknown as IntersectionObserver);
  }
});
const fail = (scope: Element, name: string) => act(async () => void [...scope.querySelectorAll("img")].find((img) => srcOf(img) === `/${name}.jpg`)!.dispatchEvent(new Event("error")));
const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: NOW });
  watched = [];
  reduced = false;
  vi.stubGlobal("IntersectionObserver", class {
    entry;
    constructor(report: IntersectionObserverCallback, options?: IntersectionObserverInit) { watched.push(this.entry = { report, options, items: new Set<Element>() }); }
    observe(item: Element) { this.entry.items.add(item); }
    unobserve(item: Element) { this.entry.items.delete(item); }
    disconnect() { this.entry.items.clear(); }
  });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion") && reduced, addEventListener() {}, removeEventListener() {} }));
  host = document.body.appendChild(document.createElement("div"));
  root = null;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("before and after", () => {
  it.each(PLACES)("needs both photos, on %s", (_, make) => {
    expect(photosIn(at(sent(make([compare()])), "compare")).sort()).toEqual(["/after.jpg", "/before.jpg"]);
    expect(at(sent(make([compare({ afterUrl: "" })])), "compare")).toBeNull();
    expect(at(sent(make([compare({ beforeUrl: "" })])), "compare")).toBeNull();
  });

  it("an editor says what to add", () => {
    expect(sent(home([compare({ afterUrl: "" })]), true).textContent).toContain("Add a before photo and an after photo.");
  });

  it("loads both photos first when nothing above has any", () => {
    expect(preloads(sent(home([compare()]))).sort()).toEqual(["/after.jpg", "/before.jpg"]);
    expect(preloads(sent(home([story(["one", "two"]), compare()])))).toEqual(["/one.jpg"]);
  });

  it.each(["before", "after"])("goes when the %s photo fails", async (name) => {
    await open(home([compare()]));
    await fail(at(host, "compare"), name);
    expect(at(host, "compare")).toBeNull();
  });

  const slider = () => at(host, "compare").querySelector("input")!;
  const frame = () => slider().parentElement!;
  const divider = () => frame().style.getPropertyValue("--divider");

  it("a native slider named after both labels moves the divider", async () => {
    await open(home([compare({ beforeLabel: "Day 1", afterLabel: "Day 30" })]));
    expect([slider().type, slider().getAttribute("aria-label"), divider()]).toEqual(["range", "Compare Day 1 and Day 30", "50%"]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), "51");
      slider().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect([divider(), slider().getAttribute("aria-valuetext")]).toEqual(["51%", "51% Day 1"]);
  });

  it("without labels the slider still has a name", async () => {
    await open(home([compare({ beforeLabel: "", afterLabel: "" })]));
    expect(slider().getAttribute("aria-label")).toBe("Compare Before and After");
    expect(frame().textContent).toBe("");
  });

  describe("on the photo", () => {
    beforeEach(async () => {
      await open(home([compare()]));
      vi.spyOn(frame(), "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 200, 150));
    });
    const point = (type: string, x: number, y = 50, pointerType = "touch") => act(async () => void slider().parentElement!.querySelector("img")!.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerType, isPrimary: true, button: 0 })));

    it("a mouse drags it from anywhere, and not past the edges", async () => {
      await point("pointermove", 120, 50, "mouse");
      expect(divider()).toBe("50%");
      await point("pointerdown", 150, 50, "mouse");
      expect(divider()).toBe("25%");
      await point("pointermove", 260, 50, "mouse");
      expect(divider()).toBe("80%");
      await point("pointermove", 900, 50, "mouse");
      expect(divider()).toBe("96%");
      await point("pointerup", 900, 50, "mouse");
      await point("pointermove", 200, 50, "mouse");
      expect(divider()).toBe("96%");
    });

    it("a click leaves the arrow keys on the slider", async () => {
      await act(async () => void frame().dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })));
      expect(document.activeElement).toBe(slider());
    });

    it("a finger that moves sideways drags it, and a tap puts it there", async () => {
      await point("pointerdown", 150);
      expect(divider()).toBe("50%");
      await point("pointermove", 180, 55);
      expect(divider()).toBe("40%");
      await point("pointerup", 180, 55);
      await point("pointerdown", 260);
      await point("pointerup", 261);
      expect(divider()).toBe("80.5%");
    });

    it("a finger that moves up or down only scrolls the page", async () => {
      expect(frame().style.touchAction).toBe("pan-y pinch-zoom");
      await point("pointerdown", 150);
      await point("pointermove", 156, 80);
      await point("pointercancel", 156, 80);
      await point("pointermove", 200, 80);
      expect(divider()).toBe("50%");
    });
  });
});

describe("story steps", () => {
  it.each(PLACES)("needs 2 steps with a photo and a title, and leaves out the unfinished ones, on %s", (_, make) => {
    expect(at(sent(make([story(["one"])])), "story")).toBeNull();
    expect(at(sent(make([story([], { steps: [step("one"), step("two", { imageUrl: "" }), step("three", { title: " " })] })])), "story")).toBeNull();
    const section = at(sent(make([story([], { steps: [step("one"), step("two", { imageUrl: "" }), step("three")] })])), "story");
    expect(photosIn(section)).toEqual(["/one.jpg", "/three.jpg"]);
    expect([...section.querySelectorAll("[data-step]")].map((item) => item.textContent)).toEqual(["Title oneText one", "Title threeText three"]);
  });

  it("an editor says what to add", () => {
    expect(sent(home([story(["one"])]), true).textContent).toContain("Add 2 steps with photos to show this section.");
  });

  it("step headings come under the section's own, and never skip a level", () => {
    const levels = (title: string) => [...at(sent(home([story(["one", "two"], { title })])), "story").querySelectorAll("h2, h3")].map((item) => item.tagName);
    expect(levels("How it is made")).toEqual(["H2", "H3", "H3"]);
    expect(levels("")).toEqual(["H2", "H2"]);
  });

  const texts = () => [...at(host, "story").querySelectorAll("[data-step]")];
  const shown = () => photosIn(at(host, "story").querySelector("[data-on]")!);
  const readingWatch = () => watched.filter(({ items }) => texts().some((item) => items.has(item)));

  it("every photo is in the page beside its own text, with or without motion", () => {
    for (const motion of ["off", "gentle"] as const) {
      const [first, second] = at(sent(home([story(["one", "two"])], { motion })), "story").querySelectorAll("[data-step]");
      expect([first, second].map((text) => photosIn(text.parentElement!))).toEqual([["/one.jpg"], ["/two.jpg"]]);
    }
  });

  it("the photo changes with the step that is read", async () => {
    await open(home([story(["one", "two", "three"])]));
    expect(shown()).toEqual(["/one.jpg"]);
    await look(true, texts()[1]);
    expect(shown()).toEqual(["/two.jpg"]);
    await look(false, texts()[1]);
    expect(shown()).toEqual(["/two.jpg"]);
    await look(true, texts()[0]);
    expect(shown()).toEqual(["/one.jpg"]);
  });

  it("turning back between two steps shows the one that is still read", async () => {
    await open(home([story(["one", "two", "three"])]));
    await look(true, texts()[0]);
    await look(true, texts()[1]);
    expect(shown()).toEqual(["/two.jpg"]);
    await look(false, texts()[1]);
    expect(shown()).toEqual(["/one.jpg"]);
  });

  it.each([["above the text", 390, "-76% 0px -23% 0px"], ["beside the text", 1200, "-55% 0px -44% 0px"]])("with the photo %s, a step counts where its text is read", async (_, width, margin) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(width);
    await open(home([story(["one", "two"])]));
    expect(readingWatch().map(({ options }) => options?.rootMargin)).toEqual([margin]);
  });

  it("the styles know how high the store header is", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(131);
    await open(home([story(["one", "two"])]));
    expect(texts()[0].parentElement!.parentElement!.style.getPropertyValue("--bar")).toBe("131px");
    expect(readingWatch()).toHaveLength(1);
    expect(readingWatch()[0].options?.root).toBe(document);
  });

  it.each(["motion off", "reduced motion"])("nothing follows the scrolling with %s", async (why) => {
    reduced = why === "reduced motion";
    await open(home([story(["one", "two"])], { motion: why === "motion off" ? "off" : "lively" }));
    expect(readingWatch()).toHaveLength(0);
  });

  it("a step whose photo fails keeps its text, beside the photo before it", async () => {
    await open(home([story(["one", "two", "three"])]));
    await fail(at(host, "story"), "two");
    await look(true, texts()[1]);
    expect(texts()).toHaveLength(3);
    expect(shown()).toEqual(["/one.jpg"]);
    await look(true, texts()[2]);
    expect(shown()).toEqual(["/three.jpg"]);
    await fail(at(host, "story"), "one");
    expect(at(host, "story")).toBeNull();
  });
});

describe("festive countdown", () => {
  const section = (scope: ParentNode = host) => at(scope, "sale");
  const title = (scope?: ParentNode) => section(scope).querySelector("h2")!.textContent;
  const timer = (scope?: ParentNode) => section(scope).querySelector("[role='timer']");
  const cta = (scope?: ParentNode) => section(scope).querySelector("a")?.textContent;
  const written = { eyebrow: "Diwali week", title: "Ends on Sunday", body: "Order before the sale closes", ctaLabel: "Shop the sale" };

  it.each(PLACES)("without an end date it has the seller's words and no timer, on %s", (_, make) => {
    const root = sent(make([festive(written)]));
    expect([title(root), timer(root), cta(root)]).toEqual(["Ends on Sunday", null, "Shop the sale"]);
    expect(section(root).textContent).toContain("Order before the sale closes");
  });

  it.each(["Ends soon", "ends soon!", ""])("without an end date %j becomes neutral, with no offer nobody wrote", (words) => {
    const root = sent(home([festive({ title: words })]));
    expect(section(root).textContent).toBe(FESTIVE_TEXT.title + FESTIVE_TEXT.ctaLabel);
  });

  it("before the end it has a timer that counts down", async () => {
    await open(home([festive({ ...written, endsAt: inSeconds(2 * 86_400 + 3 * 3600 + 4 * 60 + 5) })]));
    const cells = () => [...timer()!.querySelectorAll("strong")].map((cell) => cell.textContent);
    expect(cells()).toEqual(["02", "03", "04", "05"]);
    expect(timer()!.getAttribute("aria-label")).toBe("2 days 3 hours 4 minutes left");
    await wait(1000);
    expect(cells()).toEqual(["02", "03", "04", "04"]);
    expect(title()).toBe("Ends on Sunday");
  });

  it("after the end the server sends only the neutral words", () => {
    const root = sent(home([festive({ ...written, endsAt: inSeconds(-1) })]));
    expect(timer(root)).toBeNull();
    expect(section(root).textContent).toBe(FESTIVE_TEXT.title + FESTIVE_TEXT.ctaLabel);
  });

  it("changes when the end comes while the page is open", async () => {
    await open(home([festive({ ...written, endsAt: inSeconds(3) })]));
    await wait(1000);
    expect(timer()).not.toBeNull();
    await wait(2000);
    expect(timer()).toBeNull();
    expect([title(), cta()]).toEqual([FESTIVE_TEXT.title, FESTIVE_TEXT.ctaLabel]);
    expect(section().textContent).not.toContain("Order before");
  });

  it.each([["the end has passed since", 10, 60], ["the sale still runs", 600, 60], ["it had ended already", -10, 60]])("a saved page opens without a mismatch: %s", async (_, end, later) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const recovered = vi.fn();
    const store = home([festive({ ...written, endsAt: inSeconds(end) })]);
    host.innerHTML = renderToString(app(store));
    vi.setSystemTime(NOW.getTime() + later * 1000);
    await act(async () => { root = hydrateRoot(host, app(store), { onRecoverableError: recovered }); });
    expect(recovered).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    expect(title()).toBe(end > later ? "Ends on Sunday" : FESTIVE_TEXT.title);
    expect(timer() !== null).toBe(end > later);
  });

  it("petals fall only with motion, stop off screen and can be paused", async () => {
    await open(home([festive()]));
    const petals = () => section().querySelectorAll("[aria-hidden] > i").length;
    expect(petals()).toBe(0);
    await look(true, section());
    expect(petals()).toBeGreaterThan(5);
    expect(section().hasAttribute("data-moving")).toBe(true);
    await look(false, section());
    expect(section().hasAttribute("data-moving")).toBe(false);
    await look(true, section());
    await act(async () => section().querySelector<HTMLButtonElement>("button[aria-label='Pause petals']")!.click());
    expect(section().hasAttribute("data-moving")).toBe(false);
  });

  it.each(["motion off", "reduced motion"])("no petals and no pause button with %s", async (why) => {
    reduced = why === "reduced motion";
    await open(home([festive()], { motion: why === "motion off" ? "off" : "lively" }));
    await look(true, section());
    expect(section().querySelector("i, button")).toBeNull();
  });

  it("its text can be read on every brand colour", () => {
    for (const accent of ["#c2185b", "#d9b36c", "#ffffff", "#ffff00", "#4b5d3a", "#0b0b0b", "#00e5ff", "not a colour"]) {
      expect(contrastRatio("#fff3df", festiveGround(accent)), accent).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio("#ffd37a", festiveGround(accent)), accent).toBeGreaterThanOrEqual(3);
    }
    expect(festiveGround("#c2185b")).toBe("#c2185b");
  });

  it("the standard countdown is as before: nothing without an end date or after it", async () => {
    const standard = (endsAt: string | null) => makeSection("countdown", "sale", { ...written, title: "Ends soon", endsAt });
    expect(section(sent(home([standard(null)])))).toBeNull();
    const root = sent(home([standard(inSeconds(3))]));
    expect([title(root), timer(root)!.textContent]).toEqual(["Ends soon", "--Days--Hours--Mins--Secs"]);
    await open(home([standard(inSeconds(3))]));
    expect(timer()!.textContent).toBe("00Days00Hours00Mins03Secs");
    await wait(3000);
    expect(section()).toBeNull();
  });
});

describe("the main heading of a home page", () => {
  const h1 = (scope: Element) => [...scope.querySelectorAll("h1")].map((item) => item.textContent);
  const body = [compare(), story(["one", "two"], { title: "How it is made" }), festive()];
  const hero = (style: LayoutSection<"hero">["settings"]["style"], over = {}) => makeSection("hero", "hero", { style, title: "Light up", ...over });

  it("is the store name when there is no hero, or a hidden one", () => {
    for (const store of [home(body), home([{ ...hero("split"), visible: false }, ...body]), home([])]) {
      const root = sent(store);
      expect(h1(root)).toEqual([marketplaceFixture.storeName]);
      expect(root.querySelector("h1")!.className).toBe("sr-only");
    }
  });

  it.each(["covers", "intro", "split", "statement", "profile", "moving", "duo"] as const)("is the hero's own with the %s style, wherever it is", (style) => {
    for (const sections of [[hero(style), ...body], [...body, hero(style)]]) for (const slides of [[], undefined]) expect(h1(sent(home(sections, slides && { slides })))).toHaveLength(1);
  });

  it("is still there when a category leaves only its products", async () => {
    await open(home([hero("split"), ...body]));
    await act(async () => host.querySelector<HTMLButtonElement>("nav[aria-label='Product categories'] button[aria-pressed='false']")!.click());
    expect(at(host, "sale")).toBeNull();
    expect(h1(host)).toEqual([marketplaceFixture.storeName]);
  });

  it("on a store page is what it was", () => {
    expect(h1(sent(onPage(body)))).toEqual(["Diwali sale"]);
    expect(h1(sent(onPage([hero("split"), ...body])))).toEqual(["Light up"]);
  });
});
