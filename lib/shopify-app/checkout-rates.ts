import { createHmac } from "crypto";
import { z } from "zod";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { env } from "@/lib/env";
import { logError, logInfo } from "@/lib/logger";
import { decryptSecret, safeEqual } from "@/lib/security/crypto";
import { rateLimit } from "@/lib/security/rate-limit";
import type { ShopifyAppContext } from "@/lib/shopify-app/context";
import { SHOPIFY_WEBHOOK_MAX_BODY_BYTES } from "@/lib/shopify-app/constants";
import { loadShopifyAppInstallation } from "@/lib/shopify-app/provision";
import { createAdminClient } from "@/lib/supabase/admin";
import { FEATURE, getOrganizationEntitlements, hasPlanFeature } from "@/modules/billing/entitlements";
import {
  executeTariff,
  loadTariffConnection,
  tariffSenderChoices,
  type TariffConnection,
} from "@/modules/india-post/tariff";
import {
  calculateCheckoutRates,
  carrierRateRequestSchema,
  checkoutRatesConfigSchema,
  CheckoutRatesUnavailable,
  createQuoteCache,
  readCheckoutRatesConfig,
  type CheckoutRate,
  type CheckoutRatesConfig,
  type ParcelSetup,
} from "@/modules/shopify/checkout-rates";
import { shopifyAdminGraphql } from "@/modules/shopify/graphql/client";

export const CARRIER_SERVICE_NAME = "India Post (PostBus)";
export const SHIPPING_SCOPE = "write_shipping";
/** Shopify gives up after 10s (less for very busy stores); real quotes take about 0.6-2s. */
const CHECKOUT_DEADLINE_MS = 7_000;
const PREVIEW_DEADLINE_MS = 15_000;
/** Shopify caches identical carts, so this only stops a runaway or abusive caller. */
const CALLBACK_LIMIT_PER_MINUTE = 300;

const cachedQuote = createQuoteCache();

type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * Shopify doesn't document a signature on rate requests, so each store gets its own unguessable URL.
 * Rotating the app secret changes it: saving the settings again re-registers the new URL.
 */
export function carrierCallbackToken(installationId: string) {
  return createHmac("sha256", env.shopifyPublicAppClientSecret).update(`checkout-rates:${installationId}`).digest("hex");
}

function callbackBase() {
  const base = new URL(env.appUrl);
  // The bare domain redirects to www, and Shopify won't follow a redirect to another host.
  if (base.hostname === "postbus.in") base.hostname = "www.postbus.in";
  return `${base.origin}/api/shopify/carrier-rates`;
}

export function carrierCallbackUrl(installationId: string) {
  // Query string, not path: request logs record the path only.
  const query = new URLSearchParams({ installation: installationId, token: carrierCallbackToken(installationId) });
  return `${callbackBase()}?${query}`;
}

function parcelSetup(connection: TariffConnection): ParcelSetup | null {
  const sender = tariffSenderChoices(connection)[0];
  if (!sender) return null;
  return {
    sourcePincode: sender.pincode,
    weightGrams: connection.default_weight_grams ?? null,
    lengthCm: connection.default_length_cm ?? null,
    widthCm: connection.default_width_cm ?? null,
    heightCm: connection.default_height_cm ?? null,
  };
}

async function ratesFor(
  admin: AdminClient,
  organizationId: string,
  request: z.infer<typeof carrierRateRequestSchema>,
  config: CheckoutRatesConfig,
  deadlineMs: number
): Promise<CheckoutRate[]> {
  const connection = await loadTariffConnection(admin, organizationId);
  const parcel = parcelSetup(connection);
  if (!parcel) throw new CheckoutRatesUnavailable("missing_sender_pincode");
  return calculateCheckoutRates(
    request,
    config,
    parcel,
    (input) =>
      cachedQuote(connection.id, input, async (fresh) =>
        (await executeTariff(admin, organizationId, connection, fresh)).estimatedTotal
      ),
    deadlineMs,
    (service, error) =>
      logError("shopify_app.checkout_rates.quote_failed", {
        organizationId,
        service,
        message: error instanceof Error ? error.message : "unknown",
      })
  );
}

const unavailable = () => new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Rates are unavailable.");

/** POST from Shopify during checkout. Any error status makes Shopify use the merchant's backup rates. */
export async function handleCarrierRates(request: Request) {
  const started = Date.now();
  const params = new URL(request.url).searchParams;
  const installationId = params.get("installation") ?? "";
  const valid =
    z.string().uuid().safeParse(installationId).success &&
    safeEqual(carrierCallbackToken(installationId), params.get("token") ?? "");
  if (!valid) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Not found.");
  if (!env.indiaPostTariffQuotesEnabled) throw unavailable();
  if (!rateLimit(`shopify-carrier:${installationId}`, CALLBACK_LIMIT_PER_MINUTE).ok) {
    throw new AppError(ERROR_CODES.RATE_LIMITED, "Too many requests.");
  }

  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, "utf8") > SHOPIFY_WEBHOOK_MAX_BODY_BYTES) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Rate request is too large.");
  }
  let json: unknown = null;
  try {
    json = JSON.parse(rawBody);
  } catch {
    // Reported as an invalid request below.
  }
  const body = carrierRateRequestSchema.safeParse(json);
  if (!body.success) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid rate request.");

  const admin = createAdminClient();
  const { data: installation, error } = await admin
    .from("shopify_app_installations")
    .select("organization_id, status, checkout_rates")
    .eq("id", installationId)
    .eq("app_client_id", env.shopifyPublicAppClientId)
    .maybeSingle();
  if (error) throw unavailable();
  const config = readCheckoutRatesConfig(installation?.checkout_rates);
  if (!installation || installation.status === "DISCONNECTED" || !config.enabled) {
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Checkout rates are off for this store.");
  }

  const organizationId = installation.organization_id as string;
  try {
    const [rates, plan] = await Promise.all([
      ratesFor(admin, organizationId, body.data, config, CHECKOUT_DEADLINE_MS),
      getOrganizationEntitlements(admin, organizationId),
    ]);
    if (!hasPlanFeature(plan.features, FEATURE.indiaPost)) throw new CheckoutRatesUnavailable("no_plan");
    logInfo("shopify_app.checkout_rates", { organizationId, rates: rates.length, durationMs: Date.now() - started });
    return Response.json({ rates }, { headers: { "Cache-Control": "no-store" } });
  } catch (caught) {
    logError("shopify_app.checkout_rates.backup", {
      organizationId,
      reason: caught instanceof CheckoutRatesUnavailable ? caught.reason : caught instanceof Error ? caught.message : "unknown",
      durationMs: Date.now() - started,
    });
    throw unavailable();
  }
}

type CarrierNode = { id: string; callbackUrl: string | null; active: boolean };
type UserErrors = { userErrors: Array<{ message: string }> };

/**
 * Asked in two steps: Shopify rejects the whole request when a store without the shipping permission
 * asks for carrier services, and stores only get that permission when they turn live rates on.
 */
async function shopifyCarrierState(shopDomain: string, token: string) {
  const { data: access } = await shopifyAdminGraphql<{
    currentAppInstallation: { accessScopes: Array<{ handle: string }> };
  }>(shopDomain, token, `query CheckoutRatesScopes { currentAppInstallation { accessScopes { handle } } }`);
  if (!access.currentAppInstallation.accessScopes.some((scope) => scope.handle === SHIPPING_SCOPE)) {
    return { permissionGranted: false, carrier: null };
  }
  const { data } = await shopifyAdminGraphql<{ carrierServices: { nodes: CarrierNode[] } }>(
    shopDomain,
    token,
    `query CheckoutRatesCarriers { carrierServices(first: 50) { nodes { id callbackUrl active } } }`
  );
  // Shopify returns callbackUrl only to the app that owns the service, so other carriers never match.
  return {
    permissionGranted: true,
    carrier: data.carrierServices.nodes.find((node) => node.callbackUrl?.startsWith(callbackBase())) ?? null,
  };
}

async function installationToken(shopDomain: string) {
  // requireShopifyTenant has just refreshed the token when it was due.
  const row = await loadShopifyAppInstallation(shopDomain);
  const token = row?.encrypted_access_token ? decryptSecret(row.encrypted_access_token) : null;
  if (!token) throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Shopify is reconnecting. Reload PostBus and try again.");
  return token;
}

function assertNoUserErrors(result: UserErrors) {
  const message = result.userErrors[0]?.message;
  if (!message) return;
  throw new AppError(
    ERROR_CODES.VALIDATION_ERROR,
    `Shopify didn't turn on live rates: ${message} Live rates need the Advanced Shopify plan or higher, or carrier-calculated shipping added to your plan.`
  );
}

async function saveCarrier(shopDomain: string, token: string, installationId: string, existing: CarrierNode | null) {
  const callbackUrl = carrierCallbackUrl(installationId);
  if (existing) {
    const { data } = await shopifyAdminGraphql<{ carrierServiceUpdate: UserErrors }>(
      shopDomain,
      token,
      `mutation CheckoutRatesUpdate($input: DeliveryCarrierServiceUpdateInput!) {
        carrierServiceUpdate(input: $input) { userErrors { message } }
      }`,
      { input: { id: existing.id, name: CARRIER_SERVICE_NAME, callbackUrl, active: true } }
    );
    return assertNoUserErrors(data.carrierServiceUpdate);
  }
  const { data } = await shopifyAdminGraphql<{ carrierServiceCreate: UserErrors }>(
    shopDomain,
    token,
    `mutation CheckoutRatesCreate($input: DeliveryCarrierServiceCreateInput!) {
      carrierServiceCreate(input: $input) { userErrors { message } }
    }`,
    // Discovery stays off: Shopify's sample address isn't Indian, so it would show no rates.
    { input: { name: CARRIER_SERVICE_NAME, callbackUrl, active: true, supportsServiceDiscovery: false } }
  );
  assertNoUserErrors(data.carrierServiceCreate);
}

/** Paused, not deleted: deleting would also remove it from the merchant's shipping zones. */
async function pauseCarrier(shopDomain: string, token: string, carrier: CarrierNode) {
  const { data } = await shopifyAdminGraphql<{ carrierServiceUpdate: UserErrors }>(
    shopDomain,
    token,
    `mutation CheckoutRatesPause($input: DeliveryCarrierServiceUpdateInput!) {
      carrierServiceUpdate(input: $input) { userErrors { message } }
    }`,
    { input: { id: carrier.id, active: false } }
  );
  assertNoUserErrors(data.carrierServiceUpdate);
}

async function setupState(admin: AdminClient, organizationId: string) {
  const { data, error } = await admin
    .from("india_post_connections")
    .select(
      "status, pickup_office_pincode, pickup_dropoff_office_pincode, default_weight_grams, default_length_cm, default_width_cm, default_height_cm"
    )
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Unable to load India Post settings.");
  return {
    account: data?.status === "CONNECTED",
    pickup: Boolean(data && tariffSenderChoices(data as TariffConnection).length),
    parcel: [data?.default_weight_grams, data?.default_length_cm, data?.default_width_cm, data?.default_height_cm].every(
      (value) => Number(value) > 0
    ),
  };
}

async function savedConfig(admin: AdminClient, shop: ShopifyAppContext) {
  const { data, error } = await admin
    .from("shopify_app_installations")
    .select("checkout_rates")
    .eq("id", shop.installationId)
    .eq("organization_id", shop.organizationId)
    .maybeSingle();
  if (error || !data) throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Unable to load checkout rate settings.");
  return readCheckoutRatesConfig(data.checkout_rates);
}

function parseConfig(value: unknown) {
  const parsed = checkoutRatesConfigSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new AppError(ERROR_CODES.VALIDATION_ERROR, parsed.error.issues[0]?.message ?? "Check the rate settings.");
}

async function getSettings(shop: ShopifyAppContext) {
  const admin = createAdminClient();
  const [config, setup, state] = await Promise.all([
    savedConfig(admin, shop),
    setupState(admin, shop.organizationId),
    installationToken(shop.shopDomain).then((token) => shopifyCarrierState(shop.shopDomain, token)),
  ]);
  // Shopify drops the carrier on uninstall or plan change; report what checkout really does.
  const live = config.enabled && state.carrier?.active === true;
  return { available: true, config, live, permissionGranted: state.permissionGranted, setup };
}

async function putSettings(shop: ShopifyAppContext, body: unknown) {
  const config = parseConfig(body);
  const admin = createAdminClient();
  if (config.enabled) {
    const setup = await setupState(admin, shop.organizationId);
    if (!setup.account || !setup.pickup || !setup.parcel) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Connect India Post, choose your pickup post office and save a default parcel first."
      );
    }
  }
  const token = await installationToken(shop.shopDomain);
  const { permissionGranted, carrier } = await shopifyCarrierState(shop.shopDomain, token);
  if (config.enabled) {
    if (!permissionGranted) {
      throw new AppError(ERROR_CODES.FORBIDDEN, "Allow PostBus to manage shipping rates in Shopify, then save again.");
    }
    await saveCarrier(shop.shopDomain, token, shop.installationId, carrier);
  } else if (carrier?.active && permissionGranted) {
    await pauseCarrier(shop.shopDomain, token, carrier);
  }
  const { error } = await admin
    .from("shopify_app_installations")
    .update({ checkout_rates: config })
    .eq("id", shop.installationId)
    .eq("organization_id", shop.organizationId);
  if (error) throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Unable to save checkout rate settings.");
  logInfo("shopify_app.checkout_rates.saved", { organizationId: shop.organizationId, enabled: config.enabled });
  return getSettings(shop);
}

const previewSchema = z.object({ pincode: z.string().regex(/^[1-9]\d{5}$/), config: z.unknown() });

/** What a customer at this PIN code would see for one default parcel, using the settings on screen. */
async function previewRates(shop: ShopifyAppContext, body: unknown) {
  const parsed = previewSchema.safeParse(body);
  if (!parsed.success) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Enter a valid 6-digit PIN code.");
  const config = parseConfig(parsed.data.config);
  if (!config.services.length) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose at least one India Post service.");
  if (!rateLimit(`shopify-carrier-preview:${shop.installationId}`, 20).ok) {
    throw new AppError(ERROR_CODES.RATE_LIMITED, "Wait a moment before checking another PIN code.");
  }
  try {
    const rates = await ratesFor(
      createAdminClient(),
      shop.organizationId,
      { rate: { destination: { country: "IN", postal_code: parsed.data.pincode }, items: [{ quantity: 1, grams: null }] } },
      config,
      PREVIEW_DEADLINE_MS
    );
    return { rates: rates.map((rate) => ({ name: rate.service_name, price: Number(rate.total_price) / 100 })) };
  } catch (error) {
    if (!(error instanceof CheckoutRatesUnavailable)) throw error;
    throw new AppError(
      ERROR_CODES.PROVIDER_ERROR,
      error.reason === "missing_sender_pincode"
        ? "Choose your pickup post office first."
        : error.reason === "missing_weight"
          ? "Save a default parcel first."
          : "India Post didn't return a price for this PIN code. Check the parcel size, or try another PIN code."
    );
  }
}

export async function handleCheckoutRatesSettings(
  request: Request,
  path: string,
  ctx: TenantContext,
  shop: ShopifyAppContext
) {
  if (!ctx.permissions.includes("integrations.manage")) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "You do not have permission to change checkout rates.");
  }
  if (!env.indiaPostTariffQuotesEnabled) {
    if (request.method === "GET") return { available: false };
    throw new AppError(ERROR_CODES.FORBIDDEN, "Live India Post prices are not enabled.");
  }
  if (request.method === "GET") return getSettings(shop);
  const body: unknown = await request.json().catch(() => null);
  return path === "checkout-rates/preview" ? previewRates(shop, body) : putSettings(shop, body);
}
