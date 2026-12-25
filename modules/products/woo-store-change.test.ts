/** WooCommerce links and stock pushes across connections, in memory. No store or database is contacted. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { memorySupabase } from "@/modules/autopack/memory-supabase.testkit";
import type { WooTransport } from "@/modules/woocommerce/client";

const mocks = vi.hoisted(() => ({ admin: null as unknown, wooRequest: vi.fn(), logError: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.admin }));
vi.mock("@/lib/logger", () => ({ logError: mocks.logError, logInfo: vi.fn(), logWarn: vi.fn() }));
vi.mock("@/lib/security/shared-rate-limit", () => ({ sharedRateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/security/outbound-url", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/security/outbound-url")>()),
  assertPublicHttpsUrl: async (raw: string) => ({ url: new URL(raw), addresses: [] }),
}));
vi.mock("@/modules/woocommerce/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/woocommerce/client")>()),
  wooRequest: mocks.wooRequest,
  verifyWooRead: async () => undefined,
  createWooWebhook: async () => 1,
  deleteWooWebhook: async () => undefined,
  getWooProductSettings: async () => [],
}));
vi.mock("@/modules/woocommerce/sync-job", () => ({ enqueueWooCommerceSync: async () => undefined }));
vi.mock("@/modules/sheets-crm/enqueue", () => ({ scheduleSheetsCrmEvent: () => undefined }));

import { wooClient } from "@/modules/products/store-import";
import { pushStockToStores } from "@/modules/products/store-sync";
import { completeWooAuthorization, connectWooManual, disconnectWoo, startWooAuthorization } from "@/modules/woocommerce/connect";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ctx = { organizationId: ORG, userId: "user", role: "OWNER", permissions: [] } as unknown as TenantContext;
const transport = (async () => { throw new Error("no network in tests"); }) as unknown as WooTransport;

let merchant: ReturnType<typeof memorySupabase>;
let admin: ReturnType<typeof memorySupabase>;

const link = (organization_id: string, source: string, external_variant_id: string) => ({
  organization_id, source, product_id: `${source}-${external_variant_id}`, external_product_id: external_variant_id.split("-")[0], external_variant_id,
});
const links = () => admin.rows("product_store_links").map((row) => `${row.organization_id === ORG ? "" : "other "}${row.source} ${row.external_variant_id}`);
const connect = (storeUrl: string) => connectWooManual(merchant.client, ctx, { storeUrl, consumerKey: "ck_test", consumerSecret: "cs_test" }, transport);
const disconnect = () => disconnectWoo(merchant.client, ctx, transport);
async function approve(storeUrl: string) {
  await startWooAuthorization(merchant.client, ctx, storeUrl);
  const state = String(merchant.rows("woocommerce_connections")[0].auth_state);
  await completeWooAuthorization(merchant.client, { userId: state, consumerKey: "ck_test", consumerSecret: "cs_test", permissions: "read_write" }, transport);
}
const skuOf55 = async () => (await (await wooClient(merchant.client, ORG)).itemsFor({ id: 55, name: "Mug", type: "simple" }))[0].sku;

beforeEach(() => {
  vi.clearAllMocks();
  merchant = memorySupabase();
  // Members can only read links, so the rows live where only the service role client sees them.
  admin = memorySupabase({
    product_store_links: [link(ORG, "woocommerce", "55"), link(ORG, "shopify", "9001"), link(OTHER_ORG, "woocommerce", "55")],
  });
  mocks.admin = admin.client;
});

const ALL = ["woocommerce 55", "shopify 9001", "other woocommerce 55"];
const CLEARED = ["shopify 9001", "other woocommerce 55"];

describe("WooCommerce links when the store changes", () => {
  it("forgets the old store's links when a different store connects with keys", async () => {
    await connect("https://old.example");
    await disconnect();
    expect(links()).toEqual(ALL);
    await connect("https://new.example");
    expect(links()).toEqual(CLEARED);
  });

  it("forgets the old store's links when a different store is approved in WooCommerce", async () => {
    await approve("https://old.example");
    await disconnect();
    await approve("https://new.example");
    expect(links()).toEqual(CLEARED);
  });

  it("keeps links when the same store reconnects, with or without www", async () => {
    await connect("https://old.example");
    await disconnect();
    await connect("https://old.example");
    await disconnect();
    await approve("https://www.old.example");
    expect(links()).toEqual(ALL);
  });

  it("keeps links when another store was started but never approved", async () => {
    await connect("https://old.example");
    await disconnect();
    await startWooAuthorization(merchant.client, ctx, "https://new.example");
    await connect("https://old.example");
    expect(links()).toEqual(ALL);
  });

  it("does not connect the new store when the old links could not be removed", async () => {
    await connect("https://old.example");
    await disconnect();
    mocks.admin = { from: () => ({ delete: () => ({ eq: () => ({ eq: async () => ({ error: { message: "down" } }) }) }) }) };
    await expect(connect("https://new.example")).rejects.toThrow();
    expect(merchant.rows("woocommerce_connections")[0].status).toBe("DISCONNECTED");
  });

  it("gives products without a SKU a different made-up SKU in each store", async () => {
    await connect("https://old.example");
    expect(await skuOf55()).toBe("WOO-55");
    await disconnect();
    await approve("https://new.example");
    const other = await skuOf55();
    expect(other).toMatch(/^WOO-.+-55$/);
    await disconnect();
    await connect("https://new.example");
    expect(await skuOf55()).toBe(other);
    await disconnect();
    await connect("https://old.example");
    expect(await skuOf55()).toBe("WOO-55");
  });

  it("keeps plain made-up SKUs when a mistyped address was tried before the first connection", async () => {
    await startWooAuthorization(merchant.client, ctx, "https://typo.example");
    await approve("https://old.example");
    expect(await skuOf55()).toBe("WOO-55");
  });
});

describe("pushing stock to WooCommerce", () => {
  const push = async (variantId: string, manageStock: boolean | "parent") => {
    await connect("https://old.example");
    admin.tables.woocommerce_connections = merchant.rows("woocommerce_connections");
    admin.tables.product_store_sync_settings = [{ organization_id: ORG, source: "woocommerce", enabled: true }];
    admin.tables.products = [{ organization_id: ORG, id: "p1", sku: "MUG", inventory_balances: { on_hand: 0 } }];
    admin.tables.product_store_links = [{ ...link(ORG, "woocommerce", variantId), product_id: "p1" }];
    mocks.wooRequest.mockImplementation(async (_creds: unknown, _path: string, init: { method?: string } = {}) => ({
      data: init.method === "PUT" ? {} : { manage_stock: manageStock }, headers: {},
    }));
    await pushStockToStores(ORG, ["p1"]);
    expect(mocks.logError).not.toHaveBeenCalled();
    return mocks.wooRequest.mock.calls.filter(([, , init]) => init?.method === "PUT").map(([, path, init]) => [path, init.body]);
  };

  it("leaves a product the store does not track alone", async () => {
    expect(await push("55", false)).toEqual([]);
  });

  it("leaves a variation the store does not track alone", async () => {
    expect(await push("55-7", false)).toEqual([]);
  });

  it("does not split stock that variations share through their parent", async () => {
    expect(await push("55-7", "parent")).toEqual([]);
  });

  it("writes the quantity of tracked items without touching the tracking setting", async () => {
    expect(await push("55", true)).toEqual([["/wp-json/wc/v3/products/55", { stock_quantity: 0 }]]);
    mocks.wooRequest.mockClear();
    expect(await push("55-7", true)).toEqual([["/wp-json/wc/v3/products/55/variations/7", { stock_quantity: 0 }]]);
  });
});
