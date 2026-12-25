import { AUTO_PRODUCTS, completeTiles } from "@/modules/storefront/layout/premium";
import type { LayoutSection } from "@/modules/storefront/layout/schema";
import { cardIds } from "@/modules/storefront/variants";
import { MIN_TILES, mosaicTiles, shownWords, stripPhotos, withPhoto, type PhotoLinks } from "./premium-photo-sections";
import { lookPoints, spotlightOf } from "./premium-product-sections";
import { comparedPhotos, storySteps } from "./premium-story-sections";
import type { StorePayload, StoreProduct } from "./store-types";

/** The products the seller picked for the home page. */
export function homeFeatured(store: StorePayload): StoreProduct[] {
  return (store.products.featured ?? store.products.items.filter((product) => store.featuredProductIds.includes(product.id))).slice(0, 10);
}

/** Whether there is anything to show does not depend on where photos lead. */
const NO_LINKS: PhotoLinks = { seller: () => undefined, category: () => ({ href: "" }), product: () => ({ href: "" }) };

/** What the sections of a page that find their own products and photos show. */
export function sectionContent(store: StorePayload, sections: LayoutSection[], featured: StoreProduct[]) {
  const auto = store.sectionProducts?.[AUTO_PRODUCTS] ?? [];
  const linked = (section: LayoutSection) => store.sectionProducts?.[section.id] ?? [];
  const spotlight = (section: LayoutSection<"product_spotlight">) => spotlightOf(section, linked(section), featured, auto);
  /** What a featured list picks from: the featured products, or automatic ones when there are none. */
  const candidates = ({ settings }: LayoutSection<"featured_products">) => (featured.length || !settings.autoFill ? featured : auto);
  /** Under a spotlight, the products beside the one it shows. */
  const featuredItems = (section: LayoutSection<"featured_products">) => {
    const above = sections.slice(0, sections.indexOf(section)).filter((one): one is LayoutSection<"product_spotlight"> => one.visible && one.type === "product_spotlight");
    const spotlit = new Set(above.map((one) => spotlight(one)?.product.id));
    return candidates(section).filter((product) => !cardIds(product).some((id) => spotlit.has(id)));
  };
  /** Whether shoppers see nothing of a premium section or of featured products. False for every other type. */
  const isEmpty = (section: LayoutSection): boolean => {
    switch (section.type) {
      case "photo_strip": return !stripPhotos(section as LayoutSection<"photo_strip">, auto, NO_LINKS).length;
      case "tile_mosaic": return !mosaicTiles(section as LayoutSection<"tile_mosaic">, store.categories, auto, NO_LINKS).length;
      case "scrolling_words": return !shownWords(section as LayoutSection<"scrolling_words">, store.categories).length;
      case "product_spotlight": return !spotlight(section as LayoutSection<"product_spotlight">);
      case "shop_look": return !lookPoints(section as LayoutSection<"shop_look">, linked(section)).length;
      case "before_after": return !comparedPhotos(section as LayoutSection<"before_after">).length;
      case "story_steps": return !storySteps(section as LayoutSection<"story_steps">).length;
      case "featured_products": return !featuredItems(section as LayoutSection<"featured_products">).length;
      default: return false;
    }
  };
  return { auto, linked, spotlight, candidates, featuredItems, isEmpty };
}

/**
 * The visible home page sections that shoppers would not see yet, by id, and what would make them show:
 * photos, or something else such as words or a product. For the dashboard, which reads the newest products only:
 * a section that an unread product may fill is left out.
 */
export function hiddenSections(store: StorePayload): Map<string, "photos" | "other"> {
  const sections = store.layout?.sections ?? [];
  const { auto, candidates, isEmpty } = sectionContent(store, sections, homeFeatured(store));
  const partlyRead = store.products.total > store.products.items.length;
  const isUnread = (id: string | null) => partlyRead && id !== null && !store.products.items.some((product) => cardIds(product).includes(id));
  const unreadPick = store.featuredProductIds.some(isUnread);
  const unreadSpotlight = sections.some((section) => section.visible && section.type === "product_spotlight" && isUnread((section as LayoutSection<"product_spotlight">).settings.productId));
  const hasPhoto = (url: string) => withPhoto([{ url }]).length > 0;

  /** Whether the store may show an empty section after all. */
  const unsure = (section: LayoutSection): boolean => {
    switch (section.type) {
      case "product_spotlight": return unreadPick || isUnread((section as LayoutSection<"product_spotlight">).settings.productId);
      // Emptied by the spotlight, which may show an unread product instead.
      case "featured_products": return unreadPick || (unreadSpotlight && candidates(section as LayoutSection<"featured_products">).length > 0);
      case "shop_look": {
        const { imageUrl, points } = (section as LayoutSection<"shop_look">).settings;
        return hasPhoto(imageUrl) && points.some((point) => isUnread(point.productId));
      }
      // A category without an image takes the photo of one of its products.
      case "tile_mosaic": {
        const own = completeTiles((section as LayoutSection<"tile_mosaic">).settings.tiles);
        return partlyRead && !own.length && store.categories.length >= MIN_TILES && store.categories.some((category) => !category.imageUrl && !category.photoUrl);
      }
      default: return false;
    }
  };
  const missing = (section: LayoutSection) => {
    // Products are there, but none of the newest has a photo to be picked for.
    const needsPhotos = store.products.items.length > 0 && !auto.length;
    switch (section.type) {
      case "scrolling_words": return "other";
      case "shop_look": return hasPhoto((section as LayoutSection<"shop_look">).settings.imageUrl) ? "other" : "photos";
      case "product_spotlight": return needsPhotos ? "photos" : "other";
      case "featured_products": {
        const list = section as LayoutSection<"featured_products">;
        return needsPhotos && list.settings.autoFill && !candidates(list).length ? "photos" : "other";
      }
      default: return "photos";
    }
  };
  return new Map(sections.filter((section) => section.visible && isEmpty(section) && !unsure(section)).map((section) => [section.id, missing(section)]));
}
