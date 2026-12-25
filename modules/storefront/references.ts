import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { productImagePublicUrl } from "@/modules/products/images";
import { sectionPhotoUrls, sectionTitle, type LayoutSection } from "./layout/schema";

/** What a design may point at: this merchant's own products, categories and photos. Shared by the home page and store pages. */

export type OwnReferences = { products: Set<string>; categories: Set<string> };

/** Every product and category id these sections point at, visible or not. */
export function sectionReferences(sections: LayoutSection[]): { productIds: Set<string>; categoryIds: Set<string> } {
  const productIds = new Set<string>();
  const categoryIds = new Set<string>();
  for (const section of sections) {
    if (section.type === "featured_products") {
      for (const id of (section as LayoutSection<"featured_products">).settings.productIds) productIds.add(id);
    }
    if (section.type === "video_shopping") {
      for (const video of (section as LayoutSection<"video_shopping">).settings.videos) for (const id of video.productIds) productIds.add(id);
    }
    if (section.type === "product_spotlight") {
      const { productId } = (section as LayoutSection<"product_spotlight">).settings;
      if (productId) productIds.add(productId);
    }
    if (section.type === "shop_look") {
      for (const { productId } of (section as LayoutSection<"shop_look">).settings.points) if (productId) productIds.add(productId);
    }
    if (section.type === "collection") {
      const { categoryId } = (section as LayoutSection<"collection">).settings;
      if (categoryId) categoryIds.add(categoryId);
    }
    if (section.type === "category_grid") {
      for (const id of (section as LayoutSection<"category_grid">).settings.categoryIds) categoryIds.add(id);
    }
  }
  return { productIds, categoryIds };
}

/** Which of these ids are this merchant's own rows. A failed read throws: it must never look like "all of them are gone". */
export async function loadOwnReferences(
  supabase: SupabaseClient,
  organizationId: string,
  used: { productIds: Set<string>; categoryIds: Set<string> },
  toError: (error: { code?: string; message: string }) => AppError
): Promise<OwnReferences> {
  const ownIds = async (table: "products" | "product_categories", ids: Set<string>) => {
    if (!ids.size) return new Set<string>();
    const { data, error } = await supabase.from(table).select("id").eq("organization_id", organizationId).in("id", [...ids]);
    if (error || !data) throw toError(error ?? { message: `no rows returned from ${table}` });
    return new Set(data.map((row) => String(row.id)));
  };
  const [products, categories] = await Promise.all([ownIds("products", used.productIds), ownIds("product_categories", used.categoryIds)]);
  return { products, categories };
}

/** The ids that are owned. The database returns ids in lowercase, so they are stored that way however they were written. */
export const keepOwn = (ids: string[], own: Set<string>) => ids.map((id) => id.toLowerCase()).filter((id) => own.has(id));
const ownOrNull = (id: string | null, own: Set<string>) => keepOwn(id ? [id] : [], own)[0] ?? null;

/** The sections without products and categories that were deleted or belong to another store. */
export function withoutMissing(sections: LayoutSection[], own: OwnReferences): LayoutSection[] {
  return sections.map((section): LayoutSection => {
    if (section.type === "featured_products") {
      const { settings } = section as LayoutSection<"featured_products">;
      return { ...section, settings: { ...settings, productIds: keepOwn(settings.productIds, own.products) } };
    }
    if (section.type === "video_shopping") {
      const { settings } = section as LayoutSection<"video_shopping">;
      return { ...section, settings: { ...settings, videos: settings.videos.map((video) => ({ ...video, productIds: keepOwn(video.productIds, own.products) })) } };
    }
    if (section.type === "product_spotlight") {
      const { settings } = section as LayoutSection<"product_spotlight">;
      const productId = ownOrNull(settings.productId, own.products);
      return { ...section, settings: { ...settings, productId, productRemoved: !productId && (Boolean(settings.productId) || settings.productRemoved) } };
    }
    if (section.type === "shop_look") {
      const { settings } = section as LayoutSection<"shop_look">;
      return { ...section, settings: { ...settings, points: settings.points.map((point) => ({ ...point, productId: ownOrNull(point.productId, own.products) })) } };
    }
    if (section.type === "collection") {
      const { settings } = section as LayoutSection<"collection">;
      return { ...section, settings: { ...settings, categoryId: ownOrNull(settings.categoryId, own.categories) } };
    }
    if (section.type === "category_grid") {
      const { settings } = section as LayoutSection<"category_grid">;
      const categoryIds = keepOwn(settings.categoryIds, own.categories);
      // An empty grid shows every category, so one that lost all its picks is hidden instead.
      const lostAll = settings.categoryIds.length > 0 && !categoryIds.length;
      return { ...section, visible: section.visible && !lostAll, settings: { ...settings, categoryIds } };
    }
    return section;
  });
}

/** Uploads are named with these characters only, so nothing encoded can lead out of the store's folder. */
const PHOTO_PATH = /^[\w.-]+(?:\/[\w.-]+)*(?:\?[\w=&.-]*)?$/;

/** Photos in the new sections must be this store's uploads or product photos. Older sections may still use web links. */
export function assertOwnPhotos(sections: LayoutSection[], organizationId: string): void {
  const folder = productImagePublicUrl(`${organizationId}/`);
  const isOwn = (url: string) => {
    if (!folder || !url.startsWith(folder)) return false;
    const path = url.slice(folder.length);
    return PHOTO_PATH.test(path) && !path.includes("..");
  };
  const refused = sections.find((section) => !sectionPhotoUrls(section).every(isOwn));
  if (refused) throw new AppError(ERROR_CODES.VALIDATION_ERROR, `Upload this photo to your store first. It is in the section “${sectionTitle(refused)}”.`);
}
