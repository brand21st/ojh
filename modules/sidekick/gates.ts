import type { SupabaseClient } from "@supabase/supabase-js";
import { can, type TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { permissionForTenantRoute } from "@/lib/api/v1-permissions";
import { assertPlanFeature, lockedFeatureForApi } from "@/modules/billing/entitlements";

/**
 * Sidekick calls dashboard services directly instead of going through dispatchTenantRoutes, so it
 * re-applies the same two route gates here, from the same sources, for the dashboard route the
 * tool or action stands in for: the member permission (permissionForTenantRoute) and the plan
 * feature (lockedFeatureForApi + assertPlanFeature). Nothing is re-implemented.
 */

function slugsOf(path: string) {
  return path.split("/").filter(Boolean);
}

/** The merchant-readable refusal when the plan lacks the route's feature, or null when allowed. */
export async function routePlanRefusal(
  supabase: SupabaseClient,
  tenant: Pick<TenantContext, "organizationId">,
  method: string,
  path: string
): Promise<string | null> {
  const feature = lockedFeatureForApi(method, path, slugsOf(path));
  if (!feature) return null;
  try {
    await assertPlanFeature(supabase, tenant.organizationId, feature);
    return null;
  } catch (error) {
    if (error instanceof AppError && error.code === ERROR_CODES.FORBIDDEN) return error.message;
    throw error;
  }
}

/** Whether the member has the permission the dashboard route requires (true when it needs none). */
export function routeAllowed(tenant: Pick<TenantContext, "permissions">, method: string, path: string) {
  const permission = permissionForTenantRoute(method, path, slugsOf(path));
  return !permission || can(tenant, permission);
}

export function noAccess(area: string) {
  return `You don't have access to ${area}. Ask your account owner.`;
}

export const BULK_NOT_ON_PLAN = "Bulk booking isn't on your plan. Upgrade on the Billing page to use it.";
