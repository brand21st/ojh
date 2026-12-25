import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { hasPublicProducts, organizationFromLink } from "@/modules/storefront/public";
import { storefrontPublicPath } from "@/modules/storefront/service";

export type StoreReady = { ok: true; workspace: string; storeName: string } | { ok: false; reason: "unpublished" | "no_products" };

/** A store address without an active link opens "not found" for shoppers, even when the store is published. */
async function opensForShoppers(admin: SupabaseClient, organizationId: string, workspace: string) {
  try {
    return (await organizationFromLink(admin, { kind: "path", workspace })) === organizationId;
  } catch (error) {
    if (error instanceof AppError && error.code === ERROR_CODES.RESOURCE_NOT_FOUND) return false;
    throw error;
  }
}

/** Whether customers can open the Mini Store and find something in it. Out-of-stock products count. */
export async function storeReady(admin: SupabaseClient, organizationId: string): Promise<StoreReady> {
  const [settings, organization, { workspace }] = await Promise.all([
    admin.from("storefront_settings").select("published, store_name").eq("organization_id", organizationId).maybeSingle(),
    admin.from("organizations").select("name").eq("id", organizationId).maybeSingle(),
    storefrontPublicPath(admin, organizationId),
  ]);
  const error = settings.error ?? organization.error;
  if (error) throw new Error(`The store could not be read: ${error.message}`);
  // No settings row means the store was never changed, and stores start published.
  if (settings.data?.published === false || !(await opensForShoppers(admin, organizationId, workspace))) {
    return { ok: false, reason: "unpublished" };
  }
  if (!(await hasPublicProducts(admin, organizationId))) return { ok: false, reason: "no_products" };
  return { ok: true, workspace, storeName: settings.data?.store_name || organization.data?.name || "Store" };
}
