import { Store } from "lucide-react";
import { ShopifyLogo } from "@/components/brand/shopify-logo";
import { WhatsAppLogo } from "@/components/brand/whatsapp-logo";
import { WooCommerceLogo } from "@/components/brand/woocommerce-logo";
import { Badge } from "@/components/ui/badge";
import { titleCase } from "@/lib/format";
import { ORDER_SOURCE_FILTER_LABELS } from "@/types/domain";

const SUCCESS = new Set([
  "DELIVERED",
  "PAID",
  "FULFILLED",
  "CONNECTED",
  "ACTIVE",
  "READY",
  "LABEL_READY",
  "MANIFEST_READY",
  "SUCCEEDED",
  "GENERATED",
  "PUBLISHED",
  "PRINTED",
  "SUBMITTED",
  "CONFIRMED",
  "HANDED_OVER",
]);

const WARNING = new Set([
  "BOOKING",
  "BOOKED",
  "LABEL_PENDING",
  "QUEUED",
  "INCOMPLETE",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "NDR",
  "RTO_IN_TRANSIT",
  "CONFIGURATION_REQUIRED",
  "UAT",
  "DRAFT",
  "WAITING",
  "PRINTING",
  "NEEDS_REVIEW",
  "HOLD",
  "CREATED",
  "OPENED",
  "UNFULFILLED",
  "PARTIAL",
  "PAYMENT_PENDING",
  "NOT_INSTALLED",
  "READ_ONLY",
]);

const ERROR = new Set([
  "FAILED",
  "CANCELLED",
  "ERROR",
  "RTO",
  "RTO_DELIVERED",
  "DISCONNECTED",
  "REVOKED",
  "UNPAID",
  "PENDING",
  "DISABLED",
  "SUSPENDED",
  "BLOCKED",
  "EXPIRED",
  "VERIFICATION_FAILED",
]);

const BRAND = new Set(["SHIPPED", "IMPORTED", "SHOPIFY", "WHATSAPP", "WOOCOMMERCE", "CLOSED"]);

/** Order status READY is shown as Unfulfilled until packing/booking starts. */
export function orderStatusBadgeValue(status?: string | null) {
  const key = (status ?? "").toUpperCase();
  if (key === "READY") return "UNFULFILLED";
  return status;
}

/**
 * Display-only. A booking that already failed stays stored as PROCESSING, but the
 * table should show Failed. In-flight and unknown outcomes stay Processing.
 */
export function orderVisibleStatus(order: {
  status?: string | null;
  shipment?: { status?: string | null } | null;
}) {
  const orderStatus = (order.status ?? "").toUpperCase();
  const shipmentStatus = (order.shipment?.status ?? "").toUpperCase();
  if (orderStatus === "PROCESSING" && shipmentStatus === "FAILED") return "FAILED";
  return order.status;
}

/** Soft full-row tint for order status in tables. Unfulfilled is yellow; BOOKED is amber. */
export function orderStatusRowClass(status?: string | null) {
  switch ((status ?? "").toUpperCase()) {
    case "IMPORTED":
      return "bg-sky-50/40 hover:bg-sky-50";
    case "READY":
      return "bg-yellow-50/80 hover:bg-yellow-50";
    case "PROCESSING":
      return "bg-orange-50/50 hover:bg-orange-50";
    case "BOOKED":
      return "bg-amber-50 hover:bg-amber-100/70";
    case "SHIPPED":
    case "IN_TRANSIT":
      return "bg-indigo-50/40 hover:bg-indigo-50";
    case "DELIVERED":
      return "bg-zinc-50 text-zinc-700 hover:bg-zinc-100";
    case "FAILED":
      return "bg-red-50/50 hover:bg-red-50";
    case "CANCELLED":
      return "bg-zinc-50 hover:bg-zinc-100";
    default:
      return undefined;
  }
}

export function StatusBadge({ value }: { value?: string | null }) {
  if (!value) return <Badge>—</Badge>;
  const key = value.toUpperCase();

  if (key === "SHOPIFY") {
    return <ShopifyLogo />;
  }
  if (key === "WOOCOMMERCE") {
    return <WooCommerceLogo className="h-[21px]" />;
  }
  if (key === "WHATSAPP") {
    return <WhatsAppLogo />;
  }
  if (key === "STORE") {
    return (
      <span className="inline-flex flex-wrap items-center justify-center gap-x-1.5 text-center text-xs font-medium leading-tight text-foreground">
        <Store className="size-4 shrink-0 text-brand" aria-hidden />
        {ORDER_SOURCE_FILTER_LABELS.STORE}
      </span>
    );
  }
  const variant = SUCCESS.has(key)
    ? "success"
    : WARNING.has(key)
      ? "warning"
      : ERROR.has(key)
        ? "error"
        : BRAND.has(key)
          ? "brand"
          : "default";

  return (
    <Badge
      variant={variant}
      className={
        key === "UNFULFILLED"
          ? "border-transparent bg-yellow-100 font-medium text-black dark:bg-yellow-100 dark:text-black"
          : key === "BOOKED"
          ? "border-amber-200 bg-amber-200/80 font-semibold text-black dark:text-black"
          : key === "IN_TRANSIT"
            ? "text-black dark:text-black"
            : undefined
      }
    >
      {key === "WAITING"
        ? "Waiting for Print Agent"
        : key === "PRINTING"
          ? "Sending to Print Agent"
        : key === "PRINTED"
          ? "Sent to Windows printer"
          : key === "NEEDS_REVIEW"
            ? "Needs verification"
          : key === "LABEL_PENDING"
            ? "Generating label"
            : titleCase(value)}
    </Badge>
  );
}
