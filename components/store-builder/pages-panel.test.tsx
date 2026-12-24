// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StorePagesPanel } from "@/components/store-builder/pages-panel";
import type { StorePageSummary } from "@/modules/storefront/pages/service";

const push = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("sonner", () => ({ toast }));

const TITLES = { about: "About us", contact: "Contact us", faq: "Questions and answers" } as const;
type Kind = keyof typeof TITLES;
let role: string;
let pages: StorePageSummary[];
let settings: { published: boolean; storeUrl: string };
let calls: string[];
let bodies: unknown[];
/** Replies that replace the normal one, by "METHOD path". */
let override: Record<string, () => Promise<Response> | Response>;
const reply = (data: unknown) => new Response(JSON.stringify({ success: true, data, errors: [] }));
const refuse = (status: number, message: string) => new Response(JSON.stringify({ success: false, message, data: null, errors: [] }), { status });
const page = (id: string, title: string, values: Partial<StorePageSummary> = {}): StorePageSummary => ({ id, kind: "custom", slug: id, title, status: "draft", hasUnpublishedChanges: true, publishedAt: null, ...values });
const live = (id: string, title: string, values: Partial<StorePageSummary> = {}) => page(id, title, { status: "live", hasUnpublishedChanges: false, ...values });
const state = (summary: StorePageSummary) => ({ ...summary, content: {}, draftUpdatedAt: null, slugLocked: false });

function server(call: string, body: Record<string, string> | undefined) {
  if (call === "GET /api/v1/me") return reply({ role });
  if (call === "GET /api/v1/inventory/storefront") return reply(settings);
  const [method, path] = call.split(" ");
  const [id, action] = path.replace("/api/v1/inventory/storefront/pages", "").split("/").slice(1);
  if (!id && method === "GET") {
    const readyMade = (Object.keys(TITLES) as Kind[]).filter((kind) => !pages.some((item) => item.kind === kind));
    return reply({ pages, readyMade: readyMade.map((kind) => ({ kind, title: TITLES[kind] })) });
  }
  if (!id) {
    const kind = body!.kind as StorePageSummary["kind"];
    const existing = kind === "custom" ? undefined : pages.find((item) => item.kind === kind);
    const created = existing ?? page(`${kind}-id`, kind === "custom" ? body!.title : TITLES[kind], { kind });
    if (!existing) pages = [...pages, created];
    return reply(state(created));
  }
  const current = pages.find((item) => item.id === id);
  if (!current) return refuse(404, "Page not found.");
  if (method === "DELETE") {
    pages = pages.filter((item) => item.id !== id);
    return reply({ deleted: true });
  }
  if (action === "hide") {
    pages = pages.map((item) => (item.id === id ? { ...item, status: "hidden" } : item));
    return reply(state(pages.find((item) => item.id === id)!));
  }
  const copy = page(`${id}-copy`, `Copy of ${current.title}`);
  pages = [...pages, copy];
  return reply(state(copy));
}

let host: HTMLDivElement;
let root: Root;
const text = () => document.body.textContent!;
const nameOf = (item: Element) => item.getAttribute("aria-label") ?? item.textContent;
const control = (name: string) => [...document.querySelectorAll<HTMLElement>("button, a, [role=menuitem]")].find((item) => nameOf(item) === name);
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const click = async (name: string) => { await act(async () => control(name)!.click()); await settle(); };
const row = (title: string) => [...document.querySelectorAll("li")].find((item) => item.textContent!.includes(title))!;
const rows = () => [...host.querySelectorAll("li")].map((item) => [item.querySelector("[data-title]")!.textContent, item.querySelector("[data-status]")!.textContent]);
async function openMenu(title: string) {
  await act(async () => control(`More actions for ${title}`)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  return [...document.querySelectorAll("[role=menuitem]")].map((item) => item.textContent);
}
const pressEscape = async () => { await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))); await settle(); };
const focused = () => document.activeElement && nameOf(document.activeElement);
const count = (call: string) => calls.filter((item) => item === call).length;
async function type(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const submit = async () => { await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))); await settle(); };
async function show(screen = <StorePagesPanel />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  await act(async () => root.render(<QueryClientProvider client={client}>{screen}</QueryClientProvider>));
  await settle();
}

const PAGES = "/api/v1/inventory/storefront/pages";
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  role = "OWNER";
  pages = [];
  settings = { published: true, storeUrl: "https://demo.postbus.in" };
  calls = [];
  bodies = [];
  override = {};
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${path}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push(call);
    if (body) bodies.push(body);
    return override[call]?.() ?? server(call, body);
  }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('a new store shows About us, Contact us and Questions and answers as "Ready-made draft"', async () => {
  await show();
  expect(rows()).toEqual([["About us", "Ready-made draft"], ["Contact us", "Ready-made draft"], ["Questions and answers", "Ready-made draft"]]);
});

it("Open creates the page once and goes to its editor, even on a double click", async () => {
  await show();
  await act(async () => { control("Open About us")!.click(); control("Open About us")!.click(); });
  await settle();
  expect(count(`POST ${PAGES}`)).toBe(1);
  expect(bodies).toEqual([{ kind: "about" }]);
  expect(push.mock.calls).toEqual([["/dashboard/store-builder/pages/about-id"]]);
  expect(rows()[0]).toEqual(["About us", "Draft"]);
  expect(control("Edit About us")!.getAttribute("href")).toBe("/dashboard/store-builder/pages/about-id");
});

it("Open goes to the page another tab already created", async () => {
  await show();
  pages = [page("other-tab", "About us", { kind: "about" })];
  await click("Open About us");
  expect(push).toHaveBeenCalledWith("/dashboard/store-builder/pages/other-tab");
});

it("a failed Open shows the server's reason and can be tried again", async () => {
  await show();
  override[`POST ${PAGES}`] = () => refuse(422, "You can have up to 30 pages.");
  await click("Open About us");
  expect(toast.error).toHaveBeenCalledWith("You can have up to 30 pages.");
  expect(push).not.toHaveBeenCalled();
  delete override[`POST ${PAGES}`];
  await click("Open About us");
  expect(push).toHaveBeenCalledTimes(1);
});

it("each status shows its exact label; View appears only for live pages and opens the public address", async () => {
  pages = [
    page("one", "One"),
    live("two", "Two"),
    live("three", "Three", { hasUnpublishedChanges: true }),
    page("four", "Four", { status: "hidden" }),
    live("faq", "Help", { kind: "faq" }),
  ];
  await show();
  expect(rows()).toEqual([
    ["About us", "Ready-made draft"], ["Contact us", "Ready-made draft"], ["Help", "Live"],
    ["One", "Draft"], ["Two", "Live"], ["Three", "Live · unpublished changes"], ["Four", "Hidden"],
  ]);
  expect([...host.querySelectorAll("a")].filter((link) => link.textContent === "View").map((link) => link.getAttribute("href"))).toEqual([
    "https://demo.postbus.in/pages/faq", "https://demo.postbus.in/pages/two", "https://demo.postbus.in/pages/three",
  ]);
  expect(await openMenu("One")).toEqual(["Duplicate", "Delete"]);
});

it("uses the store's path address when it has no subdomain", async () => {
  pages = [live("two", "Two")];
  settings.storeUrl = "https://postbus.in/store/demo";
  await show();
  expect(control("View Two")!.getAttribute("href")).toBe("https://postbus.in/store/demo/pages/two");
});

it.each([
  ["is hidden", { published: false, storeUrl: "https://demo.postbus.in" }, "Your store is hidden"],
  ["has no address", { published: true, storeUrl: "" }, "Your store has no address yet"],
])("says so instead of linking when the store %s", async (_, value, message) => {
  pages = [live("two", "Two")];
  settings = value;
  await show();
  expect(text()).toContain(message);
  expect(control("View Two")).toBeUndefined();
  expect(await openMenu("Two")).toEqual(["Duplicate", "Hide", "Delete"]);
});

it("Copy link copies the public address of a live page", async () => {
  pages = [live("two", "Two")];
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  await show();
  await openMenu("Two");
  await click("Copy link");
  expect(writeText).toHaveBeenCalledWith("https://demo.postbus.in/pages/two");
  expect(toast.success).toHaveBeenCalledWith("Page link copied.");
});

it.each([["refused", { writeText: async () => { throw new Error("blocked"); } }], ["missing", undefined]])("says so when the clipboard is %s", async (_, clipboard) => {
  pages = [live("two", "Two")];
  vi.stubGlobal("navigator", { ...navigator, clipboard });
  await show();
  await openMenu("Two");
  await click("Copy link");
  expect(toast.error).toHaveBeenCalledWith("Could not copy the link.");
  expect(toast.success).not.toHaveBeenCalled();
});

it("Hide and Duplicate call their routes", async () => {
  pages = [live("two", "Two")];
  await show();
  const storeReads = count("GET /api/v1/inventory/storefront");
  await openMenu("Two");
  await click("Duplicate");
  expect(count(`POST ${PAGES}/two/duplicate`)).toBe(1);
  expect(rows()).toContainEqual(["Copy of Two", "Draft"]);
  expect(count("GET /api/v1/inventory/storefront")).toBe(storeReads);
  await openMenu("Two");
  await click("Hide");
  expect(count(`POST ${PAGES}/two/hide`)).toBe(1);
  expect(rows()).toContainEqual(["Two", "Hidden"]);
  expect(count("GET /api/v1/inventory/storefront")).toBe(storeReads + 1);
});

it("only the row being changed is busy", async () => {
  pages = [live("two", "Two"), live("three", "Three")];
  let finish = () => {};
  override[`POST ${PAGES}/two/hide`] = () => new Promise((resolve) => { finish = () => resolve(refuse(500, "Could not save the page. Try again.")); });
  await show();
  await openMenu("Two");
  await click("Hide");
  expect([row("Two"), row("Three")].map((item) => item.getAttribute("aria-busy"))).toEqual(["true", "false"]);
  await act(async () => finish());
  await settle();
  expect(row("Two").getAttribute("aria-busy")).toBe("false");
  expect(toast.error).toHaveBeenCalledWith("Could not save the page. Try again.");
});

it("Delete asks first and says the address will stop working", async () => {
  pages = [live("about-id", "About us", { kind: "about", slug: "about" })];
  await show();
  await openMenu("About us");
  await click("Delete");
  const dialog = document.querySelector("[role=dialog]")!.textContent!;
  expect(dialog).toContain("its address will stop working");
  expect(dialog).toContain("can’t be undone");
  expect(count(`DELETE ${PAGES}/about-id`)).toBe(0);
  await click("Delete page");
  expect(count(`DELETE ${PAGES}/about-id`)).toBe(1);
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(rows()[0]).toEqual(["About us", "Ready-made draft"]);
});

it("a failed delete keeps the question open and shows the reason", async () => {
  pages = [live("two", "Two")];
  override[`DELETE ${PAGES}/two`] = () => refuse(502, "Could not delete the page. Try again.");
  await show();
  await openMenu("Two");
  await click("Delete");
  await click("Delete page");
  expect(toast.error).toHaveBeenCalledWith("Could not delete the page. Try again.");
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  expect(row("Two")).toBeTruthy();
});

it("Add page needs a title and offers Blank and Landing page", async () => {
  await show();
  await click("Add page");
  expect([...document.querySelectorAll<HTMLInputElement>("[role=dialog] input[type=radio]")].map((item) => item.value)).toEqual(["blank", "landing"]);
  expect(document.querySelector<HTMLInputElement>("#new-page-title")!.maxLength).toBe(80);
  await type("#new-page-title", "   ");
  await submit();
  const alert = document.querySelector("[role=alert]")!;
  const title = document.querySelector("#new-page-title")!;
  expect(alert.textContent).toBe("Give the page a title.");
  expect([title.getAttribute("aria-invalid"), title.getAttribute("aria-describedby")]).toEqual(["true", alert.id]);
  expect(count(`POST ${PAGES}`)).toBe(0);
  await type("#new-page-title", "  Diwali sale ");
  expect([title.getAttribute("aria-invalid"), title.getAttribute("aria-describedby")]).toEqual([null, null]);
  await act(async () => document.querySelector<HTMLInputElement>("input[value=landing]")!.click());
  await submit();
  expect(bodies).toEqual([{ kind: "custom", title: "Diwali sale", template: "landing" }]);
  expect(push).toHaveBeenCalledWith("/dashboard/store-builder/pages/custom-id");
});

it("Add page keeps the title and shows the server's reason when it refuses", async () => {
  await show();
  override[`POST ${PAGES}`] = () => refuse(422, "You can have up to 30 pages.");
  await click("Add page");
  await type("#new-page-title", "Sale");
  await submit();
  expect(document.querySelector("[role=alert]")!.textContent).toBe("You can have up to 30 pages.");
  expect(document.querySelector<HTMLInputElement>("#new-page-title")!.value).toBe("Sale");
});

it("at 30 pages, adding and duplicating are off and the reason is shown", async () => {
  pages = Array.from({ length: 30 }, (_, index) => page(`p${index}`, `Page ${index}`));
  await show();
  expect((control("Add page") as HTMLButtonElement).disabled).toBe(true);
  expect((control("Open About us") as HTMLButtonElement).disabled).toBe(true);
  expect(text()).toContain("You have 30 pages, the most a store can have. Delete one to add another.");
  await openMenu("Page 3");
  const duplicate = [...document.querySelectorAll("[role=menuitem]")].find((item) => item.textContent!.startsWith("Duplicate"))!;
  expect(duplicate.getAttribute("aria-disabled")).toBe("true");
  expect(duplicate.textContent).toContain("30 pages is the limit");
});

it("someone without edit rights sees the list but no actions that change it", async () => {
  role = "OPERATOR";
  pages = [live("two", "Two"), page("three", "Three")];
  await show();
  expect(rows().map(([title]) => title)).toEqual(["About us", "Contact us", "Questions and answers", "Two", "Three"]);
  expect([...host.querySelectorAll("a, button")].map(nameOf)).toEqual(["See details of Two", "View Two", "More actions for Two", "See details of Three"]);
  expect(control("See details of Three")!.getAttribute("href")).toBe("/dashboard/store-builder/pages/three");
  expect(await openMenu("Two")).toEqual(["Copy link"]);
});

it("a list that failed to load says so with Retry and offers no pages", async () => {
  override[`GET ${PAGES}`] = () => refuse(502, "Could not load your pages. Try again.");
  await show();
  expect(host.querySelectorAll("li")).toHaveLength(0);
  expect(text()).toContain("Could not load your pages.");
  expect(control("Add page")).toBeUndefined();
  delete override[`GET ${PAGES}`];
  await click("Retry");
  expect(rows()).toHaveLength(3);
});

it("shows that the list is loading", async () => {
  override[`GET ${PAGES}`] = () => new Promise(() => {});
  await show();
  expect(host.querySelector("[role=status]")!.getAttribute("aria-label")).toBe("Loading pages");
  expect(host.querySelectorAll("li")).toHaveLength(0);
});

it.each([["Cancel", () => click("Cancel")], ["Esc", pressEscape]])("%s gives focus back to the button that opened the dialog", async (_, close) => {
  pages = [live("two", "Two")];
  await show();
  await click("Add page");
  await close();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(focused()).toBe("Add page");
  await openMenu("Two");
  await click("Delete");
  await close();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(focused()).toBe("More actions for Two");
});

it("focus goes to Add page after a delete, or to the heading when Add page is off", async () => {
  pages = Array.from({ length: 32 }, (_, index) => page(`p${index}`, `Page ${index}`));
  await show();
  await openMenu("Page 3");
  await click("Delete");
  await click("Delete page");
  expect(document.activeElement!.id).toBe("store-pages-title");
  pages = pages.slice(0, 5);
  await openMenu("Page 0");
  await click("Delete");
  await click("Delete page");
  await openMenu("Page 1");
  await click("Delete");
  await click("Delete page");
  expect(focused()).toBe("Add page");
});

it("a deleted About page is a ready-made draft again before the list is read again", async () => {
  pages = [live("about-id", "Our story", { kind: "about", slug: "about" })];
  await show();
  override[`GET ${PAGES}`] = () => new Promise(() => {});
  await openMenu("Our story");
  await click("Delete");
  await click("Delete page");
  expect(rows()[0]).toEqual(["About us", "Ready-made draft"]);
});

it("does not claim missing rights when the account could not be checked", async () => {
  override["GET /api/v1/me"] = () => new Response(JSON.stringify({ success: false, message: "Sign in.", data: null, errors: [{ code: "AUTH_REQUIRED" }] }), { status: 401 });
  pages = [live("two", "Two")];
  await show();
  expect(text()).toContain("Could not check whether you can change pages.");
  expect(text()).not.toContain("Ask an owner");
  expect(control("Edit Two")).toBeUndefined();
  delete override["GET /api/v1/me"];
  await click("Retry");
  expect(control("Edit Two")).toBeTruthy();
  expect(text()).not.toContain("Could not check");
});

it("a store address that failed to load says so, and Retry brings the links", async () => {
  override["GET /api/v1/inventory/storefront"] = () => refuse(502, "Down.");
  pages = [live("two", "Two")];
  await show();
  expect(text()).toContain("Could not load your store address, so page links are missing.");
  expect(control("View Two")).toBeUndefined();
  delete override["GET /api/v1/inventory/storefront"];
  await click("Retry");
  expect(control("View Two")).toBeTruthy();
  expect(text()).not.toContain("Could not load your store address");
});

it.each([
  ["the list", `GET ${PAGES}`, "Could not load your pages."],
  ["your rights", "GET /api/v1/me", "Could not check whether you can change pages."],
  ["the store address", "GET /api/v1/inventory/storefront", "Could not load your store address"],
])("Retry for %s stays, busy and focused, until the answer comes", async (_, call, message) => {
  const failed = () => new Response(JSON.stringify({ success: false, message: "Down.", data: null, errors: [{ code: "AUTH_REQUIRED" }] }), { status: 401 });
  pages = [live("two", "Two")];
  override[call] = failed;
  await show();
  const retry = control("Retry")!;
  retry.focus();
  let finish = () => {};
  override[call] = () => new Promise((resolve) => { finish = () => resolve(failed()); });
  const before = count(call);
  await click("Retry");
  expect(text()).toContain(message);
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-busy")).toBe("true");
  await click("Retry");
  expect(count(call)).toBe(before + 1);
  await act(async () => finish());
  await settle();
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-busy")).toBe("false");
  delete override[call];
  await click("Retry");
  expect(text()).not.toContain(message);
});

it("the Pages screen lists pages above the menu and policy panels", async () => {
  override["GET /api/v1/settings/policies"] = () => new Promise(() => {});
  const { default: PagesScreen } = await import("@/app/(site)/dashboard/store-builder/pages/page");
  await show(<PagesScreen />);
  expect([...host.querySelectorAll("h2")].map((item) => item.textContent)).toEqual(["Pages", "Navigation", "Policy pages"]);
  expect(text()).toContain("links to your live pages");
});
