import { NextResponse, type NextRequest } from "next/server";
import { authorizeCron } from "@/lib/jobs/cron-auth";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { runInstagramSweep } from "@/modules/instagram/sweep";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Every minute, by scripts/instagram-cron.mjs. While Instagram is switched off it only deletes old data. */
export async function POST(request: NextRequest) {
  const auth = authorizeCron(request.headers);
  if (!auth.authorized) {
    return NextResponse.json({ success: false, message: auth.reason }, { status: 401 });
  }
  if (!hasAdminClient()) {
    return NextResponse.json({ success: false, message: "Service role is not configured." }, { status: 503 });
  }
  return NextResponse.json({ success: true, data: await runInstagramSweep(createAdminClient()) });
}
