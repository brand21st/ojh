import { completeSteps, completeTiles } from "@/modules/storefront/layout/premium";
import { PREMIUM_ROW_LIMITS as LIMITS, type LayoutSection } from "@/modules/storefront/layout/schema";
import { cardName } from "@/modules/storefront/variants";
import type { ActionTarget } from "./store-sections";
import type { StoreCategory, StoreProduct } from "./store-types";

/**
 * What each premium section shows. Every store has this, to know which sections are empty.
 * How they look is loaded only by the stores that use them (store-parts.tsx).
 */

export type Photo = { url: string; alt: string };
export type LinkedPhoto = Photo & { to?: ActionTarget; /** Names the link. */ label: string };
export type Tile = LinkedPhoto;

/** Turns what a photo is of into where it leads. */
export type PhotoLinks = { seller: (href: string) => ActionTarget | undefined; category: (category: StoreCategory) => ActionTarget; product: (product: StoreProduct) => ActionTarget };

export const MIN_STRIP_PHOTOS = 3;
export const MIN_TILES = 2;

export const withPhoto = <T extends { url: string }>(photos: T[]) => photos.filter((photo) => photo.url && !photo.url.startsWith("#"));

const productPhotos = (products: StoreProduct[], links: PhotoLinks, max: number): LinkedPhoto[] =>
  products.filter((product) => product.imageUrls[0]).slice(0, max).map((product) => ({ url: product.imageUrls[0], alt: "", label: cardName(product), to: links.product(product) }));

export function heroPhotos(settings: LayoutSection<"hero">["settings"], products: StoreProduct[]): Photo[] {
  const own = withPhoto(settings.photos);
  const photos = own.length ? own : products.filter((product) => product.imageUrls[0]).map((product) => ({ url: product.imageUrls[0], alt: "" }));
  return [...new Map(photos.map((photo) => [photo.url, photo])).values()].slice(0, LIMITS.heroPhotos);
}

/** Empty when there are too few to show. */
export function stripPhotos({ settings }: LayoutSection<"photo_strip">, products: StoreProduct[], links: PhotoLinks): LinkedPhoto[] {
  const own = withPhoto(settings.photos).map(({ url, alt, href }, index) => ({ url, alt, label: alt || `Photo ${index + 1}`, to: links.seller(href) }));
  const photos = own.length ? own : productPhotos(products, links, LIMITS.stripPhotos);
  return photos.length < MIN_STRIP_PHOTOS ? [] : photos;
}

export function shownWords({ settings }: LayoutSection<"scrolling_words">, categories: StoreCategory[]): string[] {
  const own = settings.words.filter((word) => word.trim());
  return own.length || categories.length < 2 ? own : categories.slice(0, LIMITS.words).map((category) => category.name);
}

/** Empty when there are too few to show. */
export function mosaicTiles({ settings }: LayoutSection<"tile_mosaic">, categories: StoreCategory[], products: StoreProduct[], links: PhotoLinks): Tile[] {
  const own = completeTiles(settings.tiles).map((tile) => ({ url: tile.imageUrl, alt: tile.imageAlt, label: tile.label, to: links.seller(tile.href) }));
  const ofCategories = categories.flatMap((category) => {
    const url = category.imageUrl || category.photoUrl;
    return url ? [{ url, alt: "", label: category.name, to: links.category(category) }] : [];
  }).slice(0, LIMITS.tiles);
  const tiles = own.length ? own : ofCategories.length >= MIN_TILES ? ofCategories : productPhotos(products, links, LIMITS.tiles);
  return tiles.length < MIN_TILES ? [] : tiles;
}

/* ---------- Products ---------- */

/** What the store does with a product, the same as on its tiles. */
export type ProductActions = { link: (product: StoreProduct) => ActionTarget; quantity: (product: StoreProduct) => number; onAdd: (product: StoreProduct) => void; onDecrease: (product: StoreProduct) => void };

export type Spotlight = { product: StoreProduct; title: string; body: string; /** The first that loads is shown. */ photos: Photo[] };

/** `linked` are the section's own products. Null when there is nothing to show. */
export function spotlightOf({ settings }: LayoutSection<"product_spotlight">, linked: StoreProduct[], featured: StoreProduct[], newest: StoreProduct[]): Spotlight | null {
  const chosen = linked.find((product) => product.id === settings.productId);
  const product = chosen ?? featured[0] ?? newest[0];
  if (!product) return null;
  // What the seller wrote and showed was about the product that is gone.
  const words = !chosen && (settings.productId || settings.productRemoved) ? { title: "", body: "", imageUrl: "", imageAlt: "" } : settings;
  return {
    product,
    title: words.title,
    body: words.body,
    photos: withPhoto([{ url: words.imageUrl, alt: words.imageAlt }, { url: product.imageUrls[0] ?? "", alt: "" }]),
  };
}

export type LookPoint = { x: number; y: number; product: StoreProduct };

/** The points whose product is in the store. Empty without a photo. */
export function lookPoints({ settings }: LayoutSection<"shop_look">, linked: StoreProduct[]): LookPoint[] {
  if (!withPhoto([{ url: settings.imageUrl }]).length) return [];
  return settings.points.flatMap(({ x, y, productId }) => {
    const product = linked.find((one) => one.id === productId);
    return product ? [{ x, y, product }] : [];
  });
}

/* ---------- Stories ---------- */

export type Side = Photo & { label: string };
export type Step = Photo & { title: string; body: string };

export const MIN_STEPS = 2;

/** The before and the after photo, or none unless both are there. */
export function comparedPhotos({ settings }: LayoutSection<"before_after">): Side[] {
  const sides = withPhoto([
    { url: settings.beforeUrl, alt: settings.beforeAlt, label: settings.beforeLabel },
    { url: settings.afterUrl, alt: settings.afterAlt, label: settings.afterLabel },
  ]);
  return sides.length < 2 ? [] : sides;
}

/** Empty when there are too few to show. */
export function storySteps({ settings }: LayoutSection<"story_steps">): Step[] {
  const steps = withPhoto(completeSteps(settings.steps).map(({ imageUrl, imageAlt, title, body }) => ({ url: imageUrl, alt: imageAlt, title, body })));
  return steps.length < MIN_STEPS ? [] : steps;
}
