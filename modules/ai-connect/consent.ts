import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { logError } from "@/lib/logger";
import { authorizeRedirect, checkAuthorizeRequest } from "@/modules/ai-connect/oauth";
import { startConnection } from "@/modules/ai-connect/store";
import { listConnectableWorkspaces } from "@/modules/ai-connect/tenant";
import { aiConnectUrls } from "@/modules/ai-connect/urls";

const bodySchema = z.object({
  decision: z.enum(["allow", "cancel"]),
  organization_id: z.string().optional(),
  query: z.string().max(8192),
});

const refuse = (status: number, error: string) => Response.json({ error }, { status });
const sendTo = (redirect_to: string) => Response.json({ redirect_to }, { headers: { "Cache-Control": "no-store" } });

/** The seller's answer on the "Connect to PostBus" page. Nothing the page sends is trusted. */
export async function handleConsent(
  request: Request,
  { db, userId }: { db: SupabaseClient; userId: string | null }
): Promise<Response> {
  if (request.headers.get("origin") !== aiConnectUrls().issuer) return refuse(403, "This request must come from PostBus.");
  if (!userId) return refuse(401, "Please sign in to PostBus again, then retry.");

  const body = bodySchema.safeParse(await request.json().catch(() => null));
  const check = body.success ? checkAuthorizeRequest(new URLSearchParams(body.data.query)) : null;
  if (!body.success || !check?.ok) return refuse(400, "This request is not valid. Start again from the app.");

  const { client, state, codeChallenge } = check.request;
  if (body.data.decision === "cancel") return sendTo(authorizeRedirect(client, state, { error: "access_denied" }));

  const organizationId = body.data.organization_id;
  const workspaces = await listConnectableWorkspaces(db, userId);
  if (!organizationId || !workspaces.some((workspace) => workspace.id === organizationId)) {
    return refuse(403, "You cannot connect this workspace.");
  }

  const { connectionId, code } = await startConnection(db, { organizationId, userId, client, codeChallenge });
  const { error } = await db.from("audit_logs").insert({
    organization_id: organizationId,
    actor_id: userId,
    action: "ai_connection.created",
    entity_type: "ai_connection",
    entity_id: connectionId,
    after: { app: client.key },
  });
  if (error) logError("ai_connect.audit_failed", { connectionId, message: error.message });
  return sendTo(authorizeRedirect(client, state, { code }));
}
