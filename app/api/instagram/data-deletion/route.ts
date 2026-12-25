import { NextResponse, type NextRequest } from "next/server";
import { publicAppOrigin } from "@/lib/auth/urls";
import { logError } from "@/lib/logger";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { deleteAccountData, readSignedRequest } from "@/modules/instagram/privacy";

export const dynamic = "force-dynamic";

/**
 * Meta calls this when an owner asks for deletion in the Instagram settings, and shows them the address and
 * code from the answer. Works while Instagram is switched off.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.INSTAGRAM_APP_SECRET?.trim();
  if (!secret || !hasAdminClient()) return NextResponse.json({ success: false }, { status: 503 });
  const signed = await readSignedRequest(request, secret);
  if (!signed) return NextResponse.json({ success: false }, { status: 401 });
  try {
    const code = await deleteAccountData(createAdminClient(), signed);
    return NextResponse.json({ url: `${publicAppOrigin()}/instagram-data?code=${code}`, confirmation_code: code });
  } catch (error) {
    logError("instagram.data_deletion_failed", { message: error instanceof Error ? error.message : "unknown" });
    return NextResponse.json({ success: false }, { status: 500 });
  }
}
