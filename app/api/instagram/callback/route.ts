import { NextResponse, type NextRequest } from "next/server";
import { requireTenant } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { publicAppOrigin } from "@/lib/auth/urls";
import { logError } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  INSTAGRAM_PAGE,
  INSTAGRAM_STATE_COOKIE,
  finishConnect,
  stateCookieOptions,
  type ConnectFailure,
} from "@/modules/instagram/connection";
import { isInstagramEnabled, isInstagramOpenForOrg } from "@/modules/instagram/flags";

type Outcome = "connected" | "cancelled" | "signed_out" | "not_allowed" | "failed" | ConnectFailure;

const notFound = () => new NextResponse("Not found", { status: 404 });

/** Every visit ends the login, so the cookie goes away and the same address cannot be used again. */
function backToPage(outcome: Outcome) {
  const response = NextResponse.redirect(`${publicAppOrigin()}${INSTAGRAM_PAGE}?instagram=${outcome}`);
  response.cookies.set(INSTAGRAM_STATE_COOKIE, "", { ...stateCookieOptions(), maxAge: 0 });
  return response;
}

function outcomeOf(error: unknown): Outcome {
  if (error instanceof AppError) {
    const reason = (error.details as { reason?: ConnectFailure } | undefined)?.reason;
    if (reason) return reason;
    if (error.code === ERROR_CODES.AUTH_REQUIRED) return "signed_out";
    if (error.code === ERROR_CODES.FORBIDDEN || error.code === ERROR_CODES.TENANT_ACCESS_DENIED) return "not_allowed";
  }
  logError("instagram.callback_failed", { message: error instanceof Error ? error.message : "unknown" });
  return "failed";
}

/** Instagram sends the seller's browser here after the login. */
export async function GET(request: NextRequest) {
  if (!isInstagramEnabled()) return notFound();
  const params = request.nextUrl.searchParams;
  try {
    const ctx = await requireTenant("integrations.manage");
    if (!isInstagramOpenForOrg(ctx.organizationId)) return notFound();
    const denied = params.get("error");
    if (denied) return backToPage(denied === "access_denied" ? "cancelled" : "login_failed");
    const code = params.get("code");
    if (!code) return backToPage("login_failed");
    await finishConnect(createAdminClient(), {
      ctx,
      state: params.get("state"),
      cookieState: request.cookies.get(INSTAGRAM_STATE_COOKIE)?.value,
      code,
    });
    return backToPage("connected");
  } catch (error) {
    return backToPage(outcomeOf(error));
  }
}
