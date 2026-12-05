import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "@/lib/security/crypto";

describe("Shopify custom-app offline token refresh", () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    vi.doUnmock("@/lib/supabase/admin");
  });

  it("returns the stored token when it is not near expiry", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { ensureShopifyConnectionOfflineToken } = await import("@/modules/shopify/connection-token");
    const row = {
      id: "conn-1",
      shop_domain: "demo.myshopify.com",
      encrypted_access_token: encryptSecret("shpat_live"),
      encrypted_refresh_token: encryptSecret("shpur_refresh"),
      token_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      client_id: "cid",
      encrypted_client_secret: encryptSecret("csecret"),
    };
    await expect(ensureShopifyConnectionOfflineToken(row)).resolves.toBe("shpat_live");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refreshes an expiring token and persists the new set", async () => {
    const updates: Record<string, unknown>[] = [];
    vi.doMock("@/lib/supabase/admin", () => ({
      hasAdminClient: () => true,
      createAdminClient: () => ({
        from: () => ({
          update: (values: Record<string, unknown>) => {
            updates.push(values);
            return {
              eq: () => ({
                eq: async () => ({ error: null }),
              }),
            };
          },
        }),
      }),
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              access_token: "shpat_new",
              refresh_token: "shpur_new",
              expires_in: 3600,
              refresh_token_expires_in: 7776000,
              scope: "write_orders",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
      )
    );
    vi.resetModules();
    const { ensureShopifyConnectionOfflineToken } = await import("@/modules/shopify/connection-token");
    const row = {
      id: "conn-1",
      organization_id: "org-1",
      shop_domain: "demo.myshopify.com",
      encrypted_access_token: encryptSecret("shpat_old"),
      encrypted_refresh_token: encryptSecret("shpur_old"),
      token_expires_at: new Date(Date.now() + 10_000).toISOString(),
      client_id: "cid",
      encrypted_client_secret: encryptSecret("csecret"),
    };
    await expect(ensureShopifyConnectionOfflineToken(row)).resolves.toBe("shpat_new");
    expect(updates[0]).toMatchObject({ scopes: "write_orders", last_error: null });
    expect(String(updates[0]?.encrypted_access_token ?? "")).not.toContain("shpat_new");
  });
});
