import type { CheckoutRatesConfig } from "@/modules/shopify/checkout-rates";
import type { BarcodeStock } from "@/modules/india-post/barcode";

/** Client-side shapes of the PostBus v1 responses the embedded app reads (only the fields it uses). */

export type ShipmentSummary = {
  id: string;
  status: string;
  barcode?: string | null;
  tracking_number?: string | null;
  service_code?: string | null;
  weight_grams?: number | null;
  length_cm?: number | null;
  width_cm?: number | null;
  height_cm?: number | null;
  last_error_code?: string | null;
  last_error?: string | null;
  booked_at?: string | null;
};

export type OrderLineItem = {
  id: string;
  title: string;
  sku?: string | null;
  quantity: number;
  unit_price?: number | string | null;
  weight_grams?: number | null;
  imageUrl?: string | null;
};

export type OrderAddress = {
  name?: string | null;
  phone?: string | null;
  line1?: string | null;
  line2?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
};

export type OrderListItem = {
  id: string;
  orderNumber: string;
  source: string;
  status: string;
  paymentStatus: string;
  totalAmount: number | string | null;
  currency?: string | null;
  createdAt: string;
  /** When the customer ordered in Shopify; createdAt is when PostBus imported it. */
  sourceCreatedAt?: string | null;
  customerName: string | null;
  shipping_address?: { pincode?: string | null } | null;
  items: number;
  shipment: ShipmentSummary | null;
  parcelWeightGrams?: number | null;
  indiaPostService?: string | null;
};

export type OrderDetail = OrderListItem & {
  customer: { name?: string | null; phone?: string | null; email?: string | null } | null;
  shipping_address?: OrderAddress | null;
  lineItems: OrderLineItem[];
  codAmount?: number | string | null;
};

export type OrderList = { items: OrderListItem[]; page: number; pageSize: number; total: number };

export type ContractSummary = { serviceCode: string; contractId: string; isDefault?: boolean; isActive?: boolean };

export type IndiaPostSettings = {
  status: string;
  environment: string;
  bulkCustomerId?: string | null;
  usernameMasked?: string;
  hasPassword?: boolean;
  lastVerifiedAt?: string | null;
  lastError?: string | null;
  contracts: ContractSummary[];
  /** Allotted barcode series: one per service, plus COD (EZ) and an older shared series with no service. */
  barcodeRanges?: BarcodeStock[];
  defaultServiceCode: string;
  defaultLengthCm: number | null;
  defaultWidthCm: number | null;
  defaultHeightCm: number | null;
  defaultWeightGrams: number | null;
  pickupOfficeId?: string | null;
  pickupOfficeName?: string | null;
  pickupOfficePincode?: string | null;
};

/** GET/PUT checkout-rates. `live` is what Shopify is really doing, not just the saved switch. */
export type CheckoutRatesSettings =
  | { available: false }
  | {
      available: true;
      config: CheckoutRatesConfig;
      live: boolean;
      permissionGranted: boolean;
      setup: { account: boolean; pickup: boolean; parcel: boolean };
    };

export type KpiMetric = { key: string; label: string; value: number };
export type Kpis = Record<"readyToShip" | "booked" | "inTransit" | "delivered" | "failed", KpiMetric>;

export type BookingIssue = { orderId?: string; orderNumber?: string; field: string; error: string };
export type BulkBookingResult = {
  total: number;
  valid: number;
  invalid: number;
  queued: number;
  processing: number;
  booked: number;
  failed: number;
  retrying: number;
  rows: Array<{ orderId?: string; orderNumber?: string; valid: boolean; issues: BookingIssue[]; status: string }>;
  issues: BookingIssue[];
};

export type TariffQuote = {
  service: string;
  chargeableWeightGrams: number | null;
  baseTariff: number;
  codCharges: number | null;
  totalTax: number;
  estimatedTotal: number;
  currency: string;
};

export type AutomationSettings = {
  autoShopifySync?: boolean;
  autoShipmentCreation?: boolean;
  autoBooking?: boolean;
  autoShopifyFulfillment?: boolean;
  autoTrackingSync?: boolean;
};

export type IndiaPostOffice = { officeId?: string; id?: string; officeName?: string; name?: string; pincode?: string };

export type ManifestSummary = {
  id: string;
  name: string | null;
  number: string | null;
  status: string;
  date: string | null;
  officeName: string | null;
  shipmentCount: number;
};

export type ManifestList = {
  items: ManifestSummary[];
  page: number;
  pageSize: number;
  total: number;
  summary: { openDrafts: number; awaitingManifest: number; unscannedAfterHandover: number };
};

/** One shipment's labels, grouped the way GET labels returns them. */
export type LabelRow = {
  id: string;
  shipmentId: string;
  orderNumber: string | null;
  barcode: string | null;
  createdAt: string | null;
  downloadedAt: string | null;
  indiaPostLabelId?: string | null;
  barcodeStatus?: string | null;
};

export type LabelList = { items: LabelRow[]; page: number; pageSize: number; total: number };

/** Mirrors ShopifyBillingPage in lib/shopify-app/billing.ts. */
export type BillingPlan = { slug: string; name: string; price: number; currency: "INR" | "USD"; orderLimit: number };

export type BillingPageData = {
  state: "none" | "trial" | "active" | "cancelled" | "frozen" | "ended" | "direct";
  testStore: boolean;
  planSlug: string | null;
  planName: string | null;
  trialEndsAt: string | null;
  periodEndsAt: string | null;
  usage: { used: number; limit: number | null };
  plans: BillingPlan[];
};

export type PlanSummary = { state: BillingPageData["state"]; trialEndsAt: string | null; planChosen: boolean };
