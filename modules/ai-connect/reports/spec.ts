import { dateArg, dayCount } from "@/modules/ai-connect/dates";
import { ORDER_STATUSES } from "@/types/domain";

/** A list a seller can ask an AI app for as one file. The whole request travels in the link's path. */

export const REPORT_FORMATS = ["pdf", "xlsx", "csv"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const PARCEL_STATUSES = ["BOOKED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "NDR", "RTO"] as const;

type Report = { label: string; gate: { path: string; area: string }; statuses: readonly string[]; maxDays?: number };

/** `gate` is the dashboard list whose permission and plan rules apply. */
export const REPORTS = {
  orders: { label: "Orders", gate: { path: "orders", area: "orders" }, statuses: ORDER_STATUSES },
  parcels: { label: "Parcels", gate: { path: "shipments", area: "shipments" }, statuses: PARCEL_STATUSES },
  revenue: { label: "Revenue", gate: { path: "dashboard/analytics", area: "analytics" }, statuses: [], maxDays: 366 },
  "sales-invoices": { label: "Sales invoices", gate: { path: "invoices", area: "invoices" }, statuses: [] },
  "shipping-invoices": { label: "Shipping invoices", gate: { path: "invoices", area: "invoices" }, statuses: [] },
} as const satisfies Record<string, Report>;

export type ReportName = keyof typeof REPORTS;
export const REPORT_NAMES = Object.keys(REPORTS) as [ReportName, ...ReportName[]];

export type ReportRequest = { report: ReportName; from: string; to: string; status: string | null; format: ReportFormat };

export const reportInfo = (name: ReportName): Report => REPORTS[name];

export const maxRows = (format: ReportFormat) => (format === "pdf" ? 1_000 : 10_000);

const ANY_STATUS = "all";
const statusSlug = (status: string) => status.toLowerCase().replaceAll("_", "-");

/** No dots or query: sign-in keeps the path only, and a path that looks like a file name may skip it. */
export const reportSlug = ({ report, from, to, status, format }: ReportRequest) =>
  [report, from, to, status ? statusSlug(status) : ANY_STATUS, format].join("_");

export function parseReport(slug: string): ReportRequest | null {
  const [report = "", from = "", to = "", statusPart = "", format = "", ...rest] = slug.split("_");
  if (rest.length || !Object.hasOwn(REPORTS, report) || !(REPORT_FORMATS as readonly string[]).includes(format)) return null;
  if (!dateArg.safeParse(from).success || !dateArg.safeParse(to).success || from > to) return null;
  const name = report as ReportName;
  const info = reportInfo(name);
  if (info.maxDays && dayCount(from, to) > info.maxDays) return null;
  const status = info.statuses.find((value) => statusSlug(value) === statusPart) ?? null;
  if (!status && statusPart !== ANY_STATUS) return null;
  return { report: name, from, to, status, format: format as ReportFormat };
}

export const reportLabel = ({ report, from, to }: ReportRequest) =>
  `${REPORTS[report].label}, ${from === to ? from : `${from} to ${to}`}`;

export const tooManyRows = (rows: number | null, format: ReportFormat) =>
  `${rows === null ? "This list has" : `This is ${rows.toLocaleString("en-IN")} rows,`} more than the ${maxRows(format).toLocaleString("en-IN")} a ${format === "pdf" ? "PDF" : "file"} can hold. Choose shorter dates${format === "pdf" ? ", Excel or CSV" : ""}.`;
