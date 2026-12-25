import type { StoreFooter } from "@/modules/storefront/footer";
import type { StoreTheme, StoreTrackingConfig } from "@/modules/storefront/config";
import type { DeliverySettings } from "@/modules/storefront/delivery";
import type { StoreLayout } from "@/modules/storefront/layout/schema";
import type { ProductOption } from "@/modules/products/variant-options";
import type { PageContent, PageKind } from "@/modules/storefront/pages/content";
import type { StoreFacts } from "@/modules/storefront/pages/facts";

export type { StoreFooter };
export type StoreProduct = {
  id: string;
  slug?: string;
  name: string;
  sku: string;
  description: string | null;
  price: number;
  compareAtPrice: number | null;
  discountPercent: number | null;
  weightGrams?: number;
  imageUrls: string[];
  onHand: number;
  inStock: boolean;
  prepaidEnabled: boolean;
  codEnabled: boolean;
  codAdvancePercent?: number;
  returnAvailable?: boolean;
  lowStockThreshold?: number;
  bestSeller?: boolean;
  createdAt?: string;
  categoryIds?: string[];
  upsellIds?: string[];
  crossSellIds?: string[];
  /** Set when this product is one of several sizes or colours. Lists carry only this summary; see StoreProductDetail. */
  group?: StoreGroupSummary;
};

/**
 * Enough for a card. `variantIds` are the variants the store shows, in the merchant's order. `inStock` is true when any
 * of them is, so a card stays open for choosing while the variant it shows is sold out.
 */
export type StoreGroupSummary = { id: string; name: string; minPrice: number; maxPrice: number; variantIds: string[]; inStock: boolean; optionCount: number };

export type StoreVariant = Pick<
  StoreProduct,
  | "id" | "slug" | "name" | "sku" | "price" | "compareAtPrice" | "discountPercent" | "weightGrams" | "imageUrls" | "onHand" | "inStock"
  | "prepaidEnabled" | "codEnabled" | "codAdvancePercent" | "returnAvailable" | "lowStockThreshold"
> & { values: Record<string, string> };

/** Everything needed to choose a variant. `options` lists only values that `variants` use. */
export type StoreGroup = StoreGroupSummary & { options: ProductOption[]; variants: StoreVariant[] };

/** What GET /api/v1/public/store/product and the product page load. */
export type StoreProductDetail = StoreProduct & { group?: StoreGroup };

export type StoreCategory = {
  id: string;
  name: string;
  slug: string;
  imageUrl?: string | null;
  /** Photo of a product in it. Only set when imageUrl is missing. */
  photoUrl?: string | null;
  description?: string | null;
};

export type StoreSlide = {
  id: string;
  imageUrl: string;
  mobileImageUrl?: string | null;
  title: string | null;
  subtitle: string | null;
  hook?: string | null;
  ctaLabel: string | null;
  ctaHref?: string | null;
  offerBadge?: string | null;
  textPosition?: "left" | "center" | "right";
  overlayStrength?: number;
  textColor?: string;
  desktopFocal?: { x: number; y: number };
  mobileFocal?: { x: number; y: number };
};

export type StorePayload = {
  marketplace?: boolean;
  /** Store Builder layout (published, or the draft inside the dashboard preview). Null = classic home order. */
  layout?: StoreLayout | null;
  /** Products of the sections that show their own, keyed by section id, and the automatic ones under AUTO_PRODUCTS. */
  sectionProducts?: Record<string, StoreProduct[]>;
  /** Merchant WhatsApp (10 digits) when the floating chat button is on. */
  whatsappPhone?: string | null;
  theme?: StoreTheme;
  tracking?: StoreTrackingConfig;
  bundles?: StoreBundle[];
  published: boolean;
  storeName: string;
  logoUrl: string | null;
  accentColor: string;
  seoTitle?: string | null;
  seoDescription?: string | null;
  slides: StoreSlide[];
  coverAutoplay?: boolean;
  categories: StoreCategory[];
  featuredProductIds: string[];
  /** Auto-apply coupon banner; absent on older payloads and in the dashboard preview. */
  promo?: { code: string; label: string; description: string | null; autoApply: boolean; prepaidOnly: boolean; endsAt: string | null } | null;
  products: {
    items: StoreProduct[];
    page: number;
    pageSize: number;
    total: number;
    related?: StoreProduct[];
    bestSellers?: StoreProduct[];
    featured?: StoreProduct[];
  };
  /** Products in the whole store. Only set when `products` lists a single category. */
  productTotal?: number;
  workspace: string;
  footer?: StoreFooter | null;
  /** Addresses of the store's live pages, so menus can leave out links to any other page. */
  pageSlugs?: string[];
  /** Live details behind contact and FAQ sections. Null when none are shown or they could not be read. */
  facts?: StoreFacts | null;
  /** The website page being shown. Null on the home page. */
  page?: { kind: PageKind; slug: string; content: PageContent } | null;
  /** What the store charges for delivery. The server still works out every order's charge. */
  delivery?: DeliverySettings;
  /** Checkout can take payment through the merchant's own gateway account. */
  onlinePayment?: boolean;
  /** Which of the merchant's gateways checkout uses. */
  onlinePaymentProvider?: "RAZORPAY" | "CASHFREE" | null;
};

export type CartLine = {
  product: StoreProduct;
  quantity: number;
  bundle?: StoreBundle;
};

export type StoreBundle = {
  id: string; name: string; pricingMode: "FIXED" | "PERCENT"; priceValue: number;
  total: number; subtotal: number; savings: number;
  components: Array<{ product: StoreProduct; quantity: number }>;
};
