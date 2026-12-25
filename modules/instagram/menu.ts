import { logError } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { INSTAGRAM_PAGE } from "@/modules/instagram/connection";
import { isInstagramOpenForOrg } from "@/modules/instagram/flags";
import type { Permission } from "@/types/domain";

/** For the menu and the team page. Never throws: every dashboard page reads it. */
export async function instagramMenu(organizationId?: string | null): Promise<{ open: boolean; connected: boolean }> {
  if (!organizationId || !isInstagramOpenForOrg(organizationId)) return { open: false, connected: false };
  try {
    const { data, error } = await createAdminClient()
      .from("instagram_connections")
      .select("id")
      .eq("organization_id", organizationId)
      .in("status", ["CONNECTED", "RECONNECT_NEEDED"])
      .maybeSingle();
    if (error) throw new Error(error.code ?? "no code");
    return { open: true, connected: Boolean(data) };
  } catch (error) {
    logError("instagram.menu_failed", { organizationId, message: error instanceof Error ? error.message : "unknown" });
    return { open: true, connected: false };
  }
}

type Notice = { type?: string | null; entity_type?: string | null; entity_id?: string | null };

/** Where a click in the bell menu leads, or null for other notices and for members who cannot open the page. */
export function instagramNotificationHref(notice: Notice, ctx: { organizationId: string; permissions: Permission[] }): string | null {
  if (!notice.type?.startsWith("instagram.")) return null;
  if (!ctx.permissions.includes("instagram.chat") || !isInstagramOpenForOrg(ctx.organizationId)) return null;
  return notice.entity_type === "instagram_chat" && notice.entity_id
    ? `${INSTAGRAM_PAGE}?tab=chats&chat=${notice.entity_id}`
    : INSTAGRAM_PAGE;
}
