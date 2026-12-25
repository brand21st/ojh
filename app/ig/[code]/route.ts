import { NextResponse, type NextRequest } from "next/server";
import { publicAppOrigin } from "@/lib/auth/urls";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { openClick } from "@/modules/instagram/stats";

export const dynamic = "force-dynamic";

/** Next.js answers HEAD with this handler too. Browsers name a page they load ahead of a tap in one of these headers. */
function isTap({ method, headers }: NextRequest) {
  const purpose = ["sec-purpose", "purpose", "x-purpose", "x-moz"].map((name) => headers.get(name) ?? "").join(" ");
  return method === "GET" && !/prefetch|prerender|preview/i.test(purpose);
}

/** A Buy now link on an Instagram card. It has no on/off check: links already sent must keep opening the product. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const userAgent = isTap(request) ? request.headers.get("user-agent") : null;
  const url = hasAdminClient() ? await openClick(createAdminClient(), code, userAgent) : publicAppOrigin();
  return NextResponse.redirect(url, { status: 302, headers: { "cache-control": "no-store" } });
}
