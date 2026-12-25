import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { SheetCell } from "@/lib/xlsx/write";
import { indiaRange, indiaTime } from "@/modules/ai-connect/dates";
import { customerSummary } from "@/modules/ai-connect/privacy";
import { maxRows, tooManyRows, type ReportRequest } from "@/modules/ai-connect/reports/spec";
import { sourceLabel } from "@/modules/dashboard/analytics";
import { indiaPostDisplayShipmentStatus } from "@/modules/india-post/booking-status";

/** The rows of each report. Every column is named: a customer's phone, email and address line are never read. */

type Row = Record<string, unknown>;
export type ReportColumn = { title: string; /** Share of the PDF page. */ width: number; number?: true };
export type ReportTable = { columns: ReportColumn[]; rows: SheetCell[][] };

/** The most rows one database answer holds. */
const PAGE = 1_000;

const PLACE = "city, state, pincode";
const CUSTOMER: ReportColumn[] = [
  { title: "Customer", width: 18 }, { title: "City", width: 12 }, { title: "State", width: 11 }, { title: "PIN code", width: 7 },
];

const first = (value: unknown) => (Array.isArray(value) ? value[0] : value) as Row | null | undefined;
const text = (value: unknown) => (typeof value === "string" ? value : null);
const time = (value: unknown) => indiaTime(value)?.slice(0, 16).replace("T", " ") ?? null;
const orderNumber = (row: Row) => text(first(row.orders)?.order_number);
const customer = (row: Row): SheetCell[] => {
  const { name, city, state, pincode } = customerSummary(row);
  return [name, city, state, pincode];
};

const SHORT_NAMES = new Set(["COD", "NDR", "RTO"]);
function words(value: unknown) {
  if (typeof value !== "string" || !value) return null;
  const [start, ...rest] = value.split("_");
  const begin = SHORT_NAMES.has(start) ? start : start[0] + start.slice(1).toLowerCase();
  return [begin, ...rest.map((word) => word.toLowerCase())].join(" ");
}

/** A parcel waits as "booked" until India Post moves it. A failed tracking lookup can mark one FAILED. */
const NOT_MOVED = ["BOOKED", "LABEL_PENDING", "LABEL_READY", "MANIFEST_PENDING", "MANIFEST_READY", "FAILED"];

type Source = { table: string; select: string; date: string; days?: true; columns: ReportColumn[]; row(row: Row): SheetCell[] };

const SOURCES: Record<Exclude<ReportRequest["report"], "revenue">, Source> = {
  orders: {
    table: "orders",
    select: `id, order_number, source, status, payment_status, total_amount, created_at, customers(name), shipping_address:addresses!shipping_address_id(name, ${PLACE})`,
    date: "created_at",
    columns: [
      { title: "Order number", width: 13 }, { title: "Date added", width: 11 }, { title: "Channel", width: 9 }, { title: "Status", width: 9 },
      { title: "Payment", width: 8 }, { title: "Amount (Rs)", width: 9, number: true }, ...CUSTOMER,
    ],
    row: (row) => [
      text(row.order_number), time(row.created_at), sourceLabel(String(row.source ?? "MANUAL")), words(row.status), words(row.payment_status),
      Number(row.total_amount ?? 0), ...customer(row),
    ],
  },
  parcels: {
    table: "shipments",
    select: `id, tracking_number, barcode, booked_at, status, operational_status, orders(order_number), customers(name), shipping_address:addresses!shipping_address_id(name, ${PLACE})`,
    date: "booked_at",
    columns: [
      { title: "Tracking number", width: 14 }, { title: "Order number", width: 13 }, { title: "Booked", width: 11 }, { title: "Status", width: 11 }, ...CUSTOMER,
    ],
    row: (row) => [
      text(row.tracking_number) ?? text(row.barcode), orderNumber(row), time(row.booked_at), words(indiaPostDisplayShipmentStatus(row)), ...customer(row),
    ],
  },
  "sales-invoices": {
    table: "sales_invoices",
    select: "id, invoice_number, document_kind, invoice_date, grand_total_paise, status, payment_status, orders(order_number)",
    date: "invoice_date",
    days: true,
    columns: [
      { title: "Invoice number", width: 18 }, { title: "Type", width: 12 }, { title: "Date", width: 12 }, { title: "Order number", width: 18 },
      { title: "Amount (Rs)", width: 12, number: true }, { title: "Status", width: 12 }, { title: "Payment", width: 12 },
    ],
    row: (row) => [
      text(row.invoice_number), words(row.document_kind), text(row.invoice_date), orderNumber(row), Number(row.grand_total_paise ?? 0) / 100,
      words(row.status), words(row.payment_status),
    ],
  },
  "shipping-invoices": {
    table: "shipping_invoices",
    select: "id, invoice_number, invoice_date, total_amount, status, orders(order_number)",
    date: "invoice_date",
    days: true,
    columns: [
      { title: "Invoice number", width: 22 }, { title: "Date", width: 14 }, { title: "Order number", width: 22 },
      { title: "Amount (Rs)", width: 14, number: true }, { title: "Status", width: 14 },
    ],
    row: (row) => [text(row.invoice_number), text(row.invoice_date), orderNumber(row), Number(row.total_amount ?? 0), words(row.status)],
  },
};

const REVENUE_COLUMNS: ReportColumn[] = [
  { title: "Date", width: 16 }, { title: "Channel", width: 20 }, { title: "Orders", width: 12, number: true },
  { title: "COD (Rs)", width: 16, number: true }, { title: "Not COD (Rs)", width: 16, number: true }, { title: "Total (Rs)", width: 16, number: true },
];

async function revenueRows(db: SupabaseClient, organizationId: string, { from, to }: ReportRequest): Promise<SheetCell[][]> {
  const { data, error } = await db.rpc("ai_connect_revenue", { p_organization_id: organizationId, p_from: from, p_to: to });
  if (error || !Array.isArray(data)) throw new Error(`Could not read revenue: ${error?.message ?? "no answer"}`);
  const lines = new Map<string, { day: string; source: string; orders: number; cod: number; prepaid: number }>();
  for (const group of data as { day: string; source: string; cod: boolean; orders: number; amount: number }[]) {
    const key = `${group.day} ${group.source}`;
    const line = lines.get(key) ?? { day: group.day, source: group.source, orders: 0, cod: 0, prepaid: 0 };
    line.orders += Number(group.orders);
    // In paise, so decimals do not drift.
    line[group.cod ? "cod" : "prepaid"] += Math.round(Number(group.amount) * 100);
    lines.set(key, line);
  }
  return [...lines.values()].map(({ day, source, orders, cod, prepaid }) => [
    day, sourceLabel(source), orders, cod / 100, prepaid / 100, (cod + prepaid) / 100,
  ]);
}

function rowsQuery(db: SupabaseClient, organizationId: string, request: ReportRequest, source: Source, countOnly = false) {
  const span = source.days ? request : indiaRange(request.from, request.to);
  let query = db
    .from(source.table)
    .select(countOnly ? "id" : source.select, countOnly ? { count: "exact", head: true } : undefined)
    .eq("organization_id", organizationId)
    .gte(source.date, span.from)
    .lte(source.date, span.to);
  if (request.status && request.report === "parcels" && request.status === "BOOKED") query = query.in("status", NOT_MOVED);
  else if (request.status) query = query.eq("status", request.status);
  return query;
}

/** How many rows the file would hold. */
export async function countReport(db: SupabaseClient, organizationId: string, request: ReportRequest) {
  if (request.report === "revenue") return (await revenueRows(db, organizationId, request)).length;
  const { count, error } = await rowsQuery(db, organizationId, request, SOURCES[request.report], true);
  if (error || count === null) throw new Error(`Could not count ${request.report}: ${error?.message ?? "no answer"}`);
  return count;
}

export async function loadReport(db: SupabaseClient, organizationId: string, request: ReportRequest): Promise<ReportTable> {
  const limit = maxRows(request.format);
  const refuse = () => new AppError(ERROR_CODES.VALIDATION_ERROR, tooManyRows(null, request.format));
  if (request.report === "revenue") {
    const rows = await revenueRows(db, organizationId, request);
    if (rows.length > limit) throw refuse();
    return { columns: REVENUE_COLUMNS, rows };
  }
  const source = SOURCES[request.report];
  const found: Row[] = [];
  for (;;) {
    let query = rowsQuery(db, organizationId, request, source);
    // Each page starts after the last row read, not at a row number: an order whose status changes meanwhile leaves the list and would shift the rest.
    const last = found.at(-1);
    if (last) query = query.gte(source.date, last[source.date]).or(`${source.date}.gt."${last[source.date]}",id.gt.${last.id}`);
    const { data, error } = await query.order(source.date).order("id").limit(PAGE);
    if (error) throw new Error(`Could not read ${request.report}: ${error.message}`);
    const page = (data ?? []) as unknown as Row[];
    found.push(...page);
    if (found.length > limit) throw refuse();
    if (page.length < PAGE) return { columns: source.columns, rows: found.map(source.row) };
  }
}
