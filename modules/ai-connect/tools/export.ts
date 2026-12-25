import { z } from "zod";
import { dateArg, dayCount, START_AFTER_END } from "@/modules/ai-connect/dates";
import { reportLink } from "@/modules/ai-connect/file-links";
import { countReport } from "@/modules/ai-connect/reports/data";
import { maxRows, PARCEL_STATUSES, REPORT_FORMATS, REPORT_NAMES, reportInfo, tooManyRows } from "@/modules/ai-connect/reports/spec";
import { defineAiTool } from "@/modules/ai-connect/tools/define";
import { noAccess, routeAllowed, routePlanRefusal } from "@/modules/sidekick/gates";
import { ORDER_STATUSES } from "@/types/domain";

export const exportReportTool = defineAiTool({
  name: "export_report",
  title: "Export a report",
  description:
    "A whole list as one PDF, Excel (xlsx) or CSV file, for Indian dates. Use this when the seller asks to export or download orders (by the date added to PostBus), booked parcels (by booking date), daily revenue, or a list of invoices (by invoice date; sales drafts have none and are left out). " +
    "Revenue is order value, not money received: its `Not COD` column includes part-paid and unpaid orders. " +
    "For the PDF of a single label, manifest or invoice use the list tools. Returns a link that opens in PostBus after signing in. Give the seller the link; you cannot open it.",
  input: z.object({
    report: z.enum(REPORT_NAMES),
    format: z.enum(REPORT_FORMATS),
    from: dateArg,
    to: dateArg,
    status: z
      .enum([...new Set([...ORDER_STATUSES, ...PARCEL_STATUSES])] as [string, ...string[]])
      .optional()
      .describe("Orders and parcels only. Leave out for every status"),
  }),
  // Each report has its own permission and plan, checked below.
  gate: null,
  run: async ({ db, tenant }, { report, format, from, to, status }) => {
    const info = reportInfo(report);
    if (!routeAllowed(tenant, "GET", info.gate.path)) return { error: noAccess(info.gate.area) };
    const refusal = await routePlanRefusal(db, tenant, "GET", info.gate.path);
    if (refusal) return { error: refusal };
    if (from > to) return { error: START_AFTER_END };
    if (info.maxDays && dayCount(from, to) > info.maxDays) return { error: `Choose ${info.maxDays} days or fewer.` };
    if (status && !info.statuses.includes(status)) {
      return { error: info.statuses.length ? `For ${report}, the status can be ${info.statuses.join(", ")}.` : `The ${report} report has no status filter.` };
    }
    const request = { report, format, from, to, status: status ?? null };
    const rows = await countReport(db, tenant.organizationId, request);
    if (!rows) return { error: `There are no ${info.label.toLowerCase()}${status ? ` with the status ${status}` : ""} for these dates.` };
    if (rows > maxRows(format)) return { error: tooManyRows(rows, format) };
    return { report: info.label, from, to, rows, format, download: reportLink(tenant.organizationId, request) };
  },
});
