import { createAdminClient } from "@/lib/supabase/admin";
import { isAiConnectEnabled } from "@/modules/ai-connect/flags";
import { handleMcpRequest } from "@/modules/ai-connect/mcp";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(request: Request) {
  if (!isAiConnectEnabled()) return new Response(null, { status: 404 });
  return handleMcpRequest(request, createAdminClient());
}

export { handle as GET, handle as POST, handle as DELETE };
