import { NextRequest, NextResponse } from "next/server";
import { apiRouteWithContext } from "@/lib/api/handler";
import { getLatestPrintAgentRelease, resolvePrintAgentDownloads } from "@/modules/print-agent/releases";

type RouteParams = { platform: string };

/** Stable download link: redirects to the current Windows or Mac installer. */
export const GET = apiRouteWithContext<RouteParams>(async (request: NextRequest, context) => {
  const { platform } = await context.params;
  if (platform !== "windows" && platform !== "mac") {
    return NextResponse.json({ error: "Unknown platform." }, { status: 404 });
  }
  const downloads = resolvePrintAgentDownloads(await getLatestPrintAgentRelease());
  const target = downloads[platform];
  const location = target
    ? new URL(target.url, request.url)
    : new URL(`/print-agent?unavailable=${platform}`, request.url);
  const response = NextResponse.redirect(location, 302);
  response.headers.set("Cache-Control", "public, max-age=300");
  return response;
});
