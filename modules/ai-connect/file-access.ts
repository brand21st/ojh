import type { SupabaseClient } from "@supabase/supabase-js";

export type FileAccess = { state: "open" } | { state: "switch"; workspaceName: string } | { state: "none" };

/** Whether a member can open a file link now. The download itself checks their role and plan again. */
export async function fileAccess(supabase: SupabaseClient, userId: string, organizationId: string): Promise<FileAccess> {
  const profile = await supabase.from("profiles").select("active_organization_id").eq("id", userId).maybeSingle();
  if (profile.error) throw new Error(`Could not read the profile: ${profile.error.message}`);
  if (profile.data?.active_organization_id === organizationId) return { state: "open" };

  const member = await supabase
    .from("organization_members")
    .select("status, organizations(name)")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .maybeSingle();
  if (member.error) throw new Error(`Could not read the membership: ${member.error.message}`);
  if (member.data?.status !== "ACTIVE") return { state: "none" };
  const organization = (Array.isArray(member.data.organizations) ? member.data.organizations[0] : member.data.organizations) as
    | { name?: string | null }
    | null
    | undefined;
  return { state: "switch", workspaceName: organization?.name ?? "the other workspace" };
}
