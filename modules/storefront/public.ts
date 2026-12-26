import type { SupabaseClient } from "@supabase/supabase-js";
import { findAutoApplyCoupon, publicCouponSummary } from "@/modules/storefront/coupons/service";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { sanitizePostgrestValue } from "@/lib/api/filters";
import { logError } from "@/lib/logger";
import type { StoreGroup, StoreGroupSummary, StorePayload, StoreProduct, StoreVariant } from "@/components/storefront/store-types";
import { catalogTitle, type ProductOption } from "@/modules/products/variant-options";
import { mapProductImageUrls } from "@/modules/products/images";
import { discountPercent } from "@/modules/storefront/pricing";
import { mapCategory } from "@/modules/products/categories";
import { listProductRecommendations } from "@/modules/products/recommendations";
import { eligibleCovers } from "@/modules/storefront/cover-model";
import { getStorefrontSettings } from "@/modules/storefront/service";
import type { PublicLinkRef } from "@/modules/customer-order-links/public";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { policyBodyForSlug, STORE_POLICY_SLUGS, STORE_POLICY_TITLES, type StorePolicySlug } from "@/modules/storefront/footer";
import { loadOrganizationPolicies } from "@/modules/vachat/policies";
import { env } from "@/lib/env";
import { listStoreBundles } from "./bundles";
import { allocateBundlePrices } from "./bundle-pricing";
import { storefrontOnlinePaymentProvider } from "@/modules/merchant-payments/checkout";
import { cardIds, cartProduct, catalogCard, collapseGroups, inStockCard, storeGroup, summaryCard, withGroup } from "./variants";
import { categoriesWithoutImage, NEWEST_CARDS, withAutoProducts, withCategoryPhotos } from "./layout/premium";
import { layoutCategoryRowIds, layoutCollectionCategoryIds, layoutProductIds, linkedSectionProducts, profileCategoryIds, type LayoutSection, type StoreLayout } from "./layout/schema";
import { loadSectionFacts } from "./pages/load-facts";

export function publicStoreClient() {
  if (!hasAdminClient()) {
    throw new AppError(ERROR_CODES.PROVIDER_ERROR, "This store is temporarily unavailable.");
  }
  return createAdminClient();
}

export async function assertStorePublished(supabase: SupabaseClient, organizationId: string) {
  const { data } = await supabase
    .from("storefront_settings")
    .select("published")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (data?.published === false) {
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Store temporarily unavailable.");
  }
}

async function organizationFromLink(supabase: SupabaseClient, ref: PublicLinkRef) {
  const { findPublicCollectionLink } = await import("@/modules/customer-order-links/public");
  const row = await findPublicCollectionLink(supabase, ref);
  if (!row || row.status !== "ACTIVE") {
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "This store link is not valid.");
  }
  return row.organization_id;
}

function firstBalance(value: unknown) {
  if (!value) return 0;
  if (Array.isArray(value)) return Number(value[0]?.on_hand ?? 0);
  if (typeof value === "object" && value && "on_hand" in value) {
    return Number((value as { on_hand?: number }).on_hand ?? 0);
  }
  return 0;
}

const NAMED_ENTITIES: Record<string, string> = { quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…" };

/** Decode HTML entities left in text pasted from Shopify or other HTML sources. React re-escapes on render. */
export function decodeTextEntities(value: string) {
  if (!value.includes("&")) return value;
  return value
    .replace(/&#(\d+);/g, (match, code: string) => safeCodePoint(Number(code)) ?? match)
    .replace(/&#x([0-9a-f]+);/gi, (match, code: string) => safeCodePoint(parseInt(code, 16)) ?? match)
    .replace(/&([a-z]+);/gi, (match, name: string) => (name.toLowerCase() === "amp" ? match : NAMED_ENTITIES[name.toLowerCase()] ?? match))
    .replace(/&amp;/gi, "&");
}

function safeCodePoint(code: number) {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : null;
}

export function mapPublicProduct(row: Record<string, unknown>) {
  const price = Number(row.price ?? 0);
  const compareAt = row.compare_at_price == null ? null : Number(row.compare_at_price);
  const images = mapProductImageUrls(row.image_urls);
  const onHand = firstBalance(row.inventory_balances);
  return {
    id: String(row.id),
    name: decodeTextEntities(String(row.name)),
    sku: String(row.sku ?? ""),
    slug: String(row.public_slug ?? ""),
    description: typeof row.description === "string" ? decodeTextEntities(row.description) : null,
    price,
    compareAtPrice: compareAt != null && compareAt > price ? compareAt : null,
    discountPercent: discountPercent(price, compareAt),
    weightGrams: Number(row.weight_grams ?? 0),
    imageUrls: images.imageUrls,
    onHand,
    inStock: onHand > 0,
    prepaidEnabled: Boolean(row.prepaid_enabled),
    codEnabled: Boolean(row.cod_enabled),
    codAdvancePercent: Number(row.cod_advance_percent ?? 0),
    returnAvailable: row.return_available !== false,
    lowStockThreshold: Number(row.low_stock_threshold ?? 5),
    createdAt: String(row.created_at ?? ""),
  };
}

type Row = Record<string, unknown>;
type PublicProduct = ReturnType<typeof mapPublicProduct> & { group?: StoreGroupSummary };

const PUBLIC_PRODUCT_SELECT =
  "id, name, sku, public_slug, price, compare_at_price, description, weight_grams, prepaid_enabled, cod_enabled, cod_advance_percent, return_available, low_stock_threshold, image_urls, created_at, group_id, option_values, product_groups!products_group_fk(name, options), inventory_balances(on_hand)";
const VARIANT_SELECT =
  "id, name, sku, public_slug, price, compare_at_price, weight_grams, prepaid_enabled, cod_enabled, cod_advance_percent, return_available, low_stock_threshold, image_urls, option_values, inventory_balances(on_hand)";

/** Several ids can share one card, so short lists read more ids than the cards they need. */
const MAX_CARD_IDS = 100;
const MAX_CARDS = 24;
const BEST_SELLER_CARDS = 3;
const BEST_SELLER_IDS = 24;

/** Best-selling products first. The top ones can be variants of one group, so this returns more than the cards shown. */
async function publicBestSellerIds(supabase: SupabaseClient, organizationId: string) {
  const { data } = await supabase.rpc("inventory_product_page", {
    p_organization_id: organizationId,
    p_from: "2000-01-01T00:00:00.000Z",
    p_to: new Date().toISOString(),
    p_sort: "bestSeller",
    p_limit: BEST_SELLER_IDS,
    p_offset: 0,
  });
  return (data ?? [])
    .filter((row: { units_sold?: number | string }) => Number(row.units_sold ?? 0) > 0)
    .map((row: { product_id: string }) => String(row.product_id));
}

/** Whether shoppers see at least one product. */
export async function hasPublicProducts(supabase: SupabaseClient, organizationId: string) {
  const { data, error } = await supabase
    .from("products")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("active", true)
    .eq("store_visible", true)
    .limit(1);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  return Boolean(data?.length);
}

/** Visible products in the order of `ids`. */
async function readPublicRows(supabase: SupabaseClient, organizationId: string, ids: string[]) {
  if (!ids.length) return { rows: [] as Row[], error: null };
  const { data, error } = await supabase
    .from("products")
    .select(PUBLIC_PRODUCT_SELECT)
    .eq("organization_id", organizationId)
    .eq("active", true)
    .eq("store_visible", true)
    .in("id", ids);
  // `.in()` returns rows in table order.
  const rank = new Map(ids.map((id, index) => [id, index]));
  const rows = ((data ?? []) as Row[]).sort((a, b) => (rank.get(String(a.id)) ?? 0) - (rank.get(String(b.id)) ?? 0));
  return { rows, error };
}

/** The products of the first `limit` cards. A hidden product still uses up a place, as it always has. */
function takeCards(ids: string[], rows: Row[], limit: number) {
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  const cards = new Set<string>();
  const taken: Row[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    cards.add(String(row?.group_id ?? id));
    if (cards.size > limit) break;
    if (row) taken.push(row);
  }
  return taken;
}

/** The visible variants of every group these products belong to, in one query. `required` turns a failed read into an error. */
async function readStoreGroups(supabase: SupabaseClient, organizationId: string, rows: Row[], { required = false } = {}) {
  const groups = new Map<string, StoreGroup>();
  const ids = [...new Set(rows.flatMap((row) => (row.group_id ? [String(row.group_id)] : [])))];
  if (!ids.length) return groups;
  // Read from the group side: the API's row limit then applies to each group's variants, not to all of them together.
  const { data, error } = await supabase
    .from("product_groups")
    .select(`id, name, options, products!products_group_fk(${VARIANT_SELECT})`)
    .eq("organization_id", organizationId)
    .in("id", ids)
    .eq("products.active", true)
    .eq("products.store_visible", true)
    .order("variant_position", { referencedTable: "products" })
    .order("id", { referencedTable: "products" });
  if (error && required) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  // The products can still be sold one by one.
  if (error) logError("storefront.groups.read_failed", { organizationId, message: error.message });
  for (const row of (data ?? []) as Row[]) {
    const group = storeGroup(
      {
        id: String(row.id),
        name: decodeTextEntities(String(row.name)),
        options: (row.options as ProductOption[]).map((option) => ({
          name: decodeTextEntities(option.name),
          values: option.values.map(decodeTextEntities),
        })),
      },
      (row.products as Row[]).map((member) => ({ product: mapPublicProduct(member), values: decodeValues(member.option_values) }))
    );
    if (group) groups.set(group.id, group);
  }
  return groups;
}

function decodeValues(values: unknown): StoreVariant["values"] {
  return Object.fromEntries(
    Object.entries((values ?? {}) as Record<string, string>).map(([name, value]) => [decodeTextEntities(name), decodeTextEntities(String(value))])
  );
}

function toDetail(row: Row, groups: Map<string, StoreGroup>) {
  const group = groups.get(String(row.group_id));
  // Sold without its group, say because the other sizes are hidden: the name has to tell which size it is.
  return withGroup(mapPublicProduct(group ? row : { ...row, name: catalogTitle(row) }), group);
}

/** The newest visible product with a photo in each of these categories. One row per category comes back, however many products it has. */
async function readCategoryPhotos(supabase: SupabaseClient, organizationId: string, categoryIds: string[]) {
  const photos = new Map<string, Array<{ imageUrls: string[] }>>();
  if (!categoryIds.length) return photos;
  const members = { referencedTable: "product_category_members" };
  const { data, error } = await supabase
    .from("product_categories")
    // created_at is there for the order below: embedded rows can only be sorted on columns they select.
    .select("id, product_category_members(products!inner(image_urls, created_at))")
    .eq("organization_id", organizationId)
    .in("id", categoryIds)
    // Also lets the member lookup use its index, which starts with the workspace.
    .eq("product_category_members.organization_id", organizationId)
    .eq("product_category_members.products.organization_id", organizationId)
    .eq("product_category_members.products.active", true)
    .eq("product_category_members.products.store_visible", true)
    .neq("product_category_members.products.image_urls", "{}")
    .order("products(created_at)", { ...members, ascending: false })
    .order("product_id", members)
    .limit(1, members);
  // The store still renders without these photos.
  if (error) logError("storefront.categories.photos_failed", { organizationId, message: error.message });
  for (const row of (data ?? []) as Row[]) {
    const rows = (row.product_category_members ?? []) as Array<{ products: Row }>;
    photos.set(String(row.id), rows.map(({ products }) => mapProductImageUrls(products.image_urls)));
  }
  return photos;
}

/** The store as shoppers get it. With `page`, section products and facts are those of the page instead of the home page. */
export async function loadPublicStorefront(supabase: SupabaseClient, ref: PublicLinkRef, page: StorePayload["page"] = null) {
  const organizationId = await organizationFromLink(supabase, ref);
  const settings = await getStorefrontSettings(supabase, {
    organizationId,
    userId: "",
    email: null,
    fullName: null,
    organizationName: "",
    role: "OWNER",
    permissions: [],
  });
  const { data: categories } = await supabase
    .from("product_categories")
    .select("id, organization_id, name, slug, description, image_path, sort_order, active, created_at, updated_at")
    .eq("organization_id", organizationId)
    .eq("active", true)
    .order("sort_order", { ascending: true });

  const catalog = settings.published
    ? await listPublicProducts(supabase, organizationId, { page: 1, pageSize: NEWEST_CARDS, sort: "newest" })
    : { items: [], page: 1, pageSize: NEWEST_CARDS, total: 0 };
  const featured = settings.published
    ? await loadPublicProductCards(supabase, organizationId, settings.featuredProductIds)
    : [];
  const layout = settings.published ? settings.publishedLayout : null;
  const marketplace = env.storefrontMarketplaceEnabled || Boolean(layout ?? page);
  const shown = settings.published ? page?.content ?? layout : null;
  const storeCategories = settings.published ? (categories ?? []).map((row) => mapCategory(row as Record<string, unknown>)) : [];
  const [ownProducts, facts, categoryPhotos] = await Promise.all([
    shown ? loadLayoutSectionProducts(supabase, organizationId, shown, storeCategories.map((category) => category.id), { pageFeatured: Boolean(page) }) : {},
    shown ? loadSectionFacts(supabase, organizationId, shown.sections) : null,
    readCategoryPhotos(supabase, organizationId, categoriesWithoutImage(storeCategories)),
  ]);
  const sectionProducts = shown
    ? withAutoProducts<PublicProduct>(ownProducts, { sections: shown.sections, isPage: Boolean(page), featured, newest: catalog.items })
    : ownProducts;
  const autoCoupon = settings.published ? await findAutoApplyCoupon(supabase, organizationId) : null;
  const bundleRows = settings.published && marketplace ? await listStoreBundles(supabase, organizationId, true) : [];
  const bundleProducts = await loadPublicProductsByIds(supabase, organizationId, bundleRows.flatMap((bundle) => bundle.items.map((item) => item.productId)), 800);
  const bundles = bundleRows.flatMap((bundle) => {
    const components = bundle.items.map((item) => ({ ...item, product: bundleProducts.find((product) => product.id === item.productId) }));
    if (components.length < 2 || components.length > 8 || components.some((item) => !item.product || !item.product.inStock || item.product.onHand < item.quantity)) return [];
    try {
      const pricing = allocateBundlePrices(components.map((item) => ({ ...item, price: item.product!.price })), bundle.pricingMode, bundle.priceValue);
      return [{ ...bundle, ...pricing, components: components.map((item) => ({ product: item.product!, quantity: item.quantity })) }];
    } catch { return []; }
  });
  return {
    marketplace,
    layout,
    page,
    pageSlugs: settings.published ? (settings.pageLinks ?? []).map((link) => link.slug) : [],
    facts,
    sectionProducts,
    whatsappPhone: layout?.whatsappButton.enabled ? settings.whatsappPhone : null,
    theme: settings.theme,
    tracking: settings.published && marketplace ? settings.tracking : undefined,
    bundles,
    delivery: settings.delivery,
    published: settings.published,
    storeName: settings.storeName,
    logoUrl: settings.logoUrl,
    accentColor: settings.accentColor,
    seoTitle: settings.seoTitle,
    seoDescription: settings.seoDescription,
    slides: settings.published
      ? eligibleCovers(settings.slides.filter((slide) => slide.status !== "ARCHIVED"))
      : [],
    coverAutoplay: settings.coverAutoplay === true,
    categories: withCategoryPhotos(storeCategories, (id) => categoryPhotos.get(id) ?? []),
    // A featured variant can be shown by another one of its group; the store finds the card by the id it shows.
    featuredProductIds: settings.published
      ? [...new Set(settings.featuredProductIds.map((id) => featured.find((card) => cardIds(card).includes(id))?.id ?? id))]
      : [],
    products: { ...catalog, featured },
    workspace: settings.workspace,
    footer: settings.published ? settings.footerPreview ?? null : null,
    /** The store's auto-apply coupon, shown as a banner and applied at checkout. */
    promo: autoCoupon ? publicCouponSummary(autoCoupon) : null,
    ...(await (async () => {
      // Which of the merchant's own gateways takes online payment (Razorpay or Cashfree), if any.
      const provider = settings.published ? await storefrontOnlinePaymentProvider(supabase, organizationId) : null;
      return { onlinePayment: Boolean(provider), onlinePaymentProvider: provider };
    })()),
  };
}

const MEMBER_READ = 600;
const ROW_CARDS = 8;
/** Products read for each category of a profile home, every size on its own. */
const TAB_READ = 100;
/** The Categories tab shows this many products of each category. */
const TAB_CARDS = 6;
/** Categories whose sizes filled that read are read again by card, one call each, so only this many. */
const TAB_REREADS = 10;
const TAB_REREAD_CARDS = 24;
const TAB_STOCK_GROUPS = 300;

/** A card's first product, its group, and whether the sizes read so far have stock. */
type TabCard = { id: string; groupId: string | null; inStock: boolean };

function tabCards(rows: Array<{ id: string; product: Row }>) {
  const cards = new Map<string, TabCard>();
  for (const { id, product } of rows) {
    const groupId = product.group_id ? String(product.group_id) : null;
    const inStock = firstBalance(product.inventory_balances) > 0;
    const same = cards.get(groupId ?? id);
    if (!same) cards.set(groupId ?? id, { id, groupId, inStock });
    else same.inStock ||= inStock;
  }
  return [...cards.values()];
}

/** The newest cards of these categories, however many sizes each has: one call for each category, then one read for all. */
async function rereadTabCards(supabase: SupabaseClient, organizationId: string, categoryIds: string[]) {
  const cards = new Map<string, TabCard[]>();
  if (!categoryIds.length) return cards;
  const pages = await Promise.all(categoryIds.map(async (categoryId) => {
    const { data, error } = await supabase.rpc("public_store_catalog_page", {
      p_organization_id: organizationId,
      p_query: null,
      p_category_query: null,
      p_category_id: categoryId,
      p_price_min: null,
      p_price_max: null,
      p_in_stock: false,
      p_sort: "newest",
      p_limit: TAB_REREAD_CARDS,
      p_offset: 0,
    });
    if (error) logError("storefront.categories.products_failed", { organizationId, message: error.message });
    return { categoryId, ids: ((data ?? []) as Array<{ product_id: string }>).map((row) => String(row.product_id)) };
  }));
  const ids = [...new Set(pages.flatMap((page) => page.ids))];
  if (!ids.length) return cards;
  const { data, error } = await supabase.from("products").select("id, group_id, inventory_balances(on_hand)").eq("organization_id", organizationId).in("id", ids);
  if (error) logError("storefront.categories.products_failed", { organizationId, message: error.message });
  const byId = new Map(((data ?? []) as Row[]).map((row) => [String(row.id), row]));
  for (const page of pages) {
    const found = tabCards(page.ids.flatMap((id) => { const product = byId.get(id); return product ? [{ id, product }] : []; }));
    if (found.length) cards.set(page.categoryId, found);
  }
  return cards;
}

/** Which of these groups have a visible size in stock, whether or not that size is in the category. */
async function readGroupsInStock(supabase: SupabaseClient, organizationId: string, groupIds: string[]) {
  if (!groupIds.length) return new Set<string>();
  const { data, error } = await supabase
    .from("product_groups")
    .select("id, products!products_group_fk(id, inventory_balances!inner(on_hand))")
    .eq("organization_id", organizationId)
    .in("id", groupIds)
    .eq("products.active", true)
    .eq("products.store_visible", true)
    .gt("products.inventory_balances.on_hand", 0)
    .limit(1, { referencedTable: "products" });
  // They then come after the products known to be in stock.
  if (error) logError("storefront.categories.stock_failed", { organizationId, message: error.message });
  return new Set(((data ?? []) as Row[]).filter((row) => (row.products as Row[]).length).map((row) => String(row.id)));
}

/** The products a profile home's Categories tab shows, by category: up to 8 cards, in stock first, then newest. */
async function readTabCards(supabase: SupabaseClient, organizationId: string, categoryIds: string[]) {
  if (!categoryIds.length) return new Map<string, string[]>();
  const members = { referencedTable: "product_category_members" };
  const { data, error } = await supabase
    .from("product_categories")
    // As for the photos above: created_at is there for the order.
    .select("id, product_category_members(product_id, products!inner(group_id, created_at, inventory_balances(on_hand)))")
    .eq("organization_id", organizationId)
    .in("id", categoryIds)
    .eq("product_category_members.organization_id", organizationId)
    .eq("product_category_members.products.organization_id", organizationId)
    .eq("product_category_members.products.active", true)
    .eq("product_category_members.products.store_visible", true)
    .order("products(created_at)", { ...members, ascending: false })
    .order("product_id", members)
    .limit(TAB_READ, members);
  // The tab still lists the categories without these products.
  if (error) logError("storefront.categories.products_failed", { organizationId, message: error.message });
  const cards = new Map<string, TabCard[]>();
  const filled = new Set<string>();
  for (const row of (data ?? []) as Row[]) {
    const read = (row.product_category_members ?? []) as Array<{ product_id: string; products: Row }>;
    const found = tabCards(read.map((member) => ({ id: String(member.product_id), product: member.products })));
    cards.set(String(row.id), found);
    if (read.length === TAB_READ && found.length < TAB_CARDS) filled.add(String(row.id));
  }
  // In the merchant's order, so the categories at the top of the tab come first.
  const again = categoryIds.filter((id) => filled.has(id)).slice(0, TAB_REREADS);
  for (const [id, found] of await rereadTabCards(supabase, organizationId, again)) cards.set(id, found);

  const unsure = [...new Set([...cards.values()].flat().flatMap((card) => (card.groupId && !card.inStock ? [card.groupId] : [])))];
  const inStock = await readGroupsInStock(supabase, organizationId, unsure.slice(0, TAB_STOCK_GROUPS));
  const has = (card: TabCard) => card.inStock || (card.groupId !== null && inStock.has(card.groupId));
  return new Map([...cards].map(([id, found]) => [id, [...found].sort((a, b) => Number(has(b)) - Number(has(a))).slice(0, ROW_CARDS).map((card) => card.id)]));
}

/** A product id for every card in these categories, by category. */
async function readCategoryCards(supabase: SupabaseClient, organizationId: string, categoryIds: string[]) {
  const { data: members } = categoryIds.length
    ? await supabase
        .from("product_category_members")
        .select("product_id, category_id, products(group_id, active, store_visible)")
        .eq("organization_id", organizationId)
        .in("category_id", categoryIds)
        .limit(MEMBER_READ)
    : { data: [] };
  // One product per card, so a group with many variants does not use up the places of other products.
  const cardsByCategory = new Map<string, Map<string, string>>();
  for (const row of (members ?? []) as Row[]) {
    const member = (Array.isArray(row.products) ? row.products[0] : row.products) as Row | null;
    const productId = String(row.product_id);
    const card = member?.active && member.store_visible && member.group_id ? String(member.group_id) : productId;
    const cards = cardsByCategory.get(String(row.category_id)) ?? new Map<string, string>();
    if (!cards.has(card)) cards.set(card, productId);
    cardsByCategory.set(String(row.category_id), cards);
  }
  // Large groups can fill that read before other products are reached, so short categories are read again by card.
  if (members?.length === MEMBER_READ && (members as Row[]).some((row) => ((Array.isArray(row.products) ? row.products[0] : row.products) as Row | null)?.group_id)) {
    await Promise.all(
      categoryIds.filter((id) => (cardsByCategory.get(id)?.size ?? 0) < 40).map(async (categoryId) => {
        const { data, error } = await supabase.rpc("public_store_catalog_page", {
          p_organization_id: organizationId,
          p_query: null,
          p_category_query: null,
          p_category_id: categoryId,
          p_price_min: null,
          p_price_max: null,
          p_in_stock: false,
          p_sort: "newest",
          p_limit: 40,
          p_offset: 0,
        });
        if (error) return;
        cardsByCategory.set(categoryId, new Map(((data ?? []) as Array<{ product_id: string }>).map((row) => [String(row.product_id), String(row.product_id)])));
      })
    );
  }
  return cardsByCategory;
}

/**
 * Products for the sections that show their own, keyed by section id, in one round trip per kind. With `pageFeatured`,
 * featured sections also get the products of their own list. The home page shows the store-wide list instead.
 */
export async function loadLayoutSectionProducts(
  supabase: SupabaseClient,
  organizationId: string,
  layout: Pick<StoreLayout, "sections">,
  activeCategoryIds: string[] = [],
  options: { pageFeatured?: boolean } = {}
) {
  const result: Record<string, PublicProduct[]> = {};
  const collections = layout.sections
    .filter((section): section is LayoutSection<"collection"> => section.visible && section.type === "collection")
    .filter((section) => Boolean(section.settings.categoryId));
  const featured = layout.sections.filter(
    (section): section is LayoutSection<"featured_products"> => Boolean(options.pageFeatured) && section.visible && section.type === "featured_products"
  );
  const linkedIds = layoutProductIds(layout);
  const ownRows = layoutCategoryRowIds(layout, activeCategoryIds);
  const tabRows = options.pageFeatured ? {} : profileCategoryIds(layout, activeCategoryIds);
  const ownIds = [...new Set([...layoutCollectionCategoryIds(layout), ...Object.values(ownRows).flat()])];
  const tabIds = Object.values(tabRows).flat();
  const [cardsByCategory, tabProducts] = await Promise.all([
    readCategoryCards(supabase, organizationId, ownIds),
    readTabCards(supabase, organizationId, tabIds),
  ]);
  const inCategory = (categoryId: string) => [...(cardsByCategory.get(categoryId)?.values() ?? [])];
  const wanted = [...new Set([
    ...featured.flatMap((section) => section.settings.productIds),
    ...linkedIds,
    ...collections.flatMap((section) => inCategory(section.settings.categoryId!).slice(0, 40)),
    ...Object.values(ownRows).flat().flatMap((id) => inCategory(id).slice(0, 24)),
    ...tabIds.flatMap((id) => tabProducts.get(id) ?? []),
  ])];
  const { rows, error } = await readPublicRows(supabase, organizationId, wanted.slice(0, 300));
  // The rest of the store still renders without these products.
  if (error) logError("storefront.sections.read_failed", { organizationId, message: error.message });
  const groups = await readStoreGroups(supabase, organizationId, rows);
  const byId = new Map(rows.map((row) => [String(row.id), toDetail(row, groups)]));
  const cardsOf = (ids: string[]) => collapseGroups(ids.flatMap((id) => byId.get(id) ?? [])).map((card): PublicProduct => summaryCard(catalogCard(card)));
  const categoryCards = (categoryId: string) => cardsOf(inCategory(categoryId));
  for (const section of collections) {
    result[section.id] = categoryCards(section.settings.categoryId!).slice(0, section.settings.limit);
  }
  for (const section of featured) {
    const picked = [...new Set(section.settings.productIds)].flatMap((id) => byId.get(id) ?? []);
    result[section.id] = collapseGroups(picked).map((card): PublicProduct => summaryCard(inStockCard(card)));
  }
  // Category rows: keyed "<sectionId>:<categoryId>", up to 8 in-stock-first products each.
  for (const [sectionId, ids] of Object.entries(ownRows)) {
    for (const categoryId of ids) {
      result[`${sectionId}:${categoryId}`] = categoryCards(categoryId).sort((a, b) => Number(b.inStock) - Number(a.inStock)).slice(0, ROW_CARDS);
    }
  }
  for (const [sectionId, ids] of Object.entries(tabRows)) {
    for (const categoryId of ids) result[`${sectionId}:${categoryId}`] = cardsOf(tabProducts.get(categoryId) ?? []).sort((a, b) => Number(b.inStock) - Number(a.inStock));
  }
  const linked = linkedSectionProducts(layout, (id): PublicProduct | undefined => {
    const product = byId.get(id);
    return product && summaryCard(product);
  });
  return { ...result, ...linked };
}

export async function listPublicProducts(
  supabase: SupabaseClient,
  organizationId: string,
  query: { page: number; pageSize: number; q?: string; categoryId?: string; sort?: string; priceMin?: number; priceMax?: number; inStock?: string }
) {
  const search = {
    p_organization_id: organizationId,
    // The characters a search has always ignored: more of them in names and SKUs than in category names.
    p_query: query.q ? sanitizePostgrestValue(query.q) : null,
    p_category_query: query.q ? query.q.replace(/[%_,]/g, "") : null,
    p_category_id: query.categoryId ?? null,
    p_price_min: query.priceMin ?? null,
    p_price_max: query.priceMax ?? null,
    p_in_stock: query.inStock === "true",
    p_sort: query.sort ?? "newest",
  };
  const offset = (query.page - 1) * query.pageSize;
  const readPage = async (limit: number, from: number) => {
    const { data, error } = await supabase.rpc("public_store_catalog_page", { ...search, p_limit: limit, p_offset: from });
    if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
    return (data ?? []) as Array<{ product_id: string; total_count: number | string }>;
  };
  const page = await readPage(query.pageSize, offset);
  // The total comes with the rows, so a page past the end has to ask for it.
  const counted = page.length || !offset ? page : await readPage(1, 0);
  const total = Number(counted[0]?.total_count ?? 0);
  const { rows, error } = await readPublicRows(supabase, organizationId, page.map((row) => String(row.product_id)));
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  const items = rows.map((row) => mapPublicProduct(row));
  const recs = await listProductRecommendations(
    supabase,
    organizationId,
    items.map((item) => item.id)
  );
  const { data: members } = items.length
    ? await supabase
        .from("product_category_members")
        .select("product_id, category_id")
        .eq("organization_id", organizationId)
        .in("product_id", items.map((item) => item.id))
    : { data: [] as Array<{ product_id: string; category_id: string }> };
  const categoriesByProduct = new Map<string, string[]>();
  for (const row of members ?? []) {
    const productId = String(row.product_id);
    const current = categoriesByProduct.get(productId) ?? [];
    current.push(String(row.category_id));
    categoriesByProduct.set(productId, current);
  }
  const relatedIds = [...new Set([
    ...items.flatMap((item) => recs.get(item.id)?.upsellProductIds ?? []),
    ...items.flatMap((item) => recs.get(item.id)?.crossSellProductIds ?? []),
  ])].slice(0, MAX_CARD_IDS);
  const bestSellerIds = await publicBestSellerIds(supabase, organizationId);
  const [related, bestSellers] = await Promise.all([
    readPublicRows(supabase, organizationId, relatedIds),
    readPublicRows(supabase, organizationId, bestSellerIds),
  ]);
  const relatedRows = takeCards(relatedIds, related.rows, MAX_CARDS);
  const bestSellerRows = takeCards(bestSellerIds, bestSellers.rows, BEST_SELLER_CARDS);
  const groups = await readStoreGroups(supabase, organizationId, [...rows, ...relatedRows, ...bestSellerRows]);
  const bestSellerSet = new Set(bestSellerRows.map((row) => String(row.id)));
  const isBestSeller = (card: StoreProduct) => cardIds(card).some((id) => bestSellerSet.has(id));
  return {
    items: rows.map((row): PublicProduct => summaryCard(toDetail(row, groups))).map((item) => ({
      ...item,
      bestSeller: isBestSeller(item),
      upsellIds: recs.get(item.id)?.upsellProductIds ?? [],
      crossSellIds: recs.get(item.id)?.crossSellProductIds ?? [],
      categoryIds: categoriesByProduct.get(item.id) ?? [],
    })),
    related: toCards(relatedRows, groups).map((item) => ({ ...item, bestSeller: isBestSeller(item) })),
    bestSellers: toCards(bestSellerRows, groups).map((item) => ({ ...item, bestSeller: true })),
    page: query.page,
    pageSize: query.pageSize,
    total,
  };
}

function toCards(rows: Row[], groups: Map<string, StoreGroup>) {
  return collapseGroups(rows.map((row) => toDetail(row, groups))).map((card): PublicProduct => summaryCard(inStockCard(card)));
}

/** Exact products, for bundles: a size is never swapped for another one, and no group comes along. */
export async function loadPublicProductsByIds(supabase: SupabaseClient, organizationId: string, ids: string[], limit = MAX_CARDS) {
  const { rows } = await readPublicRows(supabase, organizationId, [...new Set(ids)].slice(0, limit));
  // A variant without photos still borrows its group's.
  const bare = rows.filter((row) => !mapProductImageUrls(row.image_urls).imageUrls.length);
  const groups = await readStoreGroups(supabase, organizationId, bare);
  return rows.map((row): ReturnType<typeof mapPublicProduct> => cartProduct(toDetail(row, groups)));
}

/** Up to 24 cards for products someone picked, one per group, in the order they were picked. */
export async function loadPublicProductCards(supabase: SupabaseClient, organizationId: string, ids: string[]) {
  const unique = [...new Set(ids)].slice(0, MAX_CARD_IDS);
  const { rows } = await readPublicRows(supabase, organizationId, unique);
  const cards = takeCards(unique, rows, MAX_CARDS);
  return toCards(cards, await readStoreGroups(supabase, organizationId, cards));
}

/** The same cards with every option, for answers that name sizes and prices. A failed read is an error, not an empty list. */
export async function loadPublicProductDetails(supabase: SupabaseClient, organizationId: string, ids: string[]) {
  const unique = [...new Set(ids)].slice(0, MAX_CARD_IDS);
  const { rows, error } = await readPublicRows(supabase, organizationId, unique);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  const cards = takeCards(unique, rows, MAX_CARDS);
  const groups = await readStoreGroups(supabase, organizationId, cards, { required: true });
  return collapseGroups(cards.map((row) => toDetail(row, groups))).map((card) => inStockCard(card));
}

export async function getPublicProduct(supabase: SupabaseClient, organizationId: string, id: string) {
  const { data, error } = await supabase
    .from("products")
    .select(PUBLIC_PRODUCT_SELECT)
    .eq("organization_id", organizationId)
    .eq("id", id)
    .eq("active", true)
    .eq("store_visible", true)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (!data) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Product not found.", { productId: id });
  const row = data as Row;
  const mapped = toDetail(row, await readStoreGroups(supabase, organizationId, [row]));
  const recs = await listProductRecommendations(supabase, organizationId, [id]);
  const { data: members } = await supabase
    .from("product_category_members")
    .select("category_id")
    .eq("organization_id", organizationId)
    .eq("product_id", id);
  return {
    ...mapped,
    categoryIds: [...new Set((members ?? []).map((row) => String(row.category_id)))],
    upsellIds: recs.get(id)?.upsellProductIds ?? [],
    crossSellIds: recs.get(id)?.crossSellProductIds ?? [],
  };
}

export async function getPublicProductBySlug(
  supabase: SupabaseClient,
  organizationId: string,
  slug: string
) {
  const { data, error } = await supabase
    .from("products")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("public_slug", slug)
    .eq("active", true)
    .eq("store_visible", true)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (!data) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Product not found.");
  return getPublicProduct(supabase, organizationId, String(data.id));
}

export function isStorePolicySlug(value: string): value is StorePolicySlug {
  return (STORE_POLICY_SLUGS as readonly string[]).includes(value);
}

export async function getPublicStorePolicy(supabase: SupabaseClient, workspace: string, slug: StorePolicySlug) {
  const store = await loadPublicStorefront(supabase, { kind: "path", workspace });
  const organizationId = await organizationFromLink(supabase, { kind: "path", workspace });
  const policies = await loadOrganizationPolicies(supabase, organizationId);
  const body = policyBodyForSlug(slug, policies);
  if (!body) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "This policy is not published.");
  return {
    store,
    slug,
    title: STORE_POLICY_TITLES[slug],
    body,
  };
}

export { organizationFromLink };
