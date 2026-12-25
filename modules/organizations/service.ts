import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError, logInfo } from "@/lib/logger";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { provisionTrackingPage } from "@/modules/tracking-pages/service";
import { scheduleSheetsCrmEvent } from "@/modules/sheets-crm/enqueue";

type MembershipRow = {
  role: string;
  status?: string | null;
  organization_id: string;
  organizations:
    | { id: string; name: string; slug: string; created_at?: string }
    | { id: string; name: string; slug: string; created_at?: string }[]
    | null;
};

async function ensureTrackingPage(
  supabase: SupabaseClient,
  userId: string,
  organization: { id: string; name: string }
) {
  try {
    await provisionTrackingPage(supabase, {
      userId,
      organizationId: organization.id,
      organizationName: organization.name,
    });
  } catch (error) {
    logError("tracking_page.provision_failed", {
      organizationId: organization.id,
      message: error instanceof Error ? error.message : "Could not create the tracking URL.",
    });
  }
}

/** True when the user joined a workspace through an invite and no longer belongs to any. */
async function wasRemovedFromTeam(userId: string) {
  if (!hasAdminClient()) return false;
  try {
    const { data } = await createAdminClient()
      .from("organization_invites")
      .select("id")
      .eq("accepted_by", userId)
      .limit(1);
    return Boolean(data?.length);
  } catch {
    return false;
  }
}

function orgFromMembership(item: MembershipRow) {
  const org = Array.isArray(item.organizations) ? item.organizations[0] : item.organizations;
  return org ? { id: org.id, name: org.name, slug: org.slug, role: item.role } : null;
}

function defaultWorkspaceName(fullName?: string | null, email?: string | null) {
  const fromName = fullName?.trim();
  if (fromName && fromName.length >= 2) return fromName;
  const fromEmail = email?.split("@")[0]?.trim();
  if (fromEmail && fromEmail.length >= 2) return fromEmail;
  return "Workspace";
}

export async function listMemberships(supabase: SupabaseClient, userId: string) {
  const { data, error } = await supabase
    .from("organization_members")
    .select("role, status, organization_id, organizations(id, name, slug, created_at)")
    .eq("user_id", userId);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  return (data ?? []).sort((a, b) => {
    const left = Array.isArray(a.organizations) ? a.organizations[0] : a.organizations;
    const right = Array.isArray(b.organizations) ? b.organizations[0] : b.organizations;
    return String(left?.created_at ?? "").localeCompare(String(right?.created_at ?? ""));
  });
}

async function setActiveOrganization(supabase: SupabaseClient, userId: string, organizationId: string) {
  const { error } = await supabase
    .from("profiles")
    .update({ active_organization_id: organizationId })
    .eq("id", userId);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
}

export async function createOrganization(
  supabase: SupabaseClient,
  userId: string,
  name: string
) {
  const existing = await listMemberships(supabase, userId);
  if (existing[0]) {
    const org = orgFromMembership(existing[0]);
    if (org) await setActiveOrganization(supabase, userId, existing[0].organization_id);
    return org;
  }

  const { data: rpcOrg, error: rpcError } = await supabase.rpc(process.env.POSTBUS_AFFILIATES_ENABLED === "true" ? "affiliate_create_organization" : "create_organization_for_user", {
    p_name: name,
  });

  const org = Array.isArray(rpcOrg) ? rpcOrg[0] : rpcOrg;
  if (rpcError || !org) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      rpcError?.message || "Could not create workspace."
    );
  }

  logInfo("organization.created", { organizationId: org.id, userId });
  scheduleSheetsCrmEvent({
    eventType: "workspace.created",
    customerId: userId,
    organizationId: org.id,
  });
  await ensureTrackingPage(supabase, userId, { id: org.id, name: org.name ?? name });
  return org;
}

export async function switchOrganization(
  supabase: SupabaseClient,
  userId: string,
  organizationId: string
) {
  const { data: membership } = await supabase
    .from("organization_members")
    .select("id, status")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .maybeSingle();

  if (!membership || membership.status === "SUSPENDED") {
    throw new AppError(ERROR_CODES.TENANT_ACCESS_DENIED, "You do not have access to that workspace.");
  }

  await setActiveOrganization(supabase, userId, organizationId);
}

export async function ensureActiveWorkspace(
  supabase: SupabaseClient,
  userId: string,
  options?: {
    fullName?: string | null;
    email?: string | null;
    activeOrganizationId?: string | null;
    workspaceName?: string | null;
  }
) {
  let memberships = await listMemberships(supabase, userId);
  if (memberships.length === 0 && (await wasRemovedFromTeam(userId))) {
    // Staff who were removed from a team should not silently get an empty workspace of their own.
    throw new AppError(
      ERROR_CODES.TENANT_ACCESS_DENIED,
      "You were removed from your team's workspace. Ask the owner to invite you again."
    );
  }
  if (memberships.length === 0) {
    const named = options?.workspaceName?.trim();
    const created = await createOrganization(
      supabase,
      userId,
      named && named.length >= 2 ? named : defaultWorkspaceName(options?.fullName, options?.email)
    );
    memberships = await listMemberships(supabase, userId);
    if (created?.id) {
      void import("@/modules/vachat/signup-welcome")
        .then(({ enqueueSignupWelcome }) => enqueueSignupWelcome(userId, created.id))
        .catch((error) => {
          logError("vachat.signup_welcome.schedule_failed", {
            userId,
            organizationId: created.id,
            message: error instanceof Error ? error.message : "schedule",
          });
        });
    }
  }

  const active = memberships.filter((item) => (item.status ?? "ACTIVE") === "ACTIVE");
  const canonical =
    active.find((item) => item.organization_id === options?.activeOrganizationId) ??
    active[0] ??
    memberships.find((item) => item.organization_id === options?.activeOrganizationId) ??
    memberships[0];
  if (canonical && canonical.organization_id !== options?.activeOrganizationId) {
    await setActiveOrganization(supabase, userId, canonical.organization_id);
  }

  const current = canonical ? orgFromMembership(canonical) : null;
  if (current) {
    await ensureTrackingPage(supabase, userId, current);
  }

  return {
    memberships: canonical ? [canonical] : [],
    all: memberships
      .map((item) => {
        const org = orgFromMembership(item);
        return org ? { ...org, status: item.status ?? "ACTIVE" } : null;
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item)),
    current,
    role: canonical?.role ?? null,
    status: canonical?.status ?? "ACTIVE",
  };
}
