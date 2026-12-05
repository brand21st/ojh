import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { authorizeCron } from "@/lib/jobs/cron-auth";
import { logError } from "@/lib/logger";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { onboardingFlagOn } from "@/modules/onboarding/flag";
import { runOnboardingFollowups } from "@/modules/onboarding/followups";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Smart onboarding WhatsApp follow-ups. Run every 15 minutes. Sends only 09:00-20:00 IST, at most
 * once per workspace and rule, never to activated / opted-out / paused workspaces.
 */
export async function POST(request: NextRequest) {
  const auth = authorizeCron(request.headers);
  if (!auth.authorized) {
    return NextResponse.json({ success: false, message: auth.reason }, { status: 401 });
  }
  if (!onboardingFlagOn() || !hasAdminClient()) {
    return NextResponse.json({ success: true, data: { skipped: true } });
  }
  try {
    return NextResponse.json({ success: true, data: await runOnboardingFollowups(createAdminClient()) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown";
    logError("onboarding.cron_failed", { message });
    return NextResponse.json({ success: false, message }, { status: 500 });
  }
}
