// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/hooks/use-api";
import { HeaderForm, SectionSettingsForm } from "@/components/store-builder/section-editors";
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
    expect(styles()).toEqual(["covers", "intro", "split", "statement", "profile"]);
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
  await type("Button link", "/category/lamps");
  expect(host.textContent).not.toContain("Add both a label");
  await choose("#sec-image_text-side", "right");
  expect(settings<"image_text">()).toMatchObject({ side: "right", ctaLabel: "Visit us", ctaHref: "/category/lamps" });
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
  function Menu({ link, pages }: { link: MenuLink; pages: StorePageLink[] }) {
    const [value, setValue] = useState(() => layoutHeaderSchema.parse({ menu: [link] }));
    recordHeader(value);
    return <HeaderForm header={value} sections={[]} categories={[]} pages={pages} onChange={setValue} />;
  }
  const menu = (link: Partial<MenuLink>, pages: StorePageLink[]) => render(<Menu link={{ label: "About", kind: "policy", value: "shipping", ...link }} pages={pages} />);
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
