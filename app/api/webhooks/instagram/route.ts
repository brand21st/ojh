import { NextResponse, after, type NextRequest } from "next/server";
import { logError } from "@/lib/logger";
import { safeEqual } from "@/lib/security/crypto";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { parseJson } from "@/modules/instagram/client";
import { isInstagramEnabled } from "@/modules/instagram/flags";
import { processEvent } from "@/modules/instagram/process";
import { runDueReplies } from "@/modules/instagram/reply";
import { parseEvents, saveEvents, verifySignature } from "@/modules/instagram/webhook";

export const dynamic = "force-dynamic";

const answer = (status: number, message: string) => NextResponse.json({ success: status === 200, message }, { status });

/** Meta calls this once, when the address is entered in the app settings. */
export async function GET(request: NextRequest) {
  if (!isInstagramEnabled()) return answer(404, "Not found.");
  const params = request.nextUrl.searchParams;
  const expected = process.env.INSTAGRAM_VERIFY_TOKEN?.trim();
  if (!expected || params.get("hub.mode") !== "subscribe" || !safeEqual(params.get("hub.verify_token") ?? "", expected)) {
    return answer(403, "Wrong verify token.");
  }
  return new NextResponse(params.get("hub.challenge") ?? "", { headers: { "content-type": "text/plain" } });
}

/**
 * One address for every connected Instagram account. Meta sends an event again, for up to 36 hours,
 * unless it gets a 200. So: save first, answer, then do the work. The minute job picks up what is missed.
 */
export async function POST(request: NextRequest) {
  if (!isInstagramEnabled()) return answer(404, "Not found.");
  const secret = process.env.INSTAGRAM_APP_SECRET?.trim();
  if (!secret) return answer(503, "Instagram is not configured.");
  // Raw text: Meta signs the exact body it sent.
  const raw = await request.text();
  if (!verifySignature(raw, request.headers.get("x-hub-signature-256"), secret)) return answer(401, "Invalid signature.");
  if (!hasAdminClient()) return answer(503, "Server is not configured.");

  const body = parseJson(raw);
  if (!body) return answer(400, "Invalid JSON.");
  const admin = createAdminClient();
  let ids: string[];
  try {
    ids = await saveEvents(admin, parseEvents(body));
  } catch (error) {
    logError("instagram.webhook_save_failed", { message: error instanceof Error ? error.message : "unknown" });
    return answer(500, "Could not save the events.");
  }
  if (ids.length) {
    after(async () => {
      const chatIds = new Set<string>();
      for (const id of ids) {
        try {
          const chatId = await processEvent(admin, id);
          if (chatId) chatIds.add(chatId);
        } catch (error) {
          logError("instagram.event_claim_failed", { eventId: id, message: error instanceof Error ? error.message : "unknown" });
        }
      }
      // After all events, so several messages from one person get one answer.
      await runDueReplies(admin, chatIds);
    });
  }
  return answer(200, "ok");
}
