// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StoreCustomizer } from "@/components/store-builder/customizer";
import { SectionList } from "@/components/store-builder/section-list";
import type { StoreBuilderState } from "@/modules/storefront/builder";
import { DEFAULT_FOOTER_CONFIG } from "@/modules/storefront/footer";
import { makeSection, normalizeStoreLayout, type LayoutSection } from "@/modules/storefront/layout/schema";
import { MAX_PAGE_SECTIONS, PAGE_SECTION_TYPES } from "@/modules/storefront/pages/content";

const previewed = vi.hoisted(() => vi.fn());
const pane = vi.hoisted(() => ({ props: null as unknown as { onSelect: (target: unknown) => void; selectedId: string | null; playRequest?: { id: number; sectionId: string | null } } }));
let canWrite: boolean;
const state = { current: null as unknown as StoreBuilderState };
const settings = {
  published: true, storeName: "Demo", logoUrl: null, accentColor: "#E11D48", seoTitle: null, seoDescription: null,
  featuredProductIds: [], featuredProducts: [], slides: [], workspace: "demo", footer: DEFAULT_FOOTER_CONFIG,
  pageLinks: [{ slug: "about", title: "About us", showInFooter: true }],
};
const facts = {
  contact: { whatsapp: null, phone: "9876543210", email: null, addressLines: [] },
  delivery: { charge: 40, freeAbove: null, codFee: 0 }, cod: "all", prepaid: "all", codAdvance: false, onlinePayment: false, returnsPolicy: false,
};
const idle = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false };
vi.mock("@/components/store-builder/use-store-builder", async (original) => ({
  ...(await original<typeof import("@/components/store-builder/use-store-builder")>()),
  useCanEditStore: () => ({ canWrite }),
  useStorefront: () => ({ data: settings, isError: false }),
  useStoreBuilder: () => ({ data: state.current, isError: false }),
  useBuilderMutations: () => ({ saveDraft: idle, publish: idle, discard: idle, restore: idle }),
}));
vi.mock("@/components/store-builder/parts", async (original) => ({ ...(await original<typeof import("@/components/store-builder/parts")>()), StorefrontPreviewPane: ({ store, ...props }: { store: unknown } & typeof pane.props) => { previewed(store); pane.props = props; return null; } }));
vi.mock("@/components/store-builder/version-history", () => ({ VersionHistoryDialog: () => null }));

let host: HTMLDivElement;
let root: Root;
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent) === label);
const click = (label: string) => act(async () => button(label)!.click());
const titles = () => [...host.querySelectorAll("ol li")].map((row) => row.querySelector("button span")!.textContent);
async function drag(from: number, to: number) {
  await act(async () => host.querySelectorAll("ol li")[from].dispatchEvent(new Event("dragstart", { bubbles: true })));
  await act(async () => host.querySelectorAll("ol li")[to].dispatchEvent(new Event("drop", { bubbles: true, cancelable: true })));
}
const nameOf = (item: HTMLElement) => document.getElementById(item.getAttribute("aria-labelledby")!)!.textContent!;
async function openAddWindow() {
  await click("Add section");
  return [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] section button")];
}
async function add(name: string) {
  const items = await openAddWindow();
  await act(async () => items.find((item) => nameOf(item) === name)!.click());
}
const customize = () => act(async () => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><StoreCustomizer /></QueryClientProvider>));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify({ success: true, data: url.endsWith("/pages/facts") ? facts : [] }))));
  canWrite = true;
  idle.mutateAsync.mockReset().mockImplementation(async (input) => ({ ...state.current, draft: input?.layout ? input : state.current.draft }));
  const layout = normalizeStoreLayout({
    sections: [makeSection("hero", "hero"), makeSection("rich_text", "story", { title: "Our story" }), makeSection("bundles", "bundles"), makeSection("catalog", "catalog")],
  })!;
  state.current = { draft: { layout, footer: DEFAULT_FOOTER_CONFIG, featuredProductIds: [] }, draftUpdatedAt: null, publishedLayout: null, publishedAt: null, hasUnpublishedChanges: false, businessCategory: null, draftDigest: "" };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("Customize still lists, moves, hides, removes and adds sections", async () => {
  await customize();
  expect(host.querySelector("#sections-title")!.textContent).toBe("Home page sections");
  expect(host.textContent).toContain("4/30");
  expect(titles()).toEqual(["Hero banner", "Our story", "Better together", "All products"]);
  expect(host.querySelector("ol li:last-child")!.textContent).toContain("Required");
  expect(button("Hide All products")).toBeUndefined();
  expect(button("Remove All products")).toBeUndefined();
  expect(button("Move Hero banner up")!.disabled).toBe(true);
  expect(button("Move All products down")!.disabled).toBe(true);

  await click("Move Our story up");
  expect(titles()).toEqual(["Our story", "Hero banner", "Better together", "All products"]);
  await click("Move Our story down");
  await drag(2, 0);
  expect(titles()).toEqual(["Better together", "Hero banner", "Our story", "All products"]);
  await click("Hide Our story");
  expect(button("Show Our story")!.getAttribute("aria-pressed")).toBe("true");
  await click("Remove Better together");
  expect(titles()).toEqual(["Hero banner", "Our story", "All products"]);

  const names = (await openAddWindow()).map(nameOf);
  expect(names).toContain("Bundles");
  expect(names).not.toContain("Hero banner");
  expect(names).not.toContain("Product grid");
  await act(async () => document.querySelectorAll<HTMLButtonElement>("[role=dialog] section button")[names.indexOf("Questions and answers")].click());
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(host.textContent).toContain("Automatic answers");
  await click("← All sections");
  expect(titles()).toEqual(["Hero banner", "Our story", "Questions and answers", "All products"]);
});

it("in Customize everything that sticks stops under the dashboard's top bar, not behind it", async () => {
  await customize();
  expect(button("Publish")!.closest(".sticky")!.classList.contains("top-14")).toBe(true);
  expect(host.querySelector("aside")!.classList.contains("lg:top-28")).toBe(true);
  expect(host.querySelector("#customize-tabs")!.classList.contains("scroll-mt-44")).toBe(true);
});

it("Customize shows the store's real details in a contact section", async () => {
  state.current.draft.layout.sections.push(makeSection("contact_details", "contact"));
  await customize();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(previewed.mock.lastCall![0].facts.contact.phone).toBe("9876543210");
});

it("Customize says when the store's details are missing from the preview, only when a section shows them", async () => {
  let down = true;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("/pages/facts") && down
    ? new Response(JSON.stringify({ success: false, message: "Down.", data: null, errors: [{ code: "PROVIDER_ERROR" }] }), { status: 422 })
    : new Response(JSON.stringify({ success: true, data: url.endsWith("/pages/facts") ? facts : [] })))));
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const notice = "Your contact details and automatic answers could not be loaded, so they are missing from the preview.";
  await customize();
  await settle();
  expect(host.textContent).not.toContain(notice);
  await add("Contact details");
  expect(host.querySelector("aside")!.textContent).toContain(notice);
  down = false;
  await click("Retry");
  await settle();
  expect(host.textContent).not.toContain(notice);
  expect(previewed.mock.lastCall![0].facts.contact.phone).toBe("9876543210");
});

it("Customize offers live pages in the menu editor", async () => {
  await customize();
  await click("Header");
  await click("Add link");
  const opens = host.querySelector<HTMLSelectElement>("#menu-0-kind")!;
  await act(async () => {
    opens.value = "page";
    opens.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.querySelector<HTMLSelectElement>("#menu-0-value")!.selectedOptions[0].textContent).toBe("About us");
});

it("publishing right after clearing a menu label keeps the menu", async () => {
  state.current.draft.layout.header.menu = [{ label: "Shop", kind: "url", value: "/shop" }, { label: "Help", kind: "policy", value: "shipping" }];
  state.current.hasUnpublishedChanges = true;
  await customize();
  await click("Header");
  const type = (value: string) => act(async () => {
    const field = host.querySelector<HTMLInputElement>("#menu-0-label")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await type("Store");
  await type("");
  await click("Publish");
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((item) => item.textContent === "Publish")!.click());
  const saved = idle.mutateAsync.mock.calls.find(([input]) => input?.layout)![0];
  expect(normalizeStoreLayout(saved.layout)!.header.menu).toEqual([{ label: "Store", kind: "url", value: "/shop" }, { label: "Help", kind: "policy", value: "shipping" }]);
});

it("an added section opens its settings, takes the keyboard there and is selected in the preview", async () => {
  await customize();
  await add("Story steps");
  expect(pane.props.selectedId).toMatch(/^story_steps-/);
  expect(document.activeElement).toBe(button("← All sections"));
  // The preview plays a section it has not shown yet by itself.
  expect(pane.props.playRequest).toBeUndefined();
  await click("← All sections");
  expect(titles()).toEqual(["Hero banner", "Our story", "Better together", "Story steps", "All products"]);
});

it("the moving photo hero restyles the hero that is there, keeps its words, shows it and plays it once", async () => {
  const photos = [{ url: "/a.jpg", alt: "" }];
  state.current.draft.layout.sections[0] = { ...makeSection("hero", "hero", { title: "Hand made", ctaLabel: "Shop", style: "split", photos }), visible: false };
  await customize();
  await add("Moving photo hero");
  const [hero, ...others] = previewed.mock.lastCall![0].layout.sections as LayoutSection[];
  expect(hero).toMatchObject({ id: "hero", visible: true, settings: { style: "moving", title: "Hand made", ctaLabel: "Shop", photos } });
  expect(others).toHaveLength(3);
  expect(pane.props.selectedId).toBe("hero");
  expect(pane.props.playRequest).toEqual({ id: 1, sectionId: "hero" });
  await click("← All sections");
  expect((await openAddWindow()).map(nameOf)).not.toContain("Moving photo hero");
});

it("a store without a hero gets a new moving photo hero before all products", async () => {
  state.current.draft.layout.sections.shift();
  await customize();
  await add("Moving photo hero");
  const sections = previewed.mock.lastCall![0].layout.sections as LayoutSection[];
  expect(sections.map(({ type }) => type)).toEqual(["rich_text", "bundles", "hero", "catalog"]);
  expect(sections[2].settings).toMatchObject({ style: "moving" });
});

it("closing the window without adding anything goes back to the button", async () => {
  vi.useFakeTimers();
  await customize();
  await openAddWindow();
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await act(async () => { await vi.runOnlyPendingTimersAsync(); });
  vi.useRealTimers();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(document.activeElement).toBe(button("Add section"));
  expect(titles()).toHaveLength(4);
});

const clickPreview = (target: unknown) => act(async () => pane.props.onSelect(target));
const typeIn = (selector: string, value: string) => act(async () => {
  const field = host.querySelector<HTMLInputElement>(selector)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const tab = () => host.querySelector("[role=tab][aria-selected=true]")!.textContent;

it("Customize opens what is clicked in the preview, and tells the preview what is open", async () => {
  await customize();
  const shown = vi.spyOn(Element.prototype, "scrollIntoView");
  expect(pane.props.selectedId).toBeNull();
  await clickPreview({ area: "section", id: "story" });
  expect(host.querySelector<HTMLInputElement>("#sec-story-rt")!.value).toBe("Our story");
  expect(pane.props.selectedId).toBe("story");
  expect(document.activeElement).toBe(button("← All sections"));
  expect(shown).toHaveBeenCalledTimes(1);

  await clickPreview({ area: "header" });
  expect(tab()).toBe("Header");
  expect(document.activeElement!.textContent).toBe("Header");
  expect(pane.props.selectedId).toBeNull();
  await clickPreview({ area: "footer" });
  expect(tab()).toBe("Footer");
  expect(shown).toHaveBeenCalledTimes(3);

  await clickPreview({ area: "section", id: "gone" });
  expect(tab()).toBe("Footer");
  await clickPreview({ area: "section", id: "catalog" });
  expect(tab()).toBe("Sections");
  expect(host.querySelector("#sec-catalog-title")).not.toBeNull();
  shown.mockRestore();
});

it("going from one section to another in the preview starts a new form and keeps the edits", async () => {
  state.current.draft.layout.sections.splice(1, 1, makeSection("rich_text", "one"), makeSection("rich_text", "two"));
  await customize();
  await clickPreview({ area: "section", id: "one" });
  await typeIn("#sec-one-rt", "First");
  const field = host.querySelector("#sec-one-rt")!;
  await clickPreview({ area: "section", id: "two" });
  expect(field.isConnected).toBe(false);
  expect(host.querySelector<HTMLInputElement>("#sec-two-rt")!.value).not.toBe("First");
  await clickPreview({ area: "section", id: "one" });
  expect(host.querySelector<HTMLInputElement>("#sec-one-rt")!.value).toBe("First");
});

it("without permission a section opened from the preview is read-only and can be closed again", async () => {
  canWrite = false;
  await customize();
  await clickPreview({ area: "section", id: "story" });
  expect(host.querySelector("#sec-story-rt")!.closest("fieldset")!.disabled).toBe(true);
  expect(button("← All sections")!.closest("fieldset:disabled")).toBeNull();
  await click("← All sections");
  expect(titles()).toContain("Our story");
});

it("Customize is view only without permission", async () => {
  canWrite = false;
  await customize();
  expect(button("Add section")).toBeUndefined();
  expect(host.querySelector("ol")!.closest("fieldset")!.disabled).toBe(true);
});

function PageList({ initial, max = MAX_PAGE_SECTIONS, write = true, onSelect = () => {} }: { initial: LayoutSection[]; max?: number; write?: boolean; onSelect?: (id: string) => void }) {
  const [sections, setSections] = useState(initial);
  return <SectionList context="page" sections={sections} types={PAGE_SECTION_TYPES} max={max} title="Page sections" intro="Drag to reorder." canWrite={write} onChange={setSections} onSelect={onSelect} />;
}
const text = (id: string) => makeSection("rich_text", id, { title: id });

it("on a page, offers only page sections, adds at the end and stops at the limit", async () => {
  const onSelect = vi.fn();
  await act(async () => root.render(<PageList initial={[text("one")]} max={2} onSelect={onSelect} />));
  const names = (await openAddWindow()).map(nameOf);
  expect(names).not.toContain("Product grid");
  expect(names).not.toContain("Profile tabs");
  expect(document.body.textContent).not.toContain("live covers");
  await act(async () => document.querySelectorAll<HTMLButtonElement>("[role=dialog] section button")[names.indexOf("Contact details")].click());
  expect(titles()).toEqual(["one", "Get in touch"]);
  expect(onSelect.mock.calls[0][0]).toMatch(/^contact_details-/);
  expect(host.textContent).toContain("2/2");
  expect(button("Add section")!.disabled).toBe(true);
});

it("is read-only without permission, but sections still open", async () => {
  const onSelect = vi.fn();
  await act(async () => root.render(<PageList initial={[text("one"), text("two")]} write={false} onSelect={onSelect} />));
  for (const label of ["Move two up", "Move one down", "Hide one", "Remove one"]) expect(button(label)!.disabled).toBe(true);
  expect(button("Add section")).toBeUndefined();
  await drag(0, 1);
  expect(titles()).toEqual(["one", "two"]);
  await act(async () => host.querySelector<HTMLButtonElement>("ol li button")!.click());
  expect(onSelect).toHaveBeenCalledWith("one");
});
