// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StoreCustomizer } from "@/components/store-builder/customizer";
import type { StoreBuilderState, StoreDraft } from "@/modules/storefront/builder";
import { DEFAULT_FOOTER_CONFIG, normalizeStorefrontFooterConfig } from "@/modules/storefront/footer";
import { makeSection, normalizeStoreLayout, type LayoutSection } from "@/modules/storefront/layout/schema";

/** Customize with a server that tidies what it stores, as the real one does. */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
type Shown = { motion: string; play: { id: number; sectionId: string | null } | undefined };
/** What the preview got, render by render. */
const shown = vi.hoisted(() => ({ list: [] as Shown[] }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/images/optimize-client", () => ({ optimizeImageFile: async (file: File) => file }));
vi.mock("@/components/store-builder/parts", async (original) => ({ ...(await original<typeof import("@/components/store-builder/parts")>()), StorefrontPreviewPane: ({ store, playRequest }: { store: { layout: { motion: string } }; playRequest?: Shown["play"] }) => { shown.list.push({ motion: store.layout.motion, play: playRequest }); return null; } }));

const BUILDER = "/api/v1/inventory/storefront/builder";
const LAMP = "00000000-0000-4000-8000-000000000001";
let state: StoreBuilderState;
let stamp: number;
let saves: StoreDraft[];
/** What the server takes out of a draft, like a deleted product. */
let clean: (draft: StoreDraft) => StoreDraft;
/** An answer that waits, for one address. */
let hold: { url: string; release: () => void; until: Promise<void> } | null;
/** What goes wrong with saves: refused, or stored while the answer gets lost. */
let trouble: "refused" | "answer lost" | null;
/** A discard or restore: refused before it happens, or done while the answer gets lost. */
let replaceTrouble: "not done" | "answer lost" | null;
/** What a restore puts in the draft, and what a discard goes back to. */
let older: StoreDraft;
let client: QueryClient;

const settings = { published: true, storeName: "Demo", logoUrl: null, accentColor: "#E11D48", seoTitle: null, seoDescription: null, featuredProductIds: [], featuredProducts: [], slides: [], workspace: "demo", footer: DEFAULT_FOOTER_CONFIG, pageLinks: [] };
const store = (draft: StoreDraft): StoreDraft => clean({ ...draft, layout: normalizeStoreLayout(JSON.parse(JSON.stringify(draft.layout)))! });

/** A server on the older release sends none. */
let sendsDigests = true;
const digestOf = (draft: StoreDraft) => (sendsDigests ? JSON.stringify(draft) : undefined);

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(1); });
const autosave = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(1200); }); await settle(); };
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].findLast((item) => (item.getAttribute("aria-label") ?? item.textContent) === label);
const click = async (label: string) => { await act(async () => button(label)!.click()); await settle(); };
const field = (label: string) => document.getElementById([...host.querySelectorAll("label")].find((item) => item.textContent === label)!.htmlFor) as HTMLInputElement;
async function type(label: string, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field(label)), "value")!.set!.call(field(label), value);
    field(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const draftOf = (section: LayoutSection, layout: object = {}): StoreDraft => ({ layout: normalizeStoreLayout({ ...layout, sections: [section, makeSection("catalog", "catalog")] })!, footer: DEFAULT_FOOTER_CONFIG, featuredProductIds: [] });
async function open(section: LayoutSection, layout?: object) {
  state = { ...state, draft: draftOf(section, layout) };
  older = state.draft;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><StoreCustomizer /></QueryClientProvider>));
  await settle();
  await act(async () => host.querySelector<HTMLButtonElement>("ol li button")!.click());
}
const stored = () => state.draft.layout.sections[0].settings as Record<string, unknown>;
const status = () => host.querySelector("[role=status]")!.textContent;
const attempts = () => vi.mocked(fetch).mock.calls.filter(([url, init]) => url === `${BUILDER}/draft` && init?.method === "PUT").length;
/** Another person saves, and this screen reads the draft again. */
async function someoneElseSaves(draft: StoreDraft) {
  state = { ...state, draft, draftUpdatedAt: `s${++stamp}`, hasUnpublishedChanges: true };
  await act(async () => { await client.invalidateQueries({ queryKey: ["store-builder"], exact: true }); });
  await settle();
}
const waiting = (url: string) => {
  let release = () => {};
  const until = new Promise<void>((done) => { release = done; });
  hold = { url, release, until };
  return async () => { release(); hold = null; await settle(); };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stamp = 0;
  saves = [];
  clean = (draft) => draft;
  hold = null;
  trouble = null;
  replaceTrouble = null;
  sendsDigests = true;
  shown.list = [];
  state = { draftUpdatedAt: null, publishedLayout: null, publishedAt: null, hasUnpublishedChanges: false, businessCategory: null } as unknown as StoreBuilderState;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const reply = (data: unknown) => new Response(JSON.stringify({ success: true, data, errors: [] }));
    const refuse = (message: string, code: string, status: number) => new Response(JSON.stringify({ success: false, message, errors: [{ code }] }), { status });
    const stale = () => refuse("Someone else changed this draft. Reload to see the latest version.", "CONFLICT", 409);
    const input = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (hold?.url === url) await hold.until;
    if (url === "/api/v1/me") return reply({ role: "OWNER" });
    if (url === "/api/v1/inventory/storefront") return reply(settings);
    if (url.endsWith("/pages/image")) return reply({ url: "/new.jpg" });
    if (url === `${BUILDER}/draft` && method === "PUT") {
      const { expectedDraftUpdatedAt, ...draft } = input;
      if (expectedDraftUpdatedAt !== state.draftUpdatedAt) return stale();
      if (trouble === "refused") return refuse("Choose this photo again.", "VALIDATION_ERROR", 422);
      saves.push(draft);
      state = { ...state, draft: store(draft), draftUpdatedAt: `s${++stamp}`, hasUnpublishedChanges: true };
      if (trouble === "answer lost") return refuse("Bad gateway", "INTERNAL_ERROR", 502);
    }
    const replaces = (url === `${BUILDER}/draft` && method === "DELETE") || url.endsWith("/restore");
    const lost = () => refuse("Bad gateway", "INTERNAL_ERROR", 502);
    if (replaces && replaceTrouble === "not done") return lost();
    if (url === `${BUILDER}/draft` && method === "DELETE") {
      state = { ...state, draft: older, draftUpdatedAt: null, hasUnpublishedChanges: false };
      if (replaceTrouble) return lost();
    }
    if (url.endsWith("/versions")) return reply([{ id: "v1", label: "published", publishedAt: "2026-01-01T00:00:00.000Z", publishedBy: null, themeId: older.layout.themeId, sectionCount: older.layout.sections.length, accentColor: older.layout.tokens.accent.toUpperCase(), draftDigest: digestOf(older) }]);
    if (url.endsWith("/versions/v1/restore")) {
      state = { ...state, draft: older, draftUpdatedAt: `s${++stamp}`, hasUnpublishedChanges: true };
      return replaceTrouble ? lost() : reply({ ...state, draftDigest: digestOf(state.draft) });
    }
    if (url === `${BUILDER}/publish` && !state.draftUpdatedAt) return refuse("There are no changes to publish.", "VALIDATION_ERROR", 422);
    if (url === `${BUILDER}/publish` && input.expectedDraftUpdatedAt !== state.draftUpdatedAt) return stale();
    if (url === `${BUILDER}/publish`) state = { ...state, draftUpdatedAt: null, publishedLayout: state.draft.layout, hasUnpublishedChanges: false };
    if (url.startsWith(BUILDER) && !url.includes("summaries")) return reply({ ...state, draftDigest: digestOf(state.draft) });
    if (url.startsWith("/api/v1/products")) return reply({ items: [], total: 0 });
    return reply([]);
  }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("typing is never changed by an autosave, and nothing is saved twice", async () => {
  await open(makeSection("scrolling_words", "words", { words: ["Silk"] }));
  await type("Word or phrase 1", "Hand ");
  await autosave();
  expect(stored()).toEqual({ words: ["Hand"] });
  expect(field("Word or phrase 1").value).toBe("Hand ");
  await type("Word or phrase 1", "Hand made");
  await autosave();
  expect(stored()).toEqual({ words: ["Hand made"] });
  await autosave();
  expect(saves).toHaveLength(2);
});

it("a heading that ends in a space stays, also while publishing", async () => {
  await open(makeSection("rich_text", "story", { title: "Our" }));
  await type("Heading", "Our ");
  await autosave();
  expect(field("Heading").value).toBe("Our ");
  await click("Publish");
  await click("Publish");
  expect(state.publishedLayout?.sections[0].settings).toMatchObject({ title: "Our" });
  expect(field("Heading").value).toBe("Our ");
  await type("Heading", "Our story");
  await autosave();
  expect(stored()).toMatchObject({ title: "Our story" });
  expect(toast.error).not.toHaveBeenCalled();
});

it("what is typed while a save is on its way stays and is saved after it", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  const finish = waiting(`${BUILDER}/draft`);
  await type("Heading", "One ");
  await autosave();
  await type("Heading", "One two ");
  await finish();
  expect(field("Heading").value).toBe("One two ");
  await autosave();
  expect(stored()).toMatchObject({ title: "One two" });
  expect(field("Heading").value).toBe("One two ");
});

it("takes over a product the server removed, without touching the words", async () => {
  await open(makeSection("product_spotlight", "spot", { productId: LAMP, title: "Lamp" }));
  clean = (draft) => ({ ...draft, layout: { ...draft.layout, sections: draft.layout.sections.map((section) => (section.id === "spot" ? { ...section, settings: { ...section.settings, productId: null, productRemoved: true } } : section)) as LayoutSection[] } });
  await type("Heading", "Lamp ");
  await autosave();
  expect(field("Heading").value).toBe("Lamp ");
  expect(host.textContent).toContain("The product you chose is gone");
  await autosave();
  expect(saves).toHaveLength(1);
});

it("a photo that finishes uploading after a save and a publish still lands in its row", async () => {
  await open(makeSection("tile_mosaic", "tiles", { tiles: [{ imageUrl: "", imageAlt: "", label: "A", href: "" }, { imageUrl: "", imageAlt: "", label: "B", href: "" }] }));
  const finish = waiting("/api/v1/inventory/storefront/pages/image");
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Tile 2 photo"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "a.jpg", { type: "image/jpeg" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await click("Move tile 2 up");
  await type("Tile 1 label", "B ");
  await autosave();
  await click("Publish");
  await click("Publish");
  await finish();
  await autosave();
  expect(stored().tiles).toMatchObject([{ label: "B", imageUrl: "/new.jpg" }, { label: "A", imageUrl: "" }]);
});

it("a photo that finishes uploading after its section was removed changes nothing", async () => {
  await open(makeSection("photo_strip", "strip", { photos: [{ url: "", alt: "", href: "" }] }));
  const finish = waiting("/api/v1/inventory/storefront/pages/image");
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Photo 1"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "a.jpg", { type: "image/jpeg" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await click("← All sections");
  await click("Remove Scrolling photo strip");
  await finish();
  await autosave();
  expect(state.draft.layout.sections.map(({ id }) => id)).toEqual(["catalog"]);
});

it("a half-typed footer colour stays in its field, and the last one stays saved", async () => {
  await open(makeSection("rich_text", "story"));
  const hex = () => host.querySelector<HTMLInputElement>('[aria-label="Background hex"]')!;
  const typeHex = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(hex(), value);
    hex().dispatchEvent(new Event("input", { bubbles: true }));
  });
  clean = (draft) => ({ ...draft, footer: normalizeStorefrontFooterConfig(draft.footer) });
  await click("Footer");
  await typeHex("#112233");
  await autosave();
  await typeHex("#1122");
  await click("Show Brand");
  await autosave();
  expect(hex().value).toBe("#1122");
  expect(state.draft.footer).toMatchObject({ backgroundColor: "#112233", sections: { brand: false } });
  await typeHex("");
  await autosave();
  expect(state.draft.footer.backgroundColor).toBeNull();
});

const LINK = "https://youtu.be/dQw4w9WgXcQ";
const video = (url: string) => ({ url, caption: "", productIds: [] });
const publish = async () => { await click("Publish"); await click("Publish"); };
const live = () => state.publishedLayout!.sections[0].settings as Record<string, unknown>;

it("a video whose link is being retyped keeps its last link, in the draft and when published, and the screen says so", async () => {
  await open(makeSection("video_shopping", "videos", { videos: [video(LINK)] }));
  await type("Heading", "Watch");
  await type("YouTube or Vimeo link", "");
  await autosave();
  expect(stored()).toMatchObject({ title: "Watch", videos: [{ url: LINK }] });
  const notice = "1 video isn’t finished, so your changes to it aren’t saved or published yet. The last saved version stays.";
  expect(host.textContent).toContain(notice);
  expect(status()).toBe("Unfinished items not saved");
  await click("Publish");
  expect(document.querySelector("[role=dialog]")!.textContent).toContain(notice);
  await click("Publish");
  expect(live()).toMatchObject({ title: "Watch", videos: [{ url: LINK }] });
  expect(toast.success).toHaveBeenLastCalledWith("Published, except what isn’t finished.");
  expect(field("YouTube or Vimeo link").value).toBe("");

  await type("YouTube or Vimeo link", "https://youtu.be/aqz-KE-bpKQ");
  await autosave();
  expect(stored()).toMatchObject({ videos: [{ url: "https://youtu.be/aqz-KE-bpKQ" }] });
  expect(host.textContent).not.toContain("isn’t finished");
  expect(status()).toBe("Draft saved · not published");
});

it("a new video without a link stays on screen and is said not to be saved", async () => {
  await open(makeSection("video_shopping", "videos", { videos: [video(LINK)] }));
  await click("Add video");
  await autosave();
  expect(stored().videos).toHaveLength(1);
  expect(host.textContent).toContain("1 video isn’t finished, so it isn’t saved or published yet.");
  expect(host.textContent).toContain("Video 2");
});

it("a badge whose title is being retyped keeps its last title", async () => {
  await open(makeSection("trust_badges", "badges", { items: [{ title: "Fast", body: "3 days" }, { title: "Safe", body: "" }] }));
  await type("Title", "");
  await type("Detail", "2 days");
  await autosave();
  await publish();
  expect(live()).toEqual({ items: [{ title: "Fast", body: "3 days" }, { title: "Safe", body: "" }] });
  expect(host.textContent).toContain("1 badge isn’t finished");
  await type("Title", "Quick");
  await autosave();
  expect(stored().items).toMatchObject([{ title: "Quick", body: "2 days" }, { title: "Safe" }]);
});

it("a menu link to a deleted category goes when the server drops it, and the other links stay as typed", async () => {
  await open(makeSection("rich_text", "story"), { header: { menu: [{ label: "Help", kind: "policy", value: "shipping" }, { label: "Lamps", kind: "category", value: LAMP }, { label: "Shop", kind: "url", value: "/shop" }] } });
  clean = (draft) => ({ ...draft, layout: { ...draft.layout, header: { ...draft.layout.header, menu: draft.layout.header.menu.filter(({ kind }) => kind !== "category") } } });
  await click("Header");
  expect(host.textContent).toContain("3/8");
  await act(async () => { const label = document.querySelector<HTMLInputElement>("#menu-2-label")!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(label, "Shop all "); label.dispatchEvent(new Event("input", { bubbles: true })); });
  await autosave();
  expect(host.textContent).toContain("2/8");
  expect([...host.querySelectorAll<HTMLInputElement>("[id^=menu-][id$=-label]")].map(({ value }) => value)).toEqual(["Help", "Shop all "]);
  await autosave();
  expect(saves).toHaveLength(1);
});

it("a blank selling point title doesn’t lose the selling points", async () => {
  await open(makeSection("rich_text", "story"), { productPage: { highlights: [{ title: "Handmade", body: "" }, { title: "Cotton", body: "" }] } });
  await click("Product page");
  await type("Title", "");
  await type("Detail", "In Kochi");
  await autosave();
  expect(state.draft.layout.productPage.highlights).toEqual([{ title: "Handmade", body: "In Kochi" }, { title: "Cotton", body: "" }]);
  expect(field("Title").value).toBe("");
});

it("a half-typed colour or announcement link stays in its field, and the last one stays saved", async () => {
  await open(makeSection("rich_text", "story"), { tokens: { accent: "#112233" }, header: { announcement: { enabled: true, text: "Sale", href: "/sale" } } });
  await click("Theme");
  await type("Accent colour", "#4455");
  await click("Bottom tab bar on phones");
  await autosave();
  expect(field("Accent colour").value).toBe("#4455");
  expect(host.textContent).toContain("Use a hex colour like #E11D48.");
  expect(state.draft.layout.tokens.accent).toBe("#112233");
  await type("Accent colour", "#445566");
  await click("Header");
  await type("Link (optional)", "sal");
  await type("Message", "Big sale");
  await autosave();
  expect(field("Link (optional)").value).toBe("sal");
  expect(state.draft.layout).toMatchObject({ tokens: { accent: "#445566" }, header: { announcement: { text: "Big sale", href: "/sale" } } });
});

it("a save slower than the autosave does not start a second one, so nobody is said to have changed the draft", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  const finish = waiting(`${BUILDER}/draft`);
  await type("Heading", "One");
  await autosave();
  await type("Heading", "One two");
  for (let i = 0; i < 3; i++) await autosave();
  expect(attempts()).toBe(1);
  await finish();
  expect(host.textContent).not.toContain("Someone else changed this draft");
  await autosave();
  expect(stored()).toMatchObject({ title: "One two" });
  expect(attempts()).toBe(2);
});

it("publishing during an autosave waits for it and publishes the latest words", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  const finish = waiting(`${BUILDER}/draft`);
  await type("Heading", "One");
  await autosave();
  await type("Heading", "One two");
  await publish();
  await finish();
  await settle();
  expect(live()).toMatchObject({ title: "One two" });
  expect(host.textContent).not.toContain("Someone else changed this draft");
  expect(toast.success).toHaveBeenCalledWith("Published. Your store is updated.");
});

it("someone else’s version that arrives over unsaved edits is a conflict, and is not overwritten", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  await type("Heading", "Mine");
  await someoneElseSaves(draftOf(makeSection("rich_text", "story", { title: "Theirs" })));
  expect(host.textContent).toContain("Someone else changed this draft.");
  expect(field("Heading").value).toBe("Mine");
  await autosave();
  expect(stored()).toMatchObject({ title: "Theirs" });
  await click("Reload draft");
  expect(field("Heading").value).toBe("Theirs");
  expect(host.textContent).not.toContain("Someone else changed this draft.");
});

it("someone else’s version is simply shown when nothing is unsaved", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  await someoneElseSaves(draftOf(makeSection("rich_text", "story", { title: "Theirs" })));
  expect(field("Heading").value).toBe("Theirs");
  expect(host.textContent).not.toContain("Someone else changed this draft.");
});

it.each(["Discard", "Restore", "Reload"])("a photo that finishes uploading after %s doesn’t land in the new draft", async (how) => {
  await open(makeSection("image_text", "photo", { title: "Ours" }));
  await type("Heading", "Ours too");
  await autosave();
  const finish = waiting("/api/v1/inventory/storefront/pages/image");
  const input = host.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "a.jpg", { type: "image/jpeg" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
  if (how === "Discard") {
    await click("Discard");
    await click("Discard draft");
  } else if (how === "Restore") {
    await click("History");
    await click("Restore to draft");
  } else {
    await type("Heading", "Mine");
    await someoneElseSaves(draftOf(makeSection("image_text", "photo", { title: "Theirs" })));
    await autosave();
    await click("Reload draft");
  }
  await finish();
  await autosave();
  expect(stored()).toMatchObject({ title: how === "Reload" ? "Theirs" : "Ours", imageUrl: "" });
  expect(status()).not.toBe("Unsaved changes");
});

it("a restore is not overwritten by an edit from just before it", async () => {
  await open(makeSection("rich_text", "story", { title: "Old" }));
  await type("Heading", "New");
  await click("History");
  const finish = waiting("/api/v1/inventory/storefront/versions/v1/restore");
  await click("Restore to draft");
  await autosave();
  await finish();
  await autosave();
  expect(stored()).toMatchObject({ title: "Old" });
  expect(attempts()).toBe(0);
  expect(host.textContent).not.toContain("Someone else changed this draft.");
});

it("a refused draft is not sent again until it changes or the seller asks", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  trouble = "refused";
  await type("Heading", "One");
  for (let i = 0; i < 4; i++) await autosave();
  expect(attempts()).toBe(1);
  expect(status()).toBe("Not saved");
  expect(host.textContent).toContain("Your latest edits are not saved yet. Choose this photo again.");
  await type("Heading", "Two");
  await autosave();
  expect(attempts()).toBe(2);
  trouble = null;
  await click("Try again");
  expect(stored()).toMatchObject({ title: "Two" });
  expect(host.textContent).not.toContain("not saved yet");
});

it("a save whose answer got lost is recognised and not called someone else’s change", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  trouble = "answer lost";
  await type("Heading", "One");
  await autosave();
  trouble = null;
  await type("Heading", "One two");
  await autosave();
  expect(stored()).toMatchObject({ title: "One two" });
  expect(host.textContent).not.toContain("Someone else changed this draft.");
});

const motion = (name: string) => [...host.querySelectorAll<HTMLInputElement>("[role=radiogroup] input")].find((item) => item.closest("label")!.textContent === name)!;
const choose = async (name: string) => { await act(async () => motion(name).click()); await settle(); };
/** The requests that reached the preview, each with the motion the preview had by then. */
const plays = () => shown.list.filter(({ play }, index) => play && play.id !== shown.list.slice(0, index).findLast((item) => item.play)?.play!.id).map((item) => [item.motion, item.play!.sectionId]);

it("Theme starts with Motion, and a change is saved and played once with the new motion", async () => {
  await open(makeSection("rich_text", "story"));
  await click("Theme");
  expect(host.querySelector("fieldset section h3")!.textContent).toBe("Motion");
  expect([...host.querySelectorAll("[role=radiogroup] label")].map((label) => label.textContent)).toEqual(["Off", "Gentle", "Lively"]);
  expect(motion("Off").checked).toBe(true);
  expect(button("Play")!.disabled).toBe(true);
  expect(plays()).toEqual([]);

  await choose("Lively");
  expect(plays()).toEqual([["lively", null]]);
  await autosave();
  expect(state.draft.layout.motion).toBe("lively");
  expect(plays()).toHaveLength(1);
  await choose("Gentle");
  expect(plays()).toEqual([["lively", null], ["gentle", null]]);
  await click("Play");
  await click("Play");
  expect(plays()).toHaveLength(4);
});

it("turning Motion off plays nothing", async () => {
  await open(makeSection("rich_text", "story"), { motion: "lively" });
  await click("Theme");
  await choose("Off");
  await autosave();
  expect(state.draft.layout.motion).toBe("off");
  expect(plays()).toEqual([]);
});

it("editing text, a colour or a photo never plays", async () => {
  await open(makeSection("image_text", "photo", { title: "A" }), { motion: "lively" });
  await type("Heading", "Hand made");
  const input = host.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "a.jpg", { type: "image/jpeg" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
  await click("Theme");
  await type("Accent colour", "#445566");
  await autosave();
  expect(stored()).toMatchObject({ title: "Hand made", imageUrl: "/new.jpg" });
  expect(state.draft.layout.tokens.accent).toBe("#445566");
  expect(plays()).toEqual([]);
});

it("a half-written review and story step are still there after an autosave finishes while typing", async () => {
  await open(makeSection("testimonials", "reviews"));
  await click("Add review");
  await type("Review", "Lovely ");
  const finish = waiting(`${BUILDER}/draft`);
  await autosave();
  await type("Review", "Lovely work ");
  await finish();
  expect(field("Review").value).toBe("Lovely work ");
  await autosave();
  expect(field("Review").value).toBe("Lovely work ");
  await act(async () => root.render(null));
  await settle();

  await open(makeSection("story_steps", "steps"));
  await click("Add step");
  await type("Step 1 heading", "We ");
  const finishSteps = waiting(`${BUILDER}/draft`);
  await autosave();
  await type("Step 1 heading", "We spin ");
  await finishSteps();
  expect(field("Step 1 heading").value).toBe("We spin ");
  await autosave();
  expect(field("Step 1 heading").value).toBe("We spin ");
});

const leave = async () => { await act(async () => root.render(<QueryClientProvider client={client}>{null}</QueryClientProvider>)); await settle(); };
const comeBack = async () => { await act(async () => root.render(<QueryClientProvider client={client}><StoreCustomizer /></QueryClientProvider>)); await settle(); };

it("leaving Customize saves what was just typed", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  await type("Heading", "Last words");
  await leave();
  expect(stored()).toMatchObject({ title: "Last words" });
  await autosave();
  expect(attempts()).toBe(1);
  expect(toast.error).not.toHaveBeenCalled();
});

it("leaving while a save is running saves the newer edit after it, and Customize opens again with it", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  const finish = waiting(`${BUILDER}/draft`);
  await type("Heading", "One");
  await autosave();
  await type("Heading", "One two");
  await leave();
  await comeBack();
  expect(host.querySelector("[aria-label='Loading store editor']")).not.toBeNull();
  await finish();
  await settle();
  expect(stored()).toMatchObject({ title: "One two" });
  expect(host.querySelector("ol li button")!.textContent).toContain("One two");
  expect(host.textContent).not.toContain("Someone else changed this draft");
  expect(attempts()).toBe(2);
});

it("leaving with everything saved, or without an edit, sends nothing", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  await leave();
  expect(attempts()).toBe(0);
  await open(makeSection("rich_text", "story", { title: "A" }));
  await type("Heading", "One");
  await autosave();
  await leave();
  expect(attempts()).toBe(1);
});

it("leaving with a refused draft tries once more and says the edits are lost", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  trouble = "refused";
  await type("Heading", "One");
  await autosave();
  await leave();
  for (let i = 0; i < 3; i++) await autosave();
  expect(attempts()).toBe(2);
  expect(toast.error.mock.calls).toEqual([["Your last changes to the store design could not be saved."]]);
});

it("leaving with an unfinished row saves the rest once and names what was left out", async () => {
  await open(makeSection("video_shopping", "videos", { videos: [video(LINK)] }));
  await type("Heading", "Watch");
  await type("YouTube or Vimeo link", "");
  await leave();
  await autosave();
  expect(stored()).toMatchObject({ title: "Watch", videos: [{ url: LINK }] });
  expect(attempts()).toBe(1);
  expect(toast.error).not.toHaveBeenCalled();
  expect(toast.warning).toHaveBeenCalledTimes(1);
  expect(toast.warning.mock.calls[0][0]).toContain("1 video wasn’t finished");
});

it("leaving never overwrites someone else’s version", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  await type("Heading", "Mine");
  // This screen has not read it yet.
  state = { ...state, draft: draftOf(makeSection("rich_text", "story", { title: "Theirs" })), draftUpdatedAt: `s${++stamp}`, hasUnpublishedChanges: true };
  await leave();
  expect(stored()).toMatchObject({ title: "Theirs" });
  expect(toast.error).toHaveBeenCalledTimes(1);

  toast.error.mockClear();
  await open(makeSection("rich_text", "story", { title: "A" }));
  await type("Heading", "Mine");
  await someoneElseSaves(draftOf(makeSection("rich_text", "story", { title: "Theirs again" })));
  const before = attempts();
  await leave();
  expect(stored()).toMatchObject({ title: "Theirs again" });
  expect(attempts()).toBe(before);
  expect(toast.error.mock.calls).toEqual([["Your last changes to the store design were not saved, because someone else changed it."]]);
});

it.each([["Publish", "Publish", `${BUILDER}/publish`, "POST", "Cancel"], ["Discard", "Discard draft", `${BUILDER}/draft`, "DELETE", "Keep editing"]])("%s waiting for an autosave can’t be pressed twice", async (opener, confirm, url, method, cancel) => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  await type("Heading", "One");
  await autosave();
  const finish = waiting(`${BUILDER}/draft`);
  await type("Heading", "One two");
  await autosave();
  await click(opener);
  await click(confirm);
  const pressed = [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((item) => item.textContent === confirm)!;
  expect(pressed.disabled).toBe(true);
  expect(pressed.querySelector(".animate-spin")).not.toBeNull();
  expect(button(cancel)!.disabled).toBe(true);
  await click(confirm);
  await act(async () => document.querySelector("[role=dialog]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  await finish();
  await settle();
  expect(vi.mocked(fetch).mock.calls.filter(([to, init]) => to === url && init?.method === method)).toHaveLength(1);
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(toast.success).toHaveBeenCalledTimes(1);
  expect(toast.error).not.toHaveBeenCalled();
});

it("a discard whose answer got lost is done", async () => {
  await open(makeSection("rich_text", "story", { title: "Live" }));
  await type("Heading", "Draft");
  await autosave();
  replaceTrouble = "answer lost";
  await click("Discard");
  await click("Discard draft");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(toast.success).toHaveBeenLastCalledWith("Draft discarded.");
  expect(toast.error).not.toHaveBeenCalled();
  expect(host.querySelector("ol li button")!.textContent).toContain("Live");
});

it("a discard that did not happen says so and keeps the draft", async () => {
  await open(makeSection("rich_text", "story", { title: "Live" }));
  await type("Heading", "Draft");
  await autosave();
  replaceTrouble = "not done";
  await click("Discard");
  await click("Discard draft");
  expect(toast.error).toHaveBeenLastCalledWith("Bad gateway");
  expect(toast.success).not.toHaveBeenCalled();
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  expect(field("Heading").value).toBe("Draft");
  expect(button("Discard draft")!.disabled).toBe(false);
});

it("a restore whose answer got lost is done", async () => {
  await open(makeSection("rich_text", "story", { title: "Old" }));
  await type("Heading", "New");
  await autosave();
  await click("History");
  replaceTrouble = "answer lost";
  await click("Restore to draft");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(toast.success).toHaveBeenLastCalledWith("Version copied to your draft. Review it, then publish.");
  expect(toast.error).not.toHaveBeenCalled();
  expect(host.querySelector("ol li button")!.textContent).toContain("Old");
});

it.each([true, false])("a failed restore over someone else’s draft that only has other words is not taken for done (server sends digests: %s)", async (digests) => {
  sendsDigests = digests;
  await open(makeSection("rich_text", "story", { title: "Old" }));
  await click("History");
  await type("Heading", "Mine");
  // Not read here yet. Same theme, number of sections and colour as the version.
  state = { ...state, draft: draftOf(makeSection("rich_text", "story", { title: "Theirs" })), draftUpdatedAt: `s${++stamp}`, hasUnpublishedChanges: true };
  replaceTrouble = "not done";
  await click("Restore to draft");
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenLastCalledWith("Bad gateway");
  expect(field("Heading").value).toBe("Mine");
  expect(host.textContent).toContain("Someone else changed this draft.");
});

const loading = () => host.querySelector("[aria-label='Loading store editor']") !== null;

it.each([
  ["publish", `${BUILDER}/publish`, ["Publish", "Publish"]],
  ["discard", `${BUILDER}/draft`, ["Discard", "Discard draft"]],
  ["restore", "/api/v1/inventory/storefront/versions/v1/restore", ["History", "Restore to draft"]],
])("Customize opens again only after a running %s", async (what, url, presses) => {
  await open(makeSection("rich_text", "story", { title: "Old" }));
  await type("Heading", "New");
  await autosave();
  const finish = waiting(url);
  for (const press of presses) await click(press);
  await leave();
  await comeBack();
  expect(loading()).toBe(true);
  await finish();
  expect(loading()).toBe(false);
  expect(host.querySelector("ol li button")!.textContent).toContain(what === "publish" ? "New" : "Old");
});

it("Customize opens again only after a save whose answer got lost has been read again", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  const finish = waiting(BUILDER);
  trouble = "answer lost";
  await type("Heading", "One");
  await autosave();
  trouble = null;
  await leave();
  await comeBack();
  expect(loading()).toBe(true);
  await finish();
  await settle();
  expect(host.querySelector("ol li button")!.textContent).toContain("One");
  expect(host.textContent).not.toContain("Someone else changed this draft");
  expect(toast.error).not.toHaveBeenCalled();
});

it("an ordinary read in the background does not keep Customize closed", async () => {
  await open(makeSection("rich_text", "story", { title: "A" }));
  await leave();
  const finish = waiting(BUILDER);
  await comeBack();
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === BUILDER)).toHaveLength(2);
  expect(loading()).toBe(false);
  await finish();
});

it("a restore that did not happen says so, also when someone else changed the draft meanwhile", async () => {
  await open(makeSection("rich_text", "story", { title: "Old" }));
  await type("Heading", "New");
  await autosave();
  await click("History");
  replaceTrouble = "not done";
  await click("Restore to draft");
  expect(toast.error).toHaveBeenLastCalledWith("Bad gateway");
  expect(field("Heading").value).toBe("New");
  state = { ...state, draft: draftOf(makeSection("rich_text", "story", { title: "Theirs" }), { themeId: "midnight" }), draftUpdatedAt: `s${++stamp}` };
  await click("Restore to draft");
  expect(toast.error).toHaveBeenCalledTimes(2);
  expect(toast.success).not.toHaveBeenCalled();
});
