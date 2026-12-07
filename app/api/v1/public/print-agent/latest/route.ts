import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/handler";
import { getLatestPrintAgentRelease, resolvePrintAgentDownloads } from "@/modules/print-agent/releases";

/** The Print Agent version the download buttons offer, with installer links and sizes. */
export const GET = apiRoute(async () => {
  const downloads = resolvePrintAgentDownloads(await getLatestPrintAgentRelease());
  return NextResponse.json(downloads, {
    headers: { "Cache-Control": "public, max-age=300, s-maxage=600" },
  });
});
