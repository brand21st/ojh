import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import type { ShopifyAppContext } from "@/lib/shopify-app/context";

const INSTALL = "11111111-1111-4111-8111-111111111111";
const env = vi.hoisted(() => ({
  appUrl: "https://postbus.in",
  shopifyPublicAppClientId: "client",
  shopifyPublicAppClientSecret: "secret",
  indiaPostTariffQuotesEnabled: true,
}));
const db = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown> | null>,
  updates: [] as Array<Record<string, unknown>>,
}));
const graphql = vi.hoisted(() => vi.fn());
const executeTariff = vi.hoisted(() => vi.fn());

vi.mock("@/lib/env", () => ({ env }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logInfo: vi.fn() }));
vi.mock("@/lib/security/crypto", async () => {
  const { timingSafeEqual } = await import("crypto");
  return {
    decryptSecret: () => "token",
    safeEqual: (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b)),
  };
});
vi.mock("@/lib/shopify-app/provision", () => ({
  loadShopifyAppInstallation: async () => ({ encrypted_access_token: "enc" }),
}));
const plan = vi.hoisted(() => ({ features: ["India Post booking"] }));
vi.mock("@/modules/billing/entitlements", () => ({
  FEATURE: { indiaPost: "India Post booking" },
  hasPlanFeature: (features: string[], feature: string) => features.includes(feature),
  getOrganizationEntitlements: async () => plan,
}));
vi.mock("@/modules/shopify/graphql/client", () => ({ shopifyAdminGraphql: graphql }));
vi.mock("@/modules/india-post/tariff", () => ({
  executeTariff,
  loadTariffConnection: async () => ({ id: "conn-1", ...db.rows.india_post_connections }),
  tariffSenderChoices: (row: { pickup_office_pincode?: string }) =>
    row.pickup_office_pincode ? [{ id: "pickup", pincode: row.pickup_office_pincode, label: "" }] : [],
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        update(values: Record<string, unknown>) {
          db.updates.push(values);
          db.rows[table] = { ...db.rows[table], ...values };
          return chain;
        },
        maybeSingle: async () => ({ data: db.rows[table] ?? null, error: null }),
        then: (resolve: (value: unknown) => void) => resolve({ error: null }),
      };
      return chain;
    },
  }),
}));

const { carrierCallbackUrl, handleCarrierRates, handleCheckoutRatesSettings } = await import(
  "@/lib/shopify-app/checkout-rates"
);

const on = { enabled: true, services: ["SP_INLAND_PARCEL"], handlingFee: 0, roundTo: 0 };
const shop = { installationId: INSTALL, organizationId: "org-1", shopDomain: "a.myshopify.com" } as ShopifyAppContext;
const ctx = { organizationId: "org-1", permissions: ["integrations.manage"] } as unknown as TenantContext;
let pin = 110001;

function checkout(url = carrierCallbackUrl(INSTALL)) {
  pin += 1; // a new PIN each time keeps the module's quote cache out of the way
  return new Request(url, {
    method: "POST",
    body: JSON.stringify({
      rate: { destination: { country: "IN", postal_code: String(pin) }, items: [{ quantity: 1, grams: 500 }], currency: "INR" },
    }),
  });
}
const put = (body: unknown) =>
  handleCheckoutRatesSettings(
    new Request("https://x/api", { method: "PUT", body: JSON.stringify(body) }),
    "checkout-rates",
    ctx,
    shop
  );

function shopifyState(scopes: string[], nodes: unknown[] = []) {
  graphql.mockImplementation(async (_shop: string, _token: string, query: string) => {
    if (query.includes("accessScopes")) {
      return { data: { currentAppInstallation: { accessScopes: scopes.map((handle) => ({ handle })) } } };
    }
    if (query.includes("carrierServices(")) {
      // Shopify's real behaviour: no permission means an error, not an empty list.
      if (!scopes.includes("write_shipping")) throw new Error("Access denied for carrierServices field.");
      return { data: { carrierServices: { nodes } } };
    }
    return { data: { carrierServiceCreate: { userErrors: [] }, carrierServiceUpdate: { userErrors: [] } } };
  });
}
const sent = (name: string) => graphql.mock.calls.filter((call) => String(call[2]).includes(name));

beforeEach(() => {
  env.indiaPostTariffQuotesEnabled = true;
  graphql.mockReset();
  executeTariff.mockReset().mockResolvedValue({ estimatedTotal: 82.6 });
  db.updates = [];
  db.rows = {
    shopify_app_installations: { organization_id: "org-1", status: "CONNECTED", checkout_rates: on },
    india_post_connections: {
      status: "CONNECTED",
      pickup_office_pincode: "673001",
      default_weight_grams: 400,
      default_length_cm: 20,
      default_width_cm: 15,
      default_height_cm: 5,
    },
  };
});

describe("rate requests from Shopify", () => {
  it("answers with the raw shape Shopify expects", async () => {
    const response = await handleCarrierRates(checkout());
    expect(await response.json()).toEqual({
      rates: [expect.objectContaining({ service_code: "india_post_speed_post", total_price: "8260", currency: "INR" })],
    });
  });

  it("uses a www address, which Shopify can call without a redirect", () => {
    expect(carrierCallbackUrl(INSTALL)).toMatch(/^https:\/\/www\.postbus\.in\/api\/shopify\/carrier-rates\?/);
  });

  it("rejects a wrong token and another store's token", async () => {
    const other = carrierCallbackUrl("22222222-2222-4222-8222-222222222222").replace(/installation=[^&]+/, `installation=${INSTALL}`);
    for (const url of [carrierCallbackUrl(INSTALL).replace(/token=.*/, "token=x"), other]) {
      await expect(handleCarrierRates(checkout(url))).rejects.toMatchObject({ status: 404 });
    }
    expect(executeTariff).not.toHaveBeenCalled();
  });

  it("sends an error, so Shopify uses backup rates, when off, uninstalled or India Post fails", async () => {
    db.rows.shopify_app_installations = { organization_id: "org-1", status: "CONNECTED", checkout_rates: { ...on, enabled: false } };
    await expect(handleCarrierRates(checkout())).rejects.toMatchObject({ status: 404 });
    db.rows.shopify_app_installations = { organization_id: "org-1", status: "DISCONNECTED", checkout_rates: on };
    await expect(handleCarrierRates(checkout())).rejects.toMatchObject({ status: 404 });
    db.rows.shopify_app_installations = { organization_id: "org-1", status: "CONNECTED", checkout_rates: on };
    executeTariff.mockRejectedValue(new Error("down"));
    await expect(handleCarrierRates(checkout())).rejects.toMatchObject({ status: 503 });
    executeTariff.mockResolvedValue({ totalPrice: 50 });
    plan.features = [];
    await expect(handleCarrierRates(checkout())).rejects.toMatchObject({ status: 503 });
    plan.features = ["India Post booking"];
    env.indiaPostTariffQuotesEnabled = false;
    await expect(handleCarrierRates(checkout())).rejects.toMatchObject({ status: 503 });
  });
});

describe("settings", () => {
  it("opens for a store that hasn't granted the shipping permission yet", async () => {
    shopifyState([]);
    await expect(
      handleCheckoutRatesSettings(new Request("https://x/api"), "checkout-rates", ctx, shop)
    ).resolves.toMatchObject({ available: true, live: false, permissionGranted: false });
  });

  it("registers the store with Shopify, then saves", async () => {
    shopifyState(["write_shipping"]);
    await put(on);
    expect(sent("CheckoutRatesCreate")[0][3]).toEqual({
      input: expect.objectContaining({ callbackUrl: carrierCallbackUrl(INSTALL), active: true }),
    });
    expect(db.updates).toEqual([{ checkout_rates: on }]);
  });

  it("reuses its own carrier and ignores other apps'", async () => {
    shopifyState(["write_shipping"], [
      { id: "other", callbackUrl: null, active: true },
      { id: "mine", callbackUrl: carrierCallbackUrl(INSTALL), active: false },
    ]);
    await put(on);
    expect(sent("CheckoutRatesCreate")).toHaveLength(0);
    expect(sent("CheckoutRatesUpdate")[0][3]).toEqual({ input: expect.objectContaining({ id: "mine", active: true }) });
  });

  it("saves nothing without the Shopify permission or a finished setup", async () => {
    shopifyState([]);
    await expect(put(on)).rejects.toMatchObject({ status: 403 });
    shopifyState(["write_shipping"]);
    db.rows.india_post_connections = { ...db.rows.india_post_connections, default_length_cm: null };
    await expect(put(on)).rejects.toMatchObject({ status: 422 });
    expect(db.updates).toEqual([]);
  });

  it("explains the plan requirement when Shopify refuses, and stays off", async () => {
    shopifyState(["write_shipping"]);
    const state = graphql.getMockImplementation()!;
    graphql.mockImplementation(async (...args: unknown[]) =>
      String(args[2]).includes("CheckoutRatesCreate")
        ? { data: { carrierServiceCreate: { userErrors: [{ message: "Not on this plan." }] } } }
        : state(...args)
    );
    await expect(put(on)).rejects.toThrow(/Not on this plan\..*Advanced Shopify plan/);
    expect(db.updates).toEqual([]);
  });

  it("pauses the carrier when turned off", async () => {
    shopifyState(["write_shipping"], [{ id: "mine", callbackUrl: carrierCallbackUrl(INSTALL), active: true }]);
    await put({ ...on, enabled: false });
    expect(sent("CheckoutRatesPause")[0][3]).toEqual({ input: { id: "mine", active: false } });
    expect(db.updates).toEqual([{ checkout_rates: { ...on, enabled: false } }]);
  });

  it("needs the integrations permission", async () => {
    const viewer = { ...ctx, permissions: ["orders.read"] } as unknown as TenantContext;
    await expect(
      handleCheckoutRatesSettings(new Request("https://x/api"), "checkout-rates", viewer, shop)
    ).rejects.toMatchObject({ status: 403 });
  });
});
