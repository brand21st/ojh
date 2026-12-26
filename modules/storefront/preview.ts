import type { StoreBundle, StoreCategory, StoreGroup, StorePayload, StoreProduct, StoreProductDetail } from "@/components/storefront/store-types";
import { allocateBundlePrices, type BundleInput } from "@/modules/storefront/bundle-pricing";
import { DEFAULT_STORE_THEME, DEFAULT_STORE_TRACKING, type StoreTheme, type StoreTrackingConfig } from "@/modules/storefront/config";
import type { DeliverySettings } from "@/modules/storefront/delivery";
import { eligibleCovers, type CoverRecord } from "@/modules/storefront/cover-model";
import { assembleStoreFooter, DEFAULT_FOOTER_CONFIG, type StoreFooterSources, type StorefrontFooterConfig } from "@/modules/storefront/footer";
import { cardIds, cartProduct, catalogCard, collapseGroups, inStockCard, storeGroup, withGroup } from "@/modules/storefront/variants";
import { itemTitle } from "@/modules/products/variant-options";
import type { ProductRecord } from "@/types/api";
import { withAutoProducts, withCategoryPhotos } from "@/modules/storefront/layout/premium";
import { layoutCategoryRowIds, linkedSectionProducts, profileCategoryIds, type LayoutSection, type StoreLayout } from "@/modules/storefront/layout/schema";
import type { StorePageLink } from "@/modules/storefront/pages/content";
import { factsForSections, type StoreFacts } from "@/modules/storefront/pages/facts";

/** Message types exchanged between the dashboard Storefront tab and the framed /store-preview page. */
export const STORE_PREVIEW_MESSAGE = "postbus:store-preview";
export const STORE_PREVIEW_READY = "postbus:store-preview-ready";
/** Parent to frame: whether clicks select, and what is selected. Never sent to previews that can't be edited. */
export const STORE_PREVIEW_MODE = "postbus:store-preview-mode";
/** Frame to parent: what was clicked. */
export const STORE_PREVIEW_SELECT = "postbus:store-preview-select";
/** Parent to frame: replay the motion of one section, or with null everything from the top of the screen down. */
export const STORE_PREVIEW_PLAY = "postbus:store-preview-play";
export const STORE_PREVIEW_PAGE_SIZE = 100;

export type PreviewEditMode = { edit: boolean; selectedId: string | null };
export type PreviewTarget = { area: "section"; id: string } | { area: "header" } | { area: "footer" };

export type StorefrontPreviewSettings = {
  theme?: StoreTheme;
  tracking?: StoreTrackingConfig;
  delivery?: DeliverySettings;
  marketplace?: boolean;
  storeName: string;
  logoUrl: string | null;
  accentColor: string;
  seoTitle: string | null;
  seoDescription: string | null;
  coverAutoplay?: boolean;
  featuredProductIds: string[];
  slides: CoverRecord[];
  workspace: string;
  footer: StorefrontFooterConfig;
  whatsappPhone?: string | null;
  /** The store's live pages. */
  pageLinks?: StorePageLink[];
  footerSources?: {
    organization: StoreFooterSources["organization"];
    email: string | null;
    payments: StoreFooterSources["payments"];
    policies: StoreFooterSources["policies"];
  };
};

export type PreviewCategory = StoreCategory & { active: boolean };
export type PreviewBundle = BundleInput & { id: string };
export type StorefrontPreviewDrafts = {
  /** Store Builder draft layout; renders the section-based marketplace home. */
  layout?: StoreLayout | null;
  /** The website page being edited. Shown instead of the home page, in the design given by `layout`. */
  page?: StorePayload["page"];
  featuredProductIds?: string[] | null;
  storeName?: string | null;
  accentColor?: string | null;
  theme?: StoreTheme | null;
  footer?: StorefrontFooterConfig | null;
};

const NO_POLICIES: StoreFooterSources["policies"] = {
  privacyPolicyBody: "",
  privacyPolicyEnabled: false,
  termsBody: "",
  termsEnabled: false,
  shippingPolicyBody: "",
  shippingPolicyEnabled: false,
  returnsBody: "",
  returnsEnabled: false,
};

/** Mirrors mapPublicProduct so the preview prices and stock badges match the live store. */
export function previewProduct(product: ProductRecord): StoreProduct {
  const compareAtPrice = product.compareAtPrice != null && product.compareAtPrice > product.price ? product.compareAtPrice : null;
  return {
    id: product.id,
    slug: product.publicSlug ?? undefined,
    name: product.name,
    sku: product.sku,
    description: product.description ?? null,
    price: product.price,
    compareAtPrice,
    discountPercent: compareAtPrice ? Math.round(((compareAtPrice - product.price) / compareAtPrice) * 100) : null,
    weightGrams: product.weightGrams,
    imageUrls: product.imageUrls ?? [],
    onHand: product.onHand,
    inStock: product.onHand > 0,
    prepaidEnabled: product.prepaidEnabled,
    codEnabled: product.codEnabled,
    codAdvancePercent: product.codAdvancePercent,
    returnAvailable: product.returnAvailable !== false,
    lowStockThreshold: product.lowStockThreshold,
    bestSeller: product.bestSeller,
    createdAt: product.createdAt,
    categoryIds: product.categoryIds ?? [],
    upsellIds: product.upsellProductIds ?? [],
    crossSellIds: product.crossSellProductIds ?? [],
  };
}

/** Groups made of the loaded products only, so a group split across pages shows the variants that are here. */
function previewGroups(products: ProductRecord[]) {
  const members = new Map<string, ProductRecord[]>();
  for (const product of products) {
    if (product.group) members.set(product.group.id, [...(members.get(product.group.id) ?? []), product]);
  }
  const groups = new Map<string, StoreGroup>();
  for (const [id, list] of members) {
    const ordered = [...list].sort((a, b) => a.variantPosition - b.variantPosition || (a.id < b.id ? -1 : 1));
    const group = storeGroup(ordered[0].group!, ordered.map((product) => ({ product: previewProduct(product), values: product.optionValues })));
    if (group) groups.set(id, group);
  }
  return groups;
}

/** Same eligibility rules as loadPublicStorefront: every component in stock, 2-8 components. */
function previewBundles(rows: PreviewBundle[], items: StoreProduct[]): StoreBundle[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return rows.flatMap((bundle) => {
    if (!bundle.published) return [];
    const components = bundle.items.map((item) => ({ product: byId.get(item.productId), quantity: item.quantity }));
    if (
      components.length < 2 ||
      components.length > 8 ||
      components.some((item) => !item.product || !item.product.inStock || item.product.onHand < item.quantity)
    ) {
      return [];
    }
    const ready = components as Array<{ product: StoreProduct; quantity: number }>;
    try {
      const pricing = allocateBundlePrices(
        ready.map((item) => ({ productId: item.product.id, price: item.product.price, quantity: item.quantity })),
        bundle.pricingMode,
        bundle.priceValue
      );
      return [{ id: bundle.id, name: bundle.name, pricingMode: bundle.pricingMode, priceValue: bundle.priceValue, components: ready, ...pricing }];
    } catch {
      return [];
    }
  });
}

/** Same products per section as loadLayoutSectionProducts, from the loaded preview catalog. */
function previewSectionProducts(layout: Pick<StoreLayout, "sections">, items: StoreProductDetail[], categoryIds: string[], pageFeatured: boolean) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const result: Record<string, StoreProduct[]> = {};
  const inCategory = (id: string, limit: number) =>
    collapseGroups(items.filter((item) => item.categoryIds?.includes(id))).map(catalogCard).slice(0, limit);
  for (const [sectionId, ids] of Object.entries({ ...layoutCategoryRowIds(layout, categoryIds), ...(pageFeatured ? {} : profileCategoryIds(layout, categoryIds)) })) {
    for (const categoryId of ids) result[`${sectionId}:${categoryId}`] = inCategory(categoryId, 8);
  }
  for (const section of layout.sections) {
    if (!section.visible) continue;
    if (section.type === "collection") {
      const { categoryId, limit } = (section as LayoutSection<"collection">).settings;
      result[section.id] = categoryId ? inCategory(categoryId, limit) : [];
    } else if (section.type === "featured_products" && pageFeatured) {
      const ids = (section as LayoutSection<"featured_products">).settings.productIds;
      result[section.id] = collapseGroups([...new Set(ids)].flatMap((id) => byId.get(id) ?? [])).map(inStockCard);
    }
  }
  return { ...result, ...linkedSectionProducts(layout, (id) => byId.get(id)) };
}

/**
 * Builds the payload the framed preview renders: saved settings plus unsaved drafts,
 * shaped like the public /api/v1/public/store response.
 */
export function buildStorefrontPreview(input: {
  settings: StorefrontPreviewSettings;
  /** Newest first. */
  products: ProductRecord[];
  productTotal?: number;
  categories: PreviewCategory[];
  bundles: PreviewBundle[];
  drafts?: StorefrontPreviewDrafts;
  /** Live store details for contact and FAQ sections. */
  facts?: StoreFacts;
  now?: Date;
}): StorePayload {
  const { settings, drafts = {} } = input;
  const records = input.products.filter((product) => product.active !== false && product.storeVisible !== false);
  const products = records.map(previewProduct);
  const groups = previewGroups(records);
  const variants = products.map((item, index) => {
    const group = groups.get(records[index].group?.id ?? "");
    return withGroup(group ? item : { ...item, name: itemTitle(records[index]) }, group);
  });
  const byId = new Map(variants.map((item) => [item.id, item]));
  const isBestSeller = (item: StoreProduct) => cardIds(item).some((id) => byId.get(id)?.bestSeller);
  const items = collapseGroups(variants).map((item) => (item.group ? { ...catalogCard(item), bestSeller: isBestSeller(item) } : item));
  const pickedIds = drafts.featuredProductIds ?? settings.featuredProductIds ?? [];
  const featured = collapseGroups(pickedIds.flatMap((id) => byId.get(id) ?? [])).map(inStockCard);
  const featuredIds = [...new Set(pickedIds.map((id) => featured.find((item) => cardIds(item).includes(id))?.id ?? id))];
  const featuredSet = new Set(featured.flatMap(cardIds));
  const categories = withCategoryPhotos(
    input.categories
      .filter((category) => category.active)
      .map(({ id, name, slug, imageUrl, description }) => ({ id, name, slug, imageUrl, description })),
    (id) => products.filter((product) => product.categoryIds?.includes(id))
  );
  const storeName = drafts.storeName?.trim() || settings.storeName;
  const layout = drafts.layout ?? null;
  const page = drafts.page ?? null;
  const shown = page?.content ?? layout;
  const pageLinks = settings.pageLinks ?? [];
  const sectionProducts = shown
    ? withAutoProducts(previewSectionProducts(shown, variants, categories.map((c) => c.id), Boolean(page)), {
        sections: shown.sections, isPage: Boolean(page), featured, newest: items,
      })
    : undefined;
  const accentColor = layout?.tokens.accent || drafts.accentColor || settings.accentColor;
  const footerSources = settings.footerSources;
  return {
    marketplace: Boolean(shown) || settings.marketplace !== false,
    layout,
    page,
    pageSlugs: pageLinks.map((link) => link.slug),
    facts: shown && input.facts ? factsForSections(shown.sections, input.facts) : null,
    sectionProducts,
    whatsappPhone: layout?.whatsappButton.enabled ? settings.whatsappPhone ?? null : null,
    published: true,
    theme: drafts.theme ?? settings.theme ?? DEFAULT_STORE_THEME,
    tracking: settings.tracking ?? DEFAULT_STORE_TRACKING,
    delivery: settings.delivery,
    storeName,
    logoUrl: settings.logoUrl,
    accentColor,
    seoTitle: settings.seoTitle,
    seoDescription: settings.seoDescription,
    slides: eligibleCovers(settings.slides ?? [], input.now),
    coverAutoplay: settings.coverAutoplay === true,
    categories,
    featuredProductIds: featuredIds,
    bundles: previewBundles(input.bundles, variants.map(cartProduct)),
    products: {
      items,
      featured,
      // A page does not show the store-wide featured list, so nothing is left out for it.
      bestSellers: items.filter((item) => item.bestSeller && (page || !featuredSet.has(item.id))),
      page: 1,
      pageSize: STORE_PREVIEW_PAGE_SIZE,
      total: input.productTotal === undefined ? items.length : input.productTotal - (input.products.length - items.length),
    },
    workspace: settings.workspace,
    footer: assembleStoreFooter(drafts.footer ?? settings.footer ?? DEFAULT_FOOTER_CONFIG, {
      storeName,
      logoUrl: settings.logoUrl,
      tagline: settings.seoDescription,
      accentColor,
      workspace: settings.workspace,
      organization: footerSources?.organization ?? null,
      email: footerSources?.email ?? null,
      policies: footerSources?.policies ?? NO_POLICIES,
      categories,
      hasProducts: items.length > 0,
      hasBestSellers: items.some((item) => item.bestSeller),
      payments: footerSources?.payments ?? {
        prepaid: items.some((item) => item.prepaidEnabled),
        cod: items.some((item) => item.codEnabled),
        partial: items.some((item) => item.codEnabled && Number(item.codAdvancePercent ?? 0) > 0),
      },
      pages: pageLinks,
    }),
  };
}

export function isStorePreviewMessage(data: unknown): data is { type: typeof STORE_PREVIEW_MESSAGE; store: StorePayload } {
  if (!data || typeof data !== "object") return false;
  const message = data as { type?: unknown; store?: unknown };
  if (message.type !== STORE_PREVIEW_MESSAGE || !message.store || typeof message.store !== "object") return false;
  const store = message.store as Partial<StorePayload>;
  return (
    typeof store.storeName === "string" &&
    typeof store.workspace === "string" &&
    Array.isArray(store.slides) &&
    Array.isArray(store.categories) &&
    Boolean(store.products && Array.isArray(store.products.items))
  );
}

export function isPreviewModeMessage(data: unknown): data is { type: typeof STORE_PREVIEW_MODE } & PreviewEditMode {
  if (!data || typeof data !== "object") return false;
  const message = data as { type?: unknown } & Partial<Record<keyof PreviewEditMode, unknown>>;
  return message.type === STORE_PREVIEW_MODE && typeof message.edit === "boolean" && (message.selectedId === null || typeof message.selectedId === "string");
}

export function isPreviewPlayMessage(data: unknown): data is { type: typeof STORE_PREVIEW_PLAY; sectionId: string | null } {
  if (!data || typeof data !== "object") return false;
  const { type, sectionId } = data as { type?: unknown; sectionId?: unknown };
  return type === STORE_PREVIEW_PLAY && (sectionId === null || typeof sectionId === "string");
}

export function isPreviewSelectMessage(data: unknown): data is { type: typeof STORE_PREVIEW_SELECT; target: PreviewTarget } {
  if (!data || typeof data !== "object") return false;
  const message = data as { type?: unknown; target?: unknown };
  if (message.type !== STORE_PREVIEW_SELECT || !message.target || typeof message.target !== "object") return false;
  const { area, id } = message.target as { area?: unknown; id?: unknown };
  return area === "header" || area === "footer" || (area === "section" && typeof id === "string" && id !== "");
}
