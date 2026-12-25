// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StorePageEditor } from "@/components/store-builder/page-editor";
import type { StorePayload } from "@/components/storefront/store-types";
import { DEFAULT_FOOTER_CONFIG } from "@/modules/storefront/footer";
import { makeSection, normalizeStoreLayout, type LayoutSection } from "@/modules/storefront/layout/schema";
import { normalizePageContent, STALE_PAGE_MESSAGE, type PageContent } from "@/modules/storefront/pages/content";
import type { StorePageState } from "@/modules/storefront/pages/service";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const route = vi.hoisted(() => ({ path: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.path, useRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/images/optimize-client", () => ({ optimizeImageFile: async (file: File) => file }));
const shown = vi.hoisted(() => ({ store: null as unknown, selectedId: null as string | null, onSelect: (() => {}) as (target: unknown) => void }));
vi.mock("@/components/store-builder/parts", async (original) => ({
  ...(await original<typeof import("@/components/store-builder/parts")>()),
  StorefrontPreviewPane: (props: typeof shown) => {
    Object.assign(shown, props);
    return <div data-preview />;
  },
}));
const preview = () => shown.store as StorePayload;

const PAGES = "/api/v1/inventory/storefront/pages";
const T0 = Date.parse("2026-12-24T10:00:00.000Z");
const stamp = (n: number) => new Date(T0 + n).toISOString();
const facts = {
  contact: { whatsapp: "9876543210", phone: "9876543210", email: null, addressLines: [] },
  delivery: { charge: 40, freeAbove: null, codFee: 0 }, cod: "all", prepaid: "all", codAdvance: false, onlinePayment: false, returnsPolicy: false,
};
const body = (title: string, sections: LayoutSection[], values: Partial<PageContent> = {}): PageContent =>
  ({ title, sections, seoTitle: "", seoDescription: "", showInFooter: false, noindex: false, ...values });
const story = (text = "Hello") => makeSection("rich_text", "story", { title: "Our story", body: text });

type Row = { kind: StorePageState["kind"]; slug: string; draft: PageContent | null; published: PageContent | null; stamp: number; locked: boolean };
let rows: Record<string, Row>;
let role: string;
let settings: Record<string, unknown>;
let calls: Array<{ call: string; body?: { content: PageContent; slug: string; expectedDraftUpdatedAt: string | null } }>;
let override: Record<string, (serve: () => Response) => Promise<Response> | Response>;
const reply = (data: unknown) => new Response(JSON.stringify({ success: true, data, errors: [] }));
const refuse = (status: number, message: string, code: string) => new Response(JSON.stringify({ success: false, message, data: null, errors: [{ code }] }), { status });
const taken = () => refuse(409, "Another page already uses that address.", "CONFLICT");
const row = (values: Partial<Row> = {}): Row => ({ kind: "custom", slug: "sale", draft: body("Sale", [story()]), published: null, stamp: 1, locked: false, ...values });
const live = (values: Partial<Row> = {}) => row({ draft: null, published: body("Sale", [story()]), locked: true, ...values });
function state(id: string): StorePageState {
  const { kind, slug, draft, published, stamp: n, locked } = rows[id];
  const content = (draft ?? published)!;
  return {
    id, kind, slug, title: content.title, status: published ? "live" : locked ? "hidden" : "draft",
    hasUnpublishedChanges: Boolean(draft) && JSON.stringify(draft) !== JSON.stringify(published),
    publishedAt: null, content, draftUpdatedAt: stamp(n), slugLocked: locked,
  };
}
function server(method: string, url: string, input?: (typeof calls)[number]["body"]): Response {
  const [path, query] = url.split("?");
  if (path === "/api/v1/me") return reply({ role });
  if (path === "/api/v1/inventory/storefront") return reply(settings);
  if (path === `${PAGES}/facts`) return reply(facts);
  if (path === "/api/v1/products") return reply({ items: [], total: 0 });
  if (!path.startsWith(PAGES)) return reply([]);
  const [id, action] = path.slice(PAGES.length + 1).split("/");
  const page = rows[id];
  if (!page) return refuse(404, "Page not found.", "RESOURCE_NOT_FOUND");
  if (method === "GET") return reply(state(id));
  const expected = method === "DELETE" ? new URLSearchParams(query).get("expectedDraftUpdatedAt") : input!.expectedDraftUpdatedAt;
  if (expected !== stamp(page.stamp)) return refuse(409, STALE_PAGE_MESSAGE, "CONFLICT");
  page.stamp++;
  if (action === "publish") Object.assign(page, { published: page.draft, draft: null, locked: true });
  else if (method === "DELETE") page.draft = null;
  else Object.assign(page, { draft: normalizePageContent(input!.content), slug: input!.slug });
  return reply(state(id));
}

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
const text = () => document.body.textContent!;
const nameOf = (item: Element) => item.getAttribute("aria-label") ?? item.textContent;
const control = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button, a")].find((item) => nameOf(item) === name);
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(1); });
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const autosave = async () => { await wait(1200); await settle(); };
const click = async (name: string) => { await act(async () => control(name)!.click()); await settle(); };
const inDialog = async (name: string) => {
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((item) => nameOf(item) === name)!.click());
  await settle();
};
const field = (label: string) => {
  const found = [...host.querySelectorAll("label")].find((item) => item.textContent === label);
  return document.getElementById(found!.htmlFor) as HTMLInputElement;
};
async function type(label: string, value: string) {
  const input = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const blur = (label: string) => act(async () => { field(label).dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
const openRow = async (title: string) => { await act(async () => [...host.querySelectorAll<HTMLButtonElement>("ol li button")].find((item) => item.textContent!.startsWith(title))!.click()); await settle(); };
const saves = (id = "a") => calls.filter(({ call }) => call === `PUT ${PAGES}/${id}/draft`).map((item) => item.body!);
const count = (call: string) => calls.filter((item) => item.call.startsWith(call)).length;
const status = () => host.querySelector("[data-save-status]")!.textContent;
const badge = () => host.querySelector("[data-status]")!.textContent;
const render = async (id: string | null, strict = false) => {
  const screen = <QueryClientProvider client={client}>{id ? <StorePageEditor id={id} /> : null}</QueryClientProvider>;
  await act(async () => root.render(strict ? <StrictMode>{screen}</StrictMode> : screen));
  await settle();
};
const defer = (call: string, answer?: () => Response) => {
  let finish = () => {};
  override[call] = (serve) => {
    const response = answer ? null : serve();
    return new Promise((resolve) => { finish = () => resolve(response ?? answer!()); });
  };
  return async () => { delete override[call]; await act(async () => finish()); await settle(); };
};
const uploadPhoto = async () => {
  const input = host.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "a.jpg", { type: "image/jpeg" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
};
const closes = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return !event.defaultPrevented;
};
const reviews = (...names: string[]) => makeSection("testimonials", "reviews", { title: "Reviews", items: names.map((name) => ({ name, quote: `From ${name}`, rating: 5, location: "" })) });
const storedNames = (content: PageContent | null) => (content!.sections[0].settings as { items: Array<{ name: string }> }).items.map((item) => item.name);
const nthField = (label: string, index: number) => document.getElementById([...host.querySelectorAll("label")].filter((item) => item.textContent === label)[index].htmlFor) as HTMLInputElement;
async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const lost = () => { throw new TypeError("Failed to fetch"); };
const savedText = (id = "a") => (rows[id].draft!.sections[0].settings as { body: string }).body;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  role = "OWNER";
  rows = { a: row() };
  settings = {
    published: true, storeUrl: "https://demo.postbus.in", storeName: "Demo", logoUrl: null, accentColor: "#123456", seoTitle: null, seoDescription: null,
    featuredProductIds: [], featuredProducts: [], slides: [], workspace: "demo", footer: DEFAULT_FOOTER_CONFIG, pageLinks: [], publishedLayout: null,
  };
  calls = [];
  override = {};
  shown.store = null;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const input = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const call = `${method} ${url}`;
    calls.push({ call, body: input });
    const serve = () => server(method, url, input);
    return override[call.split("?")[0]]?.(serve) ?? serve();
  }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  await settle();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("saving", () => {
  it("edits autosave after the same delay as Customize", async () => {
    await render("a");
    await openRow("Our story");
    await type("Text", "Hello there");
    await wait(1100);
    expect(saves()).toEqual([]);
    expect(status()).toBe("Unsaved changes");
    await wait(100);
    await settle();
    expect(saves()).toHaveLength(1);
    expect(saves()[0]).toMatchObject({ slug: "sale", expectedDraftUpdatedAt: stamp(1) });
    expect(savedText()).toBe("Hello there");
    expect(status()).toBe("Draft saved · not published");
  });

  it("Publish saves first, then publishes with the new stamp and shows View", async () => {
    await render("a");
    await openRow("Our story");
    await type("Text", "Newest");
    await click("Publish");
    await inDialog("Publish");
    expect(calls.filter(({ call }) => call.startsWith("PUT") || call.startsWith("POST")).map(({ call, body: sent }) => [call, sent!.expectedDraftUpdatedAt])).toEqual([
      [`PUT ${PAGES}/a/draft`, stamp(1)], [`POST ${PAGES}/a/publish`, stamp(2)],
    ]);
    expect((rows.a.published!.sections[0].settings as { body: string }).body).toBe("Newest");
    expect(badge()).toBe("Live");
    expect(status()).toBe("Published");
    expect(control("View")!.getAttribute("href")).toBe("https://demo.postbus.in/pages/sale");
    expect(control("Publish")!.disabled).toBe(true);
  });

  it("does not publish when saving fails, and keeps the text", async () => {
    await render("a");
    await openRow("Our story");
    await type("Text", "Newest");
    override[`PUT ${PAGES}/a/draft`] = () => refuse(403, "You don't have permission to change store pages.", "FORBIDDEN");
    await click("Publish");
    await inDialog("Publish");
    expect(count("POST")).toBe(0);
    expect(text()).toContain("You don't have permission to change store pages.");
    expect(field("Text").value).toBe("Newest");
  });

  it("sends one save at a time, and edits made meanwhile after it with the new stamp", async () => {
    await render("a");
    await openRow("Our story");
    const finish = defer(`PUT ${PAGES}/a/draft`);
    await type("Text", "One");
    await autosave();
    await type("Text", "Two ");
    await autosave();
    expect(saves()).toHaveLength(1);
    await finish();
    await autosave();
    expect(saves().map((item) => item.expectedDraftUpdatedAt)).toEqual([stamp(1), stamp(2)]);
    expect(savedText()).toBe("Two");
    expect(field("Text").value).toBe("Two ");
    expect(status()).toBe("Draft saved · not published");
    await autosave();
    expect(saves()).toHaveLength(2);
  });

  it("does not repeat a failed save by itself; the next edit or Retry does", async () => {
    await render("a");
    await openRow("Our story");
    override[`PUT ${PAGES}/a/draft`] = () => refuse(403, "Not allowed.", "FORBIDDEN");
    await type("Text", "One");
    await autosave();
    await wait(10_000);
    expect(saves()).toHaveLength(1);
    expect(status()).toBe("Not saved");
    await type("Text", "Two");
    await autosave();
    expect(saves()).toHaveLength(2);
    delete override[`PUT ${PAGES}/a/draft`];
    await click("Retry");
    expect(savedText()).toBe("Two");
    expect(text()).not.toContain("Not allowed.");
  });

  it("a conflict stops autosave and offers Reload; unsaved text stays on screen until then", async () => {
    await render("a");
    await openRow("Our story");
    rows.a = row({ draft: body("Sale", [story("Theirs")]), stamp: 9 });
    await type("Text", "Mine");
    await autosave();
    expect(text()).toContain("Someone else changed this page.");
    expect(control("Publish")!.disabled).toBe(true);
    await type("Text", "Mine too");
    await autosave();
    await wait(10_000);
    expect(saves()).toHaveLength(1);
    expect(field("Text").value).toBe("Mine too");
    await click("Reload");
    expect(text()).not.toContain("Someone else changed this page.");
    await openRow("Our story");
    expect(field("Text").value).toBe("Theirs");
    await type("Text", "Theirs and mine");
    await autosave();
    expect(savedText()).toBe("Theirs and mine");
  });

  it.each([
    ["the connection dropped", () => { throw new TypeError("Failed to fetch"); }],
    ["the database did not answer", () => refuse(422, "Could not save the page. Try again.", "PROVIDER_ERROR")],
  ])("a save that worked although %s counts as saved", async (_, lose) => {
    await render("a");
    await openRow("Our story");
    override[`PUT ${PAGES}/a/draft`] = (serve) => { serve(); return lose(); };
    await type("Text", "Mine ");
    await autosave();
    delete override[`PUT ${PAGES}/a/draft`];
    expect(status()).toBe("Draft saved · not published");
    expect(field("Text").value).toBe("Mine ");
    await type("Text", "Mine again");
    await autosave();
    expect(saves().at(-1)!.expectedDraftUpdatedAt).toBe(stamp(2));
    expect(savedText()).toBe("Mine again");
  });

  it("a lost answer followed by someone else's change is a conflict, not an overwrite", async () => {
    await render("a");
    await openRow("Our story");
    override[`PUT ${PAGES}/a/draft`] = () => { rows.a = row({ draft: body("Sale", [story("Theirs")]), stamp: 9 }); throw new TypeError("Failed to fetch"); };
    await type("Text", "Mine");
    await autosave();
    delete override[`PUT ${PAGES}/a/draft`];
    await autosave();
    expect(text()).toContain("Someone else changed this page.");
    expect(savedText()).toBe("Theirs");
    expect(field("Text").value).toBe("Mine");
  });

  it("recognises its own lost save later, when it could not check at the time", async () => {
    await render("a");
    await openRow("Our story");
    override[`PUT ${PAGES}/a/draft`] = (serve) => { serve(); throw new TypeError("Failed to fetch"); };
    override[`GET ${PAGES}/a`] = () => { throw new TypeError("Failed to fetch"); };
    await type("Text", "Mine");
    await autosave();
    expect(status()).toBe("Not saved");
    override = {};
    await type("Text", "Mine, longer");
    await autosave();
    await autosave();
    expect(text()).not.toContain("Someone else changed this page.");
    expect(savedText()).toBe("Mine, longer");
  });

  it("takes over what the server removed, but not while something newer is typed, and never touches text", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    rows.a = row({ draft: body("Sale", [makeSection("featured_products", "picks", { title: "Picks", productIds: [id] })]) });
    const clean = () => { (rows.a.draft!.sections[0].settings as { productIds: string[] }).productIds = []; return reply(state("a")); };
    await render("a");
    await openRow("Picks");
    override[`PUT ${PAGES}/a/draft`] = (serve) => { serve(); return clean(); };
    await type("Heading", "Top ");
    await autosave();
    expect(field("Heading").value).toBe("Top ");
    expect(text()).toContain("0 of 12");
    expect(saves()).toHaveLength(1);
    await wait(5000);
    expect(saves()).toHaveLength(1);
  });

  it("typing a word that ends in a space is never changed by an autosave", async () => {
    rows.a = row({ draft: body("Sale", [makeSection("scrolling_words", "words", { words: ["Silk", "Zari"] })]) });
    await render("a");
    await openRow("Big scrolling words");
    await type("Word or phrase 2", "Hand ");
    await autosave();
    expect(rows.a.draft!.sections[0].settings).toEqual({ words: ["Silk", "Hand"] });
    expect(field("Word or phrase 2").value).toBe("Hand ");
    await type("Word or phrase 2", "Hand made");
    await click("Add word");
    await autosave();
    expect(rows.a.draft!.sections[0].settings).toEqual({ words: ["Silk", "Hand made", ""] });
    expect(status()).toBe("Draft saved · not published");
    await wait(5000);
    expect(saves()).toHaveLength(2);
  });

  it("an unfinished video does not cost the finished ones", async () => {
    const video = { url: "https://youtu.be/abc", caption: "", productIds: [] };
    rows.a = row({ draft: body("Sale", [makeSection("video_shopping", "videos", { title: "Watch", videos: [video] })]) });
    await render("a");
    await openRow("Watch");
    await click("Add video");
    await autosave();
    expect((rows.a.draft!.sections[0].settings as { videos: unknown[] }).videos).toEqual([video]);
    expect(control("Remove video 2")).toBeTruthy();
  });

  it("leaving the editor saves what was just typed", async () => {
    await render("a");
    await openRow("Our story");
    await type("Text", "Last words");
    await render(null);
    expect(savedText()).toBe("Last words");
    await render("a");
    await openRow("Our story");
    expect(field("Text").value).toBe("Last words");
  });

  it("says so when the last save after leaving fails", async () => {
    await render("a");
    await openRow("Our story");
    await type("Text", "Last words");
    override[`PUT ${PAGES}/a/draft`] = () => refuse(403, "Not allowed.", "FORBIDDEN");
    await render(null);
    expect(toast.error).toHaveBeenCalledWith("Your last changes to “Sale” could not be saved.");
  });

  it("undoing an edit after a lost answer still settles what the server holds", async () => {
    await render("a");
    await openRow("Our story");
    override[`PUT ${PAGES}/a/draft`] = (serve) => { serve(); return lost(); };
    override[`GET ${PAGES}/a`] = lost;
    await type("Text", "Mine");
    await autosave();
    override = {};
    await type("Text", "Hello");
    expect(closes()).toBe(false);
    expect(status()).toBe("Not saved");
    await click("Retry");
    expect(savedText()).toBe("Hello");
    expect(status()).toBe("Draft saved · not published");
    expect(closes()).toBe(true);
  });

  it("leaving after undoing an edit whose answer was lost puts the old text back on the server", async () => {
    await render("a");
    await openRow("Our story");
    override[`PUT ${PAGES}/a/draft`] = (serve) => { serve(); return lost(); };
    override[`GET ${PAGES}/a`] = lost;
    await type("Text", "Mine");
    await autosave();
    override = {};
    await type("Text", "Hello");
    await render(null);
    expect(savedText()).toBe("Hello");
  });

  it("leaving after undoing an edit whose save is still on its way puts the old text back on the server", async () => {
    await render("a");
    await openRow("Our story");
    const finish = defer(`PUT ${PAGES}/a/draft`);
    await type("Text", "Mine");
    await autosave();
    await type("Text", "Hello");
    expect(closes()).toBe(false);
    await render(null);
    expect(saves()).toHaveLength(1);
    await finish();
    expect(savedText()).toBe("Hello");
    expect(saves().map((item) => item.expectedDraftUpdatedAt)).toEqual([stamp(1), stamp(2)]);
  });

  it("leaving while the last save is on its way sends nothing more when it holds what is on screen", async () => {
    await render("a");
    await openRow("Our story");
    const finish = defer(`PUT ${PAGES}/a/draft`);
    await type("Text", "Mine");
    await autosave();
    await render(null);
    await finish();
    expect(savedText()).toBe("Mine");
    expect(saves()).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("undoing an edit after a refused save leaves nothing to retry", async () => {
    await render("a");
    await openRow("Our story");
    override[`PUT ${PAGES}/a/draft`] = () => refuse(403, "Not allowed.", "FORBIDDEN");
    await type("Text", "Mine");
    await autosave();
    expect(status()).toBe("Not saved");
    await type("Text", "Hello");
    expect(status()).toBe("Draft saved · not published");
    expect(control("Retry")).toBeUndefined();
    await autosave();
    expect(saves()).toHaveLength(1);
  });

  it("a save that is refused after its edit was undone leaves nothing to retry", async () => {
    await render("a");
    await openRow("Our story");
    const finish = defer(`PUT ${PAGES}/a/draft`, () => refuse(403, "Not allowed.", "FORBIDDEN"));
    await type("Text", "Mine");
    await autosave();
    await type("Text", "Hello");
    await finish();
    expect(status()).toBe("Draft saved · not published");
    expect(control("Retry")).toBeUndefined();
    expect(closes()).toBe(true);
    await autosave();
    expect(saves()).toHaveLength(1);
  });

  it("a save that is refused after its edit was changed again is still not saved", async () => {
    await render("a");
    await openRow("Our story");
    const finish = defer(`PUT ${PAGES}/a/draft`, () => refuse(403, "Not allowed.", "FORBIDDEN"));
    await type("Text", "Mine");
    await autosave();
    await type("Text", "Mine too");
    await finish();
    expect(status()).toBe("Not saved");
    expect(closes()).toBe(false);
  });

  it("publishes when a refused save held only an edit that was undone meanwhile", async () => {
    await render("a");
    await openRow("Our story");
    const finish = defer(`PUT ${PAGES}/a/draft`, () => refuse(403, "Not allowed.", "FORBIDDEN"));
    await type("Text", "Mine");
    await click("Publish");
    await inDialog("Publish");
    await type("Text", "Hello");
    await finish();
    expect((rows.a.published!.sections[0].settings as { body: string }).body).toBe("Hello");
    expect(status()).toBe("Published");
  });

  it("leaving before the first autosave with a taken address saves everything else and names the address", async () => {
    await render("a");
    await click("Page settings");
    override[`PUT ${PAGES}/a/draft`] = (serve) => (saves().at(-1)!.slug === "faq" ? taken() : serve());
    await type("Title", "New title");
    await type("Address", "faq");
    await render(null);
    expect(rows.a).toMatchObject({ slug: "sale", draft: { title: "New title" } });
    expect(saves()).toHaveLength(2);
    expect(toast.warning).toHaveBeenCalledWith("“New title”: the address “faq” wasn’t saved. Everything else was.");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("Publish does not continue when the address turns out to be taken", async () => {
    await render("a");
    await click("Page settings");
    override[`PUT ${PAGES}/a/draft`] = (serve) => (saves().at(-1)!.slug === "faq" ? taken() : serve());
    await type("Title", "New title");
    await type("Address", "faq");
    await click("Publish");
    await inDialog("Publish");
    expect(count("POST")).toBe(0);
    expect(rows.a).toMatchObject({ slug: "sale", published: null, draft: { title: "New title" } });
    expect(field("Address").getAttribute("aria-invalid")).toBe("true");
  });

  it("the browser asks before closing a tab with unsaved edits", async () => {
    await render("a");
    expect(closes()).toBe(true);
    await openRow("Our story");
    await type("Text", "Last words");
    expect(closes()).toBe(false);
    await autosave();
    expect(closes()).toBe(true);
  });

  it("opening another page starts from that page, with nothing carried over", async () => {
    rows.b = row({ slug: "other", draft: body("Other", [story("Other text")]), stamp: 5 });
    await render("a");
    await openRow("Our story");
    await type("Text", "Only A");
    await render("b");
    await autosave();
    expect(savedText("a")).toBe("Only A");
    expect(saves("b")).toEqual([]);
    await openRow("Our story");
    expect(field("Text").value).toBe("Other text");
  });

  it("a photo that finishes uploading after leaving does not reach the next page", async () => {
    const hero = () => makeSection("hero", "hero", { title: "Big sale", style: "split" });
    rows = { a: row({ draft: body("Sale", [hero()]) }), b: row({ slug: "b", draft: body("Other", [hero()]) }) };
    const finish = defer(`POST ${PAGES}/image`, () => reply({ url: "https://cdn.example/a.webp" }));
    await render("a");
    await openRow("Big sale");
    await uploadPhoto();
    await render("b");
    await finish();
    await autosave();
    expect(saves("a")).toEqual([]);
    expect(saves("b")).toEqual([]);
  });

  it("uses a newer stamp it has read when the content is the one it knows", async () => {
    await render("a");
    await openRow("Our story");
    rows.a.stamp = 9;
    await act(async () => { await client.refetchQueries({ queryKey: ["store-pages", "page", "a"] }); });
    await type("Text", "Mine");
    await autosave();
    expect(saves()).toHaveLength(1);
    expect(savedText()).toBe("Mine");
  });

  it("opening a page again waits for its last save", async () => {
    await render("a");
    await openRow("Our story");
    await type("Text", "Last words");
    const finish = defer(`PUT ${PAGES}/a/draft`);
    const old = reply(state("a"));
    await render(null);
    override[`GET ${PAGES}/a`] = () => old;
    await render("a");
    expect(host.querySelector("[role=status]")!.getAttribute("aria-label")).toBe("Loading page");
    await finish();
    await openRow("Our story");
    expect(field("Text").value).toBe("Last words");
    await type("Text", "More");
    await autosave();
    expect(savedText()).toBe("More");
  });

  it("later reads do not replace what is being edited", async () => {
    await render("a");
    await openRow("Our story");
    await type("Text", "Mine");
    rows.a = row({ draft: body("Sale", [story("Theirs")]), stamp: 9 });
    await act(async () => { await client.refetchQueries({ queryKey: ["store-pages", "page", "a"] }); });
    await settle();
    expect(field("Text").value).toBe("Mine");
    await autosave();
    expect(savedText()).toBe("Theirs");
    expect(text()).toContain("Someone else changed this page.");
  });
});

describe("unfinished rows", () => {
  it("clearing a stored review's name to retype it never removes the review, from the draft or the live page", async () => {
    const content = body("Sale", [reviews("Asha", "Ben")]);
    rows.a = live({ published: content, draft: body("Sale 2", [reviews("Asha", "Ben")]) });
    await render("a");
    await openRow("Reviews");
    await typeInto(nthField("Customer name", 0), "");
    await autosave();
    expect(storedNames(rows.a.draft)).toEqual(["Asha", "Ben"]);
    expect(nthField("Customer name", 0).value).toBe("");
    expect(status()).toBe("Unfinished items not saved");
    expect(closes()).toBe(false);
    await click("Publish");
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("1 review isn’t finished");
    await inDialog("Publish");
    expect(storedNames(rows.a.published)).toEqual(["Asha", "Ben"]);
    expect(status()).toBe("Unfinished items not saved");
    await typeInto(nthField("Customer name", 0), "Asha K");
    await autosave();
    expect(storedNames(rows.a.draft)).toEqual(["Asha K", "Ben"]);
    expect(closes()).toBe(true);
    await click("Remove review 1");
    await autosave();
    expect(storedNames(rows.a.draft)).toEqual(["Ben"]);
  });

  it("a new unfinished review is left out, says so, and warns on closing and leaving", async () => {
    rows.a = row({ draft: body("Sale", [reviews("Asha")]) });
    await render("a");
    await openRow("Reviews");
    await click("Add review");
    await typeInto(nthField("Customer name", 1), "");
    await autosave();
    expect(storedNames(rows.a.draft)).toEqual(["Asha"]);
    expect(text()).toContain("1 review isn’t finished, so it isn’t saved or published yet.");
    expect(closes()).toBe(false);
    await wait(10_000);
    expect(saves()).toHaveLength(1);
    await render(null);
    expect(toast.warning).toHaveBeenCalledWith("“Sale”: 1 review wasn’t finished, so it wasn’t saved.");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("a new review is never published before it is written", async () => {
    rows.a = row({ draft: body("Sale", [story(), reviews()]) });
    await render("a");
    await openRow("Reviews");
    await click("Add review");
    expect(text()).toContain("1 review isn’t finished, so it isn’t saved or published yet.");
    await click("Publish");
    await inDialog("Publish");
    const published = () => (rows.a.published!.sections[1].settings as { items: Array<{ name: string; quote: string }> }).items;
    expect(published()).toEqual([]);
    await type("Customer name", "Asha");
    await type("Review", "Lovely lamps.");
    expect(text()).not.toContain("isn’t finished");
    await click("Publish");
    await inDialog("Publish");
    expect(published()).toMatchObject([{ name: "Asha", quote: "Lovely lamps." }]);
  });

  it("a video is still known as stored after the server removed a deleted product from it", async () => {
    const video = { url: "https://youtu.be/abc", caption: "", productIds: ["00000000-0000-4000-8000-000000000001"] };
    rows.a = row({ draft: body("Sale", [makeSection("video_shopping", "videos", { title: "Watch", videos: [video] })]) });
    const videos = () => (rows.a.draft!.sections[0].settings as { videos: Array<{ url: string; productIds: string[] }> }).videos;
    override[`PUT ${PAGES}/a/draft`] = (serve) => { serve(); for (const item of videos()) item.productIds = []; return reply(state("a")); };
    await render("a");
    await openRow("Watch");
    await type("Caption", "New");
    await autosave();
    expect(text()).toContain("0 of 4");
    await type("YouTube or Vimeo link", "");
    await autosave();
    expect(videos().map((item) => item.url)).toEqual(["https://youtu.be/abc"]);
  });

  it("other changes to an unfinished video stay on screen when the server answers with the stored one", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const video = { url: "https://youtu.be/abc", caption: "Old", productIds: [id] };
    rows.a = row({ draft: body("Sale", [makeSection("video_shopping", "videos", { title: "Watch", videos: [video] })]) });
    await render("a");
    await openRow("Watch");
    await type("YouTube or Vimeo link", "");
    await click("Remove Loading…");
    await autosave();
    expect((rows.a.draft!.sections[0].settings as { videos: unknown[] }).videos).toEqual([video]);
    expect(text()).toContain("0 of 4");
  });
});

describe("a deleted page", () => {
  it.each(["saving", "publishing"])("found while %s says so, keeps the text and offers no Retry", async (how) => {
    await render("a");
    await openRow("Our story");
    if (how === "saving") await type("Text", "Mine");
    delete rows.a;
    if (how === "saving") await autosave();
    else { await click("Publish"); await inDialog("Publish"); }
    expect(text()).toContain("This page was deleted.");
    expect(field("Text").value).toBe(how === "saving" ? "Mine" : "Hello");
    expect(control("Retry")).toBeUndefined();
    expect(control("Go to Pages")!.getAttribute("href")).toBe("/dashboard/store-builder/pages");
    for (const name of ["Publish", "Save draft"]) expect(control(name)).toBeUndefined();
    const sent = calls.length;
    await type("Text", "Mine too");
    await wait(10_000);
    expect(calls.length).toBe(sent);
  });

  it.each([
    ["without a readable answer", () => new Response("<h1>404</h1>", { status: 404 })],
    ["with another code", () => refuse(404, "Not here.", "NOT_FOUND")],
  ])("a 404 %s is an ordinary failed save, not a deleted page", async (_, answer) => {
    await render("a");
    await openRow("Our story");
    override[`PUT ${PAGES}/a/draft`] = answer;
    await type("Text", "Mine");
    await autosave();
    expect(text()).not.toContain("This page was deleted.");
    expect(status()).toBe("Not saved");
    override = {};
    await click("Retry");
    expect(savedText()).toBe("Mine");
  });

  it("found by Reload says so", async () => {
    await render("a");
    await openRow("Our story");
    rows.a.stamp = 9;
    await type("Text", "Mine");
    await autosave();
    delete rows.a;
    await click("Reload");
    expect(text()).toContain("This page was deleted.");
    expect(control("Reload")).toBeUndefined();
    expect(field("Text").value).toBe("Mine");
  });
});

it("works in React strict mode", async () => {
  await render("a", true);
  await openRow("Our story");
  expect(saves()).toEqual([]);
  await type("Text", "One");
  await autosave();
  expect(savedText()).toBe("One");
  await type("Text", "Two");
  await render(null, true);
  expect(savedText()).toBe("Two");
  expect(saves()).toHaveLength(2);
});

describe("publishing and discarding", () => {
  it("edits made while publishing stay, and are saved after it as unpublished changes", async () => {
    await render("a");
    await openRow("Our story");
    const finish = defer(`POST ${PAGES}/a/publish`);
    await click("Publish");
    await inDialog("Publish");
    await type("Text", "Later");
    await autosave();
    expect(saves()).toEqual([]);
    await finish();
    await autosave();
    expect((rows.a.published!.sections[0].settings as { body: string }).body).toBe("Hello");
    expect(savedText()).toBe("Later");
    expect(saves().map((item) => item.expectedDraftUpdatedAt)).toEqual([stamp(2)]);
    expect(badge()).toBe("Live · unpublished changes");
  });

  it("a discard pressed during a save waits for it and wins", async () => {
    rows.a = live();
    await render("a");
    await openRow("Our story");
    const finish = defer(`PUT ${PAGES}/a/draft`);
    await type("Text", "Mine");
    await autosave();
    await click("Discard changes");
    await inDialog("Discard changes");
    expect(count("DELETE")).toBe(0);
    await finish();
    await autosave();
    expect(count("DELETE")).toBe(1);
    expect(rows.a.draft).toBeNull();
    expect(saves()).toHaveLength(1);
    await openRow("Our story");
    expect(field("Text").value).toBe("Hello");
    expect(text()).not.toContain("Someone else changed this page.");
  });

  it.each([["Publish", "Publish", "POST", "Cancel"], ["Discard changes", "Discard changes", "DELETE", "Keep editing"]])("%s waiting for a save can’t be pressed twice", async (opener, confirm, method, cancel) => {
    rows.a = live();
    await render("a");
    await openRow("Our story");
    const finish = defer(`PUT ${PAGES}/a/draft`);
    await type("Text", "Mine");
    await autosave();
    await click(opener);
    await inDialog(confirm);
    const pressed = [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((item) => nameOf(item) === confirm)!;
    expect(pressed.disabled).toBe(true);
    expect(pressed.querySelector(".animate-spin")).not.toBeNull();
    expect((control(cancel) as HTMLButtonElement).disabled).toBe(true);
    await inDialog(confirm);
    await act(async () => { document.querySelector("[role=dialog]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    await finish();
    await settle();
    expect(count(method)).toBe(1);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect((control("Publish") as HTMLButtonElement).disabled).toBe(true);
  });

  it("a discard after the merchant's own lost save works, without blaming someone else", async () => {
    rows.a = live();
    await render("a");
    await openRow("Our story");
    override[`PUT ${PAGES}/a/draft`] = (serve) => { serve(); return lost(); };
    override[`GET ${PAGES}/a`] = lost;
    await type("Text", "Mine");
    await autosave();
    override = {};
    await click("Discard changes");
    await inDialog("Discard changes");
    expect(text()).not.toContain("Someone else changed this page.");
    expect(rows.a.draft).toBeNull();
    expect(badge()).toBe("Live");
  });

  it("a discard without an answer does not blame someone else for the merchant's own lost save", async () => {
    rows.a = live();
    await render("a");
    await openRow("Our story");
    override[`PUT ${PAGES}/a/draft`] = (serve) => { serve(); return lost(); };
    override[`GET ${PAGES}/a`] = lost;
    await type("Text", "Mine");
    await autosave();
    override = { [`DELETE ${PAGES}/a/draft`]: lost };
    await click("Discard changes");
    await inDialog("Discard changes");
    expect(text()).not.toContain("Someone else changed this page.");
    expect(toast.error).toHaveBeenCalledWith("Check your connection and try again.");
    expect(field("Text").value).toBe("Mine");
    override = {};
    await click("Discard changes");
    await inDialog("Discard changes");
    expect(rows.a.draft).toBeNull();
    expect(badge()).toBe("Live");
  });

  it("a discard after a lost save still stops at someone else's change", async () => {
    rows.a = live();
    await render("a");
    await openRow("Our story");
    override[`PUT ${PAGES}/a/draft`] = lost;
    override[`GET ${PAGES}/a`] = lost;
    await type("Text", "Mine");
    await autosave();
    override = {};
    rows.a = live({ draft: body("Sale", [story("Theirs")]), stamp: 9 });
    await click("Discard changes");
    await inDialog("Discard changes");
    expect(text()).toContain("Someone else changed this page.");
    expect(savedText()).toBe("Theirs");
  });

  it.each([
    ["an empty title", body("  ", [story()]), "Give the page a title."],
    ["no visible section", body("Sale", [{ ...story(), visible: false }]), "Show at least one section before publishing."],
  ])("Publish is blocked with the reason for %s", async (_, draft, reason) => {
    rows.a = row({ draft });
    await render("a");
    const publish = control("Publish")!;
    expect(publish.disabled).toBe(true);
    expect(document.getElementById(publish.getAttribute("aria-describedby")!)!.textContent).toBe(reason);
  });

  it("a publish whose answer was lost is recognised", async () => {
    await render("a");
    override[`POST ${PAGES}/a/publish`] = (serve) => { serve(); throw new TypeError("Failed to fetch"); };
    await click("Publish");
    await inDialog("Publish");
    expect(badge()).toBe("Live");
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("a refused publish says why and leaves the page a draft", async () => {
    await render("a");
    override[`POST ${PAGES}/a/publish`] = () => refuse(422, "Show at least one section before publishing.", "VALIDATION_ERROR");
    await click("Publish");
    await inDialog("Publish");
    expect(toast.error).toHaveBeenCalledWith("Show at least one section before publishing.");
    expect(badge()).toBe("Draft");
    expect(control("View")).toBeUndefined();
  });

  it("Discard asks first, sends the stamp and puts back the live copy", async () => {
    rows.a = live({ draft: body("Sale", [story("Draft text")]) });
    await render("a");
    expect(badge()).toBe("Live · unpublished changes");
    await openRow("Our story");
    expect(field("Text").value).toBe("Draft text");
    await click("Discard changes");
    expect(count("DELETE")).toBe(0);
    await inDialog("Discard changes");
    expect(calls.find(({ call }) => call.startsWith("DELETE"))!.call).toBe(`DELETE ${PAGES}/a/draft?expectedDraftUpdatedAt=${encodeURIComponent(stamp(1))}`);
    expect(badge()).toBe("Live");
    await openRow("Our story");
    expect(field("Text").value).toBe("Hello");
    expect(control("Discard changes")).toBeUndefined();
  });

  it("a photo that finishes uploading after a discard does not bring the change back", async () => {
    const hero = makeSection("hero", "hero", { title: "Big sale", style: "split" });
    rows.a = live({ published: body("Sale", [hero]), draft: body("Sale 2", [hero]) });
    const finish = defer(`POST ${PAGES}/image`, () => reply({ url: "https://cdn.example/a.webp" }));
    await render("a");
    await openRow("Big sale");
    await uploadPhoto();
    await click("Discard changes");
    await inDialog("Discard changes");
    await finish();
    await autosave();
    expect(saves()).toEqual([]);
    expect(badge()).toBe("Live");
  });

  it("Discard is not offered for a page that is not live", async () => {
    await render("a");
    expect(control("Discard changes")).toBeUndefined();
  });

  it("a hidden page can be edited and published again", async () => {
    rows.a = row({ locked: true });
    await render("a");
    expect(badge()).toBe("Hidden");
    expect(control("View")).toBeUndefined();
    await click("Publish");
    await inDialog("Publish");
    expect(badge()).toBe("Live");
  });

  it("View follows the Pages screen: not shown while the store is hidden", async () => {
    settings.published = false;
    rows.a = live();
    await render("a");
    expect(control("View")).toBeUndefined();
  });
});

describe("page settings", () => {
  it("the address field follows the title until edited, and is read-only after first publish with the reason shown", async () => {
    await render("a");
    await click("Page settings");
    await type("Title", "Diwali Sale");
    expect(field("Address").value).toBe("diwali-sale");
    await type("Address", "Diwali 26");
    expect(field("Address").value).toBe("diwali-26");
    await type("Title", "New year");
    expect(field("Address").value).toBe("diwali-26");
    await autosave();
    expect(rows.a).toMatchObject({ slug: "diwali-26", draft: { title: "New year" } });
    await click("Publish");
    await inDialog("Publish");
    expect(field("Address").readOnly).toBe(true);
    expect(document.getElementById(field("Address").getAttribute("aria-describedby")!)!.textContent).toContain("can’t change because the page has been published");
    await type("Title", "Summer");
    expect(field("Address").value).toBe("diwali-26");
  });

  it("a ready-made page keeps its address when its title is edited", async () => {
    rows.a = row({ kind: "about", slug: "about", draft: body("About us", [story()]) });
    await render("a");
    await click("Page settings");
    await type("Title", "Our story");
    expect(field("Address").value).toBe("about");
  });

  it("an address given a number because it was taken keeps following, and keeps its number", async () => {
    rows.a = row({ slug: "sale-2" });
    await render("a");
    await click("Page settings");
    await type("Title", "Sale!");
    expect(field("Address").value).toBe("sale-2");
    await type("Title", "");
    expect(field("Address").value).toBe("sale-2");
    await type("Title", "Offer");
    expect(field("Address").value).toBe("offer");
  });

  it("a year the merchant put in the address stays when the title changes after reopening", async () => {
    rows.a = row({ slug: "sale-2024" });
    await render("a");
    await click("Page settings");
    await type("Title", "Offer");
    expect(field("Address").value).toBe("sale-2024");
  });

  it("an empty or half-typed address is never saved and does not clear the stored one", async () => {
    await render("a");
    await click("Page settings");
    await type("Address", "");
    await type("Google title", "Best sale");
    await autosave();
    expect(rows.a).toMatchObject({ slug: "sale", draft: { seoTitle: "Best sale" } });
    await type("Address", "big-");
    await autosave();
    expect(rows.a.slug).toBe("sale");
    expect(control("Publish")!.disabled).toBe(true);
    await blur("Address");
    expect(field("Address").value).toBe("big");
    await autosave();
    expect(rows.a.slug).toBe("big");
    await type("Address", "");
    await blur("Address");
    expect(field("Address").value).toBe("sale");
  });

  it("a taken address is an error on the field; the other edits stay and are saved", async () => {
    await render("a");
    await click("Page settings");
    override[`PUT ${PAGES}/a/draft`] = (serve) => (saves().at(-1)!.slug === "faq" ? taken() : serve());
    await type("Address", "faq");
    await type("Google title", "Best sale");
    await autosave();
    expect(document.getElementById(field("Address").getAttribute("aria-describedby")!.split(" ")[0])!.textContent).toBe("Another page already uses that address.");
    expect(field("Address").getAttribute("aria-invalid")).toBe("true");
    expect(text()).not.toContain("Someone else changed this page.");
    expect(field("Google title").value).toBe("Best sale");
    expect(control("Publish")!.disabled).toBe(true);
    await autosave();
    expect(rows.a).toMatchObject({ slug: "sale", draft: { seoTitle: "Best sale" } });
    expect(field("Address").value).toBe("faq");
    await wait(10_000);
    expect(saves()).toHaveLength(2);
    await type("Address", "help");
    await autosave();
    expect(rows.a.slug).toBe("help");
    expect(field("Address").getAttribute("aria-invalid")).toBeNull();
  });

  it("Google fields show the fallback as the placeholder and a character count", async () => {
    await render("a");
    await click("Page settings");
    expect(field("Google title").placeholder).toBe("Sale · Demo");
    expect(field("Google description").placeholder).toBe("Hello");
    await type("Google title", "Best");
    expect(text()).toContain("4/70");
    expect(text()).toContain("0/160");
    expect([field("Title").maxLength, field("Google title").maxLength, field("Google description").maxLength]).toEqual([80, 70, 160]);
  });

  it("the two switches are saved", async () => {
    await render("a");
    await click("Page settings");
    await click("Show in footer");
    await click("Hide from search engines");
    await autosave();
    expect(rows.a.draft).toMatchObject({ showInFooter: true, noindex: true });
  });
});

it.each([["about", "Add your story and a photo"], ["contact", "Add your support hours"], ["faq", null]] as const)("%s shows its hint, which is never saved", async (kind, hint) => {
  rows.a = row({ kind, slug: kind });
  await render("a");
  for (const other of ["Add your story and a photo", "Add your support hours"]) expect(text().includes(other)).toBe(other === hint);
  await openRow("Our story");
  await type("Text", "Changed");
  await autosave();
  if (hint) expect(JSON.stringify(rows.a.draft)).not.toContain(hint);
});

describe("preview", () => {
  it("the preview uses the published design, not the Customize draft", async () => {
    const publishedLayout = normalizeStoreLayout({ themeId: "live-theme", tokens: { accent: "#00aa00" } });
    settings.publishedLayout = publishedLayout;
    override["GET /api/v1/inventory/storefront/builder"] = () => reply({ draft: { layout: normalizeStoreLayout({ themeId: "draft-theme" }) }, publishedLayout });
    await render("a");
    expect(preview().layout).toEqual(publishedLayout);
    expect(preview().accentColor).toBe("#00aa00");
  });

  it("without a published design, it falls back to the store's own colour", async () => {
    await render("a");
    expect(preview().layout).toBeNull();
    expect(preview().accentColor).toBe("#123456");
  });

  it("shows the page as it is typed, with the store's real details", async () => {
    rows.a = row({ draft: body("Sale", [story(), makeSection("contact_details", "contact")]) });
    await render("a");
    await openRow("Our story");
    await type("Text", "Typing");
    await settle();
    expect((preview().page!.content.sections[0].settings as { body: string }).body).toBe("Typing");
    expect(preview().facts!.contact.phone).toBe("9876543210");
  });

  it("still works when the store details fail to load, and says what is missing", async () => {
    rows.a = row({ draft: body("Sale", [makeSection("contact_details", "contact")]) });
    override[`GET ${PAGES}/facts`] = () => refuse(502, "Down.", "PROVIDER_ERROR");
    await render("a");
    expect(host.querySelector("[data-preview]")).not.toBeNull();
    expect(preview().facts).toBeNull();
    expect(text()).toContain("so they are missing from the preview");
  });

  it("editing works when the store settings fail to load", async () => {
    override["GET /api/v1/inventory/storefront"] = () => refuse(502, "Down.", "PROVIDER_ERROR");
    await render("a");
    expect(text()).toContain("Could not load the preview.");
    await openRow("Our story");
    await type("Text", "Still here");
    await autosave();
    expect(savedText()).toBe("Still here");
  });
});

it("the keyboard goes into an opened section and back to the list, and stays on the tabs", async () => {
  await render("a");
  await openRow("Our story");
  expect(document.activeElement).toBe(control("← All sections"));
  await click("Page settings");
  control("Sections")!.focus();
  await click("Sections");
  expect(document.activeElement).toBe(control("Sections"));
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  await click("← All sections");
  expect(document.activeElement!.getAttribute("role")).toBe("tabpanel");
  // The panel can be taller than a phone, and the browser would scroll to its middle.
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  focus.mockRestore();
});

describe("clicking in the preview", () => {
  const clickPreview = async (target: unknown) => { await act(async () => shown.onSelect(target)); await settle(); };

  it("opens that section's settings, also from Page settings; the header, footer and unknown sections do nothing", async () => {
    rows.a = row({ draft: body("Sale", [story(), makeSection("rich_text", "more", { title: "More", body: "Second" })]) });
    await render("a");
    await click("Page settings");
    const reveal = vi.spyOn(Element.prototype, "scrollIntoView");
    for (const target of [{ area: "header" }, { area: "footer" }, { area: "section", id: "gone" }]) await clickPreview(target);
    expect(field("Title").value).toBe("Sale");
    expect(reveal).not.toHaveBeenCalled();
    await clickPreview({ area: "section", id: "more" });
    expect(field("Text").value).toBe("Second");
    expect(shown.selectedId).toBe("more");
    expect(document.activeElement).toBe(control("← All sections"));
    await clickPreview({ area: "section", id: "more" });
    expect(reveal).toHaveBeenCalledTimes(2);
    await type("Text", "Changed");
    await clickPreview({ area: "section", id: "story" });
    expect(field("Text").value).toBe("Hello");
    await clickPreview({ area: "section", id: "more" });
    expect(field("Text").value).toBe("Changed");
    await click("Page settings");
    expect(shown.selectedId).toBeNull();
    reveal.mockRestore();
  });

  it("without edit rights the settings open, still disabled", async () => {
    role = "OPERATOR";
    await render("a");
    await clickPreview({ area: "section", id: "story" });
    expect(field("Text").closest("fieldset")!.disabled).toBe(true);
    await click("← All sections");
    expect(text()).toContain("Page sections");
  });
});

it("the route opens the page in its address, at full width", async () => {
  const { default: Layout } = await import("@/app/(site)/dashboard/store-builder/layout");
  const { default: Page } = await import("@/app/(site)/dashboard/store-builder/pages/[id]/page");
  const screen = await Page({ params: Promise.resolve({ id: "a" }) });
  const columns = async (path: string) => {
    route.path = path;
    await act(async () => root.render(<QueryClientProvider client={client}><Layout key={path}>{screen}</Layout></QueryClientProvider>));
    await settle();
    return host.querySelector("nav")!.parentElement!.parentElement!.className.includes("220px");
  };
  expect(await columns("/dashboard/store-builder/pages/a")).toBe(false);
  expect(text()).toContain("Page sections");
  expect(await columns("/dashboard/store-builder/pages")).toBe(true);
});

describe("opening", () => {
  it("the bar with Publish sticks under the dashboard's top bar, not behind it", async () => {
    await render("a");
    const bar = control("Publish")!.closest(".sticky")!;
    expect(bar.classList.contains("top-14")).toBe(true);
  });

  it("without edit rights every field is disabled and nothing is saved", async () => {
    role = "OPERATOR";
    rows.a = live({ draft: body("Sale", [story("Draft text")]) });
    await render("a");
    for (const name of ["Publish", "Save draft", "Discard changes", "Add section"]) expect(control(name)).toBeUndefined();
    expect(text()).toContain("Ask an owner, admin or manager to make changes.");
    await openRow("Our story");
    expect(field("Text").value).toBe("Draft text");
    expect(field("Text").closest("fieldset")!.disabled).toBe(true);
    await type("Text", "Changed");
    await click("Page settings");
    for (const label of ["Title", "Address", "Google title", "Google description"]) expect(field(label).closest("fieldset")!.disabled).toBe(true);
    expect(control("Show in footer")!.closest("fieldset")!.disabled).toBe(true);
    await autosave();
    await render(null);
    expect(calls.every(({ call }) => call.startsWith("GET"))).toBe(true);
  });

  it("rights that could not be checked say so with Retry", async () => {
    override["GET /api/v1/me"] = () => refuse(401, "Sign in.", "AUTH_REQUIRED");
    await render("a");
    expect(text()).toContain("Could not check whether you can change pages.");
    expect(text()).not.toContain("Ask an owner");
    delete override["GET /api/v1/me"];
    await click("Retry");
    expect(control("Publish")).toBeTruthy();
  });

  it("a page that does not exist says so, with a link back", async () => {
    await render("gone");
    expect(text()).toContain("This page doesn’t exist.");
    expect(control("Retry")).toBeUndefined();
    expect(control("Back to Pages")!.getAttribute("href")).toBe("/dashboard/store-builder/pages");
    expect(host.querySelector("input, textarea, [role=tab]")).toBeNull();
  });

  it.each([
    ["a 404 from something in between", () => new Response("<h1>404</h1>", { status: 404 })],
    ["a 404 with another code", () => refuse(404, "Not here.", "NOT_FOUND")],
    ["another refusal", () => refuse(422, "Please check the highlighted fields.", "VALIDATION_ERROR")],
  ])("%s does not say the page is gone, and offers Retry", async (_, answer) => {
    override[`GET ${PAGES}/a`] = answer;
    await render("a");
    expect(text()).toContain("Could not load this page.");
    expect(text()).not.toContain("This page doesn’t exist.");
    override = {};
    await click("Retry");
    await openRow("Our story");
    expect(field("Text").value).toBe("Hello");
  });

  it("a failed load offers Retry instead of an empty editor", async () => {
    override[`GET ${PAGES}/a`] = () => refuse(502, "Down.", "PROVIDER_ERROR");
    await render("a");
    expect(text()).toContain("Could not load this page.");
    expect(host.querySelector("input, textarea, [role=tab]")).toBeNull();
    const retry = control("Retry")!;
    retry.focus();
    const finish = defer(`GET ${PAGES}/a`);
    await click("Retry");
    expect(document.activeElement).toBe(retry);
    await finish();
    await openRow("Our story");
    expect(field("Text").value).toBe("Hello");
  });

  it("waits for a fresh copy instead of editing an old one", async () => {
    client.setQueryData(["store-pages", "page", "a"], { ...state("a"), content: body("Old", []) });
    const finish = defer(`GET ${PAGES}/a`);
    await render("a");
    expect(host.querySelector("[role=status]")!.getAttribute("aria-label")).toBe("Loading page");
    await finish();
    expect(host.querySelector("h2")!.textContent).toBe("Sale");
  });
});
