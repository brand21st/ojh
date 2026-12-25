import { z } from "zod";
import { dateArg, indiaTime, indiaToday, START_AFTER_END } from "@/modules/ai-connect/dates";
import { fileLink } from "@/modules/ai-connect/file-links";
import { scrubText } from "@/modules/ai-connect/privacy";
import { defineAiTool } from "@/modules/ai-connect/tools/define";
import { getOrganizationEntitlements, showsStarterOfficialIndiaPostLabel } from "@/modules/billing/entitlements";
import { DEFAULT_LABEL_TIMEZONE } from "@/modules/labels/date-range";
import { listGroupedLabels } from "@/modules/labels/list";
import { MANIFEST_STATUSES } from "@/modules/manifests/schema";

/** Lists of files. These read the tables directly and name every column: the dashboard's own lists carry customer details, and its manifest list also tidies drafts, which a view-only tool must not do. */

type Row = Record<string, unknown>;

const PAGE_SIZE = 20;
const FIRST_DAY = "2020-01-01";
const LINK_NOTE = "Each file link opens in PostBus after signing in. Give the seller the link; you cannot open it.";
const NO_SUCH_PAGE = { error: "There is no such page." };
const ENTER_A_NUMBER = { error: "Enter an order or invoice number." };

const pageArg = z.number().int().min(1).max(10_000).default(1);
const range = (page: number) => [(page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1] as const;
const paging = (page: number, total: number) => ({ page, total, has_more: page * PAGE_SIZE < total });
/** A number to search for, null when it would match everything, undefined when none was given. */
const searchTerm = (value?: string) => {
  if (value === undefined) return undefined;
  const term = value.trim().replace(/^#+/, "");
  return /[\p{L}\p{N}]/u.test(term) ? term : null;
};
const orderNumberOf = (row: Row) => {
  const order = (Array.isArray(row.orders) ? row.orders[0] : row.orders) as Row | null | undefined;
  return order?.order_number ?? null;
};

export const listLabelsTool = defineAiTool({
  name: "list_labels",
  title: "List labels",
  description: `Parcels with labels, newest first, by Indian date or order number, with links to the label PDFs. ${LINK_NOTE}`,
  input: z.object({
    from: dateArg.optional(),
    to: dateArg.optional(),
    order_number: z.string().max(60).optional().describe("All or part of an order or tracking number"),
    page: pageArg,
  }),
  gate: { method: "GET", path: "labels", area: "labels" },
  run: async ({ db, tenant }, { from, to, order_number, page }) => {
    if (from && from > (to ?? indiaToday())) return { error: START_AFTER_END };
    const number = searchTerm(order_number);
    if (number === null) return ENTER_A_NUMBER;
    const [result, plan] = await Promise.all([
      listGroupedLabels(db, tenant, {
        page,
        pageSize: PAGE_SIZE,
        q: number,
        ...(from || to ? { date: "range", from: from ?? FIRST_DAY, to: to ?? indiaToday(), timezone: DEFAULT_LABEL_TIMEZONE } : {}),
      }),
      getOrganizationEntitlements(db, tenant.organizationId),
    ]);
    const official = showsStarterOfficialIndiaPostLabel({ slug: plan.planSlug, trial: plan.trial });
    return {
      ...paging(page, result.total),
      labels: (result.items as Row[]).map((row) => {
        // Both PDFs are made from the India Post label, so neither opens before that one is ready.
        const id = row.barcodeStatus === "READY" && row.barcode ? row.indiaPostLabelId : null;
        return {
          order_number: row.orderNumber ?? null,
          tracking_number: row.trackingNumber ?? null,
          created_at: indiaTime(row.createdAt),
          ready: Boolean(id),
          label: id ? fileLink(tenant.organizationId, "shipping-label", id) : null,
          ...(official ? { india_post_label: id ? fileLink(tenant.organizationId, "india-post-label", id) : null } : {}),
        };
      }),
    };
  },
});

export const listManifestsTool = defineAiTool({
  name: "list_manifests",
  title: "List manifests",
  description:
    `Manifests, newest first, by manifest date (Indian) or status, with links to the handover Excel, the India Post Excel, the PDF and the CSV. DRAFT is still open. ${LINK_NOTE}`,
  input: z.object({
    from: dateArg.optional(),
    to: dateArg.optional(),
    status: z.enum(MANIFEST_STATUSES).optional(),
    page: pageArg,
  }),
  gate: { method: "GET", path: "manifests", area: "manifests" },
  run: async ({ db, tenant }, { from, to, status, page }) => {
    if (from && to && from > to) return { error: START_AFTER_END };
    let query = db
      .from("manifests")
      .select("id, manifest_number, manifest_date, office_name, shipment_count, status", { count: "exact" })
      .eq("organization_id", tenant.organizationId);
    if (status) query = query.eq("status", status);
    if (from) query = query.gte("manifest_date", from);
    if (to) query = query.lte("manifest_date", to);
    const { data, count, error } = await query
      .order("manifest_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id")
      .range(...range(page));
    if (error?.code === "PGRST103") return NO_SUCH_PAGE;
    if (error) throw new Error(`Could not read manifests: ${error.message}`);
    return {
      ...paging(page, count ?? 0),
      manifests: ((data ?? []) as Row[]).map((row) => ({
        number: row.manifest_number ?? null,
        date: row.manifest_date ?? null,
        office: scrubText(row.office_name, 100),
        parcels: Number(row.shipment_count ?? 0),
        status: row.status,
        excel: fileLink(tenant.organizationId, "manifest-excel", row.id),
        india_post_excel: fileLink(tenant.organizationId, "manifest-india-post-excel", row.id),
        pdf: fileLink(tenant.organizationId, "manifest-pdf", row.id),
        csv: fileLink(tenant.organizationId, "manifest-csv", row.id),
      })),
    };
  },
});

const INVOICES = {
  sales: {
    table: "sales_invoices",
    columns: "id, invoice_number, invoice_date, status, document_kind, payment_status, grand_total_paise, orders(order_number)",
    kind: "sales-invoice",
    ready: ["ISSUED", "CANCELLED"],
  },
  shipping: {
    table: "shipping_invoices",
    columns: "id, invoice_number, invoice_date, status, total_amount, orders(order_number)",
    kind: "shipping-invoice",
    ready: ["GENERATED"],
  },
} as const;

export const listInvoicesTool = defineAiTool({
  name: "list_invoices",
  title: "List invoices",
  description:
    "Invoices, newest first, with amounts in rupees and links to the PDFs. `sales` are GST or commercial invoices and credit notes; `shipping` are the simple invoices made for booked parcels. " +
    `Dates are Indian invoice dates; a sales draft has none, so a date filter leaves drafts out. ${LINK_NOTE}`,
  input: z.object({
    kind: z.enum(["sales", "shipping"]),
    from: dateArg.optional(),
    to: dateArg.optional(),
    search: z.string().max(60).optional().describe("All or part of an invoice or order number"),
    page: pageArg,
  }),
  gate: { method: "GET", path: "invoices", area: "invoices" },
  run: async ({ db, tenant }, { kind, from, to, search, page }) => {
    if (from && to && from > to) return { error: START_AFTER_END };
    const number = searchTerm(search);
    if (number === null) return ENTER_A_NUMBER;
    const source = INVOICES[kind];
    let query = db.from(source.table).select(source.columns, { count: "exact" }).eq("organization_id", tenant.organizationId);
    if (from) query = query.gte("invoice_date", from);
    if (to) query = query.lte("invoice_date", to);
    if (number) {
      // Drops what would break the filter below. "_" stays: invoice prefixes may contain it.
      const term = number.replace(/[%,()*\\"\s]+/g, " ").trim();
      const orders = await db
        .from("orders")
        .select("id")
        .eq("organization_id", tenant.organizationId)
        .ilike("order_number", `%${term}%`)
        .order("created_at", { ascending: false })
        .limit(50);
      if (orders.error) throw new Error(`Could not search orders: ${orders.error.message}`);
      const ids = (orders.data as { id: string }[]).map((row) => row.id);
      query = query.or([`invoice_number.ilike.%${term}%`, ...(ids.length ? [`order_id.in.(${ids.join(",")})`] : [])].join(","));
    }
    const { data, count, error } = await query.order("created_at", { ascending: false }).order("id").range(...range(page));
    if (error?.code === "PGRST103") return NO_SUCH_PAGE;
    if (error) throw new Error(`Could not read invoices: ${error.message}`);
    return {
      ...paging(page, count ?? 0),
      invoices: ((data ?? []) as unknown as Row[]).map((row) => {
        const ready = (source.ready as readonly unknown[]).includes(row.status);
        return {
          number: row.invoice_number ?? null,
          ...(kind === "sales" ? { type: row.document_kind } : {}),
          date: row.invoice_date ?? null,
          order_number: orderNumberOf(row),
          amount: kind === "sales" ? Number(row.grand_total_paise) / 100 : Number(row.total_amount),
          status: row.status,
          ...(kind === "sales" ? { payment_status: row.payment_status } : {}),
          ready,
          pdf: ready ? fileLink(tenant.organizationId, source.kind, row.id) : null,
        };
      }),
    };
  },
});
