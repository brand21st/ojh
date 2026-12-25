import { createAdminClient } from "@/lib/supabase/admin";
import { isAiConnectEnabled } from "@/modules/ai-connect/flags";
import { handleTokenRequest } from "@/modules/ai-connect/oauth";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isAiConnectEnabled()) return new Response(null, { status: 404 });
  return handleTokenRequest(request, createAdminClient());
}
