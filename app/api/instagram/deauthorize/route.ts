import { NextResponse, type NextRequest } from "next/server";
import { logError } from "@/lib/logger";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { deauthorizeAccount, readSignedRequest } from "@/modules/instagram/privacy";

export const dynamic = "force-dynamic";

/** Meta calls this when an owner removes PostBus in the Instagram settings. Works while Instagram is switched off. */
export async function POST(request: NextRequest) {
  const secret = process.env.INSTAGRAM_APP_SECRET?.trim();
  if (!secret || !hasAdminClient()) return NextResponse.json({ success: false }, { status: 503 });
  const signed = await readSignedRequest(request, secret);
  if (!signed) return NextResponse.json({ success: false }, { status: 401 });
  try {
    await deauthorizeAccount(createAdminClient(), signed);
  } catch (error) {
    logError("instagram.deauthorize_failed", { message: error instanceof Error ? error.message : "unknown" });
    return NextResponse.json({ success: false }, { status: 500 });
  }
  return NextResponse.json({ success: true });
}
