import type { SupabaseClient } from "@supabase/supabase-js";
import { can, type TenantContext } from "@/lib/api/context";
import { effectivePermissions } from "@/lib/permissions/rbac";
import { isAiConnectOpenForOrg } from "@/modules/ai-connect/flags";
import { BLOCKED_ACCOUNT_STATUSES } from "@/modules/merchant-api/auth";
import type { MemberRole } from "@/types/domain";

/**
 * The member behind a connection, read with the service role because there is no browser session.
 * Loaded again on every request, so a role change or a removal applies to the next question.
 */

type MemberRow = {
  organization_id: string;
  role: MemberRole;
  status: string;
  extra_permissions: string[] | null;
  revoked_permissions: string[] | null;
};
type OrganizationRow = { id: string; name: string | null; account_status: string | null };

async function loadTenants(db: SupabaseClient, userId: string, organizationId?: string): Promise<TenantContext[]> {
  let query = db
    .from("organization_members")
    .select("organization_id, role, status, extra_permissions, revoked_permissions")
    .eq("user_id", userId);
  if (organizationId) query = query.eq("organization_id", organizationId);
  const members = await query;
  if (members.error) throw new Error(`Could not read workspace members: ${members.error.message}`);
  const active = (members.data as MemberRow[]).filter((row) => row.status === "ACTIVE");
  if (!active.length) return [];

  const organizations = await db
    .from("organizations")
    .select("id, name, account_status")
    .in("id", active.map((row) => row.organization_id));
  if (organizations.error) throw new Error(`Could not read workspaces: ${organizations.error.message}`);
  const usable = new Map(
    (organizations.data as OrganizationRow[])
      .filter((row) => !BLOCKED_ACCOUNT_STATUSES.has(String(row.account_status ?? "ACTIVE").toUpperCase()))
      .map((row) => [row.id, row])
  );

  return active.flatMap((row) => {
    const organization = usable.get(row.organization_id);
    if (!organization) return [];
    return {
      userId,
      email: null,
      fullName: null,
      organizationId: organization.id,
      organizationName: organization.name ?? "Workspace",
      role: row.role,
      permissions: effectivePermissions(row.role, { extra: row.extra_permissions, revoked: row.revoked_permissions }),
    };
  });
}

export async function loadAiTenant(db: SupabaseClient, userId: string, organizationId: string) {
  return (await loadTenants(db, userId, organizationId))[0] ?? null;
}

export async function listConnectableWorkspaces(db: SupabaseClient, userId: string) {
  return (await loadTenants(db, userId))
    .filter((tenant) => can(tenant, "orders.read") && isAiConnectOpenForOrg(tenant.organizationId))
    .map((tenant) => ({ id: tenant.organizationId, name: tenant.organizationName }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
