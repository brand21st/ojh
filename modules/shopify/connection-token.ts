import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { decryptSecret } from "@/lib/security/crypto";
import { logError } from "@/lib/logger";
import { tokenNeedsRefresh, withShopRefreshLock } from "@/lib/shopify-app/token-exchange";
import {
  normalizeShopDomain,
  resolveShopifyAppCredentials,
  shopifyConnectionTokenPatch,
  shopifyOfflineGrantFromJson,
  type ShopifyCredentialRow,
} from "@/modules/shopify/oauth";

export type ShopifyConnectionTokenRow = ShopifyCredentialRow & {
  id?: string;
  organization_id?: string;
  shop_domain?: string | null;
  encrypted_access_token?: string | null;
  encrypted_refresh_token?: string | null;
  token_expires_at?: string | null;
};

function decryptToken(value?: string | null) {
  if (!value) return "";
  try {
    return decryptSecret(value);
  } catch {
    return "";
  }
}

async function persistConnectionTokens(row: ShopifyConnectionTokenRow, patch: Record<string, unknown>) {
  if (!row.id || !hasAdminClient()) return;
  let query = createAdminClient().from("shopify_connections").update(patch).eq("id", row.id);
  if (row.organization_id) query = query.eq("organization_id", row.organization_id);
  const { error } = await query;
  if (error) {
    logError("shopify.connection_token.persist_failed", {
      organizationId: row.organization_id,
      message: error.message,
    });
  }
}

async function refreshConnectionOfflineToken(row: ShopifyConnectionTokenRow) {
  const shop = row.shop_domain ? normalizeShopDomain(row.shop_domain) : "";
  const creds = resolveShopifyAppCredentials(row);
  const refreshToken = decryptToken(row.encrypted_refresh_token);
  if (!shop || !creds || !refreshToken) return null;

  const response = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });
  const json = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    refresh_token_expires_in?: number;
    scope?: string;
  };
  const tokens = response.ok ? shopifyOfflineGrantFromJson(json, creds.scopes) : null;
  if (!tokens) return null;

  const patch = { ...shopifyConnectionTokenPatch(tokens), last_error: null };
  await persistConnectionTokens(row, patch);
  Object.assign(row, patch);
  return tokens.accessToken;
}

/** Decrypts a custom-app Admin token, refreshing it when Shopify marked it expiring. */
export async function ensureShopifyConnectionOfflineToken(row?: ShopifyConnectionTokenRow | null) {
  if (!row?.encrypted_access_token) return null;
  const current = decryptToken(row.encrypted_access_token);
  if (!current) return null;
  if (!tokenNeedsRefresh(row.token_expires_at)) return current;

  const shop = row.shop_domain ? normalizeShopDomain(row.shop_domain) : "shop";
  return withShopRefreshLock(shop, async () => {
    if (!tokenNeedsRefresh(row.token_expires_at)) {
      return decryptToken(row.encrypted_access_token) || current;
    }
    const refreshed = await refreshConnectionOfflineToken(row);
    return refreshed || current;
  });
}
