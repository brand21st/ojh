import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptSecret } from "@/lib/security/crypto";
import { insertOnce } from "@/lib/supabase/insert-once";
import { AUTOMATION_DEFAULTS, getAutomationSettings } from "@/modules/automation/service";
import { isIndiaPostAcceptedStatus } from "@/modules/india-post/booking-status";
import { parcelDefaultsFromConnection, type WorkspaceParcelDefaults } from "@/modules/india-post/parcel-defaults";
import {
  normalizeShopDomain,
  resolveShopifyAppCredentials,
  shopifyWebhookUrl,
  type ShopifyCredentialRow,
} from "@/modules/shopify/oauth";
import { buildPostBusTrackingUrl } from "@/modules/tracking-pages/host";
import { logError, logInfo } from "@/lib/logger";
import {
  correctShopifyShippingAddress,
  enqueueShopifyAddressCorrection,
  shopifyBookingWaitsForAddressCorrection,
  type ShopifyAddressBookingIntent,
} from "@/modules/shopify/address-corrector";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { isManualCodAmount, shipmentCollectFromOrder } from "@/modules/orders/payment";
import { fetchWithShopifyTimeout, shopifyHttpError } from "@/modules/shopify/http";
import {
  isAppInstallationConnection,
  isGraphqlOnlyShop,
  loadAppInstallationConnection,
  type ShopifyConnectionSource,
} from "@/modules/shopify/token-source";
import { fetchAppOrder, fetchAppOrdersPage, unfulfilledOrdersSearch } from "@/modules/shopify/graphql/orders";
import {
  evaluateShopifyOrderEligibility,
  shopifyFulfillmentOrderLineItemGid,
  shopifyLineItemGid,
} from "@/modules/shopify/eligibility";
import { loadShipmentFulfillmentAllocations } from "@/modules/shopify/allocations";
import { extractIndiaMobileDigits } from "@/lib/phone/india-whatsapp";
import {
  incomingShopifyShippingUnusable,
  normalizeShopifyShipping,
  shopifyAddressPersistence,
  shopifyMayRefreshStoredAddress,
  shopifyPostalCode,
  shopifyRecipientName,
  type NormalizedShopifyShipping,
} from "@/modules/shopify/shipping-contact";
import { extractShopifyTaxSnapshot } from "@/modules/shopify/tax-snapshot";
import {
  bookedShipmentCollectConflict,
  classifyShopifyRemotePayment,
  isShopifyPaymentPayloadStale,
  mergeShopifyPaymentMetadata,
  shopifyCurrentOrderTotal,
  shopifyOperationalOrderTotal,
  shopifyOriginalOrderTotal,
  shopifyOutstandingAmount,
  shopifyPaymentNeedsRefresh,
  shopifyPaymentSnapshotFromMetadata,
  type ShopifyBookingConflict,
  type ShopifyCollectionMode,
  type ShopifyPaymentSnapshot,
  type ShopifyPaymentTransaction,
} from "@/modules/shopify/payment";
import { selectActiveShopifyLineItems, shopifyLineSnapshotNeedsRefresh } from "@/modules/shopify/line-items";
import {
  dimsFromMetafieldEntries,
  manualDimensionLock,
  mergeParcelDimensionsMetadata,
  parcelDimensionsMetadata,
  readParcelDimensionRecord,
  resolveShipmentDimensions,
  type DimensionSource,
  type MetafieldEntry,
  type PackageOption,
  type ResolvedShipmentDimensions,
  type ShipmentUnit,
} from "@/modules/shopify/dimensions";
import { buildShipmentComposition, normalizeShopifyId } from "@/modules/autopack/composition";
import { AUTOPACK_WRITABLE_STATUSES, type DecisionShipment } from "@/modules/autopack/decide";
import type { FulfillmentStatus } from "@/types/domain";

export {
  isShopifyCodGateway,
  mapShopifyCollectable,
  mapShopifyPaymentStatus,
  normalizeShopifyPaymentFields,
} from "@/modules/shopify/payment";

export { shopifyDimensionToCm } from "@/modules/shopify/dimensions";

export const SHOPIFY_API_VERSION = "2025-01";
export const SHOPIFY_GRAPHQL_API_VERSION = "2026-04";
export const ORDER_WEBHOOK_TOPICS = [
  "orders/create",
  "orders/updated",
  "orders/paid",
  "orders/cancelled",
  "fulfillment_orders/progress_reported",
] as const;
/** Live product + stock sync topics; deliveries are ignored unless the workspace turned sync on. */
export const PRODUCT_WEBHOOK_TOPICS = ["products/create", "products/update", "products/delete", "inventory_levels/update"] as const;
export const FULFILLMENT_ORDER_REPORT_PROGRESS = `
  mutation FulfillmentOrderReportProgress($id: ID!, $progressReport: FulfillmentOrderReportProgressInput) {
    fulfillmentOrderReportProgress(id: $id, progressReport: $progressReport) {
      fulfillmentOrder { id status }
      userErrors { field message code }
    }
  }
`;
export const SHOPIFY_ORDER_FULFILLMENT_ORDERS = `
  query ShopifyOrderFulfillmentOrders($id: ID!) {
    order(id: $id) {
      id
      tags
      displayFulfillmentStatus
      fulfillmentOrders(first: 20) {
        nodes { id status }
      }
    }
  }
`;
export const SHOPIFY_ORDER_UPDATE = `
  mutation ShopifyOrderUpdate($input: OrderInput!) {
    orderUpdate(input: $input) {
      order { id tags displayFulfillmentStatus }
      userErrors { field message }
    }
  }
`;
export const SHOPIFY_FULFILLMENT_CREATE = `
  mutation ShopifyFulfillmentCreate($fulfillment: FulfillmentInput!) {
    fulfillmentCreate(fulfillment: $fulfillment) {
      fulfillment {
        id
        status
        trackingInfo { company number url }
      }
      userErrors { field message }
    }
  }
`;
export const SHOPIFY_FULFILLMENT_TRACKING_INFO_UPDATE = `
  mutation ShopifyFulfillmentTrackingInfoUpdate(
    $fulfillmentId: ID!
    $trackingInfoInput: FulfillmentTrackingInput!
    $notifyCustomer: Boolean
  ) {
    fulfillmentTrackingInfoUpdate(
      fulfillmentId: $fulfillmentId
      trackingInfoInput: $trackingInfoInput
      notifyCustomer: $notifyCustomer
    ) {
      fulfillment {
        id
        status
        trackingInfo { company number url }
      }
      userErrors { field message }
    }
  }
`;
export const SHOPIFY_ORDER_FULFILLMENTS = `
  query ShopifyOrderFulfillments($id: ID!) {
    order(id: $id) {
      id
      fulfillments(first: 50) {
        id
        createdAt
        status
        trackingInfo { company number url }
      }
    }
  }
`;
const SHOPIFY_STAGE_TAGS = {
  processing: "postbus-processing",
  booked: "postbus-booked",
  in_transit: "postbus-in-transit",
  delivered: "postbus-delivered",
} as const;
type ShopifyStageTag = keyof typeof SHOPIFY_STAGE_TAGS;

export type ShopifyConnectionRow = ShopifyCredentialRow & {
  /** "app_installation" rows are synthesized from shopify_app_installations (public App Store app). */
  source?: ShopifyConnectionSource;
  id?: string;
  organization_id?: string;
  shop_domain?: string | null;
  encrypted_access_token?: string | null;
  encrypted_refresh_token?: string | null;
  token_expires_at?: string | null;
  refresh_token_expires_at?: string | null;
  status?: string | null;
  last_sync_at?: string | null;
};

export type ShopifyRemoteOrder = {
  /** When the customer placed the order in Shopify. */
  created_at?: string | null;
  id?: number | string;
  name?: string;
  order_number?: number | string;
  email?: string | null;
  cancelled_at?: string | null;
  edited?: boolean | null;
  financial_status?: string | null;
  displayFinancialStatus?: string | null;
  displayFulfillmentStatus?: string | null;
  fulfillment_status?: string | null;
  currency?: string | null;
  subtotal_price?: string | number | null;
  current_subtotal_price?: string | number | null;
  currentSubtotalPriceSet?: { shop_money?: { amount?: string | number | null } } | null;
  total_discounts?: string | number | null;
  total_shipping_price_set?: { shop_money?: { amount?: string } } | null;
  total_tax?: string | number | null;
  total_price?: string | number | null;
  current_total_price?: string | number | null;
  currentTotalPriceSet?: { shop_money?: { amount?: string | number | null } } | null;
  total_outstanding?: string | number | null;
  totalOutstandingSet?: { shop_money?: { amount?: string | number | null } } | null;
  phone?: string | null;
  shipping_address?: Record<string, string | null> | null;
  billing_address?: Record<string, string | null> | null;
  customer?: { first_name?: string | null; last_name?: string | null; email?: string | null; phone?: string | null } | null;
  payment_gateway_names?: string[] | null;
  paymentGatewayNames?: string[] | null;
  gateway?: string | null;
  source_name?: string | null;
  sourceName?: string | null;
  updated_at?: string | null;
  updatedAt?: string | null;
  transactions?: ShopifyPaymentTransaction[] | null;
  tags?: string | string[] | null;
  line_items?: ShopifyRemoteLineItem[];
};

export type ShopifyWeightValue =
  | number
  | string
  | { value?: number | string | null; unit?: string | null }
  | null;

export type ShopifyRemoteLineItem = {
  id?: string | number | null;
  title?: string;
  name?: string | null;
  variant_title?: string | null;
  sku?: string | null;
  quantity?: number;
  current_quantity?: number | null;
  unfulfilled_quantity?: number | null;
  fulfillable_quantity?: number | null;
  requires_shipping?: boolean | null;
  price?: string | number;
  grams?: number | string | null;
  weight?: ShopifyWeightValue;
  weight_unit?: string | null;
  product_id?: number | string | null;
  variant_id?: number | string | null;
  image?: { src?: string | null; url?: string | null } | string | null;
  variant?: {
    grams?: number | string | null;
    weight?: ShopifyWeightValue;
    weight_unit?: string | null;
    image?: { src?: string | null; url?: string | null } | null;
  } | null;
  length_cm?: number | null;
  width_cm?: number | null;
  height_cm?: number | null;
};

type ShopifyProductImage = { id?: number | string; src?: string | null };
type ShopifyProduct = {
  id?: number | string;
  title?: string | null;
  image?: { src?: string | null } | null;
  images?: ShopifyProductImage[];
  variants?: Array<{
    id?: number | string;
    sku?: string | null;
    title?: string | null;
    image_id?: number | string | null;
    grams?: number | string | null;
    weight?: ShopifyWeightValue;
    weight_unit?: string | null;
  }>;
};

export type ShopifyParcelDims = {
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  weightGrams: number | null;
};

type ShopifyVariantShipping = {
  grams?: number | null;
  weight?: { value: number; unit: string } | null;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
};

const SHOPIFY_VARIANT_SHIPPING_QUERY = `
  query ShopifyVariantShipping($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on ProductVariant {
        id
        metafields(first: 25) { nodes { namespace key value type } }
        product { metafields(first: 25) { nodes { namespace key value type } } }
        customLength: metafield(namespace: "custom", key: "length") { value type }
        customWidth: metafield(namespace: "custom", key: "width") { value type }
        customHeight: metafield(namespace: "custom", key: "height") { value type }
        customLengthCm: metafield(namespace: "custom", key: "length_cm") { value type }
        customWidthCm: metafield(namespace: "custom", key: "width_cm") { value type }
        customHeightCm: metafield(namespace: "custom", key: "height_cm") { value type }
        customPackageLength: metafield(namespace: "custom", key: "package_length") { value type }
        customPackageWidth: metafield(namespace: "custom", key: "package_width") { value type }
        customPackageHeight: metafield(namespace: "custom", key: "package_height") { value type }
        shippingLength: metafield(namespace: "shipping", key: "length") { value type }
        shippingWidth: metafield(namespace: "shipping", key: "width") { value type }
        shippingHeight: metafield(namespace: "shipping", key: "height") { value type }
        shippingLengthCm: metafield(namespace: "shipping", key: "length_cm") { value type }
        shippingWidthCm: metafield(namespace: "shipping", key: "width_cm") { value type }
        shippingHeightCm: metafield(namespace: "shipping", key: "height_cm") { value type }
      }
    }
  }
`;

const SHOPIFY_DIM_METAFIELD_ALIASES = [
  ["customLength", "custom.length"],
  ["customWidth", "custom.width"],
  ["customHeight", "custom.height"],
  ["customLengthCm", "custom.length_cm"],
  ["customWidthCm", "custom.width_cm"],
  ["customHeightCm", "custom.height_cm"],
  ["customPackageLength", "custom.package_length"],
  ["customPackageWidth", "custom.package_width"],
  ["customPackageHeight", "custom.package_height"],
  ["shippingLength", "shipping.length"],
  ["shippingWidth", "shipping.width"],
  ["shippingHeight", "shipping.height"],
  ["shippingLengthCm", "shipping.length_cm"],
  ["shippingWidthCm", "shipping.width_cm"],
  ["shippingHeightCm", "shipping.height_cm"],
] as const;

export type ShopifyProductImageCatalog = {
  bySku: Map<string, string>;
  byTitle: Map<string, string>;
};

const shopifyImageBackfillInFlight = new Set<string>();

export function shopifyLineItemImageUrl(
  item: ShopifyRemoteLineItem,
  product?: ShopifyProduct | null
) {
  if (typeof item.image === "string" && item.image.trim()) return item.image.trim();
  const nested = item.image && typeof item.image === "object" ? item.image.src || item.image.url : null;
  if (nested?.trim()) return nested.trim();
  const variantImage = item.variant?.image?.src || item.variant?.image?.url;
  if (variantImage?.trim()) return variantImage.trim();
  if (!product) return null;
  const variant = product.variants?.find((row) => String(row.id) === String(item.variant_id ?? ""));
  if (variant?.image_id != null) {
    const match = product.images?.find((image) => String(image.id) === String(variant.image_id));
    if (match?.src?.trim()) return match.src.trim();
  }
  return product.image?.src?.trim() || product.images?.[0]?.src?.trim() || null;
}

export function shopifyImageLookupKey(value: string | null | undefined) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s*:\s*/g, ":")
    .replace(/\s+/g, " ");
}

export function indexShopifyProductsForLineItemImages(products: ShopifyProduct[]): ShopifyProductImageCatalog {
  const bySku = new Map<string, string>();
  const byTitle = new Map<string, string>();
  const remember = (map: Map<string, string>, key: string | null | undefined, src: string) => {
    const normalized = shopifyImageLookupKey(key);
    if (!normalized || map.has(normalized)) return;
    map.set(normalized, src);
  };
  for (const product of products) {
    const featured = product.image?.src?.trim() || product.images?.[0]?.src?.trim() || "";
    if (featured) remember(byTitle, product.title, featured);
    for (const variant of product.variants ?? []) {
      let src = featured;
      if (variant.image_id != null) {
        const match = product.images?.find((image) => String(image.id) === String(variant.image_id));
        if (match?.src?.trim()) src = match.src.trim();
      }
      if (!src) continue;
      remember(bySku, variant.sku, src);
      const variantTitle = String(variant.title ?? "").trim();
      const combined =
        variantTitle && variantTitle.toLowerCase() !== "default title" && product.title
          ? `${product.title} - ${variantTitle}`
          : product.title || variantTitle;
      remember(byTitle, combined, src);
    }
  }
  return { bySku, byTitle };
}

export function shopifyCatalogImageForLineItem(
  title: string | null | undefined,
  sku: string | null | undefined,
  catalog: ShopifyProductImageCatalog
) {
  const skuKey = shopifyImageLookupKey(sku);
  if (skuKey && catalog.bySku.has(skuKey)) return catalog.bySku.get(skuKey) ?? null;
  const titleKey = shopifyImageLookupKey(title);
  if (titleKey && catalog.byTitle.has(titleKey)) return catalog.byTitle.get(titleKey) ?? null;
  return null;
}

export type OrderLineItemImageRow = {
  id?: string;
  title?: string | null;
  sku?: string | null;
  imageUrl?: string | null;
  image_url?: string | null;
};

export type OrderWithLineItemImages = {
  source?: string | null;
  lineItems?: OrderLineItemImageRow[];
};

const shopifyCatalogCache = new Map<string, { catalog: ShopifyProductImageCatalog | null; at: number }>();
const SHOPIFY_CATALOG_TTL_MS = 5 * 60 * 1000;
const SHOPIFY_CATALOG_FAILURE_TTL_MS = 60 * 1000;

export function applyShopifyCatalogToLineItems(
  items: OrderLineItemImageRow[],
  catalog: ShopifyProductImageCatalog
) {
  const patches: Array<{ id: string; src: string }> = [];
  for (const item of items) {
    const current = String(item.imageUrl ?? item.image_url ?? "").trim();
    if (current) continue;
    const src = shopifyCatalogImageForLineItem(item.title, item.sku, catalog);
    if (!src) continue;
    item.imageUrl = src;
    item.image_url = src;
    if (item.id) patches.push({ id: item.id, src });
  }
  return patches;
}

function getCachedShopifyProductImageCatalog(organizationId: string): ShopifyProductImageCatalog | null {
  const cached = shopifyCatalogCache.get(organizationId);
  if (!cached?.catalog) return null;
  if (Date.now() - cached.at >= SHOPIFY_CATALOG_TTL_MS) return null;
  return cached.catalog;
}

function shopifyOrdersMissingLineItemImages(orders: OrderWithLineItemImages[]) {
  return orders
    .filter((order) => String(order.source ?? "").toUpperCase() === "SHOPIFY")
    .some((order) =>
      (order.lineItems ?? []).some((item) => !String(item.imageUrl ?? item.image_url ?? "").trim())
    );
}

function applyShopifyCatalogToOrders(orders: OrderWithLineItemImages[], catalog: ShopifyProductImageCatalog) {
  const patches: Array<{ id: string; src: string }> = [];
  for (const order of orders) {
    if (String(order.source ?? "").toUpperCase() !== "SHOPIFY") continue;
    patches.push(...applyShopifyCatalogToLineItems(order.lineItems ?? [], catalog));
  }
  return patches;
}

function persistShopifyLineItemImagePatches(
  supabase: SupabaseClient,
  organizationId: string,
  patches: Array<{ id: string; src: string }>
) {
  if (!patches.length) return;
  void Promise.all(
    patches.map((patch) =>
      supabase
        .from("order_line_items")
        .update({ image_url: patch.src })
        .eq("id", patch.id)
        .eq("organization_id", organizationId)
        .is("image_url", null)
    )
  ).catch((error) => {
    logError("shopify.line-item-images.enrich", {
      organizationId,
      message: error instanceof Error ? error.message : "unknown",
    });
  });
}

export function enrichShopifyLineItemImagesFromCache(
  supabase: SupabaseClient,
  organizationId: string,
  orders: OrderWithLineItemImages[]
) {
  if (!shopifyOrdersMissingLineItemImages(orders)) return;
  const catalog = getCachedShopifyProductImageCatalog(organizationId);
  if (!catalog) return;
  persistShopifyLineItemImagePatches(
    supabase,
    organizationId,
    applyShopifyCatalogToOrders(orders, catalog)
  );
}

async function loadShopifyProductImageCatalog(
  supabase: SupabaseClient,
  organizationId: string
): Promise<ShopifyProductImageCatalog | null> {
  const cached = shopifyCatalogCache.get(organizationId);
  if (cached) {
    const ttl = cached.catalog ? SHOPIFY_CATALOG_TTL_MS : SHOPIFY_CATALOG_FAILURE_TTL_MS;
    if (Date.now() - cached.at < ttl) return cached.catalog;
  }

  let catalog: ShopifyProductImageCatalog | null = null;
  try {
    const db = hasAdminClient() ? createAdminClient() : supabase;
    const connection = await loadShopifyConnection(db, organizationId);
    const token = connection?.shop_domain ? await resolveShopifyAdminToken(connection) : null;
    if (connection?.shop_domain && token) {
      catalog = await fetchShopifyProductImageCatalog(connection.shop_domain, token);
    }
  } catch (error) {
    logError("shopify.line-item-images.catalog", {
      organizationId,
      message: error instanceof Error ? error.message : "unknown",
    });
  }
  shopifyCatalogCache.set(organizationId, { catalog, at: Date.now() });
  return catalog;
}

export async function enrichShopifyLineItemImagesInOrders(
  supabase: SupabaseClient,
  organizationId: string,
  orders: OrderWithLineItemImages[]
) {
  if (!shopifyOrdersMissingLineItemImages(orders)) return;

  enrichShopifyLineItemImagesFromCache(supabase, organizationId, orders);
  if (!shopifyOrdersMissingLineItemImages(orders)) return;

  const catalog = await loadShopifyProductImageCatalog(supabase, organizationId);
  if (!catalog) return;

  persistShopifyLineItemImagePatches(
    supabase,
    organizationId,
    applyShopifyCatalogToOrders(orders, catalog)
  );
}

export type ShopifySyncResult = {
  imported: number;
  updated: number;
  skipped: number;
  hasMore: boolean;
  connected: boolean;
  nextPageInfo?: string | null;
  /** App installs: the created_at window the cursor belongs to; continuation jobs must reuse it. */
  since?: string | null;
};

export function shopifyReadyToSync(row?: ShopifyConnectionRow | null) {
  if (isAppInstallationConnection(row)) return Boolean(row?.shop_domain && row.encrypted_access_token);
  return Boolean(row?.shop_domain && resolveShopifyAppCredentials(row));
}

export function nextShopifyOrderStatus(input: {
  cancelledAt?: string | null;
  fulfillmentStatus: FulfillmentStatus;
  currentStatus?: string | null;
}) {
  if (input.cancelledAt) return "CANCELLED";
  const current = (input.currentStatus ?? "").toUpperCase();
  if (input.fulfillmentStatus === "FULFILLED") {
    if (["BOOKED", "IN_TRANSIT", "DELIVERED"].includes(current)) return current;
    return "SHIPPED";
  }
  if (["PROCESSING", "BOOKED", "SHIPPED", "IN_TRANSIT", "DELIVERED"].includes(current)) {
    return current;
  }
  return "READY";
}

export function shopifyFulfillmentOrderGid(id: number | string) {
  const raw = String(id);
  return raw.startsWith("gid://") ? raw : `gid://shopify/FulfillmentOrder/${raw}`;
}

export function shopifyFulfillmentGid(id: number | string) {
  const raw = String(id);
  return raw.startsWith("gid://") ? raw : `gid://shopify/Fulfillment/${raw}`;
}

export function shopifyNumericId(id: number | string) {
  const raw = String(id).trim();
  const fromGid = raw.match(/\/(\d+)\s*$/);
  const value = fromGid ? Number(fromGid[1]) : Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function shopifyOrderGid(id: number | string) {
  const raw = String(id);
  return raw.startsWith("gid://") ? raw : `gid://shopify/Order/${raw}`;
}

export function shopifyRemoteSignalsProcessing(remote: { tags?: string | string[] | null }) {
  const tags = Array.isArray(remote.tags) ? remote.tags.join(",") : String(remote.tags ?? "");
  return tags
    .split(",")
    .some((tag) => tag.trim().toLowerCase() === SHOPIFY_STAGE_TAGS.processing);
}

export function shouldNotifyWatiForShopifyProcessing(currentStatus?: string | null) {
  const current = (currentStatus ?? "").toUpperCase();
  return !["BOOKED", "SHIPPED", "IN_TRANSIT", "DELIVERED", "CANCELLED"].includes(current);
}

export async function notifyShopifyProcessingWati(
  supabase: SupabaseClient,
  organizationId: string,
  orderId: string
) {
  const { data: order } = await supabase
    .from("orders")
    .select("status")
    .eq("id", orderId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!shouldNotifyWatiForShopifyProcessing(order?.status)) return { skipped: true, reason: "advanced" };
  try {
    const { enqueueWatiNotify } = await import("@/modules/wati/send");
    await enqueueWatiNotify(supabase, organizationId, "processing", { orderId });
  } catch {
    // WhatsApp Wati is optional.
  }
  try {
    const { enqueueVachatNotify } = await import("@/modules/vachat/send");
    await enqueueVachatNotify(supabase, organizationId, "processing", { orderId });
  } catch {
    // Vachat is optional.
  }
  return { skipped: false };
}

export function nextShopifyStageTags(
  existing: string[] | string | null | undefined,
  stage: ShopifyStageTag
) {
  const list = Array.isArray(existing)
    ? existing
    : String(existing ?? "")
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean);
  return [...list.filter((tag) => !/^postbus-/i.test(tag)), SHOPIFY_STAGE_TAGS[stage]];
}

export function canReportShopifyFulfillmentProgress(status?: string | null) {
  const value = (status || "open").toLowerCase().replace(/[\s-]/g, "_");
  return value === "open" || value === "in_progress";
}

export function canCreateShopifyFulfillment(status?: string | null) {
  return canReportShopifyFulfillmentProgress(status);
}

export function parseShopifyProgressReported(payload: unknown) {
  const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const fulfillmentOrder =
    record.fulfillment_order && typeof record.fulfillment_order === "object"
      ? (record.fulfillment_order as Record<string, unknown>)
      : record;
  const status = String(fulfillmentOrder.status ?? record.status ?? "").toLowerCase();
  const sourceOrderId = fulfillmentOrder.order_id ?? record.order_id ?? "";
  return {
    status,
    sourceOrderId: sourceOrderId ? String(sourceOrderId) : "",
    inProgress: status === "in_progress",
  };
}

export function mapShopifyFulfillmentStatus(value?: string | null, cancelledAt?: string | null): FulfillmentStatus {
  if (cancelledAt) return "CANCELLED";
  switch ((value || "").toLowerCase()) {
    case "fulfilled":
      return "FULFILLED";
    case "partial":
      return "PARTIAL";
    default:
      return "UNFULFILLED";
  }
}

export function isUnfulfilledShopifyOrder(
  order: Pick<ShopifyRemoteOrder, "fulfillment_status" | "displayFulfillmentStatus" | "cancelled_at" | "line_items">
) {
  return evaluateShopifyOrderEligibility(order).eligibleForImport;
}

export function shopifyOrderNumber(order: ShopifyRemoteOrder, sourceId: string) {
  const name = String(order.name || "").trim();
  if (name) return name;
  if (order.order_number) return `#${order.order_number}`;
  return `SH-${sourceId}`;
}

export function shopifyLineItemTitle(item: {
  name?: string | null;
  title?: string | null;
  variant_title?: string | null;
}) {
  const fullName = String(item.name || "").trim();
  if (fullName) return fullName;
  const title = String(item.title || "").trim();
  const variant = String(item.variant_title || "").trim();
  if (title && variant && !title.toLowerCase().includes(variant.toLowerCase())) {
    return `${title} — ${variant}`;
  }
  return title || "Item";
}

const SHOPIFY_GRAMS_PER_UNIT: Record<string, number> = {
  g: 1,
  gram: 1,
  grams: 1,
  kg: 1000,
  kilogram: 1000,
  kilograms: 1000,
  oz: 28.3495,
  ounce: 28.3495,
  ounces: 28.3495,
  lb: 453.592,
  lbs: 453.592,
  pound: 453.592,
  pounds: 453.592,
};

const SHOPIFY_WEIGHT_LOCKED_ORDER = new Set(["BOOKED", "SHIPPED", "IN_TRANSIT", "DELIVERED", "CANCELLED"]);
const SHOPIFY_WEIGHT_LOCKED_SHIPMENT = new Set([
  "VALIDATING",
  "QUEUED",
  "BOOKING",
  "BOOKED",
  "LABEL_PENDING",
  "LABEL_READY",
  "MANIFEST_PENDING",
  "MANIFEST_READY",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "NDR",
]);

function shopifyNumeric(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const amount = typeof value === "number" ? value : Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function shopifyWeightPair(weight: ShopifyWeightValue | undefined, unit?: string | null) {
  if (weight && typeof weight === "object") {
    const value = shopifyNumeric(weight.value);
    if (value == null) return null;
    return { value, unit: weight.unit ?? unit ?? null };
  }
  const value = shopifyNumeric(weight);
  if (value == null) return null;
  return { value, unit: unit ?? null };
}

export function shopifyWeightToGrams(value: number, unit?: string | null) {
  const factor = SHOPIFY_GRAMS_PER_UNIT[String(unit || "").trim().toLowerCase()];
  if (!factor || !Number.isFinite(value) || value <= 0) return null;
  const grams = Math.round(value * factor);
  return grams > 0 ? grams : null;
}

/** Per-unit grams. Shopify product weight is not multiplied by quantity. */
export function shopifyLineItemWeightGrams(item: ShopifyRemoteLineItem) {
  const grams = shopifyNumeric(item.grams);
  if (grams != null && grams >= 1) return Math.round(grams);

  const variantGrams = shopifyNumeric(item.variant?.grams);
  if (variantGrams != null && variantGrams >= 1) return Math.round(variantGrams);

  const pairs = [
    shopifyWeightPair(item.weight, item.weight_unit),
    shopifyWeightPair(item.variant?.weight, item.variant?.weight_unit ?? item.weight_unit),
  ];
  for (const pair of pairs) {
    if (!pair || pair.value <= 0 || !pair.unit) continue;
    const converted = shopifyWeightToGrams(pair.value, pair.unit);
    if (converted) return converted;
  }

  if (grams != null && grams > 0 && grams < 1) return Math.round(grams * 1000);
  return null;
}

export function shopifyVariantGid(id: number | string | null | undefined) {
  const raw = String(id ?? "").trim();
  if (!raw) return null;
  if (raw.startsWith("gid://")) return raw;
  return `gid://shopify/ProductVariant/${raw}`;
}

function metafieldMapFromVariantNode(node: Record<string, unknown> | null | undefined) {
  const map = new Map<string, string>();
  if (!node) return map;
  for (const [alias, key] of SHOPIFY_DIM_METAFIELD_ALIASES) {
    const field = node[alias] as { value?: string | null } | null | undefined;
    if (field?.value == null || field.value === "") continue;
    map.set(key, field.value);
  }
  return map;
}

function metafieldNodes(value: unknown): MetafieldEntry[] {
  const nodes = (value as { nodes?: MetafieldEntry[] } | null | undefined)?.nodes;
  return Array.isArray(nodes) ? nodes : [];
}

function dimsFromMetafields(fields: Map<string, string>) {
  const entries: MetafieldEntry[] = [];
  for (const [key, value] of fields) {
    const dot = key.indexOf(".");
    entries.push({
      namespace: dot >= 0 ? key.slice(0, dot) : "custom",
      key: dot >= 0 ? key.slice(dot + 1) : key,
      value,
    });
  }
  return dimsFromMetafieldEntries(entries);
}

export function shopifyShipmentUnits(items: ShopifyRemoteLineItem[]): ShipmentUnit[] {
  const units: ShipmentUnit[] = [];
  for (const item of items) {
    if (item.requires_shipping === false) continue;
    const remaining = item.unfulfilled_quantity ?? item.fulfillable_quantity ?? item.quantity;
    const quantity = remaining == null ? 0 : Number(remaining) || 0;
    if (quantity <= 0) continue;
    units.push({
      quantity,
      lengthCm: shopifyNumeric(item.length_cm),
      widthCm: shopifyNumeric(item.width_cm),
      heightCm: shopifyNumeric(item.height_cm),
    });
  }
  return units;
}

export function shopifyParcelFromLineItems(items: ShopifyRemoteLineItem[]): ShopifyParcelDims {
  let weightGrams = 0;
  for (const item of items) {
    if (item.requires_shipping === false) continue;
    const remaining = item.unfulfilled_quantity ?? item.fulfillable_quantity ?? item.quantity;
    const quantity = remaining == null ? 0 : Number(remaining) || 0;
    const grams = shopifyLineItemWeightGrams(item);
    if (grams && quantity > 0) weightGrams += grams * quantity;
  }
  const resolved = resolveShipmentDimensions({ units: shopifyShipmentUnits(items) });
  const single = resolved?.source === "shopify" ? resolved : null;
  return {
    weightGrams: weightGrams > 0 ? Math.round(weightGrams) : null,
    lengthCm: single?.lengthCm ?? null,
    widthCm: single?.widthCm ?? null,
    heightCm: single?.heightCm ?? null,
  };
}

export type ShopifyShipmentDimExtras = {
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  dimensionSource?: DimensionSource;
  dimensionPackageId?: string;
  dimensionPackageName?: string;
  /** packaging_history id when dimensionSource is autopack_history. */
  dimensionEvidenceId?: string;
};

export function shopifyShipmentParcelExtras(
  lineItems: ShopifyRemoteLineItem[],
  workspace?: WorkspaceParcelDefaults | null,
  packages?: PackageOption[]
): ShopifyShipmentDimExtras {
  return shopifyResolvedShipmentDims(lineItems, workspace, packages);
}

/**
 * Single-unit Shopify metafield measurements, then one unambiguous PostBus package,
 * then a merchant default package. Saved Shopify packages are not readable on Admin 2026-04.
 */
export function shopifyResolvedShipmentDims(
  lineItems: ShopifyRemoteLineItem[],
  workspace?: WorkspaceParcelDefaults | null,
  packages?: PackageOption[]
): ShopifyShipmentDimExtras {
  const resolved = resolveShipmentDimensions({
    units: shopifyShipmentUnits(lineItems),
    packages,
    defaultPackage:
      workspace?.lengthCm != null && workspace.widthCm != null && workspace.heightCm != null
        ? { lengthCm: workspace.lengthCm, widthCm: workspace.widthCm, heightCm: workspace.heightCm }
        : null,
  });
  if (!resolved) return {};
  return {
    lengthCm: resolved.lengthCm,
    widthCm: resolved.widthCm,
    heightCm: resolved.heightCm,
    dimensionSource: resolved.source,
    ...(resolved.packageId ? { dimensionPackageId: resolved.packageId } : {}),
    ...(resolved.packageName ? { dimensionPackageName: resolved.packageName } : {}),
  };
}

function shipmentDimChoice(extras: ShopifyShipmentDimExtras): ResolvedShipmentDimensions | null {
  if (extras.lengthCm == null || extras.widthCm == null || extras.heightCm == null || !extras.dimensionSource) {
    return null;
  }
  return {
    lengthCm: extras.lengthCm,
    widthCm: extras.widthCm,
    heightCm: extras.heightCm,
    source: extras.dimensionSource,
    packageId: extras.dimensionPackageId,
    packageName: extras.dimensionPackageName,
  };
}

async function loadOrganizationPackages(supabase: SupabaseClient, organizationId: string): Promise<PackageOption[]> {
  try {
    const { data, error } = await supabase
      .from("user_shipment_presets")
      .select("id, name, length_cm, width_cm, height_cm")
      .eq("organization_id", organizationId);
    if (error || !Array.isArray(data)) return [];
    return data.flatMap((row) => {
      const lengthCm = Number((row as { length_cm?: number }).length_cm);
      const widthCm = Number((row as { width_cm?: number }).width_cm);
      const heightCm = Number((row as { height_cm?: number }).height_cm);
      if (!(lengthCm > 0 && widthCm > 0 && heightCm > 0)) return [];
      return [
        {
          id: String((row as { id?: string }).id ?? ""),
          name: String((row as { name?: string }).name ?? "Package"),
          lengthCm,
          widthCm,
          heightCm,
        },
      ];
    });
  } catch {
    return [];
  }
}

async function loadWorkspaceParcelDefaults(supabase: SupabaseClient, organizationId: string) {
  try {
    const { data } = await supabase
      .from("india_post_connections")
      .select("default_length_cm, default_width_cm, default_height_cm, default_weight_grams")
      .eq("organization_id", organizationId)
      .maybeSingle();
    return parcelDefaultsFromConnection(data);
  } catch {
    return parcelDefaultsFromConnection(null);
  }
}

export function applyShopifyProductShippingToLineItem(
  item: ShopifyRemoteLineItem,
  product?: ShopifyProduct | null,
  shipping?: ShopifyVariantShipping | null
): ShopifyRemoteLineItem {
  let next: ShopifyRemoteLineItem = { ...item };
  const variant = product?.variants?.find((row) => String(row.id) === String(item.variant_id ?? ""));

  if (!shopifyLineItemImageUrl(next) && product) {
    const src = shopifyLineItemImageUrl(item, product);
    if (src) next = { ...next, image: { src } };
  }

  if (shopifyLineItemWeightGrams(next) == null) {
    const mergedVariant = {
      ...next.variant,
      grams: next.variant?.grams ?? variant?.grams ?? shipping?.grams ?? null,
      weight: next.variant?.weight ?? variant?.weight ?? shipping?.weight ?? null,
      weight_unit: next.variant?.weight_unit ?? variant?.weight_unit ?? shipping?.weight?.unit ?? null,
    };
    if (mergedVariant.grams != null || mergedVariant.weight != null) {
      next = { ...next, variant: mergedVariant };
    }
  }

  const lengthCm = next.length_cm ?? shipping?.lengthCm ?? null;
  const widthCm = next.width_cm ?? shipping?.widthCm ?? null;
  const heightCm = next.height_cm ?? shipping?.heightCm ?? null;
  if (lengthCm && widthCm && heightCm) {
    next = { ...next, length_cm: lengthCm, width_cm: widthCm, height_cm: heightCm };
  }
  return next;
}

function attachShopifyTax(metadata: Record<string, unknown>, remote: ShopifyRemoteOrder) {
  const tax = extractShopifyTaxSnapshot(remote);
  if (!tax) return metadata;
  return { ...metadata, shopify_tax: tax };
}

/** Keeps when the customer ordered; orders.created_at is when PostBus imported it. */
export function attachShopifyOrderedAt(metadata: Record<string, unknown>, remote: ShopifyRemoteOrder) {
  const placed = Date.parse(String(remote.created_at ?? ""));
  if (!Number.isFinite(placed)) return metadata;
  return { ...metadata, source_created_at: new Date(placed).toISOString() };
}

function attachShopifyTotals(
  metadata: Record<string, unknown>,
  remote: ShopifyRemoteOrder,
  originalTotal: number | null,
  currentTotal: number
) {
  return {
    ...metadata,
    shopifyTotals: {
      originalTotal,
      currentTotal: shopifyNumeric(remote.current_total_price) ?? shopifyNumeric(remote.currentTotalPriceSet?.shop_money?.amount),
      originalSubtotal: shopifyNumeric(remote.subtotal_price),
      currentSubtotal:
        shopifyNumeric(remote.current_subtotal_price) ?? shopifyNumeric(remote.currentSubtotalPriceSet?.shop_money?.amount),
      operationalTotal: currentTotal,
      sourceUpdatedAt: remote.updated_at || remote.updatedAt || null,
    },
  };
}

function attachShopifyLockedReconciliation(
  metadata: Record<string, unknown>,
  input: {
    storedTotal: number | null;
    shopifyCurrentTotal: number;
    shopifyOriginalTotal: number | null;
    outstanding: number | null;
  }
) {
  return {
    ...metadata,
    shopifyLockedReconciliation: {
      at: new Date().toISOString(),
      lockedTotal: input.storedTotal,
      shopifyCurrentTotal: input.shopifyCurrentTotal,
      shopifyOriginalTotal: input.shopifyOriginalTotal,
      outstanding: input.outstanding,
      reason: "booking_snapshot_locked",
    },
  };
}

export function shopifyOrderSnapshotLocked(orderStatus?: string | null) {
  return SHOPIFY_WEIGHT_LOCKED_ORDER.has(String(orderStatus ?? "").toUpperCase());
}

export function shopifyShipmentSnapshotLocked(status?: string | null) {
  return SHOPIFY_WEIGHT_LOCKED_SHIPMENT.has(String(status ?? "").toUpperCase());
}

async function enqueueSalesInvoiceQuietly(
  supabase: SupabaseClient,
  organizationId: string,
  orderId: string,
  event: "ORDER_CREATED" | "PAYMENT_CONFIRMED",
  userId?: string
) {
  try {
    const { maybeEnqueueSalesInvoice } = await import("@/modules/sales-invoices/auto");
    await maybeEnqueueSalesInvoice(supabase, { organizationId, orderId, event, userId });
  } catch {
    // Sales invoice automation is optional and must not block Shopify import.
  }
}

function shopifyLineItemRows(organizationId: string, orderId: string, lineItems: ShopifyRemoteLineItem[]) {
  return lineItems.map((item) => {
    const remaining = item.unfulfilled_quantity ?? item.fulfillable_quantity;
    return {
      organization_id: organizationId,
      order_id: orderId,
      title: shopifyLineItemTitle(item),
      sku: item.sku ? String(item.sku) : null,
      variant: item.variant_title ? String(item.variant_title) : null,
      quantity: Number(item.quantity ?? 1),
      unfulfilled_quantity: remaining == null ? null : Math.max(0, Number(remaining) || 0),
      source_line_item_id: shopifyLineItemGid(item.id) ?? (item.id != null ? String(item.id) : null),
      requires_shipping: item.requires_shipping !== false,
      unit_price: Number(item.price ?? 0),
      weight_grams: shopifyLineItemWeightGrams(item),
      weight_edited: false,
      image_url: shopifyLineItemImageUrl(item),
    };
  });
}

function shopifyWeightKey(title?: string | null, sku?: string | null) {
  return `${String(title ?? "").trim().toLowerCase()}|${String(sku ?? "").trim().toLowerCase()}`;
}

export function preserveEditedShopifyLineWeights<T extends { title: string; sku: string | null; weight_grams: number | null }>(
  rows: T[],
  existing: Array<{
    title?: string | null;
    sku?: string | null;
    weight_grams?: number | null;
    weight_edited?: boolean | null;
  }>
) {
  const edited = new Map<string, number | null>();
  for (const row of existing) {
    if (!row.weight_edited) continue;
    edited.set(shopifyWeightKey(row.title, row.sku), row.weight_grams ?? null);
  }
  return rows.map((row) => {
    const key = shopifyWeightKey(row.title, row.sku);
    if (!edited.has(key)) return row;
    return { ...row, weight_grams: edited.get(key) ?? null, weight_edited: true };
  });
}

async function applyShopifyLineItemImages(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    orderId: string;
    lineItems: ShopifyRemoteLineItem[];
  }
) {
  const { data: existingItems, error } = await supabase
    .from("order_line_items")
    .select("id, title, sku, image_url")
    .eq("organization_id", input.organizationId)
    .eq("order_id", input.orderId);
  if (error || !Array.isArray(existingItems) || !existingItems.length) return;

  const byKey = new Map<string, string>();
  for (const item of input.lineItems) {
    const src = shopifyLineItemImageUrl(item);
    if (!src) continue;
    byKey.set(shopifyWeightKey(shopifyLineItemTitle(item), item.sku ? String(item.sku) : null), src);
  }

  for (const row of existingItems as Array<{
    id: string;
    title?: string | null;
    sku?: string | null;
    image_url?: string | null;
  }>) {
    if (String(row.image_url ?? "").trim()) continue;
    const src = byKey.get(shopifyWeightKey(row.title, row.sku));
    if (!src) continue;
    await supabase
      .from("order_line_items")
      .update({ image_url: src })
      .eq("id", row.id)
      .eq("organization_id", input.organizationId);
  }
}

async function shopifyBookingSnapshotLocked(
  supabase: SupabaseClient,
  organizationId: string,
  orderId: string,
  orderStatus?: string | null
) {
  if (shopifyOrderSnapshotLocked(orderStatus)) return true;
  const { data: shipments, error } = await supabase
    .from("shipments")
    .select("status")
    .eq("organization_id", organizationId)
    .eq("order_id", orderId);
  if (error) return true;
  return (Array.isArray(shipments) ? shipments : []).some((row) =>
    shopifyShipmentSnapshotLocked(String((row as { status?: string }).status ?? ""))
  );
}

async function refreshShopifyLineItems(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    orderId: string;
    orderStatus?: string | null;
    lineItems: ShopifyRemoteLineItem[];
    sourceUpdatedAt?: string | null;
  }
) {
  if (!input.lineItems.length) return;
  if (await shopifyBookingSnapshotLocked(supabase, input.organizationId, input.orderId, input.orderStatus)) {
    await applyShopifyLineItemImages(supabase, input);
    return;
  }

  const { data: existingItems, error: itemsReadError } = await supabase
    .from("order_line_items")
    .select("title, sku, weight_grams, weight_edited")
    .eq("organization_id", input.organizationId)
    .eq("order_id", input.orderId);
  if (itemsReadError) return;

  const rows = preserveEditedShopifyLineWeights(
    shopifyLineItemRows(input.organizationId, input.orderId, input.lineItems),
    Array.isArray(existingItems) ? existingItems : []
  );

  const { data, error } = await supabase.rpc("replace_shopify_order_line_items", {
    p_organization_id: input.organizationId,
    p_order_id: input.orderId,
    p_source_updated_at: input.sourceUpdatedAt ?? null,
    p_lines: rows,
  });
  if (error) throw new Error(error.message);
  const action = String((data as { action?: string } | null)?.action ?? "");
  if (action === "skipped_locked") {
    await applyShopifyLineItemImages(supabase, input);
    return;
  }
  if (action === "skipped_stale") return;
  await persistShopifyLineVariantIds(supabase, input).catch(() => undefined);

  await applyShopifyParcelToShipment(supabase, {
    organizationId: input.organizationId,
    orderId: input.orderId,
    orderStatus: input.orderStatus,
    userId: undefined,
    lineItems: input.lineItems,
    createIfMissing: true,
    setOrderProcessing: false,
  });
}

async function applyShopifyParcelToShipment(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    orderId: string;
    orderStatus?: string | null;
    userId?: string;
    lineItems: ShopifyRemoteLineItem[];
    createIfMissing?: boolean;
    enqueueBooking?: boolean;
    setOrderProcessing?: boolean;
  }
) {
  const parcel = shopifyParcelFromLineItems(input.lineItems);
  const workspace = await loadWorkspaceParcelDefaults(supabase, input.organizationId);
  const packages = await loadOrganizationPackages(supabase, input.organizationId);
  const extras = shopifyResolvedShipmentDims(input.lineItems, workspace, packages);
  const choice = shipmentDimChoice(extras);
  const orderLocked = SHOPIFY_WEIGHT_LOCKED_ORDER.has((input.orderStatus ?? "").toUpperCase());
  if (orderLocked) return;

  const { data: shipments } = await supabase
    .from("shipments")
    .select("id, status, booked_at, barcode, service_code, length_cm, width_cm, height_cm, weight_grams, metadata")
    .eq("organization_id", input.organizationId)
    .eq("order_id", input.orderId);
  const rows = Array.isArray(shipments) ? shipments : [];
  const unlocked = rows.filter(
    (row) => !SHOPIFY_WEIGHT_LOCKED_SHIPMENT.has(String((row as { status?: string }).status ?? "").toUpperCase())
  );
  const composition = shopifyShipmentComposition(input.lineItems);

  if (!rows.length) {
    if (!input.createIfMissing) return;
    const autopack = await shopifyAutoPack(supabase, {
      organizationId: input.organizationId,
      orderId: input.orderId,
      composition,
      packages,
      fallback: choice,
      weightGrams: parcel.weightGrams,
      shipment: null,
    });
    const createExtras = autopack ? autopackShipmentExtras(autopack) : extras;
    if (!createExtras.lengthCm) return;
    try {
      const { createShipmentsForOrders } = await import("@/modules/shipments/service");
      await createShipmentsForOrders(
        supabase,
        {
          userId: input.userId ?? "",
          email: null,
          fullName: null,
          organizationId: input.organizationId,
          organizationName: "",
          role: "OWNER",
          permissions: [],
        },
        [input.orderId],
        {
          enqueueBooking: input.enqueueBooking === true,
          runBookingNow: false,
          setOrderProcessing: input.setOrderProcessing !== false,
          ...createExtras,
        }
      );
    } catch {
      // Parcel hydrate is optional; order import/update should still succeed.
    }
    return;
  }

  type HydrateRow = {
    id: string;
    status?: string | null;
    booked_at?: string | null;
    barcode?: string | null;
    service_code?: string | null;
    length_cm?: number | null;
    width_cm?: number | null;
    height_cm?: number | null;
    weight_grams?: number | null;
    metadata?: unknown;
  };
  const onlyOpen = unlocked.length === 1 ? (unlocked[0] as HydrateRow) : null;
  const autopack = onlyOpen
    ? await shopifyAutoPack(supabase, {
        organizationId: input.organizationId,
        orderId: input.orderId,
        composition,
        packages,
        fallback: choice,
        weightGrams: parcel.weightGrams ?? onlyOpen.weight_grams ?? null,
        serviceCode: onlyOpen.service_code ?? null,
        shipment: {
          status: onlyOpen.status ?? null,
          bookedAt: onlyOpen.booked_at ?? null,
          barcode: onlyOpen.barcode ?? null,
          metadata: onlyOpen.metadata,
        },
      })
    : null;

  const { data: order } = await supabase
    .from("orders")
    .select("parcel_weight_mode")
    .eq("id", input.orderId)
    .maybeSingle();
  const autoWeight = String((order as { parcel_weight_mode?: string } | null)?.parcel_weight_mode ?? "auto").toLowerCase() !== "manual";
  const singleOpenShipment = unlocked.length === 1;

  for (const row of unlocked as HydrateRow[]) {
    const hasDims =
      Number(row.length_cm) > 0 && Number(row.width_cm) > 0 && Number(row.height_cm) > 0;
    const existing = readParcelDimensionRecord(row.metadata);
    const existingSource = existing?.source ?? null;
    const patch: Record<string, unknown> = {};
    const replaceDefault = existingSource === "postbus_default" && choice != null && choice.source !== "postbus_default";
    const refreshShopify = existingSource === "shopify" && choice?.source === "shopify";
    // Verified history only reaches here when the merchant opted in and the box is not merchant-locked.
    const applyAutoPack =
      autopack != null && row.id === onlyOpen?.id && existing?.evidenceId !== autopack.evidenceId;
    if (applyAutoPack && autopack) {
      patch.length_cm = autopack.lengthCm;
      patch.width_cm = autopack.widthCm;
      patch.height_cm = autopack.heightCm;
      patch.metadata = mergeParcelDimensionsMetadata(row.metadata, parcelDimensionsMetadata(autopack));
    } else if (
      singleOpenShipment &&
      choice &&
      !manualDimensionLock(existingSource, row.metadata) &&
      existingSource !== "autopack_history" &&
      (!hasDims || replaceDefault || refreshShopify)
    ) {
      patch.length_cm = choice.lengthCm;
      patch.width_cm = choice.widthCm;
      patch.height_cm = choice.heightCm;
      patch.metadata = mergeParcelDimensionsMetadata(row.metadata, parcelDimensionsMetadata(choice));
    }
    if (autoWeight && parcel.weightGrams != null && parcel.weightGrams >= 1) {
      patch.weight_grams = parcel.weightGrams;
    }
    if (!Object.keys(patch).length) continue;
    let update = supabase
      .from("shipments")
      .update(patch)
      .eq("id", row.id)
      .eq("organization_id", input.organizationId)
      .is("booked_at", null);
    if (applyAutoPack) {
      // Re-check at write time: only unbooked drafts, never a row the booking pipeline has claimed.
      update = update.in("status", [...AUTOPACK_WRITABLE_STATUSES]).is("barcode", null);
    }
    const { data: written } = await update.select("id").maybeSingle();
    if (applyAutoPack && autopack && written) {
      await supabase.from("audit_logs").insert({
        organization_id: input.organizationId,
        actor_id: null,
        action: "autopack.applied",
        entity_type: "shipment",
        entity_id: row.id,
        after: {
          length_cm: autopack.lengthCm,
          width_cm: autopack.widthCm,
          height_cm: autopack.heightCm,
          packaging_history_id: autopack.evidenceId,
        },
      });
    }
  }
}

/** Shopify lines → exact variant + remaining quantity composition (same units as shopifyShipmentUnits). */
export function shopifyShipmentComposition(items: ShopifyRemoteLineItem[]) {
  return buildShipmentComposition(
    items.map((item) => {
      const remaining = item.unfulfilled_quantity ?? item.fulfillable_quantity ?? item.quantity;
      return {
        variantId: item.variant_id ?? null,
        productId: item.product_id ?? null,
        sku: item.sku ?? null,
        title: shopifyLineItemTitle(item),
        quantity: remaining == null ? 0 : Number(remaining) || 0,
        requiresShipping: item.requires_shipping,
      };
    })
  );
}

/** Verified-history box to auto-apply, or null. Never throws: sizing must not block import. */
async function shopifyAutoPack(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    orderId: string;
    composition: ReturnType<typeof shopifyShipmentComposition>;
    packages: PackageOption[];
    fallback: ResolvedShipmentDimensions | null;
    weightGrams?: number | null;
    serviceCode?: string | null;
    shipment: DecisionShipment | null;
  }
): Promise<ResolvedShipmentDimensions | null> {
  if (!input.composition.ok) return null;
  try {
    const { evaluateAutoPack } = await import("@/modules/autopack/service");
    const evaluation = await evaluateAutoPack(supabase, {
      organizationId: input.organizationId,
      orderId: input.orderId,
      composition: input.composition,
      serviceCode: input.serviceCode ?? null,
      weightGrams: input.weightGrams ?? null,
      shipment: input.shipment,
      presets: input.packages,
      fallback: input.fallback,
    });
    return evaluation.autoChoice;
  } catch {
    return null;
  }
}

function autopackShipmentExtras(choice: ResolvedShipmentDimensions): ShopifyShipmentDimExtras {
  return {
    lengthCm: choice.lengthCm,
    widthCm: choice.widthCm,
    heightCm: choice.heightCm,
    dimensionSource: "autopack_history",
    ...(choice.evidenceId ? { dimensionEvidenceId: choice.evidenceId } : {}),
    ...(choice.packageId ? { dimensionPackageId: choice.packageId } : {}),
    ...(choice.packageName ? { dimensionPackageName: choice.packageName } : {}),
  };
}

/**
 * Stores Shopify variant / product ids on order lines for AutoPack matching.
 * Separate from the line insert so imports keep working before the columns exist.
 */
async function persistShopifyLineVariantIds(
  supabase: SupabaseClient,
  input: { organizationId: string; orderId: string; lineItems: ShopifyRemoteLineItem[] }
) {
  for (const item of input.lineItems) {
    const variantId = normalizeShopifyId(item.variant_id);
    const lineId = shopifyLineItemGid(item.id) ?? (item.id != null ? String(item.id) : null);
    if (!variantId || !lineId) continue;
    const { error } = await supabase
      .from("order_line_items")
      .update({ shopify_variant_id: variantId, shopify_product_id: normalizeShopifyId(item.product_id) })
      .eq("organization_id", input.organizationId)
      .eq("order_id", input.orderId)
      .eq("source_line_item_id", lineId);
    if (error) return;
  }
}

export function shopifyPhone(value?: string | null) {
  return extractIndiaMobileDigits(value);
}

export function shopifyPincode(value?: string | null) {
  return shopifyPostalCode(value) || null;
}

export function shopifyCustomerName(order: ShopifyRemoteOrder) {
  return shopifyRecipientName(order).name;
}

async function shopifyRequest(shop: string, token: string, path: string, init?: RequestInit) {
  const url = path.startsWith("http")
    ? path
    : `https://${normalizeShopDomain(shop)}/admin/api/${SHOPIFY_API_VERSION}${path}`;
  if (isGraphqlOnlyShop(shop) || isGraphqlOnlyShop(url)) {
    throw shopifyHttpError("REST Admin API is disabled for App Store installs.", undefined, "REST_DISABLED");
  }
  return fetchWithShopifyTimeout(url, {
    ...init,
    headers: {
      "X-Shopify-Access-Token": token,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
}

export async function fetchShopifyOrderPayment(
  shop: string,
  token: string,
  sourceOrderId: string
): Promise<ShopifyRemoteOrder | null> {
  const numericId = shopifyNumericId(sourceOrderId) ?? sourceOrderId;
  const orderRes = await shopifyRequest(shop, token, `/orders/${encodeURIComponent(String(numericId))}.json`);
  if (!orderRes.ok) return null;
  const json = (await orderRes.json()) as { order?: ShopifyRemoteOrder };
  const order = json.order;
  if (!order) return null;
  try {
    const txRes = await shopifyRequest(
      shop,
      token,
      `/orders/${encodeURIComponent(String(numericId))}/transactions.json`
    );
    if (txRes.ok) {
      const txJson = (await txRes.json()) as { transactions?: ShopifyPaymentTransaction[] };
      order.transactions = txJson.transactions ?? [];
    }
  } catch {
    // Keep the order body if transactions cannot be loaded.
  }
  return order;
}

function filledShopifyText(value?: string | null) {
  return Boolean(String(value ?? "").trim());
}

function shopifyAddressHasDeliverableFields(address?: Record<string, string | null> | null) {
  if (!address) return false;
  return (
    filledShopifyText(address.address1) ||
    filledShopifyText(address.address2) ||
    filledShopifyText(address.city) ||
    filledShopifyText(address.zip) ||
    filledShopifyText(address.phone) ||
    filledShopifyText(address.name) ||
    filledShopifyText(address.first_name)
  );
}

function mergeShopifyAddress(
  base?: Record<string, string | null> | null,
  fresh?: Record<string, string | null> | null
) {
  if (!fresh) return base ?? null;
  if (!shopifyAddressHasDeliverableFields(fresh) && shopifyAddressHasDeliverableFields(base)) return base ?? null;
  if (!base) return fresh;
  const keys = [
    "name",
    "first_name",
    "last_name",
    "company",
    "address1",
    "address2",
    "city",
    "province",
    "province_code",
    "zip",
    "country",
    "country_code",
    "phone",
  ] as const;
  const merged: Record<string, string | null> = { ...base, ...fresh };
  for (const key of keys) {
    if (!filledShopifyText(fresh[key]) && filledShopifyText(base[key])) merged[key] = base[key] ?? null;
  }
  return merged;
}

function mergeShopifyCustomer(
  base?: ShopifyRemoteOrder["customer"],
  fresh?: ShopifyRemoteOrder["customer"]
) {
  if (!fresh) return base ?? null;
  if (!base) return fresh;
  return {
    ...base,
    ...fresh,
    first_name: filledShopifyText(fresh.first_name) ? fresh.first_name : base.first_name,
    last_name: filledShopifyText(fresh.last_name) ? fresh.last_name : base.last_name,
    email: filledShopifyText(fresh.email) ? fresh.email : base.email,
    phone: filledShopifyText(fresh.phone) ? fresh.phone : base.phone,
  };
}

export function mergeShopifyRemoteOrder(base: ShopifyRemoteOrder, fresh: ShopifyRemoteOrder): ShopifyRemoteOrder {
  return {
    ...base,
    ...fresh,
    phone: filledShopifyText(fresh.phone) ? fresh.phone : base.phone,
    email: filledShopifyText(fresh.email) ? fresh.email : base.email,
    line_items: fresh.line_items?.length ? fresh.line_items : base.line_items,
    edited: fresh.edited ?? base.edited,
    current_total_price: fresh.current_total_price ?? fresh.currentTotalPriceSet?.shop_money?.amount ?? base.current_total_price,
    current_subtotal_price:
      fresh.current_subtotal_price ?? fresh.currentSubtotalPriceSet?.shop_money?.amount ?? base.current_subtotal_price,
    shipping_address: mergeShopifyAddress(base.shipping_address, fresh.shipping_address),
    billing_address: mergeShopifyAddress(base.billing_address, fresh.billing_address),
    customer: mergeShopifyCustomer(base.customer, fresh.customer),
    transactions: fresh.transactions ?? base.transactions,
    created_at: fresh.created_at || base.created_at,
    updated_at: fresh.updated_at || fresh.updatedAt || base.updated_at || base.updatedAt,
    updatedAt: fresh.updatedAt || fresh.updated_at || base.updatedAt || base.updated_at,
  };
}

async function refreshUnbookedShopifyShipmentCollect(
  supabase: SupabaseClient,
  organizationId: string,
  orderId: string,
  collect: { payment_mode: "COD" | "PREPAID"; cod_amount: number },
  classifiedStatus: string,
  updateUnbookedCollect: boolean
): Promise<ShopifyBookingConflict | null> {
  const { data: rows } = await supabase
    .from("shipments")
    .select("id, status, booked_at, payment_mode")
    .eq("organization_id", organizationId)
    .eq("order_id", orderId);
  const list = Array.isArray(rows) ? rows : [];
  let conflict: ShopifyBookingConflict | null = null;
  for (const row of list) {
    const status = String(row.status ?? "").toUpperCase();
    const booked = Boolean(row.booked_at) || isIndiaPostAcceptedStatus(status);
    if (booked) {
      if (
        !conflict &&
        bookedShipmentCollectConflict(row.payment_mode, classifiedStatus as "PAID" | "COD" | "PARTIAL" | "PENDING")
      ) {
        conflict = {
          shipmentId: String(row.id ?? ""),
          bookedPaymentMode: String(row.payment_mode).toUpperCase() as ShopifyCollectionMode,
          classifiedCollectMode: collect.payment_mode,
          at: new Date().toISOString(),
        };
      }
      continue;
    }
    if (!updateUnbookedCollect || (status !== "DRAFT" && status !== "FAILED")) continue;
    await supabase
      .from("shipments")
      .update({ payment_mode: collect.payment_mode, cod_amount: collect.cod_amount })
      .eq("id", row.id)
      .eq("organization_id", organizationId)
      .in("status", ["DRAFT", "FAILED"])
      .is("booked_at", null);
  }
  return conflict;
}

async function shopifyGraphql<T>(
  shop: string,
  token: string,
  query: string,
  variables: Record<string, unknown>
) {
  const response = await fetchWithShopifyTimeout(
    `https://${normalizeShopDomain(shop)}/admin/api/${SHOPIFY_GRAPHQL_API_VERSION}/graphql.json`,
    {
      method: "POST",
      headers: {
        "X-Shopify-Access-Token": token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    }
  );
  const json = (await response.json()) as {
    data?: T;
    errors?: Array<{ message?: string }>;
  };
  return { ok: response.ok && !json.errors?.length, json };
}

export async function resolveShopifyAdminToken(row?: ShopifyConnectionRow | null) {
  if (isAppInstallationConnection(row)) {
    // Public-app tokens come only from token exchange; never fall back to client credentials.
    try {
      return row?.encrypted_access_token ? decryptSecret(row.encrypted_access_token) || null : null;
    } catch {
      return null;
    }
  }
  if (row?.encrypted_access_token) {
    try {
      const { ensureShopifyConnectionOfflineToken } = await import("@/modules/shopify/connection-token");
      const token = await ensureShopifyConnectionOfflineToken(row);
      if (token) return token;
    } catch {
      // Fall through to client credentials.
    }
  }
  const creds = resolveShopifyAppCredentials(row);
  const shop = row?.shop_domain;
  if (!creds || !shop) return null;
  const response = await fetchWithShopifyTimeout(`https://${normalizeShopDomain(shop)}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
    }),
  });
  if (!response.ok) return null;
  const json = (await response.json()) as { access_token?: string };
  return json.access_token || null;
}

export async function loadShopifyConnection(supabase: SupabaseClient, organizationId: string) {
  // A public App Store install wins over a legacy bring-your-own-app connection for the same workspace.
  try {
    const app = await loadAppInstallationConnection(organizationId);
    if (app) return app as ShopifyConnectionRow;
  } catch (error) {
    logError("shopify.connection.app_installation_lookup", {
      organizationId,
      message: error instanceof Error ? error.message : "unknown",
    });
  }
  const { data, error } = await supabase
    .from("shopify_connections")
    .select("*")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data ?? null) as ShopifyConnectionRow | null;
}

export async function markShopifyConnected(
  supabase: SupabaseClient,
  connection: ShopifyConnectionRow,
  patch?: Record<string, unknown>
) {
  if (!connection.id) return;
  await supabase
    .from("shopify_connections")
    .update({
      status: "CONNECTED",
      last_error: null,
      ...patch,
    })
    .eq("id", connection.id);
}

export const POSTBUS_TRACKING_COMPANY = "PostBus";

export type ShopifyFulfillmentOrder = {
  id: number | string;
  status?: string | null;
  line_items?: Array<{
    id?: number | string;
    remaining_quantity?: number | string | null;
    quantity?: number | string | null;
  }>;
};

export type ShopifyFulfillmentResult = {
  skipped: boolean;
  reason?: string;
  fulfilled?: boolean;
};

function asRecord<T extends object>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export type ShopifyTrackingInfo = {
  company: string;
  number: string;
  url: string;
};

function isAlreadyFulfilledShopifyMessage(message: string) {
  return /already fulfilled|already closed|closed|no remaining|fulfillment order.*closed/i.test(message);
}

/** Shopify's answer when nothing is left to fulfill, but also for a genuinely wrong quantity. */
function isShopifyQuantityMessage(message: string) {
  return /invalid fulfillment order line item quantity/i.test(message);
}

function isShopifyOrderFulfilled(displayStatus?: string | null) {
  return ["FULFILLED", "SHIPPED"].includes(String(displayStatus ?? "").toUpperCase());
}

export function shopifyTrackingInfo(articleId: string): ShopifyTrackingInfo | null {
  const number = articleId.trim();
  if (!number) return null;
  const url = buildPostBusTrackingUrl(number);
  if (!url.startsWith("https://www.postbus.in/track") || url.includes("indiapost.gov.in")) {
    return null;
  }
  return {
    company: POSTBUS_TRACKING_COMPANY,
    number,
    url,
  };
}

export type ShopifyFulfillmentAllocation = {
  fulfillmentOrderId: string;
  fulfillmentOrderLineItemId: string;
  quantity: number;
};

export function shopifyFulfillmentPayload(input: {
  fulfillmentOrders?: ShopifyFulfillmentOrder[];
  allocations?: ShopifyFulfillmentAllocation[];
  trackingNumber: string;
  notifyCustomer?: boolean;
}) {
  const trackingInfo = shopifyTrackingInfo(input.trackingNumber);
  const grouped = new Map<string, Array<{ id: string; quantity: number }>>();
  for (const row of input.allocations ?? []) {
    const fulfillmentOrderId = shopifyFulfillmentOrderGid(row.fulfillmentOrderId);
    const lineItemId = shopifyFulfillmentOrderLineItemGid(row.fulfillmentOrderLineItemId);
    const quantity = Number(row.quantity) || 0;
    if (!fulfillmentOrderId || !lineItemId || quantity <= 0) continue;
    const lines = grouped.get(fulfillmentOrderId) ?? [];
    lines.push({ id: lineItemId, quantity });
    grouped.set(fulfillmentOrderId, lines);
  }
  type LineItemsByFulfillmentOrder = {
    fulfillmentOrderId: string;
    fulfillmentOrderLineItems?: Array<{ id: string; quantity: number }>;
  };
  const allocated: LineItemsByFulfillmentOrder[] = [...grouped.entries()].map(
    ([fulfillmentOrderId, fulfillmentOrderLineItems]) => ({
      fulfillmentOrderId,
      fulfillmentOrderLineItems,
    })
  );
  const remainingOrders: LineItemsByFulfillmentOrder[] = (input.fulfillmentOrders ?? [])
    .filter((order) => canCreateShopifyFulfillment(order.status))
    .map((order) => shopifyFulfillmentOrderGid(order.id))
    .filter((id): id is string => Boolean(id))
    .map((fulfillmentOrderId) => ({ fulfillmentOrderId }));
  const lineItemsByFulfillmentOrder = allocated.length ? allocated : remainingOrders;

  return {
    fulfillment: {
      lineItemsByFulfillmentOrder,
      trackingInfo,
      notifyCustomer: input.notifyCustomer !== false,
    },
  };
}

function restShopifyFulfillmentBody(payload: ReturnType<typeof shopifyFulfillmentPayload>) {
  return {
    fulfillment: {
      line_items_by_fulfillment_order: payload.fulfillment.lineItemsByFulfillmentOrder
        .map((row) => {
          const fulfillment_order_id = shopifyNumericId(row.fulfillmentOrderId);
          const lines = (row.fulfillmentOrderLineItems ?? []).map((line) => ({
            id: shopifyNumericId(line.id),
            quantity: line.quantity,
          }));
          return {
            fulfillment_order_id,
            ...(lines?.length ? { fulfillment_order_line_items: lines } : {}),
          };
        })
        .filter((row): row is { fulfillment_order_id: number; fulfillment_order_line_items?: Array<{ id: number | null; quantity: number }> } => row.fulfillment_order_id != null),
      tracking_info: payload.fulfillment.trackingInfo,
      notify_customer: payload.fulfillment.notifyCustomer,
    },
  };
}

type RemoteShopifyFulfillment = {
  id: string;
  createdAt: string;
  tracking: Array<{ company: string; number: string; url: string }>;
};

const normalizeTrackingNumber = (value?: string | null) => String(value ?? "").trim().toUpperCase();

/** The order's fulfillments that are still in force, newest first. Null when Shopify could not be read. */
async function loadShopifyFulfillments(
  shop: string,
  token: string,
  sourceOrderId: string
): Promise<RemoteShopifyFulfillment[] | null> {
  const newestFirst = (rows: RemoteShopifyFulfillment[]) =>
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const inForce = (status?: string | null) =>
    !["CANCELLED", "ERROR", "FAILURE"].includes(String(status ?? "").toUpperCase());

  const result = await shopifyGraphql<{
    order?: {
      fulfillments?: Array<{
        id?: string | null;
        createdAt?: string | null;
        status?: string | null;
        trackingInfo?: Array<{ company?: string | null; number?: string | null; url?: string | null }> | null;
      }> | null;
    } | null;
  }>(shop, token, SHOPIFY_ORDER_FULFILLMENTS, { id: shopifyOrderGid(sourceOrderId) });
  if (result.ok && result.json.data?.order?.fulfillments) {
    return newestFirst(
      result.json.data.order.fulfillments
        .filter((row) => Boolean(row?.id) && inForce(row.status))
        .map((row) => ({
          id: row.id as string,
          createdAt: row.createdAt ?? "",
          tracking: (row.trackingInfo ?? [])
            .map((info) => ({
              company: info.company ?? "",
              number: normalizeTrackingNumber(info.number),
              url: info.url ?? "",
            }))
            .filter((info) => info.number),
        }))
    );
  }

  if (isGraphqlOnlyShop(shop)) return null;
  const listRes = await shopifyRequest(
    shop,
    token,
    `/orders/${encodeURIComponent(sourceOrderId)}/fulfillments.json`
  );
  if (!listRes.ok) return null;
  const json = (await listRes.json()) as {
    fulfillments?: Array<{
      id?: number | string;
      created_at?: string | null;
      status?: string | null;
      tracking_company?: string | null;
      tracking_number?: string | null;
      tracking_numbers?: string[] | null;
      tracking_url?: string | null;
    }>;
  };
  return newestFirst(
    (json.fulfillments ?? [])
      .filter((row) => shopifyNumericId(row.id ?? "") != null && inForce(row.status))
      .map((row) => ({
        id: shopifyFulfillmentGid(row.id as number | string),
        createdAt: row.created_at ?? "",
        tracking: (row.tracking_numbers?.length ? row.tracking_numbers : [row.tracking_number])
          .map((number) => ({
            company: row.tracking_company ?? "",
            number: normalizeTrackingNumber(number),
            url: row.tracking_url ?? "",
          }))
          .filter((info) => info.number),
      }))
  );
}

function hasTrackingNumber(fulfillments: RemoteShopifyFulfillment[], articleId: string) {
  const number = normalizeTrackingNumber(articleId);
  return fulfillments.some((row) => row.tracking.some((info) => info.number === number));
}

/**
 * - `matched`: Shopify already has this tracking number, so nothing is sent.
 * - `updated`: the number was added, or replaced an old PostBus one.
 * - `other`: Shopify has tracking that is not ours to change.
 * - `none`: there was nothing to update, or Shopify could not be read or updated.
 */
type ShopifyTrackingOutcome = "matched" | "updated" | "other" | "none";

/**
 * Puts this shipment's tracking number on an order Shopify has already fulfilled. Every update
 * emails the customer, so it never repeats a number and never overwrites another courier's
 * number or that of another parcel in the same order.
 */
async function reconcileShopifyTracking(
  supabase: SupabaseClient,
  input: {
    shop: string;
    token: string;
    sourceOrderId: string;
    organizationId: string;
    orderId: string;
    shipmentId: string;
    articleId: string;
    /** False when part of the order is open: a fulfillment without tracking may be for other items. */
    allowUntracked: boolean;
  }
): Promise<ShopifyTrackingOutcome> {
  const fulfillments = await loadShopifyFulfillments(input.shop, input.token, input.sourceOrderId);
  if (!fulfillments?.length) return "none";
  if (hasTrackingNumber(fulfillments, input.articleId)) return "matched";

  const isPostBus = (info: { company: string; url: string }) =>
    info.company === POSTBUS_TRACKING_COMPANY || info.url.startsWith("https://www.postbus.in/track");
  let target: RemoteShopifyFulfillment | undefined;
  const postbus = fulfillments.filter((row) => row.tracking.length && row.tracking.every(isPostBus));
  if (postbus.length) {
    const { data: siblings, error } = await supabase
      .from("shipments")
      .select("id, barcode, tracking_number, status")
      .eq("organization_id", input.organizationId)
      .eq("order_id", input.orderId);
    if (error) throw new Error(error.message);
    const inUse = new Set(
      ((siblings ?? []) as Array<{
        id: string;
        barcode?: string | null;
        tracking_number?: string | null;
        status?: string | null;
      }>)
        .filter((row) => row.id !== input.shipmentId && row.status !== "CANCELLED")
        .flatMap((row) => [normalizeTrackingNumber(row.barcode), normalizeTrackingNumber(row.tracking_number)])
        .filter(Boolean)
    );
    target = postbus.find((row) => row.tracking.every((info) => !inUse.has(info.number)));
  }
  if (!target && input.allowUntracked) target = fulfillments.find((row) => !row.tracking.length);
  if (!target) {
    if (!fulfillments.some((row) => row.tracking.length)) return "none";
    logInfo("shopify.tracking_left_unchanged", {
      organizationId: input.organizationId,
      orderId: input.orderId,
      shipmentId: input.shipmentId,
    });
    return "other";
  }
  return (await updateShopifyTracking(input.shop, input.token, target.id, input.articleId)) ? "updated" : "none";
}

async function updateShopifyTracking(shop: string, token: string, fulfillmentId: string, articleId: string) {
  const trackingInfo = shopifyTrackingInfo(articleId);
  if (!trackingInfo) return false;

  const result = await shopifyGraphql<{
    fulfillmentTrackingInfoUpdate?: {
      fulfillment?: { id?: string | null } | null;
      userErrors?: Array<{ message?: string }>;
    };
  }>(shop, token, SHOPIFY_FULFILLMENT_TRACKING_INFO_UPDATE, {
    fulfillmentId,
    trackingInfoInput: trackingInfo,
    notifyCustomer: true,
  });
  const payload = result.json.data?.fulfillmentTrackingInfoUpdate;
  if (result.ok && payload?.fulfillment?.id && !payload.userErrors?.length) {
    return true;
  }

  const numericId = shopifyNumericId(fulfillmentId);
  if (!numericId || isGraphqlOnlyShop(shop)) return false;
  const updateRes = await shopifyRequest(shop, token, `/fulfillments/${numericId}/update_tracking.json`, {
    method: "POST",
    body: JSON.stringify({
      fulfillment: {
        notify_customer: true,
        tracking_info: trackingInfo,
      },
    }),
  });
  return updateRes.ok;
}

async function markOrderFulfilled(supabase: SupabaseClient, orderId: string) {
  await supabase.from("orders").update({ fulfillment_status: "FULFILLED" }).eq("id", orderId);
}

type ShopifyFulfillmentOrderNode = { id: string; status: string };

async function loadShopifyOrderFulfillmentContext(
  shop: string,
  token: string,
  sourceOrderId: string
) {
  const result = await shopifyGraphql<{
    order?: {
      tags?: string[] | null;
      displayFulfillmentStatus?: string | null;
      fulfillmentOrders?: { nodes?: Array<{ id?: string | null; status?: string | null }> };
    } | null;
  }>(shop, token, SHOPIFY_ORDER_FULFILLMENT_ORDERS, { id: shopifyOrderGid(sourceOrderId) });
  if (result.ok && result.json.data?.order) {
    return {
      tags: result.json.data.order.tags ?? [],
      displayFulfillmentStatus: result.json.data.order.displayFulfillmentStatus ?? null,
      fulfillmentOrders: (result.json.data.order.fulfillmentOrders?.nodes ?? [])
        .filter((node): node is { id: string; status: string | null } => Boolean(node?.id))
        .map((node) => ({ id: node.id, status: node.status ?? "" })),
    };
  }

  if (isGraphqlOnlyShop(shop)) {
    return {
      tags: [] as string[],
      displayFulfillmentStatus: null as string | null,
      fulfillmentOrders: [] as ShopifyFulfillmentOrderNode[],
      reason: result.json.errors?.[0]?.message ?? "fulfillment_orders_graphql",
    };
  }

  const fulfillmentOrdersRes = await shopifyRequest(
    shop,
    token,
    `/orders/${encodeURIComponent(sourceOrderId)}/fulfillment_orders.json`
  );
  if (!fulfillmentOrdersRes.ok) {
    return {
      tags: [] as string[],
      displayFulfillmentStatus: null as string | null,
      fulfillmentOrders: [] as ShopifyFulfillmentOrderNode[],
      reason: `fulfillment_orders_${fulfillmentOrdersRes.status}`,
    };
  }
  const json = (await fulfillmentOrdersRes.json()) as {
    fulfillment_orders?: Array<{ id?: number | string; status?: string }>;
  };
  return {
    tags: [] as string[],
    displayFulfillmentStatus: null as string | null,
    fulfillmentOrders: (json.fulfillment_orders ?? [])
      .filter((row) => row.id != null && row.id !== "")
      .map((row) => ({ id: shopifyFulfillmentOrderGid(row.id as number | string), status: row.status ?? "" })),
  };
}

async function applyShopifyStageTag(
  shop: string,
  token: string,
  sourceOrderId: string,
  existingTags: string[],
  stage: ShopifyStageTag
) {
  const tags = nextShopifyStageTags(existingTags, stage);
  const result = await shopifyGraphql<{
    orderUpdate?: {
      order?: { tags?: string[] | null; displayFulfillmentStatus?: string | null };
      userErrors?: Array<{ message?: string }>;
    };
  }>(shop, token, SHOPIFY_ORDER_UPDATE, {
    input: { id: shopifyOrderGid(sourceOrderId), tags },
  });
  const payload = result.json.data?.orderUpdate;
  if (!result.ok || payload?.userErrors?.length) {
    logError("shopify.stage_tag_failed", {
      sourceOrderId,
      stage,
      message: payload?.userErrors?.[0]?.message ?? result.json.errors?.[0]?.message ?? "orderUpdate failed",
    });
    return { skipped: true as const, reason: "tag_failed" };
  }
  return {
    skipped: false as const,
    tags: payload?.order?.tags ?? tags,
    displayFulfillmentStatus: payload?.order?.displayFulfillmentStatus ?? null,
  };
}

export async function markShopifyOrderProcessing(
  supabase: SupabaseClient,
  input: { organizationId: string; orderId: string }
) {
  const { data: order } = await supabase
    .from("orders")
    .select("id, source, source_order_id")
    .eq("id", input.orderId)
    .eq("organization_id", input.organizationId)
    .maybeSingle();
  if ((order?.source || "").toUpperCase() !== "SHOPIFY") return { skipped: true, reason: "not_shopify" };

  let sourceOrderId = order?.source_order_id ? String(order.source_order_id).trim() : "";
  if (!sourceOrderId) {
    const { data: ref } = await supabase
      .from("external_order_references")
      .select("source_order_id")
      .eq("organization_id", input.organizationId)
      .eq("order_id", input.orderId)
      .eq("source", "SHOPIFY")
      .maybeSingle();
    sourceOrderId = ref?.source_order_id ? String(ref.source_order_id).trim() : "";
  }
  if (!sourceOrderId) return { skipped: true, reason: "no_shopify_order_id" };

  const connection = await loadShopifyConnection(supabase, input.organizationId);
  const shop = connection?.shop_domain;
  const token = await resolveShopifyAdminToken(connection);
  if (!shop || !token) return { skipped: true, reason: "shopify_not_connected" };

  const context = await loadShopifyOrderFulfillmentContext(shop, token, sourceOrderId);
  if (!context.fulfillmentOrders.length && "reason" in context && context.reason) {
    logError("shopify.processing_skipped", { orderId: input.orderId, sourceOrderId, reason: context.reason });
    return { skipped: true, reason: context.reason };
  }

  let marked = 0;
  const errors: string[] = [];
  for (const fulfillmentOrder of context.fulfillmentOrders) {
    if ((fulfillmentOrder.status || "").toUpperCase() === "IN_PROGRESS") {
      marked += 1;
      continue;
    }
    if (!canReportShopifyFulfillmentProgress(fulfillmentOrder.status)) continue;
    const result = await shopifyGraphql<{
      fulfillmentOrderReportProgress?: {
        fulfillmentOrder?: { status?: string | null };
        userErrors?: Array<{ message?: string; code?: string }>;
      };
    }>(shop, token, FULFILLMENT_ORDER_REPORT_PROGRESS, {
      id: fulfillmentOrder.id.startsWith("gid://")
        ? fulfillmentOrder.id
        : shopifyFulfillmentOrderGid(fulfillmentOrder.id),
      progressReport: { reasonNotes: "Processing" },
    });
    const payload = result.json.data?.fulfillmentOrderReportProgress;
    const status = (payload?.fulfillmentOrder?.status ?? "").toUpperCase();
    if (result.ok && !payload?.userErrors?.length && status === "IN_PROGRESS") {
      marked += 1;
      continue;
    }
    const message =
      payload?.userErrors?.[0]?.message ??
      result.json.errors?.[0]?.message ??
      `progress_${status || "unknown"}`;
    errors.push(message);
    logError("shopify.processing_progress_failed", {
      orderId: input.orderId,
      sourceOrderId,
      fulfillmentOrderId: fulfillmentOrder.id,
      code: payload?.userErrors?.[0]?.code,
      message,
    });
  }

  const tagged = await applyShopifyStageTag(shop, token, sourceOrderId, context.tags, "processing");
  if (marked === 0 && (context.displayFulfillmentStatus || "").toUpperCase() === "IN_PROGRESS") {
    marked = 1;
  }

  if (marked === 0) {
    return {
      skipped: true,
      marked,
      tagged: !tagged.skipped,
      reason: errors[0] ?? "no_open_fulfillment_orders",
    };
  }
  return { skipped: false, marked, tagged: !tagged.skipped };
}

async function tagShopifyOrderStage(
  shop: string,
  token: string,
  sourceOrderId: string,
  stage: ShopifyStageTag
) {
  const context = await loadShopifyOrderFulfillmentContext(shop, token, sourceOrderId);
  return applyShopifyStageTag(shop, token, sourceOrderId, context.tags, stage);
}

export function shopifyStageFromJobProgress(
  progress: unknown
): "processing" | "booked" | "in_transit" | "delivered" | null {
  const event =
    progress && typeof progress === "object" ? (progress as { event?: string }).event : undefined;
  if (event === "processing" || event === "booked" || event === "in_transit" || event === "delivered") {
    return event;
  }
  return null;
}

export async function enqueueShopifyStageSync(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    orderId: string;
    shipmentId?: string | null;
    stage: "processing" | "booked" | "in_transit" | "delivered";
    userId?: string;
  }
) {
  try {
    const settings = await getAutomationSettings(supabase, input.organizationId);
    if (!settings.autoShopifyFulfillment) return;
  } catch {
    if (!AUTOMATION_DEFAULTS.auto_shopify_fulfillment) return;
  }
  const { createBackgroundJob } = await import("@/modules/jobs/service");
  await createBackgroundJob(supabase, {
    organizationId: input.organizationId,
    jobType: "shopify-fulfillment",
    entityType: input.shipmentId ? "shipment" : "order",
    entityId: input.shipmentId ?? input.orderId,
    userId: input.userId,
    progress: {
      event: input.stage,
      orderId: input.orderId,
      shipmentId: input.shipmentId ?? null,
    },
  });
}

export function shopifyFulfillmentEventStatus(stage: "booked" | "in_transit" | "delivered") {
  if (stage === "delivered") return "delivered";
  if (stage === "in_transit") return "in_transit";
  return "confirmed";
}

async function latestShopifyFulfillmentId(shop: string, token: string, sourceOrderId: string) {
  const listRes = await shopifyRequest(
    shop,
    token,
    `/orders/${encodeURIComponent(sourceOrderId)}/fulfillments.json`
  );
  if (!listRes.ok) return null;
  const json = (await listRes.json()) as { fulfillments?: Array<{ id?: number | string }> };
  const latest = [...(json.fulfillments ?? [])]
    .map((row) => Number(row.id))
    .filter((id) => Number.isFinite(id) && id > 0)
    .sort((a, b) => b - a)[0];
  return latest ?? null;
}

async function loadShopifyOrderLink(
  supabase: SupabaseClient,
  input: { organizationId: string; orderId: string }
) {
  const { data: order } = await supabase
    .from("orders")
    .select("id, source, source_order_id")
    .eq("id", input.orderId)
    .eq("organization_id", input.organizationId)
    .maybeSingle();
  if ((order?.source || "").toUpperCase() !== "SHOPIFY") return null;
  let sourceOrderId = order?.source_order_id ? String(order.source_order_id).trim() : "";
  if (!sourceOrderId) {
    const { data: ref } = await supabase
      .from("external_order_references")
      .select("source_order_id")
      .eq("organization_id", input.organizationId)
      .eq("order_id", input.orderId)
      .eq("source", "SHOPIFY")
      .maybeSingle();
    sourceOrderId = ref?.source_order_id ? String(ref.source_order_id).trim() : "";
  }
  if (!sourceOrderId) return null;
  return { orderId: order!.id as string, sourceOrderId };
}

export async function postShopifyFulfillmentEvent(
  supabase: SupabaseClient,
  input: { organizationId: string; orderId: string; stage: "booked" | "in_transit" | "delivered" }
) {
  const link = await loadShopifyOrderLink(supabase, input);
  if (!link) return { skipped: true, reason: "not_shopify" };
  const connection = await loadShopifyConnection(supabase, input.organizationId);
  const shop = connection?.shop_domain;
  const token = await resolveShopifyAdminToken(connection);
  if (!shop || !token) return { skipped: true, reason: "shopify_not_connected" };
  const fulfillmentId = await latestShopifyFulfillmentId(shop, token, link.sourceOrderId);
  if (!fulfillmentId) return { skipped: true, reason: "no_fulfillment" };
  const status = shopifyFulfillmentEventStatus(input.stage);
  const response = await shopifyRequest(
    shop,
    token,
    `/orders/${encodeURIComponent(link.sourceOrderId)}/fulfillments/${fulfillmentId}/events.json`,
    {
      method: "POST",
      body: JSON.stringify({ event: { status } }),
    }
  );
  if (!response.ok) {
    const body = await response.text();
    if (response.status === 422 && /already|duplicate|invalid/i.test(body)) {
      await tagShopifyOrderStage(shop, token, link.sourceOrderId, input.stage).catch(() => null);
      return { skipped: true, reason: "event_already_set", status };
    }
    return { skipped: true, reason: `fulfillment_event_${response.status}`, status };
  }
  await tagShopifyOrderStage(shop, token, link.sourceOrderId, input.stage).catch(() => null);
  return { skipped: false, status };
}

export async function syncShopifyOrderStage(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    orderId: string;
    shipmentId?: string | null;
    stage: "processing" | "booked" | "in_transit" | "delivered";
  }
) {
  try {
    if (input.stage === "processing") {
      return await markShopifyOrderProcessing(supabase, {
        organizationId: input.organizationId,
        orderId: input.orderId,
      });
    }
    if (input.stage === "booked") {
      if (!input.shipmentId) return { skipped: true, reason: "no_shipment" };
      return await fulfillShopifyShipment(supabase, {
        organizationId: input.organizationId,
        shipmentId: input.shipmentId,
      });
    }
    if (input.shipmentId) {
      await fulfillShopifyShipment(supabase, {
        organizationId: input.organizationId,
        shipmentId: input.shipmentId,
      }).catch(() => null);
    }
    return await postShopifyFulfillmentEvent(supabase, {
      organizationId: input.organizationId,
      orderId: input.orderId,
      stage: input.stage,
    });
  } catch (error) {
    logError("shopify.stage_sync_failed", {
      orderId: input.orderId,
      stage: input.stage,
      message: error instanceof Error ? error.message : "shopify_stage_failed",
    });
    return { skipped: true, reason: "shopify_stage_failed" };
  }
}

export async function fulfillShopifyShipment(
  supabase: SupabaseClient,
  input: { organizationId: string; shipmentId: string }
): Promise<ShopifyFulfillmentResult> {
  const { data: shipment, error } = await supabase
    .from("shipments")
    .select("id, barcode, tracking_number, order_id, orders(id, source, source_order_id, fulfillment_status)")
    .eq("id", input.shipmentId)
    .eq("organization_id", input.organizationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!shipment) return { skipped: true, reason: "shipment_missing" };

  type ShopifyLinkedOrder = {
    id: string;
    source?: string | null;
    source_order_id?: string | null;
    fulfillment_status?: string | null;
  };
  const order = asRecord(shipment.orders as ShopifyLinkedOrder | ShopifyLinkedOrder[] | null);
  if (!order?.id) return { skipped: true, reason: "no_order" };
  if ((order.source || "").toUpperCase() !== "SHOPIFY") {
    return { skipped: true, reason: "not_shopify" };
  }

  const tracking = String(shipment.barcode || shipment.tracking_number || "").trim();
  if (!tracking) return { skipped: true, reason: "no_barcode" };

  let sourceOrderId = order.source_order_id ? String(order.source_order_id).trim() : "";
  if (!sourceOrderId) {
    const { data: ref } = await supabase
      .from("external_order_references")
      .select("source_order_id")
      .eq("organization_id", input.organizationId)
      .eq("order_id", order.id)
      .eq("source", "SHOPIFY")
      .maybeSingle();
    sourceOrderId = ref?.source_order_id ? String(ref.source_order_id).trim() : "";
  }
  if (!sourceOrderId) return { skipped: true, reason: "no_shopify_order_id" };

  const connection = await loadShopifyConnection(supabase, input.organizationId);
  const shop = connection?.shop_domain;
  const token = await resolveShopifyAdminToken(connection);
  if (!shop || !token) return { skipped: true, reason: "shopify_not_connected" };

  const trackingInfo = shopifyTrackingInfo(tracking);
  if (!trackingInfo) return { skipped: true, reason: "no_barcode" };

  const context = await loadShopifyOrderFulfillmentContext(shop, token, sourceOrderId);
  if (!context.fulfillmentOrders.length && "reason" in context && context.reason) {
    if (String(context.reason).includes("404")) {
      return { skipped: true, reason: "shopify_order_missing" };
    }
    throw Object.assign(new Error(`Shopify fulfillment orders failed (${context.reason}).`), {
      code: "PROVIDER_ERROR",
    });
  }

  const storedAllocations = await loadShipmentFulfillmentAllocations(supabase, {
    organizationId: input.organizationId,
    shipmentId: input.shipmentId,
  });
  const payload = shopifyFulfillmentPayload({
    allocations: storedAllocations.map((row) => ({
      fulfillmentOrderId: String(row.shopify_fulfillment_order_id),
      fulfillmentOrderLineItemId: String(row.shopify_fulfillment_order_line_item_id),
      quantity: Number(row.quantity) || 0,
    })),
    fulfillmentOrders: context.fulfillmentOrders,
    trackingNumber: tracking,
  });
  if (!payload.fulfillment.trackingInfo) return { skipped: true, reason: "no_barcode" };

  const linkedOrderId = order.id;
  const shopDomain = shop;
  const adminToken = token;

  const reconcileTracking = (allowUntracked: boolean) =>
    reconcileShopifyTracking(supabase, {
      shop: shopDomain,
      token: adminToken,
      sourceOrderId,
      organizationId: input.organizationId,
      orderId: linkedOrderId,
      shipmentId: input.shipmentId,
      articleId: tracking,
      allowUntracked,
    });

  async function finishShopifyFulfillment(updated: boolean, reason?: string) {
    await markOrderFulfilled(supabase, linkedOrderId);
    await tagShopifyOrderStage(shopDomain, adminToken, sourceOrderId, "booked").catch(() => null);
    return updated
      ? { skipped: false, fulfilled: true }
      : { skipped: true, reason: reason ?? "already_fulfilled_remote", fulfilled: true };
  }

  function finishReconciled(outcome: ShopifyTrackingOutcome, fallbackReason: string) {
    if (outcome === "matched") return finishShopifyFulfillment(false, "tracking_already_on_shopify");
    if (outcome === "other") return finishShopifyFulfillment(false, "shopify_has_other_tracking");
    return finishShopifyFulfillment(outcome === "updated", fallbackReason);
  }

  // Booking and manifesting both ask for this update. Without this check a repeat would fail, or
  // create a second fulfillment with the same tracking number when part of the order is still open.
  if (String(context.displayFulfillmentStatus ?? "").toUpperCase() !== "UNFULFILLED") {
    const existing = await loadShopifyFulfillments(shop, token, sourceOrderId);
    if (existing && hasTrackingNumber(existing, tracking)) return finishReconciled("matched", "");
  }

  if (!payload.fulfillment.lineItemsByFulfillmentOrder.length) {
    const outcome = await reconcileTracking(true);
    if (outcome === "matched" || outcome === "updated" || isShopifyOrderFulfilled(context.displayFulfillmentStatus)) {
      return finishReconciled(outcome, "no_open_fulfillment_orders");
    }
    return { skipped: true, reason: "no_open_fulfillment_orders" };
  }

  const createResult = await shopifyGraphql<{
    fulfillmentCreate?: {
      fulfillment?: {
        id?: string | null;
        trackingInfo?: Array<{ number?: string | null; url?: string | null; company?: string | null }>;
      } | null;
      userErrors?: Array<{ message?: string }>;
    };
  }>(shop, token, SHOPIFY_FULFILLMENT_CREATE, { fulfillment: payload.fulfillment });
  const created = createResult.json.data?.fulfillmentCreate;
  const userErrors = created?.userErrors ?? [];
  const userErrorMessage = userErrors.map((error) => error.message ?? "").join(" ");

  if (createResult.ok && created?.fulfillment?.id && !userErrors.length) {
    await markOrderFulfilled(supabase, order.id);
    await tagShopifyOrderStage(shop, token, sourceOrderId, "booked").catch(() => null);
    return { skipped: false, fulfilled: true };
  }

  if (userErrors.length && userErrors.every((error) => isAlreadyFulfilledShopifyMessage(error.message ?? ""))) {
    return finishReconciled(await reconcileTracking(true), "already_fulfilled_remote");
  }

  if (userErrors.length && userErrors.every((error) => isShopifyQuantityMessage(error.message ?? ""))) {
    // Read the status again: another job or the merchant may have fulfilled it since the first read.
    const latest = await loadShopifyOrderFulfillmentContext(shop, token, sourceOrderId);
    const fulfilled = isShopifyOrderFulfilled(latest.displayFulfillmentStatus);
    const outcome = await reconcileTracking(fulfilled);
    if (outcome === "matched" || outcome === "updated" || (outcome === "other" && fulfilled)) {
      return finishReconciled(outcome, "already_fulfilled_remote");
    }
  }

  if (!createResult.ok || userErrors.length) {
    const restBody = restShopifyFulfillmentBody(payload);
    if (
      !isGraphqlOnlyShop(shop) &&
      restBody.fulfillment.line_items_by_fulfillment_order.length &&
      restBody.fulfillment.tracking_info
    ) {
      const createRes = await shopifyRequest(shop, token, "/fulfillments.json", {
        method: "POST",
        body: JSON.stringify(restBody),
      });
      if (createRes.ok) {
        await markOrderFulfilled(supabase, order.id);
        await tagShopifyOrderStage(shop, token, sourceOrderId, "booked").catch(() => null);
        return { skipped: false, fulfilled: true };
      }
      const body = await createRes.text();
      if (createRes.status === 422 && isAlreadyFulfilledShopifyMessage(body)) {
        return finishReconciled(await reconcileTracking(true), "already_fulfilled_remote");
      }
    }
    const message =
      userErrorMessage ||
      createResult.json.errors?.[0]?.message ||
      "Shopify fulfillmentCreate failed.";
    throw Object.assign(new Error(message), { code: "PROVIDER_ERROR" });
  }

  throw Object.assign(new Error("Shopify fulfillmentCreate returned no fulfillment."), {
    code: "PROVIDER_ERROR",
  });
}

export async function registerShopifyOrderWebhooks(shop: string, token: string) {
  const address = shopifyWebhookUrl();
  if (!address.startsWith("https://") || address.includes("localhost")) {
    return { registered: 0, skipped: true as const };
  }
  const existingRes = await shopifyRequest(shop, token, "/webhooks.json");
  const existingJson = existingRes.ok
    ? ((await existingRes.json()) as { webhooks?: Array<{ topic?: string; address?: string }> })
    : { webhooks: [] };
  const have = new Set(
    (existingJson.webhooks ?? [])
      .filter((hook) => hook.address === address)
      .map((hook) => hook.topic)
  );
  let registered = 0;
  for (const topic of [...ORDER_WEBHOOK_TOPICS, ...PRODUCT_WEBHOOK_TOPICS]) {
    if (have.has(topic)) continue;
    const response = await shopifyRequest(shop, token, "/webhooks.json", {
      method: "POST",
      body: JSON.stringify({ webhook: { topic, address, format: "json" } }),
    });
    if (response.ok) registered += 1;
  }
  return { registered, skipped: false as const };
}

async function resolveShopifyShipping(
  remote: ShopifyRemoteOrder,
  options?: { allowAddressAi?: boolean; supabase?: SupabaseClient; organizationId?: string }
) {
  let contact = normalizeShopifyShipping(remote);
  if (options?.allowAddressAi && contact.needsAi) {
    try {
      const { maybeAiNormalizeShipping } = await import("@/modules/shopify/address-ai");
      contact = await maybeAiNormalizeShipping(contact, {
        supabase: options.supabase,
        organizationId: options.organizationId,
      });
    } catch {
      // OpenRouter is optional. The deterministic address is saved either way.
    }
  }
  return contact;
}

async function insertNormalizedAddress(
  supabase: SupabaseClient,
  organizationId: string,
  customerId: string,
  contact: NormalizedShopifyShipping,
  kind: "shipping" | "billing",
  sourceUpdatedAt?: string | null
) {
  // Requires migration 20261030143000 (schema first). Missing columns must fail loudly.
  const { data, error } = await supabase
    .from("addresses")
    .insert({
      organization_id: organizationId,
      customer_id: customerId,
      kind,
      ...shopifyAddressPersistence(contact, sourceUpdatedAt),
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(error?.message || "Could not save Shopify address.");
  return data.id as string;
}

async function refreshStoredShopifyShipping(
  supabase: SupabaseClient,
  organizationId: string,
  orderId: string,
  existingOrder: { shipping_address_id?: string | null; customer_id?: string | null } | null,
  remote: ShopifyRemoteOrder,
  contact: NormalizedShopifyShipping
) {
  const addressId = existingOrder?.shipping_address_id;
  if (!addressId) return;
  const { data: address } = await supabase
    .from("addresses")
    .select("address_manual_override, original_shipping, normalized_shipping, line1, city, pincode, name, phone")
    .eq("id", addressId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!shopifyMayRefreshStoredAddress(address)) return;
  const { data: shipments } = await supabase
    .from("shipments")
    .select("status, booked_at")
    .eq("organization_id", organizationId)
    .eq("order_id", orderId);
  const booked = (Array.isArray(shipments) ? shipments : []).some(
    (row) => Boolean(row.booked_at) || isIndiaPostAcceptedStatus(String(row.status ?? ""))
  );
  if (booked) return;
  const storedAt = Date.parse(
    String((address?.normalized_shipping as { sourceUpdatedAt?: string } | null)?.sourceUpdatedAt ?? "")
  );
  const incomingAt = Date.parse(String(remote.updated_at ?? remote.updatedAt ?? ""));
  if (Number.isFinite(storedAt) && Number.isFinite(incomingAt) && incomingAt < storedAt) return;
  if (
    incomingShopifyShippingUnusable(contact) &&
    (address?.line1 || address?.city || address?.pincode || address?.name || address?.phone)
  ) {
    return;
  }
  await supabase
    .from("addresses")
    .update(shopifyAddressPersistence(contact, remote.updated_at || remote.updatedAt, new Date().toISOString(), { manualOverride: false }))
    .eq("id", addressId)
    .eq("organization_id", organizationId)
    .eq("address_manual_override", false);
  if (existingOrder?.customer_id) {
    await supabase
      .from("customers")
      .update({
        name: contact.name,
        phone: contact.phone || null,
      })
      .eq("id", existingOrder.customer_id)
      .eq("organization_id", organizationId);
  }
}

type UpsertShopifyOrderInput = {
  organizationId: string;
  userId?: string;
  shopDomain: string;
  remote: ShopifyRemoteOrder;
  createShipment?: boolean;
  enqueueBooking?: boolean;
  autoShopifyProcessing?: boolean;
  allowAddressAi?: boolean;
  /** The Bulk Booking queue owns booking for Shopify orders in this workspace. */
  enrollInQueue?: boolean;
};

/**
 * Imports or updates one Shopify order. When the Bulk Booking queue owns Shopify bookings, the
 * order is offered to the queue afterwards (new orders, and updates such as payment turning paid).
 */
async function prepareShopifyAddressForBooking(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    orderId: string;
    addressId: string;
    userId?: string;
    sourceUpdatedAt?: string | null;
    bookingIntent: ShopifyAddressBookingIntent;
    allowRequeue: boolean;
  }
) {
  try {
    return await correctShopifyShippingAddress(supabase, {
      organizationId: input.organizationId,
      orderId: input.orderId,
      addressId: input.addressId,
      userId: input.userId,
      source: "SHOPIFY",
      sourceUpdatedAt: input.sourceUpdatedAt,
      phase: "deterministic",
      allowRequeue: input.allowRequeue,
      bookingIntent: input.bookingIntent,
    });
  } catch (error) {
    logError("shopify.address_correction", {
      outcome: "failed",
      organizationId: input.organizationId,
      orderId: input.orderId,
      addressId: input.addressId,
      message: error instanceof Error ? error.name : "unknown",
    });
    return {
      outcome: "failed" as const,
      changed: false,
      deferBooking: false,
      requeued: false,
      fingerprint: null,
    };
  }
}

export async function upsertShopifyOrder(supabase: SupabaseClient, input: UpsertShopifyOrderInput) {
  const result = await upsertShopifyOrderRecord(supabase, input);
  if (input.enrollInQueue && result.orderId && !result.skipped && !("deferBooking" in result && result.deferBooking)) {
    const { enrollOrderAutomatically } = await import("@/modules/booking-queue/auto-enroll");
    await enrollOrderAutomatically(supabase, {
      organizationId: input.organizationId,
      orderId: result.orderId,
      source: "SHOPIFY",
      userId: input.userId,
    });
  }
  return result;
}

async function upsertShopifyOrderRecord(supabase: SupabaseClient, input: UpsertShopifyOrderInput) {
  const remote = input.remote;
  const contact = await resolveShopifyShipping(remote, {
    allowAddressAi: input.allowAddressAi,
    supabase,
    organizationId: input.organizationId,
  });
  const sourceId = String(remote.id || "");
  if (!sourceId) return { imported: false, updated: false, skipped: true, orderId: null as string | null };

  const { data: existing } = await supabase
    .from("external_order_references")
    .select("order_id")
    .eq("organization_id", input.organizationId)
    .eq("source", "SHOPIFY")
    .eq("source_order_id", sourceId)
    .maybeSingle();

  const fulfillmentStatus = mapShopifyFulfillmentStatus(remote.fulfillment_status, remote.cancelled_at);
  const { data: existingOrder } = existing?.order_id
    ? await supabase
        .from("orders")
        .select("status, payment_status, metadata, total_amount, shipping_address_id, customer_id, cod_amount_mode")
        .eq("id", existing.order_id)
        .eq("organization_id", input.organizationId)
        .maybeSingle()
    : { data: null };
  const storedSnapshot = shopifyPaymentSnapshotFromMetadata(existingOrder?.metadata);
  const classified = classifyShopifyRemotePayment(remote, storedSnapshot?.override ?? null);
  const stalePayment = isShopifyPaymentPayloadStale(classified.snapshot.updatedAt, storedSnapshot?.updatedAt);
  if (existing?.order_id && stalePayment) {
    return { imported: false, updated: false, skipped: true, orderId: existing.order_id as string };
  }
  let orderStatus = nextShopifyOrderStatus({
    cancelledAt: remote.cancelled_at,
    fulfillmentStatus,
    currentStatus: existingOrder?.status,
  });
  const autoShopifyProcessing = Boolean(input.autoShopifyProcessing);
  if (autoShopifyProcessing && shopifyRemoteSignalsProcessing(remote) && orderStatus === "READY") {
    orderStatus = "PROCESSING";
  }
  const collect = classified.collect;
  const operationalTotal = shopifyOperationalOrderTotal(remote);
  const originalTotal = shopifyOriginalOrderTotal(remote);
  const currentTotalKnown = shopifyCurrentOrderTotal(remote) != null;
  const operationalSubtotal =
    shopifyNumeric(remote.current_subtotal_price) ??
    shopifyNumeric(remote.currentSubtotalPriceSet?.shop_money?.amount) ??
    shopifyNumeric(remote.subtotal_price) ??
    0;
  const lineSelection = selectActiveShopifyLineItems(remote);
  const deferIncompleteEditedMoney = lineSelection.skipLineWrite && !currentTotalKnown;
  const bookingLocked = existing?.order_id
    ? await shopifyBookingSnapshotLocked(
        supabase,
        input.organizationId,
        existing.order_id as string,
        existingOrder?.status
      )
    : false;
  const freezeOperationalMoney = deferIncompleteEditedMoney || bookingLocked;
  const manualCod = isManualCodAmount(
    (existingOrder as { cod_amount_mode?: string | null } | null)?.cod_amount_mode
  );
  const shipmentCollect = shipmentCollectFromOrder({
    payment_status: collect.paymentStatus,
    total_amount: operationalTotal,
    amount_paid: collect.amountPaid,
    cod_amount: collect.codAmount,
  });
  let snapshot: ShopifyPaymentSnapshot = classified.snapshot;
  if (existing?.order_id && !stalePayment && !deferIncompleteEditedMoney) {
    const bookingConflict = await refreshUnbookedShopifyShipmentCollect(
      supabase,
      input.organizationId,
      existing.order_id as string,
      shipmentCollect,
      collect.paymentStatus,
      !manualCod && !bookingLocked && existingOrder?.payment_status !== collect.paymentStatus
    );
    if (bookingConflict) snapshot = { ...snapshot, bookingConflict };
  }
  let auditMetadata = attachShopifyTax(
    attachShopifyTotals(mergeShopifyPaymentMetadata(existingOrder?.metadata, snapshot), remote, originalTotal, operationalTotal),
    input.remote
  );
  auditMetadata = attachShopifyOrderedAt(auditMetadata, remote);
  if (bookingLocked) {
    auditMetadata = attachShopifyLockedReconciliation(auditMetadata, {
      storedTotal: existingOrder?.total_amount == null ? null : Number(existingOrder.total_amount),
      shopifyCurrentTotal: operationalTotal,
      shopifyOriginalTotal: originalTotal,
      outstanding: shopifyOutstandingAmount(remote),
    });
  }
  const paymentFields = deferIncompleteEditedMoney
    ? { metadata: auditMetadata }
    : bookingLocked
      ? {
          payment_status: collect.paymentStatus,
          metadata: auditMetadata,
        }
      : manualCod
        ? { metadata: auditMetadata }
        : {
            payment_status: collect.paymentStatus,
            amount_paid: collect.amountPaid,
            cod_amount: collect.codAmount,
            metadata: auditMetadata,
          };
  const totals = {
    currency: remote.currency || "INR",
    fulfillment_status: fulfillmentStatus,
    status: orderStatus,
    ...(!freezeOperationalMoney
      ? {
          discount: Number(remote.total_discounts ?? 0),
          shipping_amount: Number(remote.total_shipping_price_set?.shop_money?.amount ?? 0),
          tax_amount: Number(remote.total_tax ?? 0),
          subtotal: operationalSubtotal,
          total_amount: operationalTotal,
        }
      : {}),
    ...paymentFields,
  };
  const resolvedPaymentStatus = String(
    ("payment_status" in paymentFields ? paymentFields.payment_status : existingOrder?.payment_status) ??
      collect.paymentStatus
  ).toUpperCase();
  const lineItems = lineSelection.items;

  if (lineSelection.skipLineWrite && !existing?.order_id) {
    logError("shopify.line_items.current_quantity_missing", {
      sourceOrderId: sourceId,
      organizationId: input.organizationId,
    });
    return { imported: false, updated: false, skipped: true, orderId: null as string | null };
  }

  if (existing?.order_id) {
    const { error: updateError } = await supabase
      .from("orders")
      .update(totals)
      .eq("id", existing.order_id)
      .eq("organization_id", input.organizationId);
    if (updateError) throw new Error(updateError.message);
    if (snapshot.bookingConflict) {
      await supabase.from("audit_logs").insert({
        organization_id: input.organizationId,
        actor_id: input.userId || null,
        action: "order.shopify_booking_conflict",
        entity_type: "order",
        entity_id: existing.order_id,
        after: snapshot.bookingConflict,
      });
    }
    if (!manualCod && !stalePayment && collect.paymentStatus === "PAID" && existingOrder?.payment_status !== "PAID") {
      await enqueueSalesInvoiceQuietly(supabase, input.organizationId, existing.order_id as string, "PAYMENT_CONFIRMED", input.userId);
    }
    if (lineSelection.skipLineWrite) {
      logError("shopify.line_items.current_quantity_missing", {
        sourceOrderId: sourceId,
        organizationId: input.organizationId,
        orderId: existing.order_id,
      });
    } else {
      await refreshShopifyLineItems(supabase, {
        organizationId: input.organizationId,
        orderId: existing.order_id as string,
        orderStatus: existingOrder?.status,
        lineItems,
        sourceUpdatedAt: remote.updated_at || remote.updatedAt || null,
      });
    }
    if (existingOrder?.status && existingOrder.status !== orderStatus) {
      const { publishOrderUpdated } = await import("@/modules/webhooks/publish");
      await publishOrderUpdated(supabase, {
        organizationId: input.organizationId,
        orderId: existing.order_id as string,
        orderNumber: shopifyOrderNumber(input.remote, sourceId),
        externalOrderId: sourceId,
        previousStatus: existingOrder.status,
        status: orderStatus,
      });
    }
    try {
      await refreshStoredShopifyShipping(
        supabase,
        input.organizationId,
        existing.order_id as string,
        existingOrder,
        remote,
        contact
      );
    } catch (error) {
      logError("shopify.address_refresh_failed", {
        message: error instanceof Error ? error.message : "unknown",
      });
    }
    let deferBooking = false;
    if (existingOrder?.shipping_address_id) {
      const bookingIntent = {
        enqueueBooking: input.enqueueBooking === true,
        enrollInQueue: input.enrollInQueue === true,
      };
      const corrected = await prepareShopifyAddressForBooking(supabase, {
        organizationId: input.organizationId,
        orderId: existing.order_id as string,
        addressId: existingOrder.shipping_address_id,
        userId: input.userId,
        sourceUpdatedAt: remote.updated_at || remote.updatedAt || null,
        bookingIntent,
        allowRequeue: true,
      });
      deferBooking = shopifyBookingWaitsForAddressCorrection(corrected.deferBooking);
      if (deferBooking) {
        await enqueueShopifyAddressCorrection(supabase, {
          organizationId: input.organizationId,
          orderId: existing.order_id as string,
          addressId: existingOrder.shipping_address_id,
          userId: input.userId,
          fingerprint: corrected.fingerprint,
          sourceUpdatedAt: remote.updated_at || remote.updatedAt || null,
          bookingIntent,
          allowRequeue: true,
        }).catch(() => undefined);
      }
    }
    return { imported: false, updated: true, skipped: false, orderId: existing.order_id as string, deferBooking };
  }

  const eligibility = evaluateShopifyOrderEligibility(input.remote);
  if (!eligibility.eligibleForImport) {
    return { imported: false, updated: false, skipped: true, orderId: null as string | null };
  }

  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .insert({
      organization_id: input.organizationId,
      name: contact.name,
      phone: contact.phone || null,
      email: input.remote.email || input.remote.customer?.email || null,
    })
    .select("id")
    .single();
  if (customerError || !customer) {
    throw new Error(customerError?.message || "Could not save Shopify customer.");
  }

  const sourceUpdatedAt = input.remote.updated_at || input.remote.updatedAt || null;
  const shippingId = await insertNormalizedAddress(
    supabase,
    input.organizationId,
    customer.id,
    contact,
    "shipping",
    sourceUpdatedAt
  );
  const billingId = input.remote.billing_address
    ? await insertNormalizedAddress(
        supabase,
        input.organizationId,
        customer.id,
        normalizeShopifyShipping({ shipping_address: input.remote.billing_address }),
        "billing",
        sourceUpdatedAt
      )
    : shippingId;
  const fallbackTotal = lineItems.reduce(
    (sum, item) => sum + Number(item.price ?? 0) * Number(item.quantity ?? 1),
    0
  );

  const { data: order, error: orderError } = await insertOnce(supabase, "orders", {
    organization_id: input.organizationId,
    source: "SHOPIFY",
    source_order_id: sourceId,
    order_number: shopifyOrderNumber(input.remote, sourceId),
    customer_id: customer.id,
    shipping_address_id: shippingId,
    billing_address_id: billingId,
    ...totals,
    subtotal: totals.subtotal || fallbackTotal,
    total_amount: totals.total_amount || fallbackTotal,
  }, "organization_id,order_number");

  if (orderError?.code === "23505") {
    const { data: byNumber } = await supabase
      .from("orders")
      .select("id")
      .eq("organization_id", input.organizationId)
      .eq("order_number", shopifyOrderNumber(input.remote, sourceId))
      .maybeSingle();
      if (byNumber?.id) {
      await supabase.from("orders").update(totals).eq("id", byNumber.id);
      await supabase.from("external_order_references").upsert(
        {
          organization_id: input.organizationId,
          order_id: byNumber.id,
          source: "SHOPIFY",
          source_order_id: sourceId,
          shop_domain: normalizeShopDomain(input.shopDomain),
        },
        { onConflict: "organization_id,source,source_order_id" }
      );
      const { data: duplicateOrder } = await supabase
        .from("orders")
        .select("status")
        .eq("id", byNumber.id)
        .maybeSingle();
      if (!lineSelection.skipLineWrite) {
        await refreshShopifyLineItems(supabase, {
          organizationId: input.organizationId,
          orderId: byNumber.id as string,
          orderStatus: duplicateOrder?.status,
          lineItems,
          sourceUpdatedAt: remote.updated_at || remote.updatedAt || null,
        });
      }
      return { imported: false, updated: true, skipped: false, orderId: byNumber.id as string };
    }
  }

  if (orderError || !order) {
    throw new Error(orderError?.message || "Could not save Shopify order.");
  }

  if (lineItems.length) {
    const { error: itemsError } = await supabase
      .from("order_line_items")
      .insert(shopifyLineItemRows(input.organizationId, order.id, lineItems));
    if (itemsError) throw new Error(itemsError.message);
    await persistShopifyLineVariantIds(supabase, {
      organizationId: input.organizationId,
      orderId: order.id as string,
      lineItems,
    }).catch(() => undefined);
  }

  const { error: refError } = await insertOnce(supabase, "external_order_references", {
    organization_id: input.organizationId,
    order_id: order.id,
    source: "SHOPIFY",
    source_order_id: sourceId,
    shop_domain: normalizeShopDomain(input.shopDomain),
  }, "organization_id,source,source_order_id");
  if (refError && refError.code !== "23505") throw new Error(refError.message);

  await enqueueSalesInvoiceQuietly(supabase, input.organizationId, order.id, "ORDER_CREATED", input.userId);

  await supabase.from("audit_logs").insert({
    organization_id: input.organizationId,
    actor_id: input.userId || null,
    action: "order.imported",
    entity_type: "order",
    entity_id: order.id,
    after: { source: "SHOPIFY", sourceOrderId: sourceId },
  });
  await supabase.from("notifications").insert({
    organization_id: input.organizationId,
    type: "shopify.order_imported",
    title: "New Shopify order",
    body: `${shopifyOrderNumber(input.remote, sourceId)} · ${contact.name || "Name missing"}`,
    entity_type: "order",
    entity_id: order.id,
  });
  try {
    const { enqueueWatiNotify } = await import("@/modules/wati/send");
    await enqueueWatiNotify(supabase, input.organizationId, "order_confirmation", { orderId: order.id });
  } catch {
    // WhatsApp confirmation is optional; the Shopify import should still succeed.
  }
  try {
    const { enqueueVachatNotify } = await import("@/modules/vachat/send");
    await enqueueVachatNotify(supabase, input.organizationId, "order_confirmation", { orderId: order.id });
  } catch {
    // Vachat confirmation is optional; the Shopify import should still succeed.
  }
  try {
    const { scheduleMerchantKnowledgeSync } = await import("@/modules/vachat/knowledge");
    scheduleMerchantKnowledgeSync(supabase, input.organizationId);
  } catch {
    // VaChat knowledge is optional; the Shopify import should still succeed.
  }
  const { publishOrderCreated } = await import("@/modules/webhooks/publish");
  await publishOrderCreated(supabase, {
    organizationId: input.organizationId,
    orderId: order.id,
    orderNumber: shopifyOrderNumber(input.remote, sourceId),
    externalOrderId: sourceId,
    status: orderStatus,
  });

  const workspace = await loadWorkspaceParcelDefaults(supabase, input.organizationId);
  const packages = await loadOrganizationPackages(supabase, input.organizationId);
  const ruleExtras = shopifyResolvedShipmentDims(lineItems, workspace, packages);
  const autopackChoice = await shopifyAutoPack(supabase, {
    organizationId: input.organizationId,
    orderId: order.id as string,
    composition: shopifyShipmentComposition(lineItems),
    packages,
    fallback: shipmentDimChoice(ruleExtras),
    weightGrams: shopifyParcelFromLineItems(lineItems).weightGrams,
    shipment: null,
  });
  const parcelExtras = autopackChoice ? autopackShipmentExtras(autopackChoice) : ruleExtras;
  const shopifyDirectBooking =
    input.enqueueBooking !== false &&
    contact.readyForBooking &&
    resolvedPaymentStatus !== "PENDING" &&
    !["ON_HOLD", "SCHEDULED", "IN_PROGRESS", "REQUEST_DECLINED"].includes(eligibility.displayStatus);
  const bookingIntent = {
    enqueueBooking: !autoShopifyProcessing && Boolean(input.createShipment) && shopifyDirectBooking,
    enrollInQueue: input.enrollInQueue === true,
  };
  const corrected = await prepareShopifyAddressForBooking(supabase, {
    organizationId: input.organizationId,
    orderId: order.id as string,
    addressId: shippingId,
    userId: input.userId,
    sourceUpdatedAt: sourceUpdatedAt,
    bookingIntent,
    allowRequeue: false,
  });
  const deferBooking = shopifyBookingWaitsForAddressCorrection(corrected.deferBooking);
  const shipmentCtx = {
    userId: input.userId ?? "",
    email: null,
    fullName: null,
    organizationId: input.organizationId,
    organizationName: "",
    role: "OWNER" as const,
    permissions: [],
  };
  if (autoShopifyProcessing) {
    try {
      const { createShipmentsForOrders } = await import("@/modules/shipments/service");
      await createShipmentsForOrders(supabase, shipmentCtx, [order.id], {
        action: "processing",
        enqueueBooking: false,
        runBookingNow: false,
        ...parcelExtras,
      });
    } catch {
      // Order import should still succeed if processing automation fails.
    }
  } else if (input.createShipment) {
    try {
      const { createShipmentsForOrders } = await import("@/modules/shipments/service");
      await createShipmentsForOrders(supabase, shipmentCtx, [order.id], {
        enqueueBooking:
          shopifyDirectBooking &&
          !deferBooking,
        runBookingNow: false,
        setOrderProcessing: false,
        ...parcelExtras,
      });
    } catch {
      // Order import should still succeed if shipment automation fails.
    }
  } else {
    await applyShopifyParcelToShipment(supabase, {
      organizationId: input.organizationId,
      orderId: order.id as string,
      orderStatus,
      userId: input.userId,
      lineItems,
      createIfMissing: true,
      enqueueBooking: false,
      setOrderProcessing: false,
    });
  }

  if (deferBooking) {
    await enqueueShopifyAddressCorrection(supabase, {
      organizationId: input.organizationId,
      orderId: order.id as string,
      addressId: shippingId,
      userId: input.userId,
      fingerprint: corrected.fingerprint,
      sourceUpdatedAt: sourceUpdatedAt,
      bookingIntent,
      allowRequeue: false,
    }).catch(() => undefined);
  }

  return { imported: true, updated: false, skipped: false, orderId: order.id as string, deferBooking };
}

/** Exported for tests: which booking path a Shopify import uses. */
export async function shopifyOrderAutomation(supabase: SupabaseClient, organizationId: string) {
  // When the Bulk Booking queue owns Shopify bookings, the direct auto-booking path is off:
  // an order must never be booked both directly and through the queue.
  const { resolveImportBookingRoute } = await import("@/modules/booking-queue/settings");
  const enrollInQueue = (await resolveImportBookingRoute(supabase, organizationId, "SHOPIFY")) === "QUEUE";
  try {
    const automation = await getAutomationSettings(supabase, organizationId);
    return {
      autoShopifySync: Boolean(automation.autoShopifySync),
      createShipment: Boolean(automation.autoShipmentCreation),
      enqueueBooking: enrollInQueue ? false : Boolean(automation.autoBooking),
      autoShopifyProcessing: Boolean(automation.autoShopifyProcessing),
      enrollInQueue,
    };
  } catch {
    return {
      autoShopifySync: AUTOMATION_DEFAULTS.auto_shopify_sync,
      createShipment: AUTOMATION_DEFAULTS.auto_shipment_creation,
      enqueueBooking: enrollInQueue ? false : AUTOMATION_DEFAULTS.auto_booking,
      autoShopifyProcessing: AUTOMATION_DEFAULTS.auto_shopify_processing,
      enrollInQueue,
    };
  }
}

async function shopifyAddressAiAllowed() {
  try {
    const { getPlatformOpenRouterConfig } = await import("@/modules/openrouter/platform-config");
    return (await getPlatformOpenRouterConfig()).enabled;
  } catch {
    return false;
  }
}

export async function importShopifyProgressReported(
  supabase: SupabaseClient,
  input: { organizationId: string; payload: unknown }
) {
  const parsed = parseShopifyProgressReported(input.payload);
  if (!parsed.inProgress || !parsed.sourceOrderId) {
    return { updated: false, skipped: true, orderId: null as string | null };
  }

  const { data: ref } = await supabase
    .from("external_order_references")
    .select("order_id")
    .eq("organization_id", input.organizationId)
    .eq("source", "SHOPIFY")
    .eq("source_order_id", parsed.sourceOrderId)
    .maybeSingle();
  if (!ref?.order_id) return { updated: false, skipped: true, orderId: null as string | null };

  const { data: order } = await supabase
    .from("orders")
    .select("id, status")
    .eq("id", ref.order_id)
    .eq("organization_id", input.organizationId)
    .maybeSingle();
  if (!order) return { updated: false, skipped: true, orderId: null as string | null };

  const current = (order.status ?? "").toUpperCase();
  if (["BOOKED", "SHIPPED", "IN_TRANSIT", "DELIVERED", "CANCELLED"].includes(current)) {
    return { updated: false, skipped: true, orderId: order.id as string };
  }

  if (current !== "PROCESSING") {
    const automation = await shopifyOrderAutomation(supabase, input.organizationId);
    if (!automation.autoShopifyProcessing && ["READY", "IMPORTED", ""].includes(current)) {
      return { updated: false, skipped: true, orderId: order.id as string };
    }
    await supabase.from("orders").update({ status: "PROCESSING" }).eq("id", order.id);
  }
  await notifyShopifyProcessingWati(supabase, input.organizationId, order.id as string);

  return { updated: current !== "PROCESSING", skipped: false, orderId: order.id as string };
}

export async function importShopifyWebhookOrder(
  supabase: SupabaseClient,
  input: { organizationId: string; shopDomain: string; topic: string; remote: ShopifyRemoteOrder }
) {
  if (!input.topic.startsWith("orders/")) {
    return { imported: false, updated: false, skipped: true, orderId: null as string | null };
  }
  const automation = await shopifyOrderAutomation(supabase, input.organizationId);
  if (!automation.autoShopifySync) {
    return { imported: false, updated: false, skipped: true, orderId: null as string | null };
  }
  let remote = input.remote;
  try {
    const connection = await loadShopifyConnection(supabase, input.organizationId);
    if (isAppInstallationConnection(connection)) {
      // Re-read the canonical order over GraphQL (fresh payment state, weights, images); the REST-shaped
      // webhook payload stays the fallback if Shopify can't be reached.
      const token = await resolveShopifyAdminToken(connection);
      const shop = connection?.shop_domain || input.shopDomain;
      const fresh = token && remote.id != null ? await fetchAppOrder(shop, token, remote.id) : null;
      if (fresh && token) {
        const [enriched] = await withAppVariantDimensions(shop, token, [fresh]);
        remote = mergeShopifyRemoteOrder(remote, enriched ?? fresh);
      }
    } else if (connection?.shop_domain || connection?.encrypted_access_token) {
      const token = await resolveShopifyAdminToken(connection);
      const shop = connection.shop_domain || input.shopDomain;
      if (token && shop) {
        if (shopifyPaymentNeedsRefresh(remote) || shopifyLineSnapshotNeedsRefresh(remote)) {
          const fresh = await fetchShopifyOrderPayment(shop, token, String(remote.id ?? ""));
          if (fresh) remote = mergeShopifyRemoteOrder(remote, fresh);
        }
        const [enriched] = await withShopifyProductShippingData(shop, token, [remote]);
        if (enriched) remote = enriched;
      }
    }
  } catch {
    // Keep the webhook import even if product weight/size or payment refresh cannot be loaded.
  }
  return upsertShopifyOrder(supabase, {
    organizationId: input.organizationId,
    shopDomain: input.shopDomain,
    remote,
    createShipment: automation.createShipment,
    enqueueBooking: automation.enqueueBooking,
    enrollInQueue: automation.enrollInQueue,
    autoShopifyProcessing: automation.autoShopifyProcessing,
  });
}

function nextPageInfo(linkHeader: string | null) {
  const next = (linkHeader ?? "").match(/<[^>]+page_info=([^&>]+)[^>]*>; rel="next"/);
  return next?.[1] ? decodeURIComponent(next[1]) : null;
}

async function fetchShopifyOrdersByFulfillmentStatus(
  shop: string,
  token: string,
  fulfillmentStatus: "unshipped" | "partial",
  pageInfo?: string | null
) {
  const url = new URL(`https://${normalizeShopDomain(shop)}/admin/api/${SHOPIFY_API_VERSION}/orders.json`);
  url.searchParams.set("limit", "50");
  if (pageInfo) {
    url.searchParams.set("page_info", pageInfo);
  } else {
    url.searchParams.set("status", "open");
    url.searchParams.set("fulfillment_status", fulfillmentStatus);
  }
  const response = await shopifyRequest(shop, token, url.toString());
  if (!response.ok) {
    throw shopifyHttpError(`Shopify orders fetch failed (${response.status}).`, response.status);
  }
  const json = (await response.json()) as { orders?: ShopifyRemoteOrder[] };
  return {
    orders: json.orders ?? [],
    nextPage: nextPageInfo(response.headers.get("link")),
  };
}

export async function fetchUnfulfilledShopifyOrders(shop: string, token: string, pageInfo?: string | null) {
  const unshipped = await fetchShopifyOrdersByFulfillmentStatus(shop, token, "unshipped", pageInfo);
  const byId = new Map<string, ShopifyRemoteOrder>();
  for (const order of unshipped.orders) {
    if (order.id != null) byId.set(String(order.id), order);
  }
  if (!pageInfo) {
    let partialPage: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const partial = await fetchShopifyOrdersByFulfillmentStatus(shop, token, "partial", partialPage);
      for (const order of partial.orders) {
        if (order.id != null && !byId.has(String(order.id))) byId.set(String(order.id), order);
      }
      partialPage = partial.nextPage;
      if (!partialPage) break;
    }
  }
  return {
    orders: await withShopifyProductShippingData(shop, token, [...byId.values()]),
    nextPage: unshipped.nextPage,
  };
}

async function fetchShopifyProductsByIds(shop: string, token: string, productIds: string[]) {
  const products = new Map<string, ShopifyProduct>();
  for (let index = 0; index < productIds.length; index += 50) {
    const chunk = productIds.slice(index, index + 50);
    const path = `/products.json?ids=${encodeURIComponent(chunk.join(","))}&fields=id,image,images,variants`;
    try {
      const response = await shopifyRequest(shop, token, path);
      if (!response.ok) continue;
      const json = (await response.json()) as { products?: ShopifyProduct[] };
      for (const product of json.products ?? []) {
        if (product.id != null) products.set(String(product.id), product);
      }
    } catch {
      // Keep the order import even if product data cannot be loaded.
    }
  }
  return products;
}

export function parseShopifyVariantShippingNode(node: Record<string, unknown> | null | undefined): ShopifyVariantShipping {
  const product = node?.product as { metafields?: unknown } | null | undefined;
  const dims =
    dimsFromMetafields(metafieldMapFromVariantNode(node)) ??
    dimsFromMetafieldEntries([...metafieldNodes(node?.metafields), ...metafieldNodes(product?.metafields)]);
  return {
    grams: null,
    weight: null,
    lengthCm: dims?.lengthCm ?? null,
    widthCm: dims?.widthCm ?? null,
    heightCm: dims?.heightCm ?? null,
  };
}

export async function fetchShopifyVariantShipping(shop: string, token: string, variantIds: string[]) {
  const byGid = new Map<string, ShopifyVariantShipping>();
  const gids = variantIds.map((id) => shopifyVariantGid(id)).filter((id): id is string => Boolean(id));
  for (let index = 0; index < gids.length; index += 50) {
    const chunk = gids.slice(index, index + 50);
    try {
      const result = await shopifyGraphql<{
        nodes?: Array<Record<string, unknown> | null>;
      }>(shop, token, SHOPIFY_VARIANT_SHIPPING_QUERY, { ids: chunk });
      if (!result.ok) {
        logError("shopify.variant_shipping.graphql", {
          message: result.json.errors?.[0]?.message || `HTTP ${result.ok ? "ok" : "failed"}`,
        });
        continue;
      }
      for (const node of result.json.data?.nodes ?? []) {
        if (!node?.id) continue;
        byGid.set(String(node.id), parseShopifyVariantShippingNode(node));
      }
    } catch {
      // Keep the order import even if variant dimensions cannot be loaded.
    }
  }
  return byGid;
}

export async function withShopifyProductShippingData(shop: string, token: string, orders: ShopifyRemoteOrder[]) {
  const productIds = new Set<string>();
  const variantIds = new Set<string>();
  for (const order of orders) {
    for (const item of order.line_items ?? []) {
      if (item.product_id != null) productIds.add(String(item.product_id));
      if (item.variant_id != null) variantIds.add(String(item.variant_id));
    }
  }

  const products =
    productIds.size > 0 ? await fetchShopifyProductsByIds(shop, token, [...productIds]) : new Map<string, ShopifyProduct>();
  const shipping =
    variantIds.size > 0
      ? await fetchShopifyVariantShipping(shop, token, [...variantIds])
      : new Map<string, ShopifyVariantShipping>();

  return orders.map((order) => ({
    ...order,
    line_items: (order.line_items ?? []).map((item) => {
      const product = item.product_id != null ? products.get(String(item.product_id)) : undefined;
      const gid = shopifyVariantGid(item.variant_id);
      return applyShopifyProductShippingToLineItem(item, product, gid ? shipping.get(gid) ?? null : null);
    }),
  }));
}

async function fetchShopifyProductImageCatalog(shop: string, token: string, maxPages = 20) {
  const products: ShopifyProduct[] = [];
  let pageInfo: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const url = new URL(`https://${normalizeShopDomain(shop)}/admin/api/${SHOPIFY_API_VERSION}/products.json`);
    url.searchParams.set("limit", "250");
    url.searchParams.set("fields", "id,title,image,images,variants");
    if (pageInfo) {
      url.searchParams.set("page_info", pageInfo);
    } else {
      url.searchParams.set("status", "active,draft,archived");
    }
    try {
      let response = await shopifyRequest(shop, token, url.toString());
      if (!response.ok && !pageInfo) {
        const fallback = new URL(`https://${normalizeShopDomain(shop)}/admin/api/${SHOPIFY_API_VERSION}/products.json`);
        fallback.searchParams.set("limit", "250");
        fallback.searchParams.set("fields", "id,title,image,images,variants");
        response = await shopifyRequest(shop, token, fallback.toString());
      }
      if (!response.ok) break;
      const json = (await response.json()) as { products?: ShopifyProduct[] };
      products.push(...(json.products ?? []));
      pageInfo = nextPageInfo(response.headers.get("link"));
      if (!pageInfo) break;
    } catch {
      break;
    }
  }
  return indexShopifyProductsForLineItemImages(products);
}

export async function backfillMissingShopifyLineItemImages(
  supabase: SupabaseClient,
  organizationId: string,
  options?: { maxRounds?: number }
) {
  if (shopifyImageBackfillInFlight.has(organizationId)) return { updated: 0 };
  shopifyImageBackfillInFlight.add(organizationId);
  try {
    const db = hasAdminClient() ? createAdminClient() : supabase;
    const connection = await loadShopifyConnection(db, organizationId);
    if (!connection?.shop_domain) return { updated: 0 };
    const token = await resolveShopifyAdminToken(connection);
    if (!token) {
      logError("shopify.line-item-images.no-token", {
        organizationId,
        hasAccessToken: Boolean(connection.encrypted_access_token),
      });
      return { updated: 0 };
    }

    const catalog = await fetchShopifyProductImageCatalog(connection.shop_domain, token);
    if (catalog.byTitle.size === 0 && catalog.bySku.size === 0) {
      logError("shopify.line-item-images.catalog-empty", { organizationId });
      return { updated: 0 };
    }

    const maxRounds = Math.max(1, options?.maxRounds ?? 1);
    let updated = 0;
    for (let round = 0; round < maxRounds; round += 1) {
      const missingJoin = await db
        .from("order_line_items")
        .select("id, title, sku, order_id, orders!inner(source)")
        .eq("organization_id", organizationId)
        .eq("orders.source", "SHOPIFY")
        .is("image_url", null)
        .order("created_at", { ascending: false })
        .limit(500);
      const missing = missingJoin.error
        ? await db
            .from("order_line_items")
            .select("id, title, sku, order_id")
            .eq("organization_id", organizationId)
            .is("image_url", null)
            .order("created_at", { ascending: false })
            .limit(500)
        : missingJoin;
      if (missing.error) {
        logError("shopify.line-item-images.backfill", {
          organizationId,
          message: missing.error.message,
        });
        break;
      }
      const rows = Array.isArray(missing.data) ? missing.data : [];
      if (!rows.length) break;

      const patches = rows
        .map((row) => {
          const src = shopifyCatalogImageForLineItem(row.title, row.sku, catalog);
          return src ? { id: row.id as string, src } : null;
        })
        .filter((row): row is { id: string; src: string } => Boolean(row));
      if (!patches.length) break;

      for (let index = 0; index < patches.length; index += 25) {
        const chunk = patches.slice(index, index + 25);
        const results = await Promise.all(
          chunk.map((row) =>
            db
              .from("order_line_items")
              .update({ image_url: row.src })
              .eq("id", row.id)
              .eq("organization_id", organizationId)
          )
        );
        updated += results.filter((result) => !result.error).length;
      }
    }
    return { updated };
  } finally {
    shopifyImageBackfillInFlight.delete(organizationId);
  }
}

export async function syncUnfulfilledShopifyOrders(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    userId?: string;
    maxPages?: number;
    pageInfo?: string | null;
    /** App installs only: import orders created on/after this ISO time (keeps cursors stable across jobs). */
    since?: string | null;
  }
): Promise<ShopifySyncResult> {
  const connection = await loadShopifyConnection(supabase, input.organizationId);
  if (!shopifyReadyToSync(connection)) {
    return { imported: 0, updated: 0, skipped: 0, hasMore: false, connected: false, nextPageInfo: null };
  }
  const token = await resolveShopifyAdminToken(connection);
  if (!token || !connection?.shop_domain) {
    if (connection?.id) {
      await supabase
        .from("shopify_connections")
        .update({ last_error: "Could not authenticate with Shopify. Check Client ID and secret." })
        .eq("id", connection.id);
    }
    return { imported: 0, updated: 0, skipped: 0, hasMore: false, connected: false, nextPageInfo: null };
  }

  if (isAppInstallationConnection(connection)) {
    return syncAppInstallationOrders(supabase, {
      organizationId: input.organizationId,
      userId: input.userId,
      shopDomain: connection.shop_domain,
      token,
      cursor: input.pageInfo ?? null,
      since: input.since ?? null,
      maxPages: input.maxPages ?? 20,
    });
  }

  await markShopifyConnected(supabase, connection);
  try {
    await registerShopifyOrderWebhooks(connection.shop_domain, token);
  } catch {
    // Webhooks still import when registration is blocked; background sync covers the rest.
  }

  const automation = await shopifyOrderAutomation(supabase, input.organizationId);
  const allowAddressAi = await shopifyAddressAiAllowed();

  const result: ShopifySyncResult = {
    imported: 0,
    updated: 0,
    skipped: 0,
    hasMore: false,
    connected: true,
    nextPageInfo: null,
  };
  let pageInfo: string | null = input.pageInfo ?? null;
  const maxPages = input.maxPages ?? 20;
  for (let page = 0; page < maxPages; page += 1) {
    try {
      const batch = await fetchUnfulfilledShopifyOrders(connection.shop_domain, token, pageInfo);
      for (const remote of batch.orders) {
        const upserted = await upsertShopifyOrder(supabase, {
          organizationId: input.organizationId,
          userId: input.userId,
          shopDomain: connection.shop_domain,
          remote,
          createShipment: automation.createShipment,
          enqueueBooking: automation.enqueueBooking,
          enrollInQueue: automation.enrollInQueue,
          allowAddressAi,
          autoShopifyProcessing: automation.autoShopifyProcessing,
        });
        if (upserted.imported) result.imported += 1;
        else if (upserted.updated) result.updated += 1;
        else result.skipped += 1;
      }
      pageInfo = batch.nextPage;
      result.nextPageInfo = pageInfo;
      if (!pageInfo) break;
      if (page === maxPages - 1) result.hasMore = true;
    } catch (error) {
      const httpError = error as ReturnType<typeof shopifyHttpError>;
      httpError.shopifyPageInfo = pageInfo;
      httpError.imported = result.imported;
      httpError.updated = result.updated;
      httpError.skipped = result.skipped;
      throw httpError;
    }
  }

  if (connection.id) {
    await supabase
      .from("shopify_connections")
      .update({ last_sync_at: new Date().toISOString(), last_error: null })
      .eq("id", connection.id);
  }
  try {
    await backfillMissingShopifyLineItemImages(supabase, input.organizationId, { maxRounds: 8 });
  } catch (error) {
    logError("shopify.line-item-images.backfill", {
      organizationId: input.organizationId,
      message: error instanceof Error ? error.message : "unknown",
    });
  }
  return result;
}

/** Adds package dimensions from variant metafields (GraphQL nodes lookup) to app-imported orders. */
export async function withAppVariantDimensions(shop: string, token: string, orders: ShopifyRemoteOrder[]) {
  const variantIds = new Set<string>();
  for (const order of orders) {
    for (const item of order.line_items ?? []) {
      if (item.variant_id != null) variantIds.add(String(item.variant_id));
    }
  }
  if (!variantIds.size) return orders;
  const shipping = await fetchShopifyVariantShipping(shop, token, [...variantIds]);
  return orders.map((order) => ({
    ...order,
    line_items: (order.line_items ?? []).map((item) => {
      const gid = shopifyVariantGid(item.variant_id);
      return applyShopifyProductShippingToLineItem(item, null, gid ? (shipping.get(gid) ?? null) : null);
    }),
  }));
}

export const APP_ORDER_BACKFILL_DAYS = 60;

export function appOrderBackfillSince(now = Date.now()) {
  return new Date(now - APP_ORDER_BACKFILL_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * GraphQL-only import for public App Store installs. Webhooks are declared in shopify.app.toml, so
 * nothing is registered here, and line-item images come with the order instead of a REST backfill.
 */
async function syncAppInstallationOrders(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    userId?: string;
    shopDomain: string;
    token: string;
    cursor: string | null;
    since: string | null;
    maxPages: number;
  }
): Promise<ShopifySyncResult> {
  const automation = await shopifyOrderAutomation(supabase, input.organizationId);
  const allowAddressAi = await shopifyAddressAiAllowed();
  const since = input.since ?? appOrderBackfillSince();
  const search = unfulfilledOrdersSearch(since);
  const result: ShopifySyncResult = {
    imported: 0,
    updated: 0,
    skipped: 0,
    hasMore: false,
    connected: true,
    nextPageInfo: null,
  };
  let cursor = input.cursor;
  for (let page = 0; page < input.maxPages; page += 1) {
    try {
      const batch = await fetchAppOrdersPage(input.shopDomain, input.token, { after: cursor, search });
      const orders = await withAppVariantDimensions(input.shopDomain, input.token, batch.orders);
      for (const remote of orders) {
        const upserted = await upsertShopifyOrder(supabase, {
          organizationId: input.organizationId,
          userId: input.userId,
          shopDomain: input.shopDomain,
          remote,
          createShipment: automation.createShipment,
          enqueueBooking: automation.enqueueBooking,
          enrollInQueue: automation.enrollInQueue,
          allowAddressAi,
          autoShopifyProcessing: automation.autoShopifyProcessing,
        });
        if (upserted.imported) result.imported += 1;
        else if (upserted.updated) result.updated += 1;
        else result.skipped += 1;
      }
      cursor = batch.nextCursor;
      result.nextPageInfo = cursor;
      if (!cursor) break;
      if (page === input.maxPages - 1) result.hasMore = true;
    } catch (error) {
      const httpError = error as ReturnType<typeof shopifyHttpError>;
      httpError.shopifyPageInfo = cursor;
      httpError.imported = result.imported;
      httpError.updated = result.updated;
      httpError.skipped = result.skipped;
      throw httpError;
    }
  }
  result.since = since;
  return result;
}
