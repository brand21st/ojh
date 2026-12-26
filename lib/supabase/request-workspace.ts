import { cache } from "react";
import { getRequestAuthUser } from "@/lib/supabase/request-auth";

/** The workspace the signed-in member is using, looked up once for all layouts of a request. */
export const getRequestWorkspaceId = cache(async (): Promise<string | null> => {
  const { supabase, user } = await getRequestAuthUser();
  if (!user) return null;
  const { data } = await supabase.from("profiles").select("active_organization_id").eq("id", user.id).maybeSingle();
  return (data?.active_organization_id as string | null | undefined) ?? null;
});
