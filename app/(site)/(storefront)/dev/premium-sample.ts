import type { StorePayload } from "@/components/storefront/store-types";
import { withAutoProducts } from "@/modules/storefront/layout/premium";
import { linkedSectionProducts, makeSection, type LayoutSection, type StoreLayout } from "@/modules/storefront/layout/schema";

/** The mockup's photos, in all shapes. */
const PHOTO = {
  mint: "1583391733956-3750e0ff4e8b", blue: "1610030469983-98e550d6193c", rani: "1617627143750-d86bc21e42bb", white: "1558769132-cb1aea458c5e", rack: "1490481651871-ab68de25d43d", shop: "1445205170230-053b83016050",
  chain: "1599643478518-a784e5dc4c8f", ring: "1605100804763-247f67b3557e", band: "1611591437281-460bfbe1220a", pearls: "1515562141207-7a88fb7ce338", earrings: "1535632066927-ab7c9ab60908",
  chair: "1586023492125-27b2c045efd7", sofa: "1555041469-a586c61ea9bc", lamp: "1524758631624-e2822e304c36", frames: "1513519245088-0e12902e5a38", room: "1616046229478-9901c5536a45",
  lounge: "1618220179428-22790b461013", oxblood: "1483985988355-763728e1935b", trouser: "1509631179647-0177331693ae", bottle: "1608571423902-eed4a5ad8108",
};
type Name = keyof typeof PHOTO;
const url = (name: Name) => `/dev/fixture-photo/${PHOTO[name]}`;
export const samplePhotoUrls = (Object.keys(PHOTO) as Name[]).map(url);
const photo = (name: Name, href = "") => ({ url: url(name), alt: "", href });
const step = (name: Name, title: string, body: string) => ({ imageUrl: url(name), imageAlt: "", title, body });
const tile = (name: Name, label: string, href = "/category/home") => ({ imageUrl: url(name), imageAlt: "", label, href });

/** Fixture product ids are not UUIDs, which makeSection would take out. */
const settle = (type: "product_spotlight" | "shop_look", id: string, settings: object): LayoutSection => {
  const section = makeSection(type, id);
  return { ...section, settings: { ...section.settings, ...settings } };
};

const SAMPLES: Record<string, () => LayoutSection[]> = {
  cinema: () => [
    makeSection("hero", "hero", { style: "moving", title: "Woven to be worn", subtitle: "Handloom silks for weddings, festivals and every day in between.", ctaLabel: "Shop sarees", photos: [photo("rani"), photo("blue"), photo("mint")] }),
    makeSection("scrolling_words", "words", { words: ["Silk", "Zari", "Cotton", "Handloom"] }),
    makeSection("tile_mosaic", "tiles", { title: "Shop by occasion", tiles: [tile("mint", "Haldi mornings"), tile("blue", "Reception"), tile("rani", "Temple visits"), tile("rack", "Everyday cotton")] }),
    makeSection("photo_strip", "strip", { photos: [photo("rani"), photo("white", "/category/apparel"), photo("blue"), photo("shop"), photo("mint"), photo("rack")] }),
  ],
  maison: () => [
    makeSection("hero", "hero", { style: "duo", title: "Made slowly. Kept forever.", subtitle: "Fine jewellery finished by hand, one piece at a time.", ctaLabel: "See the collection", photos: [photo("chain"), photo("ring")] }),
    makeSection("story_steps", "story", { steps: [step("pearls", "It starts with a link", "Each chain is joined and checked by one pair of hands."), step("ring", "Then the stone", "Set low, so it catches light and not your sleeve."), step("earrings", "Then the box", "Packed ready to give, with a note in your words.")] }),
    makeSection("scrolling_words", "words", { words: ["Pearl", "Gold", "Sapphire"] }),
    makeSection("tile_mosaic", "tiles", { title: "The collection", tiles: [tile("pearls", "Pearls"), tile("band", "Rings"), tile("earrings", "Earrings")] }),
    makeSection("photo_strip", "strip", { title: "In our hands", photos: [photo("chain"), photo("band"), photo("pearls")] }),
  ],
  living: () => [makeSection("tile_mosaic", "tiles", { tiles: [tile("room", "Rooms that feel lived in"), tile("chair", "Reading corners"), tile("sofa", "Sofas"), tile("lamp", "Work from home")] }),
    settle("shop_look", "look", { imageUrl: url("lounge"), points: [{ id: "a", x: 78, y: 82, productId: "p2" }, { id: "b", x: 46, y: 70, productId: "block-print-tee-1" }, { id: "c", x: 16, y: 80, productId: "p4" }] }),
    makeSection("before_after", "compare", { title: "See the difference it makes", beforeUrl: url("lounge"), afterUrl: url("sofa") }), makeSection("photo_strip", "strip")],
  utsav: () => [
    makeSection("countdown", "festive", { style: "festive", title: "The big festive sale", body: "Gift hampers packed and posted anywhere in India.", ctaLabel: "Shop the sale", endsAt: new Date(Date.now() + 2.6 * 86_400_000).toISOString(), endsAtAuto: false }),
    makeSection("tile_mosaic", "tiles", { title: "Pick a gift", tiles: [tile("rani", "For her"), tile("ring", "Jewellery"), tile("bottle", "Beauty boxes")] }),
  ],
  /** Product sections. Products are picked by their place in the fixture's list, see linked(). */
  spotlight: () => [
    settle("product_spotlight", "spot", { title: "One bottle. Your whole routine.", body: "A light face oil for morning and night. Six ingredients, nothing hidden.", imageUrl: url("bottle"), productId: "p1" }),
    makeSection("scrolling_words", "words", { words: ["Six ingredients", "nothing hidden"] }),
    makeSection("story_steps", "story", { title: "How it works", steps: [step("bottle", "Three drops", "Warm them between your palms."), step("white", "Press, don’t rub", "Work from the centre of your face outwards."), step("chair", "Done", "Leave it for a minute before sunscreen.")] }),
    settle("product_spotlight", "plain", { productId: "p2" }),
    settle("product_spotlight", "options", { title: "Handcrafted for commandments", productId: "block-print-tee-1" }),
    settle("product_spotlight", "soldout", { title: "Back soon", productId: "p4" }),
  ],
  runway: () => [
    makeSection("scrolling_words", "words", { words: ["Drop 07", "is live"] }),
    makeSection("featured_products", "featured", { title: "", display: "tall", autoFill: true }),
    settle("shop_look", "look", { imageUrl: url("oxblood"), points: [{ id: "", x: 52, y: 62, productId: "p1" }, { id: "", x: 62, y: 32, productId: "p3" }] }),
    makeSection("photo_strip", "strip", { photos: [photo("trouser"), photo("white"), photo("rack"), photo("oxblood"), photo("shop")] }),
  ],
  room: () => [
    settle("shop_look", "look", { title: "Shop this room", imageUrl: url("lounge"), points: [{ id: "a", x: 78, y: 82, productId: "p2" }, { id: "b", x: 46, y: 70, productId: "block-print-tee-1" }, { id: "c", x: 16, y: 80, productId: "p4" }, { id: "d", x: 0, y: 0, productId: "p1" }, { id: "e", x: 100, y: 100, productId: "p3" }] }),
    makeSection("featured_products", "featured", { title: "Loved right now", display: "tall", autoFill: true }),
  ],
  /** One of each section that a layout can leave to the seller. */
  full: () => {
    const first = new Map<string, LayoutSection>();
    for (const name of ["cinema", "maison", "living", "utsav", "spotlight", "runway"]) for (const section of SAMPLES[name]()) if (!first.has(section.type)) first.set(section.type, section);
    return [...first.values()];
  },
  /** Nothing set by the seller. */
  none: () => [],
  auto: () => [makeSection("hero", "hero", { style: "moving" }), makeSection("scrolling_words", "words"), makeSection("product_spotlight", "spot"), makeSection("tile_mosaic", "tiles"), makeSection("photo_strip", "strip")],
};

/** Dev-only. One of each premium section for looking at their settings: some empty, some half-filled. */
export const premiumForms = (productIds: string[]): LayoutSection[] => [
  makeSection("hero", "hero", { style: "moving", title: "Woven to be worn", photos: [photo("rani"), photo("blue")] }),
  makeSection("photo_strip", "strip", { photos: [photo("rani"), photo("white", "/category/apparel")] }),
  makeSection("scrolling_words", "words", { words: ["Silk", "Zari"] }),
  makeSection("product_spotlight", "spot", { productRemoved: true, title: "One bottle. Your whole routine.", body: "Six ingredients." }),
  makeSection("before_after", "compare", { beforeUrl: url("lounge") }),
  makeSection("shop_look", "look", { imageUrl: url("lounge"), points: [{ id: "", x: 78, y: 82, productId: productIds[1] }, { id: "", x: 46, y: 70, productId: null }] }),
  makeSection("tile_mosaic", "tiles", { tiles: [tile("room", "Living room"), tile("chair", "")] }),
  makeSection("story_steps", "story"),
  makeSection("countdown", "festive", { style: "festive" }),
  makeSection("featured_products", "featured", { display: "tall", autoFill: true }),
  makeSection("catalog", "catalog"),
];

/** A layout is normalized when it is applied, which takes out the fixture's product ids unless they are UUIDs. */
function withUuids<T>(value: T, ids: string[]): T {
  const uuids = new Map(ids.map((id, index) => [id, `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`]));
  return JSON.parse(JSON.stringify(value), (_, held) => (typeof held === "string" ? uuids.get(held) ?? held : held)) as T;
}

/** Dev-only. Puts photos on the fixture's products and shows the premium sections of one mockup layout, or null. `count` limits the products, `ends` is the festive end date in seconds from now, or "none". `arrange` applies a layout to those sections. `fill` adds one of each section that the mockup lacks. */
export function withPremiumSample<T extends StorePayload>(store: T, name: string | undefined, photos: boolean, count?: number, ends?: string, arrange?: (layout: StoreLayout) => StoreLayout, fill = false): T | null {
  const own = name ? SAMPLES[name]?.() : undefined;
  if (!own || !store.layout) return null;
  const sections = fill ? [...own, ...SAMPLES.full().filter(({ type }) => !own.some((section) => section.type === type))] : own;
  const names = Object.keys(PHOTO) as Name[];
  const listed = store.products.items.slice(0, count).map((product, index) => ({ ...product, imageUrls: photos ? [url(names[index % names.length])] : [] }));
  const endsAt = ends === "none" ? null : ends ? new Date(Date.now() + Number(ends) * 1000).toISOString() : undefined;
  const dated = endsAt === undefined ? sections : sections.map((section) => (section.type === "countdown" ? { ...section, settings: { ...section.settings, endsAt, endsAtAuto: false } as LayoutSection["settings"] } : section));
  const written = [...dated, makeSection("catalog", "catalog")];
  const ids = listed.flatMap((product) => [product.id, ...(product.group?.variantIds ?? [])]);
  const items = arrange ? withUuids(listed, ids) : listed;
  const layout = arrange ? arrange({ ...store.layout, sections: withUuids(written, ids) }) : { ...store.layout, sections: written };
  const all = layout.sections;
  return {
    ...store,
    products: { ...store.products, items, featured: [] },
    layout,
    accentColor: layout.tokens.accent,
    sectionProducts: withAutoProducts(linkedSectionProducts({ sections: all }, (id) => items.find((item) => item.id === id)), { sections: all, isPage: false, featured: [], newest: items }),
  };
}
