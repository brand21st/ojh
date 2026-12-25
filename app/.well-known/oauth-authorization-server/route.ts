import { isAiConnectEnabled } from "@/modules/ai-connect/flags";
import { authorizationServerMetadata, metadataResponse } from "@/modules/ai-connect/oauth";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!isAiConnectEnabled()) return new Response(null, { status: 404 });
  return metadataResponse(authorizationServerMetadata());
}
