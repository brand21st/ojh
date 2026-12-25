import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { can, type TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { AI_CLIENTS, type AiClientKey } from "@/modules/ai-connect/clients";
import { isAiConnectOpenForOrg } from "@/modules/ai-connect/flags";
import { revokeConnection } from "@/modules/ai-connect/store";
import { aiConnectUrls } from "@/modules/ai-connect/urls";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Row = { id: string; user_id: string; client_key: AiClientKey; created_at: string; last_used_at: string | null };

function unwrap<T>(result: { data: unknown; error: { message: string } | null }): T {
  if (result.error) throw new Error(`AI connections could not be read: ${result.error.message}`);
  return result.data as T;
}

/**
 * The tables are closed to signed-in users, so this uses the service role: every query names the
 * workspace, and a member who cannot manage integrations sees and ends only their own connections.
 */
function liveConnections(db: SupabaseClient, ctx: TenantContext) {
  const query = db
    .from("ai_connections")
    .select("id, user_id, client_key, created_at, last_used_at")
    .eq("organization_id", ctx.organizationId)
    .gt("activated_at", "1970-01-01T00:00:00Z")
    .is("revoked_at", null);
  return can(ctx, "integrations.manage") ? query : query.eq("user_id", ctx.userId);
}

async function listConnections(db: SupabaseClient, ctx: TenantContext) {
  const rows = unwrap<Row[]>(await liveConnections(db, ctx).order("created_at", { ascending: false }).limit(200));
  const userIds = [...new Set(rows.map((row) => row.user_id))];
  const profiles = userIds.length
    ? unwrap<Array<{ id: string; full_name: string | null; email: string | null }>>(
        await db.from("profiles").select("id, full_name, email").in("id", userIds)
      )
    : [];
  const names = new Map(profiles.map((profile) => [profile.id, profile.full_name || profile.email]));
  // Closing a workspace stops new connections only: the member must still be able to end old ones.
  const enabled = isAiConnectOpenForOrg(ctx.organizationId);
  return {
    enabled,
    url: enabled ? aiConnectUrls().mcp : null,
    items: rows.map((row) => ({
      id: row.id,
      app: AI_CLIENTS.find((client) => client.key === row.client_key)?.name ?? row.client_key,
      member_name: names.get(row.user_id) || "Team member",
      created_at: row.created_at,
      last_used_at: row.last_used_at,
      mine: row.user_id === ctx.userId,
    })),
  };
}

async function endConnection(db: SupabaseClient, ctx: TenantContext, id: string) {
  const notFound = () => new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "This connection has already ended.");
  if (!UUID.test(id)) throw notFound();
  const row = unwrap<Row | null>(await liveConnections(db, ctx).eq("id", id).maybeSingle());
  if (!row || !(await revokeConnection(db, ctx.organizationId, id, ctx.userId))) throw notFound();
  const { error } = await db.from("audit_logs").insert({
    organization_id: ctx.organizationId,
    actor_id: ctx.userId,
    action: "ai_connection.revoked",
    entity_type: "ai_connection",
    entity_id: id,
    after: { app: row.client_key },
  });
  if (error) logError("ai_connect.audit_failed", { connectionId: id, message: error.message });
  return { id };
}

export async function handleAiConnectionRoutes(_request: NextRequest, ctx: TenantContext, method: string, slugs: string[]) {
  if (slugs[0] !== "ai-connections") return null;
  if (method === "GET" && slugs.length === 1) return listConnections(createAdminClient(), ctx);
  if (method === "DELETE" && slugs.length === 2) return endConnection(createAdminClient(), ctx, slugs[1]);
  return null;
}
