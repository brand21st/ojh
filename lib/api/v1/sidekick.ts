import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { rateLimit } from "@/lib/security/rate-limit";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { cancelAction, confirmAction } from "@/modules/sidekick/actions/execute";
import { proposeTicket } from "@/modules/sidekick/direct-ticket";
import { sidekickEnabled } from "@/modules/sidekick/flag";
import { askSidekick } from "@/modules/sidekick/run";
import { getThread, listThreads, unreadCount } from "@/modules/sidekick/threads";

const ASK_LIMIT = 20;
const ASK_WINDOW_MS = 60_000;

function notFound(): never {
  throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Not found.");
}

/** An id from the path; anything but a uuid is simply not found. */
function idParam(value: string | undefined) {
  if (!value || !z.string().uuid().safeParse(value).success) notFound();
  return value;
}

async function jsonBody(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Request body must be JSON.");
  }
}

/**
 * Merchant Sidekick routes. Open to every member (v1-permissions: sidekick → no permission);
 * each action re-checks its own permission at propose and confirm time. Everything 404s while
 * SIDEKICK_ENABLED is off. sidekick_* tables are written with the service role, always scoped to
 * ctx.organizationId and ctx.userId; merchant data is read and changed with `supabase` (RLS).
 */
export async function handleSidekickRoutes(
  request: NextRequest,
  supabase: SupabaseClient,
  ctx: TenantContext,
  method: string,
  slugs: string[]
) {
  if (slugs[0] !== "sidekick") return null;
  if (!sidekickEnabled()) notFound();
  if (!hasAdminClient()) {
    throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Sidekick requires the service role.");
  }
  const admin = createAdminClient();
  const [, section, id, verb] = slugs;

  if (method === "GET") {
    if (section === "threads" && slugs.length === 2) return listThreads(admin, ctx);
    if (section === "threads" && slugs.length === 3) return getThread(admin, ctx, idParam(id));
    if (section === "unread" && slugs.length === 2) return unreadCount(admin, ctx);
    notFound();
  }

  if (method === "POST") {
    if ((section === "ask" || section === "tickets") && slugs.length === 2) {
      if (!rateLimit(`sidekick:${ctx.userId}`, ASK_LIMIT, ASK_WINDOW_MS).ok) {
        throw new AppError(ERROR_CODES.RATE_LIMITED, "Too many questions in a minute. Wait a moment and try again.");
      }
      const body = await jsonBody(request);
      return section === "ask" ? askSidekick({ supabase, admin }, ctx, body) : proposeTicket({ supabase, admin }, ctx, body);
    }
    if (section === "actions" && slugs.length === 4 && (verb === "confirm" || verb === "cancel")) {
      const actionId = idParam(id);
      return verb === "confirm"
        ? confirmAction({ supabase, admin }, ctx, actionId)
        : cancelAction({ supabase, admin }, ctx, actionId);
    }
  }
  notFound();
}
