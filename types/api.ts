import type {
  BillingPlanCode,
  FulfillmentStatus,
  IntegrationStatus,
  MemberRole,
  Permission,
  OrderSource,
  OrderStatus,
  PaymentStatus,
  ProviderEnvironment,
  ShipmentStatus,
} from "@/types/domain";
import type { PlanEnding } from "@/modules/billing/plan-ending";
import type { ProductOption } from "@/modules/products/variant-options";

export type MeUser = {
  id: string;
  email: string | null;
  fullName: string | null;
  avatarUrl: string | null;
  whatsappNumber?: string | null;
  indiaPostContractualCustomer?: boolean | null;
  indiaPostOnboardingDismissedAt?: string | null;
  indiaPostBookingGuideHiddenAt?: string | null;
};

export type MeOrganization = {
  id: string;
  name: string;
  slug: string | null;
  timezone?: string;
  currency?: string;
};

export type MeMembership = {
  id: string;
  name: string;
  slug?: string | null;
  role?: MemberRole;
  status?: string | null;
};

export type MeSubscription = {
  planCode?: BillingPlanCode | string | null;
  planName?: string | null;
  status?: string | null;
  features?: string[];
  trial?: boolean;
  trialEnd?: string | null;
  trialCohort?: string | null;
  coverageEnded?: boolean;
  /** Set while a paid plan has an end date and nothing renews it. */
  planEnding?: PlanEnding | null;
};

export type MeResponse = {
  user: MeUser;
  organization: MeOrganization | null;
  role?: MemberRole | null;
  /** Effective permissions: role, plus this member's feature switches. */
  permissions?: Permission[];
  member?: { status: string; team: string | null; title: string | null } | null;
  organizations?: MeMembership[];
  memberships?: MeMembership[];
  subscription?: MeSubscription | null;
  merchantApi?: { enabled: boolean; sandbox?: boolean; webhooks?: boolean };
  wallet?: { enabled: boolean; lowBalance?: boolean; frozen?: boolean };
  addons?: Array<{ slug: string; accessMode: "FULL" | "READ_ONLY" | "NONE"; status: string }>;
};

export type OrderListCounts = {
  all: number;
  today: number;
  yesterday: number;
};

export type Paginated<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  counts?: OrderListCounts;
};

export type KpiMetric = {
  key?: string;
  label?: string;
  value?: number | string | null;
  previous?: number | string | null;
  change?: number | string | null;
  comparisonAvailable?: boolean;
};

export type DashboardKpis = {
  orders?: KpiMetric | number;
  ready?: KpiMetric | number;
  readyToShip?: KpiMetric | number;
  booked?: KpiMetric | number;
  inTransit?: KpiMetric | number;
  delivered?: KpiMetric | number;
  failed?: KpiMetric | number;
  metrics?: KpiMetric[];
};

export type PipelineStage = {
  status?: string;
  key?: string;
  label?: string;
  count?: number;
};

export type DashboardPipeline = {
  stages?: PipelineStage[];
  items?: PipelineStage[];
};

export type AnalyticsRange = "today" | "month" | "year";

export type AnalyticsFocusId = AnalyticsRange | "yesterday" | "custom";

export type AnalyticsFocus = {
  id: AnalyticsFocusId;
  label: string;
  from: string;
  to: string;
  period: AnalyticsPeriodKpi;
  sources: AnalyticsSourceShare[];
  series: AnalyticsSeriesPoint[];
};

export type AnalyticsPeriodKpi = {
  shipments: number;
  revenue: number;
  orders: number;
  codOrders: number;
  codAmount: number;
  prepaidOrders: number;
  prepaidAmount: number;
  indiaPostBooked: number;
  indiaPostBookedAmount: number;
  indiaPostCodBooked: number;
  indiaPostCodAmount: number;
  indiaPostPrepaidBooked: number;
  indiaPostPrepaidAmount: number;
};

export type AnalyticsSeriesPoint = {
  key: string;
  label: string;
  revenue: number;
  shipments: number;
  orders: number;
  cod: number;
  prepaid: number;
  indiaPostBooked: number;
  indiaPostCodAmount: number;
  indiaPostPrepaidAmount: number;
};

export type AnalyticsSourceShare = {
  source: string;
  label: string;
  orders: number;
  revenue: number;
  share: number;
};

export type DashboardAnalytics = {
  timezone: string;
  generatedAt: string;
  truncated: boolean;
  today: AnalyticsPeriodKpi;
  month: AnalyticsPeriodKpi;
  year: AnalyticsPeriodKpi;
  topSource: AnalyticsSourceShare | null;
  sources: Record<AnalyticsRange, AnalyticsSourceShare[]>;
  series: Record<AnalyticsRange, AnalyticsSeriesPoint[]>;
  focus?: AnalyticsFocus;
};

export type CustomerSummary = {
  id?: string;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
};

export type AddressSummary = {
  id?: string;
  name?: string | null;
  phone?: string | null;
  line1?: string | null;
  line2?: string | null;
  line3?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
  country?: string | null;
  address_validation_status?: string | null;
  address_validation_fingerprint?: string | null;
  address_review_required?: boolean | null;
  address_validation_errors?: Array<{ message?: string } | string> | null;
  address_normalization_source?: string | null;
  original_shipping?: {
    name?: string;
    phone?: string;
    address1?: string;
    address2?: string;
    city?: string;
    province?: string;
    zip?: string;
  } | null;
};

export type ProductRecord = {
  id: string;
  organizationId?: string;
  name: string;
  sku: string;
  publicSlug?: string | null;
  price: number;
  weightGrams: number;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  active: boolean;
  prepaidEnabled: boolean;
  codEnabled: boolean;
  codAdvancePercent: number;
  returnAvailable?: boolean;
  compareAtPrice?: number | null;
  description?: string | null;
  storeVisible?: boolean;
  featured?: boolean;
  lowStockThreshold?: number;
  categoryIds?: string[];
  upsellProductIds?: string[];
  crossSellProductIds?: string[];
  imageUrls?: string[];
  imagePaths?: string[];
  onHand: number;
  reserved: number;
  orderCount?: number;
  unitsSold?: number;
  revenue?: number;
  salesRank?: number | null;
  bestSeller?: boolean;
  createdAt?: string;
  updatedAt?: string;
  movementId?: string | null;
  group?: { id: string; name: string; options: ProductOption[] } | null;
  /** This variant's choice for each option of its group; empty without a group. */
  optionValues: Record<string, string>;
  variantPosition: number;
};

export type InventoryMovementRecord = {
  id: string;
  productId: string;
  productName?: string | null;
  productSku?: string | null;
  quantityDelta: number;
  reason: string;
  orderId?: string | null;
  orderLineItemId?: string | null;
  note?: string | null;
  createdBy?: string | null;
  balanceAfter: number;
  createdAt: string;
};

export type InventoryAnalytics = {
  range: "today" | "7d" | "30d" | "custom";
  from: string;
  to: string;
  totalProducts: number;
  activeProducts: number;
  totalStock: number;
  lowStock: number;
  outOfStock: number;
  totalProductValue: number;
  orderCount: number;
  totalUnitsSold: number;
  totalSales: number;
  amountReceived: number;
  pendingAmount: number;
  codOutstanding: number;
  topProducts: Array<{
    productId: string;
    name: string;
    sku: string;
    orderCount: number;
    unitsSold: number;
    revenue: number;
    onHand: number;
  }>;
  lowStockProducts: Array<{
    productId: string;
    name: string;
    sku: string;
    onHand: number;
    lowStockThreshold: number;
  }>;
};

export type InventoryOverviewPeriod = {
  orders: number;
  units: number;
  orderValue: number;
  collected: number;
  codDue: number;
  prepaidDue: number;
  returned: number;
  cancelled: number;
  refunded: number;
};

export type InventoryOverview = {
  range: "today" | "7d" | "30d" | "90d";
  from: string;
  to: string;
  /** False until the inventory_overview migration is applied; comparisons and trend are then unavailable. */
  complete: boolean;
  catalog: {
    totalProducts: number;
    activeProducts: number;
    stockUnits: number;
    stockValue: number;
    outOfStock: number;
    lowStock: number;
  };
  current: InventoryOverviewPeriod;
  previous: InventoryOverviewPeriod | null;
  series: Array<{ bucket: string; orders: number; orderValue: number }>;
  bucket: "hour" | "day";
  topProducts: Array<{
    productId: string;
    name: string;
    sku: string;
    orders: number;
    units: number;
    revenue: number;
    onHand: number;
    active: boolean;
  }>;
  attention: Array<{
    productId: string;
    name: string;
    sku: string;
    onHand: number;
    threshold: number;
    units30d: number | null;
  }>;
};

export type LineItem = {
  id?: string;
  productId?: string | null;
  product_id?: string | null;
  title: string;
  sku?: string | null;
  quantity: number;
  unitPrice?: number | string;
  unit_price?: number | string;
  weightGrams?: number | null;
  weight_grams?: number | null;
  weight_edited?: boolean | null;
  imageUrl?: string | null;
  image_url?: string | null;
  lengthCm?: number | null;
  length_cm?: number | null;
  widthCm?: number | null;
  width_cm?: number | null;
  heightCm?: number | null;
  height_cm?: number | null;
  dimensionStatus?: string | null;
  dimension_status?: string | null;
};

export type OrderRecord = {
  id: string;
  orderNumber?: string;
  order_number?: string;
  source?: OrderSource | string;
  /** For display only: "STORE" for online store orders, otherwise the source. */
  sourceLabel?: string;
  status?: OrderStatus | string;
  paymentStatus?: PaymentStatus | string;
  payment_status?: PaymentStatus | string;
  fulfillmentStatus?: FulfillmentStatus | string;
  fulfillment_status?: FulfillmentStatus | string;
  totalAmount?: number | string;
  total_amount?: number | string;
  shipping_amount?: number | string | null;
  metadata?: Record<string, unknown> | null;
  amountPaid?: number | string;
  amount_paid?: number | string;
  codAmount?: number | string;
  cod_amount?: number | string;
  extraCodCharge?: number | string;
  extra_cod_charge?: number | string;
  codAmountMode?: "auto" | "manual" | string | null;
  cod_amount_mode?: "auto" | "manual" | string | null;
  currency?: string;
  customer?: CustomerSummary | null;
  customerName?: string | null;
  shippingAddress?: AddressSummary | null;
  billingAddress?: AddressSummary | null;
  lineItems?: LineItem[];
  line_items?: LineItem[];
  items?: number;
  shipment?: ShipmentRecord | null;
  invoice?: InvoiceSummary | null;
  createdAt?: string;
  created_at?: string;
  updatedAt?: string;
  updated_at?: string;
  indiaPostService?: string | null;
  india_post_service?: string | null;
  indiaPostEstimateAmount?: number | string | null;
  india_post_estimate_amount?: number | string | null;
  indiaPostEstimatedAt?: string | null;
  india_post_estimated_at?: string | null;
  indiaPostEstimateKey?: string | null;
  india_post_estimate_key?: string | null;
  parcelWeightMode?: "auto" | "manual" | string | null;
  parcel_weight_mode?: "auto" | "manual" | string | null;
  parcelWeightGrams?: number | null;
  parcel_weight_grams?: number | null;
};

export type BulkOrderStatusResult = {
  action: "fulfill";
  selected: number;
  updated: Array<{ id: string; orderNumber: string }>;
  skipped: Array<{ id: string; orderNumber?: string; reason: string }>;
  failed: Array<{ id: string; reason: string }>;
};

export type BulkBookingIssue = {
  orderId?: string;
  orderNumber?: string;
  barcode?: string;
  field: string;
  value: string;
  error: string;
  status: "Failed";
  category: string;
};

export type PrebookingUiStatus =
  | "not_checked"
  | "checking"
  | "ready"
  | "needs_review"
  | "fix_required"
  | "validation_unavailable";

export type PrebookingIssue = {
  code: string;
  field?: string;
  message: string;
  blocking?: boolean;
  suggestion?: {
    line1?: string;
    line2?: string;
    line3?: string;
    city?: string;
    state?: string;
    pincode?: string;
  };
  offices?: Array<{ officeId: string; name: string; city: string; state: string }>;
};

export type PrebookingOrderResult = {
  orderId: string;
  orderNumber: string;
  customerName: string;
  source: string;
  status: PrebookingUiStatus;
  blocking: boolean;
  fingerprint: string;
  issues: PrebookingIssue[];
  address: {
    name: string;
    phone: string;
    line1: string;
    line2: string;
    line3: string;
    city: string;
    state: string;
    pincode: string;
    country: string;
  };
  parcel: {
    weightGrams: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
  } | null;
  autoCorrected?: boolean;
};

export type PrebookingCheckResult = {
  total: number;
  ready: number;
  fixRequired: number;
  needsReview: number;
  unavailable: number;
  orders: PrebookingOrderResult[];
};

export type BulkBookingResult = {
  total: number;
  valid: number;
  invalid: number;
  queued: number;
  retrying: number;
  processing: number;
  booked: number;
  failed: number;
  labelsGenerated: number;
  manifestEligible: number;
  rows: Array<{
    orderId?: string;
    orderNumber?: string;
    shipmentId?: string;
    barcode?: string;
    valid: boolean;
    issues: BulkBookingIssue[];
    status: string;
  }>;
  issues: BulkBookingIssue[];
};

export type ShipmentRecord = {
  id: string;
  orderId?: string;
  order_id?: string;
  orderNumber?: string;
  order_number?: string;
  status?: ShipmentStatus | string;
  barcode?: string | null;
  trackingNumber?: string | null;
  tracking_number?: string | null;
  serviceCode?: string | null;
  service_code?: string | null;
  paymentMode?: string | null;
  payment_mode?: string | null;
  weightGrams?: number | null;
  weight_grams?: number | null;
  lengthCm?: number | null;
  length_cm?: number | null;
  widthCm?: number | null;
  width_cm?: number | null;
  heightCm?: number | null;
  height_cm?: number | null;
  metadata?: Record<string, unknown> | null;
  shape?: string | null;
  tariffAmount?: number | string | null;
  tariff_amount?: number | string | null;
  lastError?: string | null;
  last_error?: string | null;
  lastErrorCode?: string | null;
  last_error_code?: string | null;
  customer?: CustomerSummary | null;
  createdAt?: string;
  created_at?: string;
  updatedAt?: string | null;
  updated_at?: string | null;
  bookedAt?: string | null;
  booked_at?: string | null;
  invoice?: InvoiceSummary | null;
  operationalStatus?: string | null;
  operational_status?: string | null;
  lastEventCode?: string | null;
  last_event_code?: string | null;
  lastEventDescription?: string | null;
  last_event_description?: string | null;
  lastScanOffice?: string | null;
  last_scan_office?: string | null;
  lastEventAt?: string | null;
  last_event_at?: string | null;
  lastTrackedAt?: string | null;
  last_tracked_at?: string | null;
  ndrReason?: string | null;
  ndr_reason?: string | null;
  ndrAttemptCount?: number | null;
  ndr_attempt_count?: number | null;
  ndrLastAttemptAt?: string | null;
  ndr_last_attempt_at?: string | null;
  rtoReason?: string | null;
  rto_reason?: string | null;
  rtoInitiatedAt?: string | null;
  rto_initiated_at?: string | null;
  deliveredAt?: string | null;
  delivered_at?: string | null;
  orderTotal?: number | string | null;
  orderCreatedAt?: string | null;
  shippingCity?: string | null;
  shippingPincode?: string | null;
  originCity?: string | null;
};

export type InvoiceSummary = {
  id: string;
  status?: string;
  invoiceNumber?: string;
  invoice_number?: string;
  errorMessage?: string | null;
  error_message?: string | null;
};

export type InvoiceRecord = InvoiceSummary & {
  organizationId?: string;
  orderId?: string;
  order_id?: string;
  shipmentId?: string;
  shipment_id?: string;
  trackingNumber?: string | null;
  tracking_number?: string | null;
  invoiceDate?: string;
  invoice_date?: string;
  currency?: string;
  totalAmount?: number | string;
  total_amount?: number | string;
  orderNumber?: string | null;
  order_number?: string | null;
  customerName?: string | null;
  customer_name?: string | null;
  createdAt?: string;
  created_at?: string;
};

export type InvoiceAppearance = {
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  textColor: string;
  tableHeaderColor: string;
  borderColor: string;
  totalHighlightColor: string;
};

export type InvoicePreviewData = {
  storeName: string;
  storePhone: string;
  storeEmail: string;
  storeGstin: string;
  storeWebsite: string;
  storeAddress: string[];
  hasLogo: boolean;
  invoiceNumber: string;
  invoiceDate: string;
  orderNumber: string;
  orderDate: string;
  shipmentId: string;
  shipmentNumber: string;
  trackingNumber: string;
  paymentMethod: string;
  paymentStatus: string;
  currency: string;
  customer: { name: string; phone: string; email: string; lines: string[] };
  billing: { name: string; phone: string; email: string; lines: string[] };
  shipping: { name: string; phone: string; email: string; lines: string[] };
  items: Array<{ title: string; sku: string | null; quantity: number; unitPrice: number; lineTotal: number }>;
  subtotal: number;
  discount: number;
  shippingAmount: number;
  taxAmount: number;
  total: number;
  codAmount: number | null;
};

export type LabelRecord = {
  id: string;
  shipmentId?: string;
  shipment_id?: string;
  kind?: string | null;
  status?: string;
  fileUrl?: string | null;
  file_url?: string | null;
  mimeType?: string | null;
  mime_type?: string | null;
  createdAt?: string;
  created_at?: string;
  barcode?: string | null;
  trackingNumber?: string | null;
  tracking_number?: string | null;
  orderNumber?: string | null;
  order_number?: string | null;
  orderSource?: string | null;
  order_source?: string | null;
  downloadedAt?: string | null;
  downloaded_at?: string | null;
  printStatus?: string | null;
  print_status?: string | null;
  printError?: string | null;
  print_error?: string | null;
  printJob?: PrintJobRecord | null;
  print_job?: PrintJobRecord | null;
  packingLabelId?: string | null;
  packing_label_id?: string | null;
  indiaPostLabelId?: string | null;
  india_post_label_id?: string | null;
  packingStatus?: string | null;
  packing_status?: string | null;
  barcodeStatus?: string | null;
  barcode_status?: string | null;
};

export type {
  ManifestSummary as ManifestRecord,
  ManifestDetail,
  ManifestLine,
  ManifestTotals,
} from "@/modules/manifests/service";

export type ManifestListResponse = Paginated<import("@/modules/manifests/service").ManifestSummary> & {
  summary: { openDrafts: number; awaitingManifest: number; unscannedAfterHandover: number };
};

export type ManifestEligibleShipment = {
  shipmentId: string;
  barcode: string;
  status: string;
  orderNumber: string | null;
  consignee: string | null;
  pincode: string | null;
  serviceLabel: string;
  weightGrams: number;
  bookedAt: string | null;
  officeId: string | null;
  officeName: string | null;
  hasLabel: boolean;
};

export type ShipmentManifestLink = { id: string; number: string | null; status: string; date: string };

export type TrackingEvent = {
  id?: string;
  shipmentId?: string;
  shipment_id?: string;
  eventCode?: string;
  event_code?: string;
  eventDescription?: string;
  event_description?: string;
  officeName?: string;
  office_name?: string;
  occurredAt?: string;
  occurred_at?: string;
  classification?: string | null;
};

export type NdrSummary = {
  delivered: number;
  outForDelivery: number;
  deliveredToday: number;
  ndr: number;
  rto: number;
  rtoInTransit: number;
  rtoDelivered: number;
  unclassifiedTracked: number;
};

export type NdrShipmentRecord = ShipmentRecord & {
  events?: TrackingEvent[];
};

export type TrackingRecord = {
  id: string;
  shipmentId?: string;
  shipment_id?: string;
  trackingNumber?: string | null;
  tracking_number?: string | null;
  barcode?: string | null;
  status?: string;
  bookedAt?: string | null;
  booked_at?: string | null;
  operationalStatus?: string | null;
  operational_status?: string | null;
  orderNumber?: string | null;
  order_number?: string | null;
  lastEventAt?: string | null;
  last_event_at?: string | null;
  lastTrackedAt?: string | null;
  last_tracked_at?: string | null;
  lastScanOffice?: string | null;
  last_scan_office?: string | null;
  events?: TrackingEvent[];
  latestEvent?: TrackingEvent | null;
};

export type AutomationSettings = {
  organizationId?: string;
  autoShopifySync?: boolean;
  auto_shopify_sync?: boolean;
  autoShipmentCreation?: boolean;
  auto_shipment_creation?: boolean;
  autoBooking?: boolean;
  auto_booking?: boolean;
  autoLabelGeneration?: boolean;
  auto_label_generation?: boolean;
  autoManifest?: boolean;
  auto_manifest?: boolean;
  autoTrackingSync?: boolean;
  auto_tracking_sync?: boolean;
  autoShopifyFulfillment?: boolean;
  auto_shopify_fulfillment?: boolean;
  autoShopifyProcessing?: boolean;
  auto_shopify_processing?: boolean;
  autoWooCommerceSync?: boolean;
  auto_woocommerce_sync?: boolean;
  autoWooCommerceTracking?: boolean;
  auto_woocommerce_tracking?: boolean;
  autoWatiOrderConfirmation?: boolean;
  auto_wati_order_confirmation?: boolean;
  autoWatiProcessing?: boolean;
  auto_wati_processing?: boolean;
  autoWatiBooked?: boolean;
  auto_wati_booked?: boolean;
  autoWatiInTransit?: boolean;
  auto_wati_in_transit?: boolean;
  autoWatiDelivered?: boolean;
  auto_wati_delivered?: boolean;
  autoLabelPrinting?: boolean;
  auto_label_printing?: boolean;
  autoPackageSelection?: boolean;
  auto_package_selection?: boolean;
  autoAiAddressCheck?: boolean;
  auto_ai_address_check?: boolean;
};

export type PrintStation = {
  selectedPrinterName?: string | null;
  selected_printer_name?: string | null;
  paperSize?: string;
  paper_size?: string;
  orientation?: string;
  copies?: number;
  autoPrintMerchant?: boolean;
  auto_print_merchant?: boolean;
  connected?: boolean;
  printerNames?: string[];
  printer_names?: string[];
  agentName?: string | null;
  agent_name?: string | null;
  tokenPrefix?: string | null;
  token_prefix?: string | null;
  lastSeenAt?: string | null;
  last_seen_at?: string | null;
  offlineMessage?: string | null;
  offline_message?: string | null;
  defaultDelivery?: "webusb" | "agent";
  default_delivery?: "webusb" | "agent";
  selectedDeviceId?: string | null;
  selected_device_id?: string | null;
  devices?: Array<{
    id: string;
    deviceName: string;
    connection: "online" | "offline";
    printers: string[];
    selected: boolean;
  }>;
};

export type SavedPrinter = {
  id: string;
  displayName: string;
  display_name?: string;
  connectionType?: "webusb" | "agent";
  connection_type?: "webusb" | "agent";
  deviceKey: string;
  device_key?: string;
  protocol?: "tspl" | "zpl" | "escpos" | "unknown";
  isDefault?: boolean;
  is_default?: boolean;
  lastSeenAt?: string | null;
  last_seen_at?: string | null;
};

export type PrintingConfiguration = {
  printers: SavedPrinter[];
  autoLabelPrinting?: boolean;
  auto_label_printing?: boolean;
  paperSize?: string;
  paper_size?: string;
  labelSizeLabel?: string;
  label_size_label?: string;
};

export type PrintJobRecord = {
  id: string;
  status?: string | null;
  source?: string | null;
  printerName?: string | null;
  printer_name?: string | null;
  errorMessage?: string | null;
  error_message?: string | null;
  printedAt?: string | null;
  printed_at?: string | null;
};

export type IntegrationCard = {
  provider: string;
  name?: string;
  status?: IntegrationStatus | string;
  lastSyncAt?: string | null;
  last_sync_at?: string | null;
  lastError?: string | null;
  last_error?: string | null;
  syncJobStatus?: string | null;
  syncJobError?: string | null;
  comingLater?: boolean;
  coming_later?: boolean;
  appConfigured?: boolean;
  readyToSync?: boolean;
  shopDomain?: string | null;
  platformManaged?: boolean;
  eventSettings?: Partial<Record<string, boolean>>;
  lastVerifiedAt?: string | null;
  /** Merchant Razorpay: storefront online checkout switched on. */
  enabled?: boolean;
  /** Merchant Razorpay / Cashfree: TEST (Sandbox) or LIVE (Production) credentials. */
  mode?: string;
  /** Merchant Cashfree: this gateway currently takes storefront online payments. */
  isDefaultGateway?: boolean;
};

export type IntegrationsResponse = {
  items?: IntegrationCard[];
  integrations?: IntegrationCard[];
  shopify?: IntegrationCard;
  indiaPost?: IntegrationCard;
  india_post?: IntegrationCard;
  wati?: IntegrationCard;
  vachat?: IntegrationCard;
  postbusWhatsapp?: IntegrationCard;
};

export type WatiConfig = {
  status?: IntegrationStatus | string;
  apiBaseUrl?: string | null;
  api_base_url?: string | null;
  clientId?: string | null;
  client_id?: string | null;
  tokenMasked?: string | null;
  token_masked?: string | null;
  hasToken?: boolean;
  has_token?: boolean;
  channelId?: string | null;
  channel_id?: string | null;
  channelName?: string | null;
  channel_name?: string | null;
  channelPhone?: string | null;
  channel_phone?: string | null;
  orderConfirmationTemplateName?: string | null;
  order_confirmation_template_name?: string | null;
  processingTemplateName?: string | null;
  processing_template_name?: string | null;
  bookedTemplateName?: string | null;
  booked_template_name?: string | null;
  inTransitTemplateName?: string | null;
  in_transit_template_name?: string | null;
  deliveredTemplateName?: string | null;
  delivered_template_name?: string | null;
  lastVerifiedAt?: string | null;
  last_verified_at?: string | null;
  lastError?: string | null;
  last_error?: string | null;
  webhookId?: string | null;
  webhook_id?: string | null;
  webhookUrl?: string | null;
  webhook_url?: string | null;
  lastWebhookAt?: string | null;
  last_webhook_at?: string | null;
  lastWebhookEvent?: string | null;
  last_webhook_event?: string | null;
  lastWebhookError?: string | null;
  last_webhook_error?: string | null;
  canRegisterWebhook?: boolean;
  can_register_webhook?: boolean;
  channels?: Array<{
    id?: string | null;
    name?: string | null;
    channel?: string | null;
    platform_id?: string | null;
  }>;
  templates?: Array<{
    id?: string | null;
    name?: string;
    status?: string | null;
    category?: string | null;
    body?: string | null;
    customParams?: Array<{ name?: string | null }>;
  }>;
};

export type ShopifyConfig = {
  status?: IntegrationStatus | string;
  disconnected?: boolean;
  deleted?: boolean;
  shopDomain?: string | null;
  shop_domain?: string | null;
  clientId?: string | null;
  client_id?: string | null;
  hasClientSecret?: boolean;
  has_client_secret?: boolean;
  apiKeyMasked?: string | null;
  api_key_masked?: string | null;
  hasApiKey?: boolean;
  has_api_key?: boolean;
  hasApiSecret?: boolean;
  has_api_secret?: boolean;
  requestedScopes?: string | null;
  requested_scopes?: string | null;
  webhookUrl?: string;
  webhook_url?: string;
  appConfigured?: boolean;
  readyToSync?: boolean;
  lastSyncAt?: string | null;
  last_sync_at?: string | null;
  lastError?: string | null;
  last_error?: string | null;
  dimensionConfig?: {
    namespace?: string;
    lengthKey?: string;
    widthKey?: string;
    heightKey?: string;
    jsonKey?: string;
    overrides?: Array<{ variantId: string; lengthCm: number; widthCm: number; heightCm: number }>;
  };
};

export type IndiaPostConfig = {
  environment?: ProviderEnvironment | string;
  status?: IntegrationStatus | string;
  bulkCustomerId?: string | null;
  bulk_customer_id?: string | null;
  contractId?: string | null;
  contract_id?: string | null;
  pickupDropoffOfficeId?: string | null;
  pickup_dropoff_office_id?: string | null;
  pickupDropoffOfficeName?: string | null;
  pickup_dropoff_office_name?: string | null;
  pickupDropoffOfficePincode?: string | null;
  pickup_dropoff_office_pincode?: string | null;
  pickupOfficeId?: string | null;
  pickup_office_id?: string | null;
  pickupOfficeName?: string | null;
  pickup_office_name?: string | null;
  pickupOfficePincode?: string | null;
  pickup_office_pincode?: string | null;
  pickupOfficeTypeCode?: string | null;
  pickup_office_type_code?: string | null;
  pickupOfficeCity?: string | null;
  pickup_office_city?: string | null;
  pickupOfficeState?: string | null;
  pickup_office_state?: string | null;
  usernameMasked?: string | null;
  username_masked?: string | null;
  hasPassword?: boolean;
  has_password?: boolean;
  lastVerifiedAt?: string | null;
  last_verified_at?: string | null;
  lastError?: string | null;
  last_error?: string | null;
  uatConfigured?: boolean;
  prodConfigured?: boolean;
  id?: string | null;
  connectionId?: string | null;
  bookingWebhookUrl?: string;
  booking_webhook_url?: string;
  eventsWebhookUrl?: string;
  events_webhook_url?: string;
  contracts?: IndiaPostContract[];
  defaultServiceCode?: string;
  bookingServiceOverride?: string | null;
  defaultLengthCm?: number | null;
  defaultWidthCm?: number | null;
  defaultHeightCm?: number | null;
  defaultWeightGrams?: number | null;
  default_length_cm?: number | null;
  default_width_cm?: number | null;
  default_height_cm?: number | null;
  default_weight_grams?: number | null;
  barcodeRange?: IndiaPostBarcodeRange | null;
  barcodeRanges?: IndiaPostBarcodeRange[];
};

export type IndiaPostContract = {
  id?: string;
  serviceCode: string;
  contractId: string;
  isDefault?: boolean;
  isActive?: boolean;
  label?: string;
};

export type IndiaPostBarcodeRange = {
  prefix?: string;
  suffix?: string;
  startNumber?: number;
  endNumber?: number;
  nextNumber?: number;
  serviceCode?: string | null;
};

export type BillingResponse = {
  configurationRequired?: boolean;
  configuration_required?: boolean;
  plan?: {
    code?: string;
    name?: string;
    shipmentLimit?: number | null;
  } | null;
  subscription?: {
    status?: string;
    billingCycleStart?: string | null;
    billingCycleEnd?: string | null;
  } | null;
  usage?: {
    metric?: string;
    quantity?: number;
    limit?: number | null;
  } | null;
  invoices?: Array<{
    id: string;
    number?: string;
    amount?: number | string;
    currency?: string;
    status?: string;
    issuedAt?: string;
    issued_at?: string;
  }>;
};

export type SearchResult = {
  id: string;
  type?: string;
  title?: string;
  subtitle?: string;
  href?: string;
};

export type SearchResponse = {
  items?: SearchResult[];
  results?: SearchResult[];
  orders?: SearchResult[];
  shipments?: SearchResult[];
  customers?: SearchResult[];
};

export type NotificationRecord = {
  id: string;
  title: string;
  body?: string | null;
  type?: string;
  entityId?: string | null;
  entity_id?: string | null;
  entityType?: string | null;
  entity_type?: string | null;
  readAt?: string | null;
  read_at?: string | null;
  createdAt?: string;
  created_at?: string;
  href?: string | null;
};

export type MemberRecord = {
  id: string;
  email?: string | null;
  fullName?: string | null;
  full_name?: string | null;
  role?: MemberRole | string;
  createdAt?: string;
  created_at?: string;
};

export type InviteRecord = {
  id: string;
  email: string;
  role?: MemberRole | string;
  expiresAt?: string;
  expires_at?: string;
};

export type ApiKeyRecord = {
  id: string;
  name: string;
  keyPrefix?: string;
  key_prefix?: string;
  status?: string;
  lastUsedAt?: string | null;
  last_used_at?: string | null;
  createdAt?: string;
  created_at?: string;
  secret?: string;
};

export type WebhookRecord = {
  id: string;
  url: string;
  events?: string[];
  isActive?: boolean;
  is_active?: boolean;
  createdAt?: string;
  created_at?: string;
};

export type AuditLogRecord = {
  id: string;
  action: string;
  entityType?: string;
  entity_type?: string;
  entityId?: string;
  entity_id?: string;
  actorId?: string | null;
  actor_id?: string | null;
  createdAt?: string;
  created_at?: string;
};

export type OrganizationSettings = {
  id?: string;
  name?: string;
  slug?: string | null;
  phone?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
  logoPath?: string | null;
  logo_path?: string | null;
  logoUrl?: string | null;
  logo_url?: string | null;
};

export type OrganizationPoliciesSettings = {
  shippingPolicyBody: string;
  contactBody: string;
  returnsBody: string;
  termsBody: string;
  privacyPolicyBody: string;
  shippingPolicyKeywords: string[];
  contactKeywords: string[];
  returnsKeywords: string[];
  termsKeywords: string[];
  privacyPolicyKeywords: string[];
  shippingPolicyEnabled: boolean;
  contactEnabled: boolean;
  returnsEnabled: boolean;
  termsEnabled: boolean;
  privacyPolicyEnabled: boolean;
};

export type TrackingPageStatus = "DRAFT" | "PUBLISHED" | "DISABLED";

export type TrackingPageSocial = {
  instagram?: string | null;
  facebook?: string | null;
  website?: string | null;
};

export type TrackingPageBanner = {
  id: string;
  imagePath?: string | null;
  imageUrl?: string | null;
  href?: string | null;
  alt?: string | null;
  sortOrder?: number;
  enabled?: boolean;
};

export type TrackingPageRecord = {
  id: string;
  organizationId: string;
  subdomain: string;
  status: TrackingPageStatus;
  storeName: string;
  tagline?: string | null;
  about?: string | null;
  logoPath?: string | null;
  logoUrl?: string | null;
  primaryColor: string;
  backgroundColor: string;
  locationName?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
  phone?: string | null;
  email?: string | null;
  whatsapp?: string | null;
  mapUrl?: string | null;
  social: TrackingPageSocial;
  banners: TrackingPageBanner[];
  publishedAt?: string | null;
  publicUrl: string;
  createdAt?: string;
  updatedAt?: string;
  hostProvisioning?: {
    status: "live" | "connecting" | "skipped" | "failed";
    domain: string;
    message: string;
  };
};

export type TrackingHostStatus = {
  status: "live" | "connecting" | "unpublished";
  domain: string;
  message: string;
  notified: boolean;
};

export type SubdomainAvailability = {
  available: boolean;
  reason: "available" | "taken" | "reserved" | "invalid";
};

export type PublicTrackingEvent = {
  id?: string;
  eventCode?: string | null;
  eventDescription?: string | null;
  officeName?: string | null;
  occurredAt?: string | null;
};

export type TutorialStatus = "draft" | "published";

export type TutorialVideoProvider = "youtube" | "vimeo" | "facebook" | "instagram";

export type TutorialCategorySummary = {
  id: string;
  name: string;
  slug: string;
  isActive?: boolean;
};

export type TutorialPublic = {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  youtubeUrl: string;
  provider: TutorialVideoProvider;
  thumbnailUrl: string;
  embedUrl: string;
  sortOrder: number;
  createdAt: string;
  category: TutorialCategorySummary | null;
};

export type TutorialCategoryPublic = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  sortOrder: number;
  isActive: boolean;
};

export type AdminTutorial = {
  id: string;
  categoryId: string;
  title: string;
  slug: string;
  description: string | null;
  youtubeUrl: string;
  provider: TutorialVideoProvider;
  thumbnailUrl: string;
  embedUrl: string;
  status: TutorialStatus;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  category: TutorialCategorySummary | null;
};

export type AdminTutorialCategory = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  sortOrder: number;
  isActive: boolean;
  tutorialCount?: number;
  createdAt: string;
  updatedAt: string;
};

export type PublicTrackedShipment = {
  id: string;
  barcode?: string | null;
  trackingNumber?: string | null;
  status?: string | null;
  operationalStatus?: string | null;
  orderNumber?: string | null;
  serviceLabel?: string | null;
  originCity?: string | null;
  originState?: string | null;
  destinationCity?: string | null;
  destinationState?: string | null;
  bookedAt?: string | null;
  lastUpdatedAt?: string | null;
  weightGrams?: number | null;
  paymentMode?: string | null;
  codAmount?: number | null;
  events: PublicTrackingEvent[];
};

export type TrackingAvailability =
  | "TRACKING_AVAILABLE"
  | "TRACKING_NO_SCANS_YET"
  | "TRACKING_SYNC_PENDING"
  | "TRACKING_TEMPORARILY_UNAVAILABLE"
  | "TRACKING_PROVIDER_UNAUTHORIZED"
  | "TRACKING_DATA_STALE";

export type PublicTrackResult = {
  found: boolean;
  liveTracking: "ok" | "cached" | "unavailable" | "not_connected";
  liveMessage?: string | null;
  trackingAvailability?: TrackingAvailability | null;
  shipment?: PublicTrackedShipment | null;
};
