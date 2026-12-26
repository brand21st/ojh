// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/hooks/use-api";
import { HeaderForm, SectionSettingsForm, type EditorCategory } from "@/components/store-builder/section-editors";
import { MAX_FAQ_ITEMS, MAX_PAGE_FEATURED, layoutHeaderSchema, makeSection, type LayoutSection, type MenuLink, type SectionType } from "@/modules/storefront/layout/schema";
import type { StorePageLink } from "@/modules/storefront/pages/content";

const optimize = vi.hoisted(() => vi.fn(async (file: File) => file));
vi.mock("@/lib/images/optimize-client", () => ({ optimizeImageFile: optimize }));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const products = Array.from({ length: 14 }, (_, i) => ({ id: uuid(i + 1), name: `Lamp ${i + 1}`, sku: `L${i + 1}`, imageUrls: [], active: true, storeVisible: true }));

let host: HTMLDivElement;
let root: Root;
let current: LayoutSection;
let header: ReturnType<typeof layoutHeaderSchema.parse>;
let change: (settings: Record<string, unknown>) => void;
const onFeatured = vi.fn();
const upload = vi.fn<(file: File) => Promise<string>>();

const render = (node: React.ReactNode) => act(async () => root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>));
const record = (section: LayoutSection, setSettings: typeof change) => {
  current = section;
  change = setSettings;
};
const recordHeader = (value: typeof header) => {
  header = value;
};
function Editor({ initial, context, readOnly }: { initial: LayoutSection; context?: "home" | "page"; readOnly?: boolean }) {
  const [section, setSection] = useState(initial);
  const [open, setOpen] = useState(true);
  record(section, (settings) => setSection((now) => ({ ...now, settings: { ...now.settings, ...settings } as LayoutSection["settings"] })));
  return (
    <>
      <button type="button" onClick={() => setOpen(!open)}>Toggle</button>
      <fieldset disabled={readOnly}>
        {open ? <SectionSettingsForm section={section} context={context} categories={[]} featuredIds={[uuid(1)]} onFeatured={onFeatured} onUploadImage={upload}
          onSettings={(next) => setSection((now) => ({ ...now, settings: next(now.settings) }))} /> : null}
      </fieldset>
    </>
  );
}
const edit = <T extends SectionType>(type: T, settings?: Partial<LayoutSection<T>["settings"]>, context?: "home" | "page") => render(<Editor initial={makeSection(type, type, settings)} context={context} />);
const settings = <T extends SectionType>() => current.settings as LayoutSection<T>["settings"];

const byLabel = <T extends HTMLElement>(label: string) => {
  const found = [...host.querySelectorAll("label")].find((item) => item.textContent === label);
  return (found ? document.getElementById(found.htmlFor) ?? found.querySelector("input, button") : host.querySelector(`[aria-label="${label}"]`)) as T;
};
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent) === label);
const click = (label: string) => act(async () => button(label)!.click());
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
const photo = (name = "shop.jpg", type = "image/jpeg") => new File(["x"], name, { type });
async function pick(file: File) {
  const input = host.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async () => {
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function pending() {
  let resolve!: (url: string) => void;
  let reject!: (error: Error) => void;
  upload.mockImplementationOnce(() => new Promise((ok, fail) => { resolve = ok; reject = fail; }));
  return { resolve: (url: string) => act(async () => resolve(url)), reject: (error: Error) => act(async () => reject(error)) };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify({ success: true, data: url.includes("product-summaries") ? [] : { items: products, total: products.length } }))));
  vi.spyOn(toast, "error");
  upload.mockReset();
  optimize.mockReset().mockImplementation(async (file) => file);
  onFeatured.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Featured products", () => {
  const product = (name: string) => [...host.querySelectorAll("label")].find((item) => item.textContent!.startsWith(name))!.querySelector("input")!;
  const open = async (ids: string[], context?: "home" | "page") => {
    await edit("featured_products", { productIds: ids }, context);
    await vi.waitFor(async () => {
      await act(async () => new Promise((done) => setTimeout(done)));
      expect(host.textContent).toContain("Lamp 14");
    });
  };

  it("on a page, Featured products edits its own list and never calls onFeatured", async () => {
    await open([uuid(2)], "page");
    expect(product("Lamp 2").checked).toBe(true);
    expect(product("Lamp 1L1").checked).toBe(false);
    await act(async () => product("Lamp 3").click());
    expect(settings<"featured_products">().productIds).toEqual([uuid(2), uuid(3)]);
    expect(onFeatured).not.toHaveBeenCalled();
  });

  it("has fingers in mind on a phone, and stays as it was on a desktop", async () => {
    await open([uuid(1), uuid(2)], "page");
    const [row] = host.querySelectorAll("ol > li");
    for (const target of row.querySelectorAll("button")) expect([...target.classList]).toEqual(expect.arrayContaining(["h-8", "w-8", "max-sm:h-11", "max-sm:w-11"]));
    const option = [...host.querySelectorAll("label")].find((item) => item.querySelector("[type=checkbox]") && item.textContent?.startsWith("Lamp 1"))!;
    expect([...option.classList]).toEqual(expect.arrayContaining(["min-h-9", "max-sm:min-h-11"]));
  });

  it("on a page, stops at the limit and says so", async () => {
    const ids = products.map((item) => item.id);
    await open(ids.slice(0, MAX_PAGE_FEATURED - 1), "page");
    expect(host.textContent).not.toContain("Remove one to add another");
    await act(async () => product("Lamp 12").click());
    expect(host.textContent).toContain(`A page can show up to ${MAX_PAGE_FEATURED} products. Remove one to add another.`);
    expect(product("Lamp 13").disabled).toBe(true);
    expect(settings<"featured_products">().productIds).toHaveLength(MAX_PAGE_FEATURED);
  });

  it("on home, edits the store-wide list only", async () => {
    await open([]);
    await act(async () => product("Lamp 3").click());
    expect(onFeatured).toHaveBeenCalledWith([uuid(1), uuid(3)]);
    expect(settings<"featured_products">().productIds).toEqual([]);
    expect(host.textContent).not.toMatch(/page/i);
  });
});

describe("Hero banner", () => {
  const styles = () => [...host.querySelector<HTMLSelectElement>("#sec-hero-style")!.options].map((item) => item.value);

  it("on a page, the hero offers only intro, split and statement and an image upload", async () => {
    await edit("hero", { style: "covers" }, "page");
    expect(styles()).toEqual(["intro", "split", "statement"]);
    expect(host.querySelector<HTMLSelectElement>("#sec-hero-style")!.value).toBe("intro");
    expect(host.textContent).not.toMatch(/covers/i);
    upload.mockResolvedValueOnce("https://cdn.example/new.webp");
    await pick(photo());
    expect(optimize).toHaveBeenCalledWith(expect.any(File), { maxWidth: 1600, maxHeight: 1600 });
    expect(settings<"hero">().imageUrl).toBe("https://cdn.example/new.webp");
    expect(host.querySelector("img")!.getAttribute("src")).toBe("https://cdn.example/new.webp");
    await click("Remove photo");
    expect(settings<"hero">().imageUrl).toBe("");
  });

  it("on home, the hero is as before, without an image field", async () => {
    await edit("hero");
    expect(styles()).toEqual(["covers", "intro", "split", "statement", "profile", "moving", "duo"]);
    expect(host.querySelector("input[type=file]")).toBeNull();
    expect(host.textContent).toContain("Manage covers");
  });
});

describe("photo upload", () => {
  const old = "https://cdn.example/old.webp";

  it("shows progress and blocks a second upload", async () => {
    await edit("image_text", { imageUrl: old });
    const first = pending();
    await pick(photo());
    expect(host.querySelector("[aria-label=Uploading]")).not.toBeNull();
    expect(button("Replace photo")!.disabled).toBe(true);
    expect(button("Remove photo")!.disabled).toBe(true);
    await pick(photo("second.jpg"));
    expect(upload).toHaveBeenCalledTimes(1);
    await first.resolve("https://cdn.example/new.webp");
    expect(settings<"image_text">().imageUrl).toBe("https://cdn.example/new.webp");
    expect(button("Replace photo")!.disabled).toBe(false);
  });

  it("keeps what was typed while the photo was uploading, even after leaving the section", async () => {
    await edit("image_text");
    const slow = pending();
    await pick(photo());
    await type("Heading", "Our workshop");
    await click("Toggle");
    await act(async () => change({ body: "Made by hand." }));
    await slow.resolve("https://cdn.example/new.webp");
    expect(settings<"image_text">()).toMatchObject({ title: "Our workshop", body: "Made by hand.", imageUrl: "https://cdn.example/new.webp" });
  });

  it("an older upload does not replace a newer photo", async () => {
    await edit("image_text");
    const older = pending();
    await pick(photo());
    await click("Toggle");
    await click("Toggle");
    const newer = pending();
    await pick(photo("newer.jpg"));
    await newer.resolve("https://cdn.example/newer.webp");
    await older.resolve("https://cdn.example/older.webp");
    expect(settings<"image_text">().imageUrl).toBe("https://cdn.example/newer.webp");
  });

  it("uploads on two pages whose sections share an id do not cancel each other", async () => {
    const saved: string[] = [];
    const hero = makeSection("hero", "hero");
    const form = (page: string) => <SectionSettingsForm key={page} section={hero} context="page" uploadScope={page} categories={[]} featuredIds={[]} onFeatured={onFeatured} onUploadImage={upload}
      onSettings={(next) => saved.push(`${page}: ${(next(hero.settings) as { imageUrl: string }).imageUrl}`)} />;
    await render(form("a"));
    const first = pending();
    await pick(photo("a.jpg"));
    await render(form("b"));
    const second = pending();
    await pick(photo("b.jpg"));
    await first.resolve("https://cdn.example/a.webp");
    await second.resolve("https://cdn.example/b.webp");
    expect(saved).toEqual(["a: https://cdn.example/a.webp", "b: https://cdn.example/b.webp"]);
  });

  it("keeps the old photo when an upload fails, and says why in plain words", async () => {
    await edit("image_text", { imageUrl: old });
    upload.mockRejectedValueOnce(new ApiError("Images must be 5 MB or smaller.", 422));
    await pick(photo());
    expect(toast.error).toHaveBeenLastCalledWith("Images must be 5 MB or smaller.");
    upload.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await pick(photo());
    expect(toast.error).toHaveBeenLastCalledWith("Could not upload the photo. Check your connection and try again.");
    optimize.mockRejectedValueOnce(new DOMException("The source image could not be decoded."));
    await pick(photo());
    expect(toast.error).toHaveBeenLastCalledWith("This photo could not be opened. Try another one.");
    await pick(photo("notes.pdf", "application/pdf"));
    expect(toast.error).toHaveBeenLastCalledWith("Choose a PNG, JPG or WebP photo.");
    expect(upload).toHaveBeenCalledTimes(2);
    expect(settings<"image_text">().imageUrl).toBe(old);
    expect(button("Replace photo")!.disabled).toBe(false);
  });
});

describe("Questions and answers", () => {
  const two = [{ question: "Do you gift wrap?", answer: "Yes." }, { question: "Where are you?", answer: "Kochi." }];
  const questions = () => settings<"faq">().items.map((item) => item.question);

  it("FAQ: add, edit, move and remove a question; four automatic switches", async () => {
    await edit("faq", { items: two });
    await click("Add question");
    await type("Question 3", "Do you ship abroad?");
    expect(host.textContent).toContain("Shoppers will see this once you fill in both the question and the answer.");
    await type("Answer 3", "Not yet.");
    expect(host.textContent).not.toContain("Shoppers will see this once");
    expect(settings<"faq">().items[2]).toEqual({ question: "Do you ship abroad?", answer: "Not yet." });
    await click("Move question 3 up");
    expect(questions()).toEqual(["Do you gift wrap?", "Do you ship abroad?", "Where are you?"]);
    expect(document.activeElement).toBe(button("Move question 2 up"));
    await click("Move question 2 up");
    expect(document.activeElement).toBe(button("Move question 1 down"));
    expect(button("Move question 1 up")!.disabled).toBe(true);
    expect(button("Move question 3 down")!.disabled).toBe(true);
    await click("Remove question 1");
    expect(settings<"faq">().items).toEqual(two);

    for (const label of ["Delivery charges", "Ways to pay", "How to track an order", "Returns"]) await click(label);
    expect(settings<"faq">()).toMatchObject({ autoDelivery: false, autoPayment: false, autoTracking: false, autoReturns: false });
    expect(host.querySelectorAll("[role=switch]")).toHaveLength(4);
  });

  it("moves focus to the new question, and to a neighbour after removing one", async () => {
    await edit("faq", { items: two });
    await click("Add question");
    expect(document.activeElement).toBe(byLabel("Question 3"));
    await click("Remove question 1");
    expect(document.activeElement).toBe(byLabel("Question 1"));
    await click("Remove question 2");
    expect(document.activeElement).toBe(byLabel("Question 1"));
    await click("Remove question 1");
    expect(document.activeElement).toBe(button("Add question"));
  });

  it("stops at the most questions a section can hold", async () => {
    await edit("faq", { items: Array.from({ length: MAX_FAQ_ITEMS - 1 }, () => two[0]) });
    await click("Add question");
    expect(settings<"faq">().items).toHaveLength(MAX_FAQ_ITEMS);
    expect(button("Add question")).toBeUndefined();
    expect(host.textContent).toContain(`${MAX_FAQ_ITEMS}/${MAX_FAQ_ITEMS}`);
  });
});

it("contact details: switches choose what shows, and it says where to change the details", async () => {
  await edit("contact_details");
  for (const label of ["WhatsApp", "Phone", "Email"]) await click(label);
  expect(settings<"contact_details">()).toMatchObject({ showWhatsapp: false, showPhone: false, showEmail: false, showAddress: true });
  expect(host.textContent).not.toContain("Turn on at least one");
  await click("Address");
  expect(host.textContent).toContain("Turn on at least one detail to show this section.");
  expect([...host.querySelectorAll("a")].map((item) => item.getAttribute("href"))).toEqual(["/dashboard/settings", "/dashboard/invoices/customize"]);
});

it("image with text: warns about a button shoppers won't see", async () => {
  await edit("image_text");
  await type("Button label", "Visit us");
  expect(host.textContent).toContain("Add both a label and a link to show the button.");
  await type("Button link", "javascript:alert(1)");
  expect(host.textContent).toContain("Start the link with https://, / or #.");
  expect(settings<"image_text">().ctaHref).toBe("");
  await type("Button link", "/category/lamps");
  expect(host.textContent).not.toContain("Add both a label");
  expect(host.textContent).not.toContain("Start the link with");
  await choose("#sec-image_text-side", "right");
  expect(settings<"image_text">()).toMatchObject({ side: "right", ctaLabel: "Visit us", ctaHref: "/category/lamps" });
});

it("image with text: a half-typed link stays in the field and is saved only once it works", async () => {
  await edit("image_text", { ctaLabel: "Visit us", ctaHref: "/old" });
  await type("Button link", "www.shop.com");
  await act(async () => byLabel("Button link").dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await act(async () => change({ body: "Saved." }));
  expect(byLabel<HTMLInputElement>("Button link").value).toBe("www.shop.com");
  expect(host.textContent).toContain("Start the link with https://, / or #.");
  expect(settings<"image_text">().ctaHref).toBe("/old");
  await type("Button link", "https://www.shop.com");
  expect(settings<"image_text">().ctaHref).toBe("https://www.shop.com");
  await type("Button link", "");
  expect(settings<"image_text">().ctaHref).toBe("");
  expect(byLabel<HTMLInputElement>("Button link").value).toBe("");
});

it.each([
  ["promo_banner", "Button link", "ctaHref"],
  ["promo_banner", "Image URL (optional)", "imageUrl"],
  ["countdown", "Button link", "ctaHref"],
] as const)("%s: a half-typed %s stays in the field and is saved only once it works", async (kind, label, key) => {
  await edit(kind, { [key]: "/old" });
  const saved = () => (current.settings as Record<string, unknown>)[key];
  await type(label, "www.shop.com");
  expect(host.querySelector("[role=alert]")!.textContent).toBe("Start the link with https://, / or #.");
  await act(async () => byLabel(label).dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await act(async () => change({ title: "Sale" }));
  expect(byLabel<HTMLInputElement>(label).value).toBe("www.shop.com");
  expect(saved()).toBe("/old");
  for (const value of ["https://www.shop.com/a.jpg", "/category/lamps", "#all-products", ""]) {
    await type(label, value);
    expect(host.querySelector("[role=alert]")).toBeNull();
    expect(saved()).toBe(value);
    expect((makeSection(kind, "saved", current.settings as never).settings as Record<string, unknown>)[key]).toBe(value);
  }
});

describe("Testimonials", () => {
  it("on a page, starts without reviews, and a new one has no made-up words and is kept while half-written", async () => {
    await edit("testimonials", undefined, "page");
    expect(settings<"testimonials">().items).toEqual([]);
    await click("Add review");
    expect(settings<"testimonials">().items).toEqual([{ name: "", quote: "", rating: 5, location: "" }]);
    expect(makeSection("testimonials", "saved", settings<"testimonials">()).settings.items).toEqual([{ name: "", quote: "", rating: 5, location: "" }]);
  });

  it("on home, a new review is blank too", async () => {
    await edit("testimonials");
    await click("Add review");
    expect(settings<"testimonials">().items).toEqual([{ name: "", quote: "", rating: 5, location: "" }]);
  });

  it("says why shoppers can't see the sample review, until it is replaced", async () => {
    const hidden = "This is sample text, so shoppers can't see it. Replace it with a real review.";
    await edit("testimonials", { items: [{ name: "Asha", quote: "Good lamps", rating: 4, location: "" }, { name: "Customer", quote: "Lovely quality and quick delivery!", rating: 5, location: "" }] });
    expect(host.textContent!.split(hidden)).toHaveLength(2);
    await act(async () => change({ items: [{ name: "Customer", quote: "Lovely lamps", rating: 5, location: "" }] }));
    expect(host.textContent).not.toContain(hidden);
  });
});

it("text at every field's limit is saved, not emptied", async () => {
  for (const [kind, context] of [["contact_details", "home"], ["faq", "home"], ["image_text", "home"], ["hero", "page"], ["featured_products", "page"], ["video_shopping", "home"]] as const) {
    await act(async () => root.unmount());
    root = createRoot(host);
    await edit(kind, kind === "faq" ? { items: [{ question: "", answer: "" }] } : kind === "video_shopping" ? { videos: [{ url: "https://youtu.be/x", caption: "", productIds: [] }] } : undefined, context);
    const fields = [...host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input:not([type=file]):not([type=checkbox]):not([type=search]), textarea")];
    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) {
      expect(field.maxLength, field.id).toBeGreaterThan(0);
      const value = (field.type === "url" ? "https://youtu.be/" : /-(ch|link)$/.test(field.id) ? "/" : "").padEnd(field.maxLength, "x");
      await act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(JSON.stringify(makeSection(kind as SectionType, "saved", current.settings).settings), field.id).toContain(value);
    }
  }
});

it.each(["contact_details", "faq", "image_text", "hero"] as const)("%s has a name for every control and is read-only without permission", async (kind) => {
  await render(<Editor readOnly context="page" initial={makeSection(kind, kind, kind === "faq" ? { items: [{ question: "Hi", answer: "" }] } : {})} />);
  const controls = [...host.querySelectorAll<HTMLElement>("fieldset input, fieldset textarea, fieldset select, fieldset button")];
  for (const control of controls) {
    expect(control.closest("fieldset:disabled, fieldset[disabled]"), control.outerHTML).not.toBeNull();
    const name = control.getAttribute("aria-label") || control.textContent && control.tagName === "BUTTON" || (control.id && host.querySelector(`label[for="${control.id}"]`)?.textContent);
    expect(name, control.outerHTML).toBeTruthy();
  }
});

describe("menu", () => {
  const about: StorePageLink = { slug: "about", title: "About us", showInFooter: true };
  const sale: StorePageLink = { slug: "sale", title: "Diwali sale", showInFooter: false };
  const lamps = { id: uuid(50), name: "Lamps" };
  const sent: MenuLink[] = [];
  function Menu({ links, pages, categories }: { links: MenuLink[]; pages?: StorePageLink[]; categories: EditorCategory[] }) {
    const [value, setValue] = useState(() => layoutHeaderSchema.parse({ menu: links }));
    recordHeader(value);
    return <HeaderForm header={value} sections={[]} categories={categories} pages={pages} onChange={(next) => { sent.push(...next.menu); setValue(next); }} />;
  }
  const menus = (links: MenuLink[], pages?: StorePageLink[], categories: EditorCategory[] = []) => render(<Menu links={links} pages={pages} categories={categories} />);
  const menu = (link: Partial<MenuLink>, pages?: StorePageLink[]) => menus([{ label: "About", kind: "policy", value: "shipping", ...link }], pages);
  const focus = (label: string) => act(async () => byLabel(label).focus());
  const blur = (label: string) => act(async () => byLabel(label).blur());
  beforeEach(() => { sent.length = 0; });
  const kind = () => host.querySelector<HTMLSelectElement>("#menu-0-kind")!;
  const target = () => host.querySelector<HTMLSelectElement>("#menu-0-value")!;

  it('choosing "A page" saves { kind: "url", value: "/pages/about" }', async () => {
    await menu({}, [about, sale]);
    await choose("#menu-0-kind", "page");
    expect(header.menu).toEqual([{ label: "About", kind: "url", value: "/pages/about" }]);
    expect(kind().selectedOptions[0].textContent).toBe("A page");
    await choose("#menu-0-value", "/pages/sale");
    expect(header.menu[0]).toMatchObject({ kind: "url", value: "/pages/sale" });
  });

  it.each([["Label", "Shop", "Our shop"], ["URL", "https://a.example", "https://b.example"]])("clearing the %s never sends a blank, and typing goes on as normal", async (field, before, after) => {
    await menu({ label: "Shop", kind: "url", value: "https://a.example" }, []);
    await focus(field);
    for (const text of [before.slice(0, 1), "", ...(field === "Label" ? ["  "] : [])]) await type(field, text);
    expect(byLabel<HTMLInputElement>(field).value.trim()).toBe("");
    await type(field, after);
    await blur(field);
    expect(byLabel<HTMLInputElement>(field).value).toBe(after);
    expect(header.menu[0]).toEqual({ kind: "url", label: field === "Label" ? after : "Shop", value: field === "URL" ? after : "https://a.example" });
    expect(sent.every((link) => link.label.trim() && link.value.trim())).toBe(true);
  });

  it.each(["Label", "URL"])("leaving a cleared %s brings back what was there, not its last letter", async (field) => {
    const link: MenuLink = { label: "Shop", kind: "url", value: "https://a.example" };
    await menu(link, []);
    await focus(field);
    await type(field, "h");
    await type(field, "");
    await blur(field);
    expect(byLabel<HTMLInputElement>(field).value).toBe(field === "Label" ? "Shop" : "https://a.example");
    expect(header.menu).toEqual([link]);
  });

  it("choices with nothing to pick are disabled, unless the link already uses them", async () => {
    await menus([{ label: "Shipping", kind: "policy", value: "shipping" }, { label: "Lamps", kind: "category", value: uuid(9) }], []);
    const options = (index: number) => Object.fromEntries([...host.querySelector<HTMLSelectElement>(`#menu-${index}-kind`)!.options].map((item) => [item.value, [item.textContent, item.disabled]]));
    expect(options(0)).toMatchObject({ category: ["A category (Add a category first)", true], section: ["A home page section (Show a section first)", true], policy: ["A policy page", false], url: ["A web link", false] });
    expect(options(1)).toMatchObject({ category: ["A category", false], section: ["A home page section (Show a section first)", true] });
  });

  it("Add link never starts blank", async () => {
    await menus([], [], [{ id: uuid(50), name: "   " }]);
    await click("Add link");
    expect(header.menu).toEqual([{ label: "Shipping", kind: "policy", value: "shipping" }]);
    await render(null);
    await menus([], [], [{ id: uuid(50), name: `${" ".repeat(40)}Lamps` }]);
    await click("Add link");
    expect(header.menu).toEqual([{ label: "Lamps", kind: "category", value: uuid(50) }]);
  });

  it("the label follows the page title until the merchant types one", async () => {
    const long: StorePageLink = { slug: "long", title: "Everything about our workshop and team", showInFooter: false };
    await menus([], [about, sale, long], [lamps]);
    await click("Add link");
    await choose("#menu-0-kind", "page");
    expect(header.menu[0]).toEqual({ label: "About us", kind: "url", value: "/pages/about" });
    await focus("Label");
    await type("Label", "");
    await blur("Label");
    await choose("#menu-0-value", "/pages/sale");
    expect(header.menu[0].label).toBe("Diwali sale");
    await choose("#menu-0-value", "/pages/long");
    expect(header.menu[0].label).toBe("Everything about our workshop");
    await focus("Label");
    await type("Label", "Offers");
    await blur("Label");
    await choose("#menu-0-value", "/pages/about");
    expect(header.menu[0]).toEqual({ label: "Offers", kind: "url", value: "/pages/about" });
  });

  it("makes no claim about pages while their list is unknown", async () => {
    await menu({ kind: "url", value: "/pages/sale" }, undefined);
    expect(kind().value).toBe("page");
    expect(target().selectedOptions[0].textContent).toBe("/pages/sale");
    expect(host.textContent).not.toMatch(/not live|hidden from shoppers/);
    await render(null);
    await menu({}, undefined);
    const option = [...kind().options].find((item) => item.value === "page")!;
    expect(option.disabled).toBe(true);
    expect(option.textContent).toBe("A page (Your pages could not be loaded)");
  });

  it("removing a link while its address is being typed does not affect the next one", async () => {
    await menus([{ label: "One", kind: "url", value: "https://a.example" }, { label: "Two", kind: "url", value: "/pages/about" }], [about]);
    await act(async () => host.querySelector("#menu-0-url")!.dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
    await type("URL", "");
    await click("Remove link 1");
    expect(byLabel<HTMLInputElement>("Label").value).toBe("Two");
    expect(kind().value).toBe("page");
    expect(target().value).toBe("/pages/about");
  });

  it('reopening shows "A page" selected', async () => {
    await menu({ kind: "url", value: "/pages/sale" }, [about, sale]);
    expect(kind().value).toBe("page");
    expect(target().selectedOptions[0].textContent).toBe("Diwali sale");
    expect(host.textContent).not.toContain("hidden from shoppers");
  });

  it('with no live pages the choice says "Publish a page first" and cannot be picked', async () => {
    await menu({}, []);
    const option = [...kind().options].find((item) => item.value === "page")!;
    expect(option.textContent).toBe("A page (Publish a page first)");
    expect(option.disabled).toBe(true);
  });

  it.each([[[about]], [[]]])("keeps a link to a page that is no longer live and says shoppers don't see it (live pages: %j)", async (pages) => {
    await menu({ kind: "url", value: "/pages/sale" }, pages);
    expect(kind().value).toBe("page");
    expect(target().value).toBe("/pages/sale");
    expect(target().selectedOptions[0].textContent).toBe("/pages/sale (not live)");
    expect(host.textContent).toContain("This page is not live, so this link is hidden from shoppers.");
    await type("Label", "Sale");
    expect(header.menu).toEqual([{ label: "Sale", kind: "url", value: "/pages/sale" }]);
  });

  it("does not switch while a web link is being typed", async () => {
    await menu({ kind: "url", value: "https://example.com" }, [about]);
    const field = byLabel<HTMLInputElement>("URL");
    await act(async () => field.focus());
    await type("URL", "/pages/a");
    expect(byLabel("URL")).toBe(field);
    expect(document.activeElement).toBe(field);
    await type("URL", "/pages/about");
    await act(async () => field.blur());
    expect(kind().value).toBe("page");
    expect(target().value).toBe("/pages/about");
  });
});
