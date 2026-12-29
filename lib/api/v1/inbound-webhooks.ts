import type { NextRequest } from "next/server";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { hashSecret } from "@/lib/security/crypto";
import { isAutoShopifySyncEnabled } from "@/modules/automation/service";
import { enqueueShopifyOrderSync } from "@/modules/shopify/sync-job";
import { parseIndiaPostWebhookPath } from "@/modules/india-post/webhook-urls";
import { parseWatiWebhookPath } from "@/modules/wati/webhook-urls";
import { resolveShopifyWebhookSecrets, verifyWebhookHmac, normalizeShopDomain, pickShopifyConnectionForShop } from "@/modules/shopify/oauth";
import {
  importShopifyProgressReported,
  importShopifyWebhookOrder,
  type ShopifyRemoteOrder,
} from "@/modules/shopify/orders";
import {
  claimShopifyWebhook,
  completeShopifyWebhook,
  releaseShopifyWebhook,
} from "@/modules/shopify/webhook-claim";
import { parseWooWebhookPath } from "@/modules/woocommerce/webhooks";

export function isInboundWebhookPath(path: string) {
  return Boolean(
    parseIndiaPostWebhookPath(path) ||
      parseWatiWebhookPath(path) ||
      path === "webhooks/shopify" ||
      path === "integrations/vachat/webhooks" ||
      Boolean(parseWooWebhookPath(path))
  );
}

export async function handleInboundWebhook(request: NextRequest, path: string) {
  const method = request.method;
  const indiaPostWebhook = parseIndiaPostWebhookPath(path);

  if (indiaPostWebhook && (method === "GET" || method === "HEAD" || method === "OPTIONS")) {
    return { ok: true };
  }

  if (indiaPostWebhook && method === "POST") {
    const raw = await request.text();
    const { createWebhookInboxClient } = await import("@/lib/supabase/admin");
    const { acceptIndiaPostWebhook } = await import("@/modules/india-post/webhook");
    return acceptIndiaPostWebhook(createWebhookInboxClient(), {
      connectionId: indiaPostWebhook.connectionId,
      channel: indiaPostWebhook.channel,
      rawBody: raw,
      contentType: request.headers.get("content-type"),
      headers: request.headers,
    });
  }

  const watiWebhook = parseWatiWebhookPath(path);
  if (watiWebhook && method === "GET") {
    return { ok: true };
  }
  if (watiWebhook && method === "POST") {
    const raw = await request.text();
    const { createWebhookInboxClient, hasAdminClient } = await import("@/lib/supabase/admin");
    if (!hasAdminClient()) {
      throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Webhook inbox is not configured.");
    }
    const { acceptWatiWebhook } = await import("@/modules/wati/webhook");
    return acceptWatiWebhook(createWebhookInboxClient(), {
      connectionId: watiWebhook.connectionId,
      rawBody: raw,
    });
  }

  const wooWebhook = parseWooWebhookPath(path);
  if (wooWebhook && method === "POST") {
    const { createAdminClient, hasAdminClient } = await import("@/lib/supabase/admin");
    const { sharedRateLimit } = await import("@/lib/security/shared-rate-limit");
    if (!hasAdminClient()) {
      throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Webhook inbox is not configured.");
    }
    const ip = request.headers.get("x-forwarded-for") ?? "local";
    const limited = await sharedRateLimit(`woo-webhook:${ip}`, 120, 60_000);
    if (!limited.ok) throw new AppError(ERROR_CODES.RATE_LIMITED, "Too many requests. Try again shortly.");
    const admin = createAdminClient();
    if (wooWebhook.kind === "auth") {
      const { acceptWooAuthCallback } = await import("@/modules/woocommerce/routes");
      return acceptWooAuthCallback(request, admin);
    }
    const raw = await request.text();
    const { acceptWooWebhook } = await import("@/modules/woocommerce/webhooks");
    return acceptWooWebhook(admin, {
      connectionId: wooWebhook.connectionId,
      rawBody: raw,
      signature: request.headers.get("x-wc-webhook-signature"),
      topic: request.headers.get("x-wc-webhook-topic") || "",
      deliveryId: request.headers.get("x-wc-webhook-delivery-id"),
    });
  }

  if (path === "webhooks/shopify" && method === "POST") {
    const raw = await request.text();
    const topic = request.headers.get("x-shopify-topic") || "";
    const shop = request.headers.get("x-shopify-shop-domain") || "";
    const hmacHeader = request.headers.get("x-shopify-hmac-sha256");
    const eventId = request.headers.get("x-shopify-webhook-id") || hashSecret(raw);
    const shopDomain = normalizeShopDomain(shop);
    const { createAdminClient, hasAdminClient } = await import("@/lib/supabase/admin");
    const admin = hasAdminClient() ? createAdminClient() : null;
    const { data: shopRows, error: shopError } = admin
      ? await admin
          .from("shopify_connections")
          .select(
            "id, organization_id, shop_domain, status, client_id, encrypted_client_secret, encrypted_previous_client_secret, encrypted_api_key, encrypted_api_secret"
          )
          .ilike("shop_domain", shopDomain)
      : { data: null, error: null };
    // Without this a failed lookup looks like an unknown store, and the delivery is accepted and lost.
    if (shopError) throw new Error(shopError.message);
    const connection = pickShopifyConnectionForShop(shopRows, shopDomain);
    const webhookSecrets = resolveShopifyWebhookSecrets(connection);
    if (!verifyWebhookHmac(raw, hmacHeader, webhookSecrets)) {
      throw new AppError(ERROR_CODES.FORBIDDEN, "Invalid Shopify webhook signature.");
    }
    if (!admin) {
      return { accepted: true, queued: false };
    }
    if (!connection) {
      return { accepted: true, unmatched: true };
    }
    const claim = { organizationId: connection.organization_id, key: `shopify:${eventId}` };
    if (!(await claimShopifyWebhook(admin, { ...claim, requestHash: hashSecret(raw) }))) return { duplicate: true };
    try {
      await admin
        .from("shopify_connections")
        .update({ last_webhook_at: new Date().toISOString() })
        .eq("id", connection.id);
      if (topic === "app/uninstalled") {
        await admin
          .from("shopify_connections")
          .update({ status: "DISCONNECTED", encrypted_access_token: null })
          .eq("id", connection.id);
      } else if (topic === "fulfillment_orders/progress_reported") {
        try {
          await importShopifyProgressReported(admin, {
            organizationId: connection.organization_id,
            payload: JSON.parse(raw) as unknown,
          });
        } catch (error) {
          logError("shopify.webhook_progress_failed", {
            topic,
            shop,
            message: error instanceof Error ? error.message : "progress import failed",
          });
          throw error;
        }
      } else if (topic.startsWith("products/") || topic === "inventory_levels/update") {
        const { handleShopifyProductWebhook } = await import("@/modules/products/store-sync");
        await handleShopifyProductWebhook(admin, {
          organizationId: connection.organization_id,
          topic,
          payload: JSON.parse(raw) as Record<string, unknown>,
        });
      } else if (topic.startsWith("orders/")) {
        try {
          const remote = JSON.parse(raw) as ShopifyRemoteOrder;
          await importShopifyWebhookOrder(admin, {
            organizationId: connection.organization_id,
            shopDomain,
            topic,
            remote,
          });
        } catch (error) {
          logError("shopify.webhook_order_import_failed", {
            topic,
            shop,
            message: error instanceof Error ? error.message : "import failed",
          });
          throw error;
        }
      } else if (await isAutoShopifySyncEnabled(admin, connection.organization_id)) {
        await enqueueShopifyOrderSync(admin, {
          organizationId: connection.organization_id,
          force: false,
        });
      }
    } catch (error) {
      await releaseShopifyWebhook(admin, claim);
      throw error;
    }
    await completeShopifyWebhook(admin, claim);
    return { accepted: true };
  }

  if (path === "integrations/vachat/webhooks" && method === "POST") {
    const raw = await request.text();
    const { createWebhookInboxClient, hasAdminClient } = await import("@/lib/supabase/admin");
    if (!hasAdminClient()) {
      throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Webhook inbox is not configured.");
    }
    const { acceptVachatWebhook } = await import("@/modules/vachat/webhook");
    return acceptVachatWebhook(createWebhookInboxClient(), {
      rawBody: raw,
      signatureHeader: request.headers.get("x-wacrm-signature"),
    });
  }

  return null;
}
