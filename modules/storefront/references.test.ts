import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSection, type LayoutSection } from "./layout/schema";
import { assertOwnPhotos, sectionReferences, withoutMissing } from "./references";

const ORG = "50000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "50000000-0000-4000-8000-00000000000b";
const uuid = (n: number) => `70000000-0000-4000-8000-00000000000${n}`;
const point = (id: string, productId: string | null) => ({ id, x: 25, y: 75, productId });

describe("the products and categories sections point at", () => {
  const sections = [
    makeSection("featured_products", "featured", { productIds: [uuid(1)] }),
    makeSection("video_shopping", "video", { videos: [{ url: "https://youtu.be/x", caption: "", productIds: [uuid(2)] }] }),
    makeSection("product_spotlight", "spotlight", { productId: uuid(3) }),
    makeSection("shop_look", "look", { points: [point("a", uuid(4)), point("b", null)] }),
    makeSection("collection", "collection", { categoryId: uuid(5) }),
    makeSection("category_grid", "grid", { categoryIds: [uuid(6)] }),
  ];

  it("are all found, in hidden sections too", () => {
    expect(sectionReferences(sections.map((section) => ({ ...section, visible: false })))).toEqual({
      productIds: new Set([uuid(1), uuid(2), uuid(3), uuid(4)]),
      categoryIds: new Set([uuid(5), uuid(6)]),
    });
    expect(sectionReferences([makeSection("product_spotlight"), makeSection("collection")])).toEqual({ productIds: new Set(), categoryIds: new Set() });
  });

  it("are taken out when missing, and stay when owned", () => {
    const own = { products: new Set([1, 2, 3, 4].map(uuid)), categories: new Set([5, 6].map(uuid)) };
    expect(withoutMissing(sections, own)).toEqual(sections);
    const cleaned = withoutMissing(sections, { products: new Set(), categories: new Set() });
    expect(sectionReferences(cleaned)).toEqual({ productIds: new Set(), categoryIds: new Set() });
    expect(cleaned.find((section) => section.id === "spotlight")?.settings).toMatchObject({ productId: null, productRemoved: true });
    expect(cleaned.find((section) => section.id === "look")?.settings).toMatchObject({ points: [point("a", null), point("b", null)] });
  });
});

it("a spotlight remembers that its product was removed until another one is chosen", () => {
  const none = { products: new Set<string>(), categories: new Set<string>() };
  const clean = (over: object, own = none) => withoutMissing([makeSection("product_spotlight", "a", over)], own)[0].settings;
  const removed = clean({ productId: uuid(1), title: "One bottle", body: "Six ingredients" });
  expect(removed).toMatchObject({ productId: null, productRemoved: true, title: "One bottle", body: "Six ingredients" });
  expect(clean(removed)).toEqual(removed);
  expect(clean({ title: "New in" })).toMatchObject({ productId: null, productRemoved: false });
  expect(clean({ ...removed, productId: uuid(2) }, { ...none, products: new Set([uuid(2)]) })).toMatchObject({ productId: uuid(2), productRemoved: false });
});

describe("photos in the new sections", () => {
  const base = "https://proj.supabase.co/storage/v1/object/public/product-images";
  const refused = "Upload this photo to your store first.";
  const own = `${base}/${ORG}/storefront/page-1.jpg`;
  const strip = (...urls: string[]) => makeSection("photo_strip", "a", { photos: urls.map((url) => ({ url, alt: "", href: "" })) });
  const check = (...sections: LayoutSection[]) => () => assertOwnPhotos(sections, ORG);

  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co/"));
  afterEach(() => vi.unstubAllEnvs());

  it("can be uploads, product photos or empty", () => {
    expect(check(strip(own, `${base}/${ORG}/${uuid(1)}/1766650000000-ab12cd34.webp?v=1`, ""))).not.toThrow();
  });

  it("names the section to look in: its heading, or else its kind", () => {
    const other = "https://example.com/a.jpg";
    expect(check(strip(own), makeSection("shop_look", "b", { title: "Shop this room", imageUrl: other }))).toThrow("Upload this photo to your store first. It is in the section “Shop this room”.");
    expect(check(strip(other))).toThrow("It is in the section “Scrolling photo strip”.");
  });

  it.each([
    ["another site", "https://example.com/a.jpg"],
    ["another store", `${base}/${OTHER_ORG}/storefront/a.jpg`],
    ["another project", own.replace("proj.", "other.")],
    ["a host that only starts like ours", own.replace("supabase.co", "supabase.co.evil.example")],
    ["another bucket", own.replace("product-images", "invoices")],
    ["a path without a host", own.replace("https://proj.supabase.co", "")],
    ["our path inside another address", `https://example.com/?u=${own}`],
    ["dots", `${base}/${ORG}/../${OTHER_ORG}/a.jpg`],
    ["encoded dots", `${base}/${ORG}/%2e%2e/${OTHER_ORG}/a.jpg`],
    ["an encoded slash", `${base}/${ORG}/..%2F${OTHER_ORG}/a.jpg`],
    ["an encoded slash without dots", `${base}/${ORG}/storefront%2fa.jpg`],
    ["a twice-encoded slash", `${base}/${ORG}/storefront%252fa.jpg`],
    ["a backslash", `${base}/${ORG}/.\\.\\${OTHER_ORG}/a.jpg`],
    ["a tab between dots", `${base}/${ORG}/.\t./${OTHER_ORG}/a.jpg`],
    ["the folder itself", `${base}/${ORG}/`],
  ])("are refused from %s", (_name, url) => {
    expect(check(strip(own, url))).toThrow(refused);
  });

  it("are checked in every new section and in the hero's photos, even when hidden", () => {
    const imageUrl = "https://example.com/a.jpg";
    const sections = [
      strip(imageUrl),
      makeSection("product_spotlight", "a", { imageUrl }),
      makeSection("before_after", "a", { beforeUrl: imageUrl }),
      makeSection("before_after", "a", { afterUrl: imageUrl }),
      makeSection("shop_look", "a", { imageUrl }),
      makeSection("tile_mosaic", "a", { tiles: [{ imageUrl, imageAlt: "", label: "", href: "" }] }),
      makeSection("story_steps", "a", { steps: [{ imageUrl, imageAlt: "", title: "", body: "" }] }),
      makeSection("hero", "a", { photos: [{ url: imageUrl, alt: "" }] }),
    ];
    for (const section of sections) expect(check({ ...section, visible: false }), section.type).toThrow(refused);
  });

  it("are not checked in the sections that came before", () => {
    const imageUrl = "https://example.com/a.jpg";
    expect(check(makeSection("hero", "a", { imageUrl }), makeSection("promo_banner", "b", { imageUrl }), makeSection("image_text", "c", { imageUrl }))).not.toThrow();
  });
});
