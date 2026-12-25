/**
 * What a premium section can show shoppers: rows are saved half-written, so the store leaves out the unfinished ones,
 * and some sections fall back to the store's own products. The live store and the dashboard preview both pick from here.
 * Client-safe. Imports only types from schema.ts, so the two files can never depend on each other in a circle.
 */
import type { LayoutSection, SectionType } from "./schema";

/** The festive countdown's words when the seller has not set any, and after its end date. */
export const FESTIVE_TEXT = { title: "Festive picks are here", ctaLabel: "Shop now" } as const;

/** Every title the premium layouts supply, by section, so that it can be told from the seller's own when another design comes. */
export const PREMIUM_TITLES: Partial<Record<SectionType, string[]>> = {
  featured_products: ["New arrivals", "New in", "The collection", "More from the store", "More to explore", "Festive picks"],
  tile_mosaic: ["Explore the store", "Pick a gift"],
  shop_look: ["Shop this room"],
  countdown: [FESTIVE_TEXT.title],
};

const SAMPLE_REVIEW = { name: "Customer", quote: "Lovely quality and quick delivery!" };

const filled = (value: string) => value.trim() !== "";

/** The review that "Add review" used to fill in, which no customer wrote. */
export function isSampleReview(item: { name: string; quote: string }): boolean {
  return item.name === SAMPLE_REVIEW.name && item.quote === SAMPLE_REVIEW.quote;
}

export function completeTestimonials<T extends { name: string; quote: string }>(items: T[]): T[] {
  return items.filter((item) => filled(item.name) && filled(item.quote) && !isSampleReview(item));
}

/** Steps with a photo and a title. The section needs at least 2 of them to show. */
export function completeSteps<T extends { imageUrl: string; title: string }>(steps: T[]): T[] {
  return steps.filter((step) => filled(step.imageUrl) && filled(step.title));
}

export function completeTiles<T extends { imageUrl: string; label: string }>(tiles: T[]): T[] {
  return tiles.filter((tile) => filled(tile.imageUrl) && filled(tile.label));
}

/** Key of the automatic products in store.sectionProducts. */
export const AUTO_PRODUCTS = "auto";
/** The newest cards every store loads. Automatic products come from these, so they need no query of their own. */
export const NEWEST_CARDS = 12;

/** Whether a visible section can fall back to products. `featuredCount` is how many featured picks shoppers can see, `found` the products each section got. */
export function needsAutoProducts(sections: LayoutSection[], featuredCount: number, found: Record<string, unknown[]> = {}): boolean {
  return sections.some((section) => {
    if (!section.visible) return false;
    switch (section.type) {
      case "hero":
        return ["moving", "duo"].includes((section as LayoutSection<"hero">).settings.style);
      case "photo_strip":
        return !(section as LayoutSection<"photo_strip">).settings.photos.some((photo) => filled(photo.url));
      case "product_spotlight":
        return !(section as LayoutSection<"product_spotlight">).settings.productId || found[section.id]?.length === 0;
      case "tile_mosaic":
        return !completeTiles((section as LayoutSection<"tile_mosaic">).settings.tiles).length;
      case "featured_products":
        return (section as LayoutSection<"featured_products">).settings.autoFill && !featuredCount;
      default:
        return false;
    }
  });
}

/** Those with a photo, in order. Pass products newest first. */
export function pickAutoProducts<T extends { imageUrls: string[] }>(newest: T[], limit = 10): T[] {
  return newest.filter((product) => product.imageUrls.length).slice(0, limit);
}

/** Section products with the automatic ones added when a section needs them. A page has its own featured list; the home page uses the store's. */
export function withAutoProducts<T extends { imageUrls: string[] }>(
  sectionProducts: Record<string, T[]>,
  { sections, isPage, featured, newest }: { sections: LayoutSection[]; isPage: boolean; featured: T[]; newest: T[] }
): Record<string, T[]> {
  const list = sections.find((section) => section.visible && section.type === "featured_products");
  const picks = isPage ? (list && sectionProducts[list.id]) ?? [] : featured;
  if (!needsAutoProducts(sections, picks.length, sectionProducts)) return sectionProducts;
  return { ...sectionProducts, [AUTO_PRODUCTS]: pickAutoProducts(newest.slice(0, NEWEST_CARDS)) };
}

type PicturedCategory = { id: string; imageUrl?: string | null };
/** Keeps the category photo read small, whatever the store has. */
const MAX_CATEGORY_PHOTOS = 100;

export function categoriesWithoutImage(categories: PicturedCategory[]): string[] {
  return categories.filter((category) => !category.imageUrl).slice(0, MAX_CATEGORY_PHOTOS).map((category) => category.id);
}

/** Gives categories without an image the photo of a product. `productsIn` lists a category's products, newest first. */
export function withCategoryPhotos<T extends PicturedCategory>(
  categories: T[],
  productsIn: (categoryId: string) => Array<{ imageUrls: string[] }>
): Array<T & { photoUrl?: string }> {
  const missing = new Set(categoriesWithoutImage(categories));
  return categories.map((category) => {
    const [product] = missing.has(category.id) ? pickAutoProducts(productsIn(category.id), 1) : [];
    return product ? { ...category, photoUrl: product.imageUrls[0] } : category;
  });
}
