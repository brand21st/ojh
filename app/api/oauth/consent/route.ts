import { logError } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { getRequestAuthUser } from "@/lib/supabase/request-auth";
import { handleConsent } from "@/modules/ai-connect/consent";
import { isAiConnectEnabled } from "@/modules/ai-connect/flags";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isAiConnectEnabled()) return new Response(null, { status: 404 });
  try {
    const { user } = await getRequestAuthUser();
    return await handleConsent(request, { db: createAdminClient(), userId: user?.id ?? null });
  } catch (error) {
    logError("ai_connect.consent_failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: "PostBus could not finish connecting. Try again." }, { status: 503 });
  }
}
