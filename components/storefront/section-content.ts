import { AUTO_PRODUCTS } from "@/modules/storefront/layout/premium";
import type { LayoutSection } from "@/modules/storefront/layout/schema";
import { cardIds } from "@/modules/storefront/variants";
import { mosaicTiles, shownWords, stripPhotos, withPhoto, type PhotoLinks } from "./premium-photo-sections";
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
  /** Under a spotlight, the products beside the one it shows. */
  const featuredItems = (section: LayoutSection<"featured_products">) => {
    const items = featured.length || !section.settings.autoFill ? featured : auto;
    const above = sections.slice(0, sections.indexOf(section)).filter((one): one is LayoutSection<"product_spotlight"> => one.visible && one.type === "product_spotlight");
    const spotlit = new Set(above.map((one) => spotlight(one)?.product.id));
    return items.filter((product) => !cardIds(product).some((id) => spotlit.has(id)));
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
  return { auto, linked, spotlight, featuredItems, isEmpty };
}

/**
 * The visible home page sections that shoppers would not see yet, by id, and what would make them show:
 * photos, or something else such as words or a product. For the dashboard.
 */
export function hiddenSections(store: StorePayload): Map<string, "photos" | "other"> {
  const sections = store.layout?.sections ?? [];
  const { auto, isEmpty } = sectionContent(store, sections, homeFeatured(store));
  const missing = (section: LayoutSection) => {
    switch (section.type) {
      case "scrolling_words": return "other";
      case "shop_look": return withPhoto([{ url: (section as LayoutSection<"shop_look">).settings.imageUrl }]).length ? "other" : "photos";
      // These show products by themselves once the products have photos.
      case "product_spotlight":
      case "featured_products": return store.products.items.length && !auto.length ? "photos" : "other";
      default: return "photos";
    }
  };
  // The dashboard reads the newest products only, so a chosen product that is not among them may well be in the store.
  const unread = store.products.total > store.products.items.length;
  const unsure = (section: LayoutSection) => {
    if (!unread || section.type !== "shop_look") return false;
    const { settings } = section as LayoutSection<"shop_look">;
    return withPhoto([{ url: settings.imageUrl }]).length > 0 && settings.points.some((point) => point.productId);
  };
  return new Map(sections.filter((section) => section.visible && isEmpty(section) && !unsure(section)).map((section) => [section.id, missing(section)]));
}
