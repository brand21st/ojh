import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadReport } from "@/modules/ai-connect/reports/data";
import { reportFile } from "@/modules/ai-connect/reports/files";
import { parseReport, reportInfo } from "@/modules/ai-connect/reports/spec";
import { noAccess, routeAllowed, routePlanRefusal } from "@/modules/sidekick/gates";

/** GET ai-reports/{report}: the file behind an `export_report` link, made on opening. */
export async function handleAiReportRoutes(supabase: SupabaseClient, ctx: TenantContext, method: string, slugs: string[]) {
  if (slugs[0] !== "ai-reports" || method !== "GET" || slugs.length !== 2) return null;
  const report = parseReport(slugs[1]);
  if (!report) return null;
  const { path, area } = reportInfo(report.report).gate;
  if (!routeAllowed(ctx, "GET", path)) throw new AppError(ERROR_CODES.FORBIDDEN, noAccess(area));
  const refusal = await routePlanRefusal(supabase, ctx, "GET", path);
  if (refusal) throw new AppError(ERROR_CODES.FORBIDDEN, refusal);

  // Members cannot call the revenue function themselves; the check above stands in for it.
  const table = await loadReport(report.report === "revenue" ? createAdminClient() : supabase, ctx.organizationId, report);
  const file = await reportFile(report, table);
  return new NextResponse(new Uint8Array(file.bytes), {
    headers: {
      "Content-Type": file.type,
      "Content-Disposition": `attachment; filename="${file.name}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
