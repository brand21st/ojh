// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SectionSettingsForm } from "@/components/store-builder/section-editors";
import { withServerCleaning } from "@/components/store-builder/server-cleaning";
import { SECTION_SETTINGS, makeSection, type LayoutSection, type SectionType } from "@/modules/storefront/layout/schema";

vi.mock("@/lib/images/optimize-client", () => ({ optimizeImageFile: async (file: File) => file }));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const products = Array.from({ length: 4 }, (_, i) => ({ id: uuid(i + 1), name: `Lamp ${i + 1}`, sku: `L${i + 1}`, imageUrls: [], active: true, storeVisible: true }));
const GONE = uuid(9);
const summary = (id: string) => {
  const product = products.find((one) => one.id === id);
  return { id, name: product?.name ?? "Old lamp", sku: null, imageUrl: null, visible: Boolean(product), missing: !product };
};

let host: HTMLDivElement;
let root: Root;
let current: LayoutSection;
let replace: (change: (section: LayoutSection) => LayoutSection) => void;
const upload = vi.fn<(file: File) => Promise<string>>();
const record = (section: LayoutSection, setSection: typeof replace) => {
  current = section;
  replace = setSection;
};

function Editor({ initial, context, readOnly }: { initial: LayoutSection; context?: "home" | "page"; readOnly?: boolean }) {
  const [section, setSection] = useState(initial);
  const [open, setOpen] = useState(true);
  record(section, setSection);
  return (
    <>
      <button type="button" onClick={() => setOpen(!open)}>Toggle</button>
      <fieldset disabled={readOnly}>
        {open ? <SectionSettingsForm section={section} context={context} categories={[]} featuredIds={[]} onFeatured={() => {}} onUploadImage={upload}
          onSettings={(next) => setSection((now) => ({ ...now, settings: next(now.settings) }))} /> : null}
      </fieldset>
    </>
  );
}
async function edit<T extends SectionType>(type: T, settings?: Partial<LayoutSection<T>["settings"]>, props: { context?: "home" | "page"; readOnly?: boolean } = {}) {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Editor initial={makeSection(type, type, settings)} {...props} /></QueryClientProvider>));
  await settle();
}
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done)); });
const settings = <T extends SectionType>() => current.settings as LayoutSection<T>["settings"];
const change = (patch: object) => act(async () => replace((now) => ({ ...now, settings: { ...now.settings, ...patch } as LayoutSection["settings"] })));

const byLabel = <T extends HTMLElement = HTMLInputElement>(label: string) => {
  const found = [...host.querySelectorAll("label")].find((item) => item.textContent === label);
  return (found ? document.getElementById(found.htmlFor) : host.querySelector(`[aria-label="${label}"]`)) as T;
};
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent) === label);
const click = async (label: string) => { await act(async () => button(label)!.click()); await settle(); };
async function type(label: string, value: string) {
  const field = byLabel<HTMLInputElement | HTMLTextAreaElement>(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function choose(id: string, value: string) {
  const select = host.querySelector<HTMLSelectElement>(id)!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function pick(label: string, name = "a.jpg") {
  const input = host.querySelector<HTMLInputElement>(`input[type=file][aria-label="${label}"]`)!;
  await act(async () => {
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], name, { type: "image/jpeg" })] });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
/** An upload that finishes when told to. */
function pending() {
  let resolve!: (url: string) => void;
  upload.mockImplementationOnce(() => new Promise((ok) => { resolve = ok; }));
  return (url: string) => act(async () => resolve(url));
}
const pickProduct = async (index: number) => {
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent!.startsWith(`Lamp ${index}`))!.click());
  await settle();
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const ids = new URL(url, "http://x").searchParams.get("ids");
    return new Response(JSON.stringify({ success: true, data: ids ? ids.split(",").map(summary) : { items: products, total: products.length } }));
  }));
  upload.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Each list with rows: where it is saved, what a row is called, the most it holds, and a row with something in it. */
const LISTS = [
  { kind: "hero", key: "photos", noun: "photo", max: 5, over: { style: "moving" }, row: (n: number) => ({ url: `/p${n}.jpg`, alt: "" }), first: "Replace photo 1", next: "Upload photo" },
  { kind: "photo_strip", key: "photos", noun: "photo", max: 12, over: {}, row: (n: number) => ({ url: `/p${n}.jpg`, alt: "", href: "" }), first: "Replace photo 1", next: "Upload photo" },
  { kind: "tile_mosaic", key: "tiles", noun: "tile", max: 6, over: {}, row: (n: number) => ({ imageUrl: `/p${n}.jpg`, imageAlt: "", label: `Tile ${n}`, href: "" }), first: "Replace tile 1 photo", next: "Upload tile" },
  { kind: "story_steps", key: "steps", noun: "step", max: 5, over: {}, row: (n: number) => ({ imageUrl: `/p${n}.jpg`, imageAlt: "", title: `Step ${n}`, body: "" }), first: "Replace step 1 photo", next: "Upload step" },
  { kind: "scrolling_words", key: "words", noun: "word", max: 8, over: {}, row: (n: number) => `Word ${n}`, first: "Word or phrase 1", next: "Word or phrase" },
] as const;

describe.each(LISTS)("$kind rows", ({ kind, key, noun, max, over, row, first, next }) => {
  const rows = () => (current.settings as unknown as Record<string, unknown[]>)[key];
  const open = (count: number) => edit(kind, { ...over, [key]: Array.from({ length: count }, (_, i) => row(i + 1)) } as never);

  it("adds a blank row and moves the keyboard to it, up to the limit", async () => {
    await open(max - 1);
    await click(`Add ${noun}`);
    expect(rows()).toHaveLength(max);
    expect(document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.id).toMatch(noun === "word" ? /word7$/ : new RegExp(`^${next} ${max}`));
    expect(button(`Add ${noun}`)).toBeUndefined();
    expect(host.textContent).toContain(`That is the most ${noun}s one section can hold.`);
    expect(makeSection(kind, "saved", current.settings as never).settings).toEqual(current.settings);
  });

  it("moves a row, and the keyboard with it", async () => {
    await open(3);
    await click(`Move ${noun} 3 up`);
    expect(rows()).toEqual([row(1), row(3), row(2)]);
    expect(document.activeElement).toBe(button(`Move ${noun} 2 up`));
    await click(`Move ${noun} 2 up`);
    expect(rows()).toEqual([row(3), row(1), row(2)]);
    expect(document.activeElement).toBe(button(`Move ${noun} 1 down`));
    expect(button(`Move ${noun} 1 up`)!.disabled).toBe(true);
    expect(button(`Move ${noun} 3 down`)!.disabled).toBe(true);
  });

  it("removes a row and moves the keyboard to a neighbour, or to Add when none is left", async () => {
    await open(2);
    await click(`Remove ${noun} 1`);
    expect(rows()).toEqual([row(2)]);
    expect(document.activeElement).toBe(byLabel(first));
    await click(`Remove ${noun} 1`);
    expect(rows()).toEqual([]);
    expect(document.activeElement).toBe(button(`Add ${noun}`));
  });
});

describe("a photo that finishes uploading late", () => {
  const tiles = (...names: string[]) => names.map((label) => ({ imageUrl: "", imageAlt: "", label, href: "" }));
  const shown = () => settings<"tile_mosaic">().tiles.map((tile) => `${tile.label}:${tile.imageUrl}`);

  it("lands in its own row after that row was moved, renamed, and another removed", async () => {
    await edit("tile_mosaic", { tiles: tiles("A", "B", "C") });
    const finish = pending();
    await pick("Tile 2 photo");
    await click("Move tile 2 down");
    await type("Tile 3 label", "B2");
    await click("Remove tile 1");
    expect(host.querySelector("[aria-label=Uploading]")!.closest("[id$=row1]")).not.toBeNull();
    await finish("/b.jpg");
    expect(shown()).toEqual(["C:", "B2:/b.jpg"]);
  });

  it("lands in its own row after leaving the section and coming back", async () => {
    await edit("tile_mosaic", { tiles: tiles("A", "B") });
    const finish = pending();
    await pick("Tile 1 photo");
    await click("Toggle");
    await click("Toggle");
    await click("Move tile 1 down");
    await finish("/a.jpg");
    expect(shown()).toEqual(["B:", "A:/a.jpg"]);
  });

  it("lands nowhere when its row is gone, also when another took its place", async () => {
    await edit("tile_mosaic", { tiles: tiles("A", "B") });
    const finish = pending();
    await pick("Tile 1 photo");
    await click("Remove tile 1");
    await click("Add tile");
    await finish("/a.jpg");
    expect(shown()).toEqual(["B:", ":"]);
  });

  it("two at once each land in their own row", async () => {
    await edit("photo_strip", { photos: [{ url: "", alt: "1", href: "" }, { url: "", alt: "2", href: "" }] });
    const [first, second] = [pending(), pending()];
    await pick("Photo 1");
    await pick("Photo 2");
    await click("Move photo 1 down");
    await second("/2.jpg");
    await first("/1.jpg");
    expect(settings<"photo_strip">().photos).toEqual([{ url: "/2.jpg", alt: "2", href: "" }, { url: "/1.jpg", alt: "1", href: "" }]);
  });

  it("still finds its row after a save cleaned the section", async () => {
    await edit("tile_mosaic", { tiles: tiles("A", "B") });
    await type("Tile 1 label", "A ");
    const finish = pending();
    await pick("Tile 2 photo");
    await act(async () => replace((now) => withServerCleaning(now, makeSection("tile_mosaic", "tile_mosaic", now.settings as never))));
    await finish("/b.jpg");
    expect(shown()).toEqual(["A :", "B:/b.jpg"]);
  });
});

describe("hero description", () => {
  it.each([
    ["covers", "Your live covers, or a branded intro when there are none."],
    ["moving", "Large photos that change. Covers are not used, and your product photos show when you add none."],
    ["duo", "Two photos beside your text. Covers are not used, and your product photos show when you add none."],
  ] as const)("the %s style is described as it is", async (style, words) => {
    await edit("hero", { style });
    expect(host.textContent).toContain(words);
    if (style !== "covers") expect(host.textContent).not.toMatch(/live covers|branded intro when/);
  });
});

describe("what is missing", () => {
  const step = { imageUrl: "/a.jpg", imageAlt: "", title: "One", body: "" };
  const strip = { url: "/a.jpg", alt: "", href: "" };
  const tile = { imageUrl: "/a.jpg", imageAlt: "", label: "One", href: "" };
  it.each([
    ["story_steps", {}, "Add 2 steps with photos to show this section."],
    ["story_steps", { steps: [step, { ...step, title: "" }] }, "Add 1 more step with a photo and a heading to show this section."],
    ["photo_strip", {}, "Shoppers see your product photos until you add your own."],
    ["photo_strip", { photos: [strip] }, "Add 2 more photos to show this section."],
    ["tile_mosaic", {}, "Shoppers see your categories, or your products, until you add your own tiles."],
    ["tile_mosaic", { tiles: [tile] }, "Add 1 more tile with a photo and a label to show this section."],
    ["scrolling_words", {}, "Shoppers see your category names until you add your own words. That needs at least 2 categories."],
    ["before_after", {}, "Add a before photo and an after photo to show this section."],
    ["before_after", { beforeUrl: "/a.jpg" }, "Add an after photo to show this section."],
    ["shop_look", {}, "Add a photo to show this section, then tap each product in it."],
    ["shop_look", { imageUrl: "/a.jpg" }, "Add a point and choose its product to show this section."],
    ["shop_look", { imageUrl: "/a.jpg", points: [{ id: "a", x: 1, y: 1, productId: null }] }, "Choose a product for a point to show this section."],
    ["product_spotlight", {}, "Until you choose one, shoppers see your first featured product, or your newest product with a photo."],
  ] as const)("%s %j", async (kind, over, line) => {
    await edit(kind, over as never);
    expect(host.textContent).toContain(line);
  });

  it.each([
    ["story_steps", { steps: [step, step] }],
    ["photo_strip", { photos: [strip, strip, strip] }],
    ["tile_mosaic", { tiles: [tile, tile] }],
    ["before_after", { beforeUrl: "/a.jpg", afterUrl: "/b.jpg" }],
    ["shop_look", { imageUrl: "/a.jpg", points: [{ id: "a", x: 1, y: 1, productId: uuid(1) }] }],
  ] as const)("%s says nothing once it is complete", async (kind, over) => {
    await edit(kind, over as never);
    expect(host.textContent).not.toMatch(/to show this section|until you add/);
  });
});

it("before and after: asks for real photos and keeps the two apart", async () => {
  await edit("before_after");
  expect(host.textContent).toContain("Use real photos of your own product.");
  const [before, after] = [pending(), pending()];
  await pick("Before photo");
  await pick("After photo");
  await after("/after.jpg");
  await before("/before.jpg");
  await type("Before photo description", "Dusty lamp");
  await type("Words on the after photo", "Polished");
  expect(settings<"before_after">()).toMatchObject({ beforeUrl: "/before.jpg", beforeAlt: "Dusty lamp", beforeLabel: "Before", afterUrl: "/after.jpg", afterLabel: "Polished" });
});

describe("hero", () => {
  it("on home, the two photo styles have their own photos, and others don't", async () => {
    await edit("hero", { style: "intro" });
    expect(button("Add photo")).toBeUndefined();
    for (const style of ["moving", "duo"]) {
      await choose("#sec-hero-style", style);
      expect(settings<"hero">().style).toBe(style);
      expect(host.textContent).toContain("Shoppers see your product photos until you add your own.");
      expect(host.textContent).not.toContain("Covers come from");
    }
    upload.mockResolvedValueOnce("/new.jpg");
    await click("Add photo");
    await pick("Photo 1");
    expect(settings<"hero">()).toMatchObject({ style: "duo", photos: [{ url: "/new.jpg", alt: "" }] });
    expect(host.textContent).not.toContain("until you add your own");
  });

  it("a page keeps its three choices", async () => {
    await edit("hero", { style: "moving" }, { context: "page" });
    expect([...host.querySelector<HTMLSelectElement>("#sec-hero-style")!.options].map((item) => item.value)).toEqual(["intro", "split", "statement"]);
    expect(button("Add photo")).toBeUndefined();
  });
});

it.each(["home", "page"] as const)("featured products on %s: tall cards, and newest products when none are picked", async (context) => {
  await edit("featured_products", {}, { context });
  await choose("#sec-featured_products-display", "tall");
  await click("Show my newest products when I haven't picked any");
  expect(settings<"featured_products">()).toMatchObject({ display: "tall", autoFill: true });
});

it("best sellers has no tall cards", async () => {
  await edit("best_sellers");
  expect([...host.querySelectorAll("option")].map((item) => item.value)).toEqual(["rail", "grid"]);
});

describe("product spotlight", () => {
  it("chooses one product, changes it and takes it out, with the keyboard in place", async () => {
    await edit("product_spotlight");
    await pickProduct(2);
    expect(settings<"product_spotlight">().productId).toBe(uuid(2));
    expect(document.activeElement).toBe(button("Change product"));
    expect(host.textContent).not.toContain("Lamp 3");
    await click("Change product");
    expect(document.activeElement).toBe(byLabel("Choose a product"));
    await pickProduct(3);
    expect(settings<"product_spotlight">().productId).toBe(uuid(3));
    await click("Remove Lamp 3");
    expect(settings<"product_spotlight">()).toMatchObject({ productId: null, productRemoved: false });
    expect(document.activeElement).toBe(byLabel("Choose a product"));
  });

  const words = { productRemoved: true, title: "One bottle", body: "Six ingredients", imageUrl: "/a.jpg" };
  const hidden = "The product you chose is gone, so your heading, text and photo are hidden.";
  it.each([
    ["choosing a product", () => pickProduct(1)],
    ["editing the heading", () => type("Heading", "New")],
    ["editing the text", () => type("Text (optional)", "New")],
    ["changing the photo", async () => { upload.mockResolvedValueOnce("/b.jpg"); await pick("Photo"); }],
    ["removing the photo", () => click("Remove photo")],
  ])("says the words are hidden because the product is gone, until %s", async (_name, action) => {
    await edit("product_spotlight", words);
    expect(host.textContent).toContain(hidden);
    await action();
    expect(settings<"product_spotlight">().productRemoved).toBe(false);
    expect(host.textContent).not.toContain(hidden);
  });

  it("does not speak of hidden words when there are none", async () => {
    await edit("product_spotlight", { productRemoved: true });
    expect(host.textContent).toContain("The product you chose is gone. Choose another one.");
  });

  it("says so when the product is not in the store", async () => {
    await edit("product_spotlight", { productId: GONE });
    expect(host.textContent).toContain("This product is not in your store now");
  });
});

describe("festive countdown", () => {
  const festive = (over: object = {}) => edit("countdown", { style: "festive", ...over });
  const FUTURE = "2999-01-01T00:00:00.000Z";

  it("a new one starts without a timer, and says what shoppers see instead of the built-in words", async () => {
    await edit("countdown");
    expect(host.textContent).toContain("Set an end time to show this section.");
    expect(host.textContent).toContain("The section hides itself");
    await choose("#sec-countdown-cstyle", "festive");
    expect(settings<"countdown">().style).toBe("festive");
    expect(host.textContent).not.toMatch(/Set an end time|hides itself/);
    expect(host.textContent).toContain("Without a date, shoppers see your words and no timer.");
    expect(host.textContent).toContain("Shoppers don’t see “Limited drop”.");
    expect(host.textContent).toContain("Shoppers see “Festive picks are here” instead of “Ends soon”.");
    expect(host.textContent).toContain("Shoppers see “Shop now” instead of “Shop the drop”.");
  });

  it("says nothing about the seller's own words", async () => {
    await festive({ eyebrow: "Diwali", title: "Big sale", ctaLabel: "Shop gifts" });
    expect(host.textContent).not.toMatch(/Shoppers (don’t )?see “/);
  });

  it("with a date, “Ends soon” is true and shown, and it says what happens at the end", async () => {
    await festive({ endsAt: FUTURE });
    expect(host.textContent).not.toContain("instead of “Ends soon”");
    expect(host.textContent).toContain("When it ends, the timer goes and shoppers see “Festive picks are here”.");
  });

  it.each([["sets", "2027-01-01T10:30"], ["clears", ""]])("a date the seller %s is no longer an automatic one, but one beside other changes still is", async (_name, value) => {
    await festive({ endsAt: FUTURE, endsAtAuto: true });
    await choose("#sec-countdown-cstyle", "standard");
    expect(settings<"countdown">()).toMatchObject({ endsAt: FUTURE, endsAtAuto: true });
    await type("Ends at", value);
    expect(settings<"countdown">()).toMatchObject({ endsAt: value ? new Date(value).toISOString() : null, endsAtAuto: false });
  });

  it("says that a past date hides the seller's words", async () => {
    await festive({ endsAt: "2020-01-01T00:00:00.000Z", title: "Big sale" });
    expect(host.textContent).toContain("This date has passed, so shoppers see “Festive picks are here” and not your words.");
  });

  it("says so when the date passes while the form is open", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: new Date("2026-01-01T00:00:00Z") });
    try {
      await festive({ endsAt: "2026-01-01T00:01:00.000Z", title: "Big sale" });
      expect(host.textContent).not.toContain("This date has passed");
      await act(async () => { vi.advanceTimersByTime(61_000); });
      expect(host.textContent).toContain("This date has passed");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("look points", () => {
  const point = (id: string, x: number, y: number, productId: string | null = null) => ({ id, x, y, productId });
  const points = () => settings<"shop_look">().points;
  const open = (...list: ReturnType<typeof point>[]) => edit("shop_look", { imageUrl: "/look.jpg", points: list });
  const dot = (n: number) => host.querySelector<HTMLButtonElement>(`#sec-shop_look-point${n - 1}`)!;
  const area = () => host.querySelector<HTMLElement>("[data-photo-area]")!;
  const tap = (clientX: number, clientY: number) => act(async () => { area().dispatchEvent(new MouseEvent("click", { bubbles: true, clientX, clientY })); });
  const press = (n: number, key: string, shiftKey = false) => act(async () => { dot(n).dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true })); });
  const pointer = (n: number, kind: string, clientX: number, clientY: number) => act(async () => { dot(n).dispatchEvent(new PointerEvent(kind, { bubbles: true, isPrimary: true, clientX, clientY, pointerId: 1, pointerType: "touch" })); });

  beforeEach(() => {
    // The photo is 400 by 200 at 10, 20. A point's button is 44 px around its place.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const at = this.id.match(/-point(\d)$/);
      if (!at) return new DOMRect(10, 20, 400, 200);
      const { x, y } = points()[Number(at[1])];
      return new DOMRect(10 + Math.min(378, Math.max(22, x * 4)) - 22, 20 + Math.min(178, Math.max(22, y * 2)) - 22, 44, 44);
    });
  });

  it("a tap places a point there, with the keyboard on it and its own product to choose", async () => {
    await open();
    await tap(110, 170);
    await tap(310, 70);
    await settle();
    expect(points()).toMatchObject([{ x: 25, y: 75, productId: null }, { x: 75, y: 25, productId: null }]);
    expect(new Set(points().map(({ id }) => id)).size).toBe(2);
    expect(points().every(({ id }) => id)).toBe(true);
    expect(document.activeElement).toBe(dot(2));
    expect(dot(2).getAttribute("aria-pressed")).toBe("true");
    expect(dot(2).getAttribute("aria-label")).toBe("Point 2, choose a product");
    expect(host.querySelectorAll("input[type=search]")).toHaveLength(2);
  });

  it("stops at five points", async () => {
    await open(...[1, 2, 3, 4, 5].map((n) => point(`${n}`, n * 10, 50)));
    await tap(110, 170);
    expect(points()).toHaveLength(5);
    expect(host.textContent).toContain("That is the most points one section can hold.");
  });

  it("Add point works without a mouse, each time in another place, with the keyboard on its product search", async () => {
    await open();
    for (let n = 0; n < 5; n++) await click("Add point");
    expect(new Set(points().map(({ x, y }) => `${x},${y}`)).size).toBe(5);
    expect(document.activeElement?.id).toBe("sec-shop_look-points-4-search");
  });

  it("dragging moves a point from where it is held, and saves it where it is let go", async () => {
    await open(point("a", 50, 50, uuid(1)), point("b", 10, 10));
    // Held 10 px right of its centre.
    await pointer(1, "pointerdown", 220, 120);
    await pointer(1, "pointermove", 320, 170);
    expect(points()[0]).toMatchObject({ x: 50, y: 50 });
    await pointer(1, "pointerup", 320, 170);
    expect(points()).toMatchObject([{ id: "a", x: 75, y: 75, productId: uuid(1) }, { id: "b", x: 10, y: 10 }]);
    await pointer(1, "pointermove", 20, 30);
    expect(points()[0]).toMatchObject({ x: 75, y: 75 });
  });

  it("dragging a point along an edge keeps it on that edge", async () => {
    await open(point("a", 0, 50));
    // The button is drawn whole, so its centre is 22 px in from the edge.
    await pointer(1, "pointerdown", 32, 120);
    await pointer(1, "pointermove", 32, 160);
    await pointer(1, "pointerup", 32, 160);
    expect(points()[0]).toMatchObject({ x: 0, y: 70 });
    await pointer(1, "pointerdown", 32, 160);
    await pointer(1, "pointermove", 132, 160);
    await pointer(1, "pointerup", 132, 160);
    expect(points()[0]).toMatchObject({ x: 25, y: 70 });
  });

  it("the first arrow press away from an edge already shows, and the other direction stays put", async () => {
    await open(point("a", 0, 100));
    await press(1, "ArrowRight");
    // 22 of 400 px is 5.5%, where the button is drawn.
    expect(points()[0]).toMatchObject({ x: 6.5, y: 100 });
    await press(1, "ArrowUp");
    expect(points()[0]).toMatchObject({ x: 6.5, y: 88 });
    await press(1, "ArrowLeft");
    expect(points()[0]).toMatchObject({ x: 5.5, y: 88 });
    await press(1, "ArrowLeft");
    expect(points()[0]).toMatchObject({ x: 4.5, y: 88 });
  });

  it("stays on the photo, and goes back when the browser takes the touch", async () => {
    await open(point("a", 50, 50));
    await pointer(1, "pointerdown", 210, 120);
    await pointer(1, "pointermove", 900, -50);
    await pointer(1, "pointercancel", 0, 0);
    expect(points()[0]).toMatchObject({ x: 50, y: 50 });
    await pointer(1, "pointerdown", 210, 120);
    await pointer(1, "pointermove", 900, -50);
    await pointer(1, "pointerup", 900, -50);
    expect(points()[0]).toMatchObject({ x: 100, y: 0 });
  });

  it("a press that does not move changes nothing", async () => {
    await open(point("a", 50, 50));
    await pointer(1, "pointerdown", 212, 121);
    await pointer(1, "pointermove", 213, 122);
    await pointer(1, "pointerup", 213, 122);
    expect(points()[0]).toMatchObject({ x: 50, y: 50 });
    expect(document.activeElement).toBe(dot(1));
  });

  it("arrow keys nudge by 1, with Shift by 5, and Delete removes", async () => {
    await open(point("a", 50, 50), point("b", 2, 98));
    await press(1, "ArrowLeft");
    await press(1, "ArrowDown", true);
    await press(2, "ArrowLeft", true);
    await press(2, "ArrowDown", true);
    expect(points()).toMatchObject([{ x: 49, y: 55 }, { x: 0, y: 100 }]);
    await act(async () => dot(1).focus());
    await press(1, "Delete");
    expect(points()).toMatchObject([{ id: "b" }]);
    expect(document.activeElement).toBe(dot(1));
    await press(1, "Backspace");
    expect(points()).toEqual([]);
    expect(document.activeElement).toBe(button("Add point"));
  });

  it("points that share an id are edited, moved and removed one at a time", async () => {
    await open(point("", 10, 10), point("", 20, 20), point("same", 30, 30), point("same", 40, 40));
    await press(2, "ArrowRight");
    expect(points().map(({ x }) => x)).toEqual([10, 21, 30, 40]);
    const search = host.querySelector("#sec-shop_look-points-row3")!;
    await act(async () => [...search.querySelectorAll("button")].find((item) => item.textContent!.startsWith("Lamp 4"))!.click());
    await settle();
    expect(points().map(({ productId }) => productId)).toEqual([null, null, null, uuid(4)]);
    expect(dot(4).getAttribute("aria-label")).toBe("Point 4, Lamp 4");
    await click("Remove point 3");
    expect(points().map(({ x }) => x)).toEqual([10, 21, 40]);
    await press(1, "Delete");
    expect(points().map(({ x }) => x)).toEqual([21, 40]);
  });

  it("a point whose product is gone from the store says so, and one without a product asks for it", async () => {
    await open(point("a", 10, 10, GONE), point("b", 20, 20));
    expect(host.querySelector("#sec-shop_look-points-row0")!.textContent).toContain("shoppers don’t see this point");
    expect(host.querySelector("#sec-shop_look-points-row1")!.textContent).toContain("Choose a product");
  });

  it("keeps the points while the photo is replaced or removed", async () => {
    await open(point("a", 10, 10, uuid(1)));
    await click("Remove photo");
    expect(points()).toHaveLength(1);
    expect(host.textContent).toContain("Your points are kept.");
  });

  it("without edit rights a tap, a drag and a key change nothing", async () => {
    await edit("shop_look", { imageUrl: "/look.jpg", points: [point("a", 50, 50)] }, { readOnly: true });
    await tap(110, 170);
    await pointer(1, "pointerdown", 210, 120);
    await pointer(1, "pointermove", 320, 170);
    await pointer(1, "pointerup", 320, 170);
    await press(1, "ArrowLeft");
    expect(points()).toEqual([point("a", 50, 50)]);
  });
});

const PREMIUM = ["photo_strip", "scrolling_words", "product_spotlight", "before_after", "shop_look", "tile_mosaic", "story_steps"] as const;
const FILLED: Partial<Record<SectionType, object>> = {
  hero: { style: "moving", photos: [{ url: "/a.jpg", alt: "" }] },
  photo_strip: { photos: [{ url: "/a.jpg", alt: "", href: "" }] },
  scrolling_words: { words: [""] },
  product_spotlight: { imageUrl: "/a.jpg" },
  before_after: { beforeUrl: "/a.jpg", afterUrl: "/a.jpg" },
  shop_look: { imageUrl: "/a.jpg", points: [{ id: "a", x: 1, y: 1, productId: null }] },
  tile_mosaic: { tiles: [{ imageUrl: "/a.jpg", imageAlt: "", label: "", href: "" }] },
  story_steps: { steps: [{ imageUrl: "/a.jpg", imageAlt: "", title: "", body: "" }] },
};
describe.each(["hero", "countdown", ...PREMIUM] as const)("%s", (kind) => {
  it("has a name of its own for every control", async () => {
    await edit(kind, FILLED[kind] as never);
    const names = [...host.querySelectorAll<HTMLElement>("fieldset input, fieldset textarea, fieldset select, fieldset button")].map((control) =>
      control.getAttribute("aria-label") || (control.id && host.querySelector(`label[for="${control.id}"]`)?.textContent) || (control.tagName === "BUTTON" ? control.textContent : ""));
    expect(names.length).toBeGreaterThan(1);
    expect(names.every(Boolean)).toBe(true);
    expect(new Set(names).size, names.join(", ")).toBe(names.length);
  });

  it("text at every field's limit is saved, not emptied", async () => {
    await edit(kind, FILLED[kind] as never);
    const fields = [...host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("fieldset input:not([type=file]):not([type=search]):not([type=datetime-local]), fieldset textarea")];
    for (const field of fields) {
      expect(field.maxLength, field.id).toBeGreaterThan(0);
      const value = (/-(ch|link)$/.test(field.id) ? "/" : "").padEnd(field.maxLength, "x");
      await act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(JSON.stringify(SECTION_SETTINGS[kind].parse(current.settings)), field.id).toContain(value);
    }
  });
});

it("a typed row stays as typed when the settings change around it", async () => {
  await edit("scrolling_words", { words: ["Hand"] });
  await type("Word or phrase 1", "Hand ");
  await change({});
  expect(byLabel("Word or phrase 1").value).toBe("Hand ");
  expect(settings<"scrolling_words">().words).toEqual(["Hand "]);
});
