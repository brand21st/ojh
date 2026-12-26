import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { authorizeCron } from "@/lib/jobs/cron-auth";
import { logError } from "@/lib/logger";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { sendDueOrderAlerts } from "@/modules/mobile/alerts";
import { createFcmSender, readServiceAccount } from "@/modules/mobile/fcm";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** New order alerts for the mobile app. Run every minute; orders that arrive together share one alert. */
export async function POST(request: NextRequest) {
  const auth = authorizeCron(request.headers);
  if (!auth.authorized) {
    return NextResponse.json({ success: false, message: auth.reason }, { status: 401 });
  }
  const account = readServiceAccount();
  if (!account || !hasAdminClient()) {
    return NextResponse.json({ success: true, data: { skipped: true } });
  }
  try {
    const data = await sendDueOrderAlerts(createAdminClient(), createFcmSender(account));
    return NextResponse.json({ success: true, data });
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown";
    logError("mobile_alerts.cron_failed", { message });
    return NextResponse.json({ success: false, message }, { status: 500 });
  }
}
