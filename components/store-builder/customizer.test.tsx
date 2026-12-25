// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StoreCustomizer } from "@/components/store-builder/customizer";
import type { StoreBuilderState, StoreDraft } from "@/modules/storefront/builder";
import { DEFAULT_FOOTER_CONFIG } from "@/modules/storefront/footer";
import { makeSection, normalizeStoreLayout, type LayoutSection } from "@/modules/storefront/layout/schema";

/** Customize with a server that tidies what it stores, as the real one does. */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/images/optimize-client", () => ({ optimizeImageFile: async (file: File) => file }));
vi.mock("@/components/store-builder/parts", async (original) => ({ ...(await original<typeof import("@/components/store-builder/parts")>()), StorefrontPreviewPane: () => null }));

const BUILDER = "/api/v1/inventory/storefront/builder";
const LAMP = "00000000-0000-4000-8000-000000000001";
let state: StoreBuilderState;
let stamp: number;
let saves: StoreDraft[];
/** What the server takes out of a draft, like a deleted product. */
let clean: (draft: StoreDraft) => StoreDraft;
/** An answer that waits, for one address. */
let hold: { url: string; release: () => void; until: Promise<void> } | null;

const settings = { published: true, storeName: "Demo", logoUrl: null, accentColor: "#E11D48", seoTitle: null, seoDescription: null, featuredProductIds: [], featuredProducts: [], slides: [], workspace: "demo", footer: DEFAULT_FOOTER_CONFIG, pageLinks: [] };
const store = (draft: StoreDraft): StoreDraft => clean({ ...draft, layout: normalizeStoreLayout(JSON.parse(JSON.stringify(draft.layout)))! });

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
async function open(section: LayoutSection) {
  state = { ...state, draft: { layout: normalizeStoreLayout({ sections: [section, makeSection("catalog", "catalog")] })!, footer: DEFAULT_FOOTER_CONFIG, featuredProductIds: [] } };
  await act(async () => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><StoreCustomizer /></QueryClientProvider>));
  await settle();
  await act(async () => host.querySelector<HTMLButtonElement>("ol li button")!.click());
}
const stored = () => state.draft.layout.sections[0].settings as Record<string, unknown>;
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
  state = { draftUpdatedAt: null, publishedLayout: null, publishedAt: null, hasUnpublishedChanges: false, businessCategory: null } as unknown as StoreBuilderState;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const reply = (data: unknown) => new Response(JSON.stringify({ success: true, data, errors: [] }));
    const input = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (hold?.url === url) await hold.until;
    if (url === "/api/v1/me") return reply({ role: "OWNER" });
    if (url === "/api/v1/inventory/storefront") return reply(settings);
    if (url.endsWith("/pages/image")) return reply({ url: "/new.jpg" });
    if (url === `${BUILDER}/draft` && method === "PUT") {
      const { expectedDraftUpdatedAt, ...draft } = input;
      if (expectedDraftUpdatedAt !== state.draftUpdatedAt) return new Response(JSON.stringify({ success: false, message: "Someone else changed this draft.", errors: [{ code: "CONFLICT" }] }), { status: 409 });
      saves.push(draft);
      state = { ...state, draft: store(draft), draftUpdatedAt: `s${++stamp}`, hasUnpublishedChanges: true };
    }
    if (url === `${BUILDER}/publish`) state = { ...state, draftUpdatedAt: null, publishedLayout: state.draft.layout, hasUnpublishedChanges: false };
    if (url.startsWith(BUILDER) && !url.includes("summaries")) return reply(state);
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
