import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { extractIndiaMobileDigits } from "@/lib/phone/india-whatsapp";
import { hashSecret } from "@/lib/security/crypto";
import {
  CUSTOMER_ORDER_LINK_TOKEN,
  CUSTOMER_ORDER_PUBLIC_ID,
  CUSTOMER_ORDER_WORKSPACE,
  normalizeCustomerOrderLinkToken,
  type SubmitCustomerOrderLinkInput,
} from "@/modules/customer-order-links/schema";
import {
  indiaPostOfficeToApiRow,
  indiaPostOfficesForSelection,
} from "@/modules/india-post/endpoints";
import { indiaPostFromRow } from "@/modules/india-post/provider";
import { createOrderSchema } from "@/modules/orders/schema";
import { formatWhatsAppOrderNumber } from "@/modules/orders/order-number";
import { createManualOrder } from "@/modules/orders/service";
import { loadCatalogProducts } from "@/modules/products/service";
import { attachOrder } from "@/modules/instagram/stats";
import { priceStoreCart, quoteCatalogPayment } from "@/modules/storefront/quote";
import { attachRedemptionOrder, releaseCouponRedemption, reserveCouponRedemption } from "@/modules/storefront/coupons/service";
import { resolveStoreCart } from "@/modules/storefront/resolve-cart";
import { newPaymentToken } from "@/modules/merchant-payments/payments";
import {
  assertOnlinePaymentAvailable,
  createStorefrontPayment,
  pendingOnlinePaymentMeta,
  type StorefrontCheckoutSession,
} from "@/modules/merchant-payments/checkout";

type PublicLinkRow = {
  id: string;
  organization_id: string;
  status: string;
  expires_at: string | null;
  public_workspace: string | null;
  public_code: string | null;
};

function invalidLink(): never {
  throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "This link is not valid.");
}

export type PublicLinkRef =
  | { kind: "token"; token: string }
  | { kind: "path"; workspace: string; publicId?: string };

function assertToken(token: string) {
  if (!CUSTOMER_ORDER_LINK_TOKEN.test(normalizeCustomerOrderLinkToken(token))) invalidLink();
}

function assertPath(workspace: string, publicId?: string) {
  if (!CUSTOMER_ORDER_WORKSPACE.test(workspace)) invalidLink();
  if (publicId && !CUSTOMER_ORDER_PUBLIC_ID.test(publicId)) invalidLink();
}

const LINK_COLS = "id, organization_id, status, expires_at, public_workspace, public_code";

async function activeForOrg(supabase: SupabaseClient, organizationId: string) {
  const { data, error } = await supabase
    .from("customer_order_links")
    .select(LINK_COLS)
    .eq("organization_id", organizationId)
    .eq("status", "ACTIVE")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  return (data as PublicLinkRow | null) ?? null;
}

async function findByToken(supabase: SupabaseClient, token: string) {
  assertToken(token);
  const { data, error } = await supabase
    .from("customer_order_links")
    .select(LINK_COLS)
    .eq("token_hash", hashSecret(normalizeCustomerOrderLinkToken(token)))
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  const row = (data as PublicLinkRow | null) ?? null;
  if (!row) return null;
  if (row.status === "ACTIVE") return row;
  return activeForOrg(supabase, row.organization_id);
}

async function findByPath(supabase: SupabaseClient, workspace: string, publicId?: string) {
  assertPath(workspace, publicId);
  const { data, error } = await supabase
    .from("customer_order_links")
    .select(LINK_COLS)
    .eq("public_workspace", workspace)
    .eq("status", "ACTIVE")
    .limit(1)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  if (data) {
    const row = data as PublicLinkRow;
    if (publicId && row.public_code && row.public_code !== publicId) return null;
    return row;
  }

  let builder = supabase.from("customer_order_links").select(LINK_COLS).eq("public_workspace", workspace);
  if (publicId) builder = builder.eq("public_code", publicId);
  const { data: legacy, error: legacyError } = await builder.order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (legacyError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, legacyError.message);
  const row = (legacy as PublicLinkRow | null) ?? null;
  if (!row) return null;
  return activeForOrg(supabase, row.organization_id);
}

export async function findPublicCollectionLink(supabase: SupabaseClient, ref: PublicLinkRef) {
  return ref.kind === "path" ? findByPath(supabase, ref.workspace, ref.publicId) : findByToken(supabase, ref.token);
}

async function findLink(supabase: SupabaseClient, ref: PublicLinkRef) {
  return findPublicCollectionLink(supabase, ref);
}

export type PublicLinkView = {
  status: "OPEN" | "SUBMITTED" | "EXPIRED" | "DISABLED";
  merchantName?: string | null;
};

async function merchantName(supabase: SupabaseClient, organizationId: string) {
  const { data } = await supabase.from("organizations").select("name").eq("id", organizationId).maybeSingle();
  return (data?.name as string | undefined) ?? null;
}

export async function getPublicCustomerOrderLink(
  supabase: SupabaseClient,
  ref: PublicLinkRef
): Promise<PublicLinkView> {
  const row = await findLink(supabase, ref);
  if (!row) invalidLink();
  if (row.status !== "ACTIVE") return { status: "DISABLED" };
  return {
    status: "OPEN",
    merchantName: await merchantName(supabase, row.organization_id),
  };
}

export type PublicPincodeOffice = {
  name: string;
  city: string;
  state: string;
};

export type PublicPincodeLookup = {
  pincode: string;
  offices: PublicPincodeOffice[];
};

export async function lookupPublicOrderLinkPincode(
  supabase: SupabaseClient,
  ref: PublicLinkRef,
  rawPincode: string
): Promise<PublicPincodeLookup> {
  const pincode = rawPincode.replace(/\D/g, "").slice(0, 6);
  if (!/^\d{6}$/.test(pincode)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Enter a valid 6-digit PIN code.");
  }

  const row = await findLink(supabase, ref);
  if (!row || row.status !== "ACTIVE") invalidLink();

  const { data } = await supabase
    .from("india_post_connections")
    .select("*")
    .eq("organization_id", row.organization_id)
    .maybeSingle();
  if (!data?.encrypted_username || !data?.encrypted_password) {
    return { pincode, offices: [] };
  }

  try {
    const offices = await indiaPostFromRow(data).searchPostOffices(pincode);
    const selected = indiaPostOfficesForSelection(offices);
    const shown = selected.length ? selected : offices.filter((office) => office.office_name);
    return {
      pincode,
      offices: shown.map((office) => {
        const rowOffice = indiaPostOfficeToApiRow(office, pincode);
        return {
          name: rowOffice.name,
          city: rowOffice.city,
          state: rowOffice.state,
        };
      }),
    };
  } catch {
    return { pincode, offices: [] };
  }
}

function catalogOnHand(row: { inventory_balances?: unknown }) {
  const value = row.inventory_balances;
  if (!value) return 0;
  if (Array.isArray(value)) return Number(value[0]?.on_hand ?? 0);
  if (typeof value === "object" && value && "on_hand" in value) {
    return Number((value as { on_hand?: number }).on_hand ?? 0);
  }
  return 0;
}

export async function submitPublicCustomerOrderLink(
  supabase: SupabaseClient,
  ref: PublicLinkRef,
  input: SubmitCustomerOrderLinkInput
) {
  const row = await findLink(supabase, ref);
  if (!row || row.status !== "ACTIVE") invalidLink();

  const phone = extractIndiaMobileDigits(input.phone);
  if (!phone) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Enter a valid 10-digit Indian mobile number.");
  }

  const idempotencyKey = input.clientRequestId
    ? `storefront-order:${input.clientRequestId}`
    : null;
  if (idempotencyKey) {
    const { data: existing, error: existingError } = await supabase
      .from("idempotency_keys")
      .select("request_hash, response")
      .eq("organization_id", row.organization_id)
      .eq("key", idempotencyKey)
      .maybeSingle();
    if (existingError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, existingError.message);
    if (existing?.response) {
      return existing.response as { status: "SUBMITTED"; orderNumber: string | null };
    }
    if (existing) {
      throw new AppError(ERROR_CODES.CONFLICT, "This order is already being submitted.");
    }
  }
  const baseCart = (input.items?.length || input.bundles?.length)
    ? await resolveStoreCart(supabase, row.organization_id, input.items ?? [], input.bundles ?? []) : null;
  const preference = input.paymentPreference === "COD" ? "COD" : "PREPAID";
  // Re-price with the customer's phone so per-customer and first-order coupon rules apply.
  const priced = baseCart
    ? await priceStoreCart(supabase, row.organization_id, baseCart, preference, {
        code: input.couponCode,
        skipAuto: input.skipAutoCoupon,
        phone,
      })
    : null;
  if (priced?.couponError) {
    throw new AppError(ERROR_CODES.CONFLICT, `${priced.couponError} Remove the coupon to place your order.`);
  }
  const resolved = baseCart && priced ? { ...baseCart, lines: priced.lines, quoteVersion: priced.quoteVersion } : null;
  if (resolved && input.quoteVersion && resolved.quoteVersion !== input.quoteVersion) {
    const couponMessage = priced?.coupon && !priced.coupon.applied ? priced.coupon.message : null;
    throw new AppError(
      ERROR_CODES.CONFLICT,
      couponMessage
        ? `${couponMessage} Review the updated total and place your order again.`
        : "Prices changed. Review the updated quote before placing your order."
    );
  }
  if (input.bundles?.length && !input.quoteVersion) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Review your bundle quote before placing an order.");
  const delivery = priced
    ? { charge: priced.delivery.charge, codFee: priced.delivery.codFee, total: priced.delivery.total }
    : null;
  const deliveryTotal = delivery?.total ?? 0;
  let quote: ReturnType<typeof quoteCatalogPayment> | null = resolved
    ? quoteCatalogPayment({ preference, shipping: deliveryTotal, lines: resolved.lines.map((line) => ({ ...line, prepaidEnabled: line.prepaidEnabled !== false, codEnabled: line.codEnabled !== false })) })
    : null;
  // Online payment covers whatever is due now: the full prepaid total or the COD advance.
  // Fail before anything is saved when something is due and the store cannot take online payments.
  // The merchant's chosen gateway (Razorpay or Cashfree) is fixed here for this order.
  const onlineProvider = input.payOnline === true && Number(quote?.amountDueNow ?? 0) > 0
    ? await assertOnlinePaymentAvailable(supabase, row.organization_id)
    : null;
  if (idempotencyKey) {
    const requestHash = hashSecret(
      JSON.stringify({
        customerName: input.customerName.trim(),
        phone,
        line1: input.line1.trim(),
        line2: input.line2?.trim() || null,
        city: input.city.trim(),
        state: input.state.trim(),
        pincode: input.pincode.trim(),
        paymentPreference: input.paymentPreference ?? null,
        items: input.items ?? [],
        bundles: input.bundles ?? [],
        couponCode: input.couponCode?.trim().toUpperCase() || null,
        payOnline: input.payOnline === true,
      })
    );
    const { error: reservationError } = await supabase.from("idempotency_keys").insert({
      organization_id: row.organization_id,
      key: idempotencyKey,
      request_hash: requestHash,
    });
    if (reservationError) {
      if (reservationError.code === "23505") {
        throw new AppError(ERROR_CODES.CONFLICT, "This order is already being submitted.");
      }
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, reservationError.message);
    }
  }

  const cart = input.items ?? [];
  const lineItems = resolved ? resolved.lines.map((line) => ({ productId: line.productId!, quantity: line.quantity })) : cart.length
    ? cart.map((item) => ({ productId: item.productId, quantity: item.quantity }))
    : [{ title: "WhatsApp order", quantity: 1, unitPrice: 0 }];

  type CatalogRow = {
    id: string;
    name: string;
    sku?: string | null;
    price?: number | string;
    active: boolean;
    store_visible?: boolean;
    prepaid_enabled?: boolean;
    cod_enabled?: boolean;
    cod_advance_percent?: number | string | null;
    return_available?: boolean;
    inventory_balances?: unknown;
  };

  let returnSummary: { kind: "available" | "none" | "mixed"; label: string } = { kind: "none", label: "No Return" };
  const messageItems: Array<{
    name: string;
    sku: string | null;
    quantity: number;
    unitPrice: number;
    returnPolicy: string;
  }> = [];
  if (resolved) {
    returnSummary = { kind: resolved.returnAvailable ? "available" : "mixed", label: resolved.returnAvailable ? "Return available" : "Returns vary by product" };
    messageItems.push(...resolved.lines.map((line) => ({ name: line.title, sku: line.sku, quantity: line.quantity, unitPrice: line.unitPrice, returnPolicy: returnSummary.label })));
  }
  if (cart.length && !resolved) {
    const { returnPolicyLabel, summarizeReturnPolicy } = await import("@/modules/products/return-policy");
    const catalog = await loadCatalogProducts(
      supabase,
      row.organization_id,
      cart.map((item) => item.productId)
    );
    const byId = new Map(catalog.map((product) => [String(product.id), product]));
    const lines = cart.map((item) => {
      const product = byId.get(item.productId) as CatalogRow | undefined;
      if (!product || !product.active || product.store_visible === false) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "A product in your cart is no longer available.");
      }
      if (catalogOnHand(product) < item.quantity) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, `${product.name} is out of stock.`);
      }
      const unitPrice = Number(product.price ?? 0);
      const returnAvailable = product.return_available !== false;
      messageItems.push({
        name: product.name,
        sku: product.sku ?? null,
        quantity: item.quantity,
        unitPrice,
        returnPolicy: returnPolicyLabel(returnAvailable),
      });
      return {
        unitPrice,
        quantity: item.quantity,
        prepaidEnabled: product.prepaid_enabled !== false,
        codEnabled: product.cod_enabled !== false,
        codAdvancePercent: product.cod_advance_percent ?? 0,
        returnAvailable,
      };
    });
    if (input.paymentPreference === "PREPAID") {
      const blocked = catalog.find((product) => (product as CatalogRow).prepaid_enabled === false);
      if (blocked) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, `${(blocked as { name: string }).name} does not support prepaid.`);
      }
    }
    if (input.paymentPreference === "COD") {
      const blocked = catalog.find((product) => (product as CatalogRow).cod_enabled === false);
      if (blocked) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, `${(blocked as { name: string }).name} does not support COD.`);
      }
    }
    quote = quoteCatalogPayment({
      preference: input.paymentPreference === "COD" ? "COD" : "PREPAID",
      lines,
      shipping: deliveryTotal,
    });
    returnSummary = summarizeReturnPolicy(lines.map((line) => line.returnAvailable));
  }

  const paymentStatus = "PENDING";
  const paymentToken = onlineProvider ? newPaymentToken() : null;
  const onlinePayment =
    quote && paymentToken && onlineProvider
      ? pendingOnlinePaymentMeta({
          provider: onlineProvider,
          kind: quote.preference === "COD" ? "COD_ADVANCE" : "FULL",
          amountDue: Number(quote.amountDueNow),
          orderTotal: Number(quote.total),
          token: paymentToken,
        })
      : null;

  const orderInput = createOrderSchema.parse({
    source: "WHATSAPP",
    paymentStatus,
    customer: { name: input.customerName.trim(), phone },
    shippingAddress: {
      name: input.customerName.trim(),
      phone,
      line1: input.line1.trim(),
      line2: input.line2?.trim() || undefined,
      city: input.city.trim(),
      state: input.state.trim(),
      pincode: input.pincode.trim(),
      country: "IN",
    },
    billingSameAsShipping: true,
    lineItems,
    metadata: quote
      ? {
          storefront: {
            paymentPreference: quote.preference,
            expectedAdvance: quote.expectedAdvance,
            amountOnDelivery: quote.amountOnDelivery,
            total: quote.total,
            returnPolicy: returnSummary.label,
            items: messageItems,
            bundles: resolved?.bundles ?? [],
            quoteVersion: resolved?.quoteVersion,
            ...(onlinePayment ? { onlinePayment } : {}),
            ...(delivery && delivery.total > 0 ? { delivery } : {}),
            ...(priced?.coupon?.applied
              ? {
                  coupon: {
                    code: priced.coupon.code,
                    label: priced.coupon.label,
                    automatic: priced.coupon.automatic,
                    subtotal: priced.coupon.subtotal,
                    discount: priced.coupon.discount,
                  },
                }
              : {}),
          },
        }
      : undefined,
  });

  // Reserve the coupon use before the order exists; the row lock enforces usage limits.
  let redemptionId: string | null = null;
  if (priced?.coupon?.applied && quote) {
    try {
      redemptionId = await reserveCouponRedemption(supabase, {
        organizationId: row.organization_id,
        couponId: priced.coupon.couponId,
        phone,
        subtotal: priced.coupon.subtotal,
        discount: priced.coupon.discount,
        total: quote.total,
        preference: quote.preference,
      });
    } catch (error) {
      if (idempotencyKey) {
        await supabase.from("idempotency_keys").delete().eq("organization_id", row.organization_id).eq("key", idempotencyKey);
      }
      throw error;
    }
  }

  let order: Awaited<ReturnType<typeof createManualOrder>>;
  try {
    order = await createManualOrder(
      supabase,
      { organizationId: row.organization_id, userId: null },
      { ...orderInput, status: "IMPORTED" },
      resolved?.lines,
      { shippingAmount: deliveryTotal }
    );
  } catch (error) {
    if (redemptionId) await releaseCouponRedemption(supabase, row.organization_id, redemptionId);
    if (idempotencyKey) {
      await supabase
        .from("idempotency_keys")
        .delete()
        .eq("organization_id", row.organization_id)
        .eq("key", idempotencyKey);
    }
    throw error;
  }
  if (redemptionId) await attachRedemptionOrder(supabase, row.organization_id, redemptionId, order.id);
  // Runs beside the audit log, so it adds no wait of its own. It never throws and gives up after a second.
  const counted = input.instagramClick
    ? attachOrder(supabase, { organizationId: row.organization_id, code: input.instagramClick, orderId: order.id })
    : null;

  await supabase.from("audit_logs").insert({
    organization_id: row.organization_id,
    actor_id: null,
    action: "customer_order_link.submitted",
    entity_type: "order",
    entity_id: order.id,
    after: { collectionLinkId: row.id, itemCount: cart.length },
  });
  if (counted) await counted;

  const total = Number(quote?.total ?? order.totalAmount ?? order.total_amount ?? 0);
  const advanceAmount = quote?.preference === "COD" ? Number(quote.amountDueNow ?? 0) : 0;
  const codAmount = quote?.preference === "COD" ? Number(quote.amountOnDelivery ?? 0) : 0;
  const paymentMethod =
    quote?.preference === "COD"
      ? advanceAmount > 0
        ? onlinePayment ? "COD with online advance" : "COD with advance"
        : "Cash on delivery"
      : onlinePayment ? "Online payment" : "Prepaid";

  // Gateway order (Razorpay or Cashfree) on the MERCHANT's account. If this fails, the order still
  // exists and the customer can retry from the confirmation screen with the same token.
  let payment: StorefrontCheckoutSession | null = null;
  let paymentError: string | null = null;
  if (onlinePayment && paymentToken) {
    try {
      payment = await createStorefrontPayment(supabase, {
        provider: onlinePayment.provider,
        customer: { name: input.customerName.trim(), phone },
        returnUrl: input.returnUrl ?? null,
        organizationId: row.organization_id,
        orderId: order.id as string,
        orderNumber: (order.orderNumber ?? order.order_number ?? null) as string | null,
        kind: onlinePayment.kind,
        amountDue: onlinePayment.amountDue,
        orderTotal: onlinePayment.orderTotal,
        token: paymentToken,
      });
    } catch (error) {
      paymentError = error instanceof AppError ? error.message : "Could not start the payment. Please try again.";
    }
  }
  const result = {
    orderId: order.id as string,
    currency: "INR" as const,
    items: resolved?.lines.map((line) => ({ productId: line.productId, name: line.title, quantity: line.quantity, unitPrice: line.unitPrice })) ?? [],
    status: "SUBMITTED" as const,
    orderNumber: (() => {
      const stored = (order.orderNumber ?? order.order_number ?? null) as string | null;
      return stored ? formatWhatsAppOrderNumber(stored) || stored : null;
    })(),
    total,
    advanceAmount,
    codAmount,
    paymentMethod,
    returnPolicy: returnSummary.label,
    ...(delivery ? { delivery } : {}),
    ...(onlinePayment && paymentToken
      ? { onlinePayment: { orderId: order.id as string, token: paymentToken, session: payment, error: paymentError } }
      : {}),
  };
  if (idempotencyKey) {
    await supabase
      .from("idempotency_keys")
      .update({ response: result })
      .eq("organization_id", row.organization_id)
      .eq("key", idempotencyKey);
  }

  // Online-payment orders are confirmed by paying; the YES/NO WhatsApp prompt would contradict that.
  if (onlinePayment) return result;

  try {
    const { notifyStorefrontOrderCreated } = await import("@/modules/storefront/order-notify");
    const orderNumber = result.orderNumber || "Order";
    await notifyStorefrontOrderCreated(supabase, row.organization_id, order.id, {
      storeName: (await merchantName(supabase, row.organization_id)) || "Postbus",
      orderNumber,
      customerName: input.customerName.trim(),
      whatsapp: phone,
      line1: input.line1.trim(),
      line2: input.line2?.trim() || null,
      city: input.city.trim(),
      state: input.state.trim(),
      pincode: input.pincode.trim(),
      items: messageItems,
      total,
      deliveryAmount: deliveryTotal,
      advanceAmount,
      codAmount,
      paymentMethod,
      returnPolicy: returnSummary.label,
      status: "Awaiting Confirmation",
    });
  } catch {
    // WhatsApp delivery must not undo a created Postbus order.
  }

  return result;
}
