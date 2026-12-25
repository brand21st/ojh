import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { applyStoreCoupon, recordCouponEvent } from "./coupons/service";
import { resolveStoreCart } from "./resolve-cart";
import type { BundleSelection } from "./bundle-pricing";
import { DEFAULT_DELIVERY, deliverySettingsSchema, quoteDelivery } from "./delivery";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError, logWarn } from "@/lib/logger";
import { roundMoney } from "@/modules/orders/payment";
import { catalogCodAdvancePaid } from "@/modules/products/payment";

export type StoreQuoteItem = { productId: string; quantity: number };
export type StorePaymentPreference = "PREPAID" | "COD";


function goodsTotalOf(lines: Array<{ unitPrice: number; quantity: number }>) {
  return roundMoney(lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0));
}

/** `shipping` is the delivery total. COD advance percentages apply to goods only. */
export function quoteCatalogPayment(input: {
  preference: StorePaymentPreference;
  lines: Array<{
    unitPrice: number;
    quantity: number;
    prepaidEnabled: boolean;
    codEnabled: boolean;
    codAdvancePercent: number | string | null;
  }>;
  shipping?: number;
}) {
  const goodsTotal = goodsTotalOf(input.lines);
  const total = roundMoney(goodsTotal + (input.shipping ?? 0));
  if (input.preference === "PREPAID") {
    const blocked = input.lines.find((line) => !line.prepaidEnabled);
    if (blocked) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "A product in your cart does not support prepaid.");
    }
    return {
      preference: "PREPAID" as const,
      total,
      amountDueNow: total,
      amountOnDelivery: 0,
      expectedAdvance: 0,
    };
  }
  const blocked = input.lines.find((line) => !line.codEnabled);
  if (blocked) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "A product in your cart does not support COD.");
  }
  const expectedAdvance = catalogCodAdvancePaid(
    input.lines.map((line) => ({
      unitPrice: line.unitPrice,
      quantity: line.quantity,
      product: line,
    }))
  );
  const capped = Math.min(goodsTotal, Math.max(0, expectedAdvance));
  return {
    preference: "COD" as const,
    total,
    amountDueNow: capped,
    amountOnDelivery: roundMoney(total - capped),
    expectedAdvance: capped,
  };
}

export type StoreCouponRequest = { code?: string | null; skipAuto?: boolean; phone?: string | null; trackApply?: boolean };

export type QuotedCoupon = {
  code: string;
  label: string;
  automatic: boolean;
  applied: boolean;
  discount: number;
  subtotal: number;
  message: string | null;
  couponId: string;
};

async function loadDeliverySettings(supabase: SupabaseClient, organizationId: string) {
  const { data, error } = await supabase
    .from("storefront_settings")
    .select("delivery")
    .eq("organization_id", organizationId)
    .maybeSingle();
  // Falling back to defaults here would give away delivery the store charges for.
  if (error) {
    logError("storefront.delivery_read_failed", { organizationId, code: error.code, message: error.message, details: error.details });
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "We could not work out delivery. Try again.");
  }
  const saved: unknown = data?.delivery ?? {};
  const parsed = deliverySettingsSchema.safeParse(saved);
  if (parsed.success) return parsed.data;
  if (typeof saved !== "object" || Object.keys(saved as object).length) {
    logWarn("storefront.delivery_invalid", { organizationId, delivery: saved });
  }
  return DEFAULT_DELIVERY;
}

/**
 * Applies a typed or auto-apply coupon to a resolved cart, then adds delivery. Returns the lines to
 * charge plus a quote version that also covers the coupon and delivery, so a change in either forces
 * the customer to re-review.
 */
export async function priceStoreCart(
  supabase: SupabaseClient,
  organizationId: string,
  resolved: Awaited<ReturnType<typeof resolveStoreCart>>,
  preference: StorePaymentPreference,
  request: StoreCouponRequest = {}
) {
  const wantsCode = Boolean(request.code?.trim());
  const [applied, deliverySettings] = await Promise.all([
    wantsCode || !request.skipAuto
      ? applyStoreCoupon(supabase, organizationId, resolved.lines, { code: request.code, preference, phone: request.phone })
      : null,
    loadDeliverySettings(supabase, organizationId),
  ]);
  let lines = resolved.lines;
  let coupon: QuotedCoupon | null = null;
  let couponError: string | null = null;
  if (applied && applied.coupon === null) {
    couponError = applied.error;
  } else if (applied && applied.coupon) {
    const evaluation = applied.evaluation;
    if (evaluation.ok) lines = evaluation.lines;
    // A failing auto-apply coupon stays quiet unless it is close (e.g. a minimum order hint).
    const message = evaluation.ok ? null : evaluation.message;
    if (!evaluation.ok && !applied.automatic) couponError = message;
    if (evaluation.ok || !applied.automatic || evaluation.reason === "MIN_ORDER" || evaluation.reason === "NEEDS_MORE_ITEMS") {
      coupon = {
        code: applied.coupon.code,
        label: applied.coupon.summary,
        automatic: applied.automatic,
        applied: evaluation.ok,
        discount: evaluation.ok ? evaluation.discount : 0,
        subtotal: evaluation.ok ? evaluation.subtotal : goodsTotalOf(resolved.lines),
        message,
        couponId: applied.coupon.id,
      };
    }
  }
  const goodsVersion = coupon?.applied
    ? createHash("sha256").update(JSON.stringify({ base: resolved.quoteVersion, code: coupon.code, discount: coupon.discount, lines })).digest("hex")
    : resolved.quoteVersion;
  const goodsTotal = goodsTotalOf(lines);
  const delivery = quoteDelivery(deliverySettings, { goodsTotal, preference });
  // Without a delivery cost the version stays as it was before delivery charges existed.
  const quoteVersion = delivery.total > 0
    ? createHash("sha256").update(JSON.stringify({ base: goodsVersion, delivery: { charge: delivery.charge, codFee: delivery.codFee } })).digest("hex")
    : goodsVersion;
  return { lines, coupon, couponError, quoteVersion, delivery };
}

export async function quotePublicStorePayment(
  supabase: SupabaseClient,
  organizationId: string,
  items: StoreQuoteItem[],
  preference: StorePaymentPreference,
  bundles: BundleSelection[] = [],
  couponRequest: StoreCouponRequest = {}
) {
  const resolved = await resolveStoreCart(supabase, organizationId, items, bundles);
  const priced = await priceStoreCart(supabase, organizationId, resolved, preference, couponRequest);
  const payment = quoteCatalogPayment({ preference, shipping: priced.delivery.total, lines: priced.lines.map((line) => ({ ...line, prepaidEnabled: line.prepaidEnabled !== false, codEnabled: line.codEnabled !== false })) });
  if (priced.coupon?.applied && couponRequest.code && couponRequest.trackApply) {
    await recordCouponEvent(supabase, organizationId, priced.coupon.couponId, "COUPON_APPLIED");
  }
  const { couponId: _couponId, ...coupon } = priced.coupon ?? { couponId: "" };
  void _couponId;
  return {
    ...payment,
    subtotal: priced.coupon?.applied ? priced.coupon.subtotal : goodsTotalOf(priced.lines),
    discount: priced.coupon?.applied ? priced.coupon.discount : 0,
    coupon: priced.coupon ? (coupon as Omit<QuotedCoupon, "couponId">) : null,
    couponError: priced.couponError,
    delivery: priced.delivery,
    quoteVersion: priced.quoteVersion,
    bundles: resolved.bundles,
    items: resolved.lines.map((line) => ({ productId: line.productId, name: line.title, quantity: line.quantity, unitPrice: line.unitPrice })),
  };
}
