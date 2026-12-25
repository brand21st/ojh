import { cache } from "react";
import { isTransientAuthClass } from "@/lib/auth/session/classify";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { effectivePermissions } from "@/lib/permissions/rbac";
import { getRequestAuthUser } from "@/lib/supabase/request-auth";
import type { MemberRole, Permission } from "@/types/domain";

export type TenantContext = {
  userId: string;
  email: string | null;
  fullName: string | null;
  organizationId: string;
  organizationName: string;
  role: MemberRole;
  permissions: Permission[];
};

/** The signed-in member in the workspace they are using, or in `workspaceId` when one is named. */
const resolveRequestTenant = cache(async (workspaceId?: string): Promise<TenantContext> => {
  const { supabase, user, classification } = await getRequestAuthUser();

  if (classification && isTransientAuthClass(classification)) {
    throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Authentication is temporarily unavailable. Try again shortly.");
  }

  if (!user) {
    throw new AppError(ERROR_CODES.AUTH_REQUIRED, "Please sign in to continue.");
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, email, full_name, active_organization_id")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    throw new AppError(ERROR_CODES.PROFILE_UNAVAILABLE, "Unable to load your profile.");
  }

  const organizationId = workspaceId ?? (profile?.active_organization_id as string | null);
  if (!organizationId) {
    throw new AppError(
      ERROR_CODES.TENANT_ACCESS_DENIED,
      "Select or create a workspace to continue."
    );
  }

  const { data: membership, error: memberError } = await supabase
    .from("organization_members")
    .select("role, status, extra_permissions, revoked_permissions, organizations(id, name)")
    .eq("organization_id", organizationId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (memberError || !membership) {
    throw new AppError(
      ERROR_CODES.TENANT_ACCESS_DENIED,
      "You do not have access to this workspace."
    );
  }

  if (membership.status === "SUSPENDED") {
    throw new AppError(
      ERROR_CODES.TENANT_ACCESS_DENIED,
      "Your access to this workspace is paused. Ask the workspace owner to turn it back on."
    );
  }

  const role = membership.role as MemberRole;
  const organization = Array.isArray(membership.organizations)
    ? membership.organizations[0]
    : membership.organizations;

  return {
    userId: user.id,
    email: profile?.email ?? user.email ?? null,
    fullName: profile?.full_name ?? null,
    organizationId,
    organizationName: organization?.name ?? "Workspace",
    role,
    permissions: effectivePermissions(role, {
      extra: membership.extra_permissions as string[] | null,
      revoked: membership.revoked_permissions as string[] | null,
    }),
  };
});

export async function requireTenant(permission?: Permission): Promise<TenantContext> {
  const ctx = await resolveRequestTenant();
  if (permission && !can(ctx, permission)) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "You do not have permission to perform this action."
    );
  }
  return ctx;
}

/** For links that name their workspace. The member must belong to it; the workspace they are using stays as it is. */
export const requireWorkspaceTenant = (workspaceId: string) => resolveRequestTenant(workspaceId);

/** Whether this member may do something: their role, plus per-member feature switches. */
export function can(ctx: Pick<TenantContext, "permissions">, permission: Permission) {
  return ctx.permissions.includes(permission);
}
