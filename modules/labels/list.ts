import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { TenantContext } from "@/lib/api/context";
import {
  DEFAULT_LABEL_TIMEZONE,
  normalizeLabelDatePreset,
  resolveIanaTimezone,
  resolveLabelDateBounds,
  type LabelDateFilterInput,
} from "@/modules/labels/date-range";
import { filterGroupedLabels, groupLabelsByShipment } from "@/modules/labels/group";
import { mapLabelRow } from "@/modules/labels/map";
import { ORDER_LIST_SORTS, type OrderListSort } from "@/modules/orders/schema";
import { ORDER_SOURCES, type OrderSource } from "@/types/domain";

const LABEL_LIST_SELECT =
  "id, status, created_at, kind, shipment_id, file_url, downloaded_at, shipments(barcode, tracking_number, orders(order_number, source)), print_jobs!print_jobs_label_id_fkey(id, status, error_message, created_at)";

export type LabelKindFilter = "ALL" | "INDIA_POST" | "MERCHANT" | "COMPLETE" | "INCOMPLETE";

export function normalizeLabelKindFilter(kind?: string | null): LabelKindFilter {
  const value = String(kind || "ALL").toUpperCase();
  if (value === "INDIA_POST" || value === "MERCHANT" || value === "COMPLETE" || value === "INCOMPLETE") {
    return value;
  }
  return "ALL";
}

export function normalizeLabelSourceFilter(source?: string | null): OrderSource | null {
  const value = String(source || "").toUpperCase();
  return (ORDER_SOURCES as readonly string[]).includes(value) ? (value as OrderSource) : null;
}

export function normalizeLabelDownloadedFilter(value?: string | null): "yes" | "no" | null {
  const downloaded = String(value || "").toLowerCase();
  if (downloaded === "yes" || downloaded === "no") return downloaded;
  return null;
}

export function resolveLabelListSort(sort?: string | null): OrderListSort | null {
  if (!sort) return null;
  return (ORDER_LIST_SORTS as readonly string[]).includes(sort) ? (sort as OrderListSort) : null;
}

export function matchesLabelKindFilter(hasIndia: boolean, hasMerchant: boolean, kind: LabelKindFilter) {
  if (kind === "INDIA_POST") return hasIndia;
  if (kind === "MERCHANT") return hasMerchant;
  if (kind === "COMPLETE") return hasIndia && hasMerchant;
  if (kind === "INCOMPLETE") return !hasIndia || !hasMerchant;
  return true;
}

type LabelGroupRow = {
  shipment_id: string;
  latest_at: string;
  total_count: number | string;
};

function sanitizeLabelSearch(value?: string | null) {
  const trimmed = String(value || "")
    .trim()
    .slice(0, 80)
    .replace(/[%\\]/g, "")
    .replace(/_/g, "\\_");
  return trimmed || null;
}

export async function loadOrganizationTimezone(supabase: SupabaseClient, organizationId: string) {
  const { data } = await supabase.from("organizations").select("timezone").eq("id", organizationId).maybeSingle();
  return resolveIanaTimezone((data as { timezone?: string | null } | null)?.timezone);
}

export async function getLabelDashboardCounts(supabase: SupabaseClient, ctx: TenantContext) {
  const timezone = await loadOrganizationTimezone(supabase, ctx.organizationId);
  const { data, error } = await supabase.rpc("label_dashboard_counts", {
    p_organization_id: ctx.organizationId,
    p_timezone: timezone,
  });
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  const row = (Array.isArray(data) ? data[0] : data) as
    | { total?: number | string; today?: number | string; yesterday?: number | string }
    | null;
  return {
    total: Number(row?.total ?? 0),
    today: Number(row?.today ?? 0),
    yesterday: Number(row?.yesterday ?? 0),
    timezone,
  };
}

export async function listGroupedLabels(
  supabase: SupabaseClient,
  ctx: TenantContext,
  query: {
    page: number;
    pageSize: number;
    kind?: string | null;
    q?: string | null;
    sort?: string | null;
    source?: string | null;
    downloaded?: string | null;
    /** Whose days the dates mean. The workspace's own when left out. */
    timezone?: string;
  } & LabelDateFilterInput
) {
  const page = Math.max(1, query.page || 1);
  const pageSize = Math.max(1, Math.min(query.pageSize || 20, 100));
  const kind = normalizeLabelKindFilter(query.kind);
  const search = sanitizeLabelSearch(query.q);
  const offset = (page - 1) * pageSize;
  const needsTimezone = normalizeLabelDatePreset(query.date) !== "all";
  const timezone =
    query.timezone ??
    (needsTimezone ? await loadOrganizationTimezone(supabase, ctx.organizationId) : DEFAULT_LABEL_TIMEZONE);
  const bounds = resolveLabelDateBounds(query, timezone);

  const sort = resolveLabelListSort(query.sort);
  const source = normalizeLabelSourceFilter(query.source);
  const downloaded = normalizeLabelDownloadedFilter(query.downloaded);
  const rpcArgs: Record<string, unknown> = {
    p_organization_id: ctx.organizationId,
    p_kind: kind,
    p_limit: pageSize,
    p_offset: offset,
  };
  if (search) rpcArgs.p_search = search;
  if (bounds?.fromIso) rpcArgs.p_from = bounds.fromIso;
  if (bounds?.toIso) rpcArgs.p_to = bounds.toIso;
  if (sort) rpcArgs.p_sort = sort;
  if (source) rpcArgs.p_source = source;
  if (downloaded) rpcArgs.p_downloaded = downloaded;
  const { data, error } = await supabase.rpc("label_shipment_groups", rpcArgs);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);

  const groups = (data ?? []) as LabelGroupRow[];
  let total = Number(groups[0]?.total_count ?? 0);
  if (!groups.length && offset > 0) {
    const probe = await supabase.rpc("label_shipment_groups", {
      ...rpcArgs,
      p_limit: 1,
      p_offset: 0,
    });
    if (probe.error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, probe.error.message);
    total = Number((probe.data as LabelGroupRow[] | null)?.[0]?.total_count ?? 0);
  }
  const shipmentIds = groups.map((row) => row.shipment_id).filter(Boolean);
  if (!shipmentIds.length) {
    return { items: [], page, pageSize, total };
  }

  const { data: rows, error: labelsError } = await supabase
    .from("labels")
    .select(LABEL_LIST_SELECT)
    .eq("organization_id", ctx.organizationId)
    .in("shipment_id", shipmentIds)
    .in("kind", ["INDIA_POST", "MERCHANT"]);
  if (labelsError) throw new AppError(ERROR_CODES.VALIDATION_ERROR, labelsError.message);

  const grouped = groupLabelsByShipment((rows ?? []).map((row) => mapLabelRow(row as Record<string, unknown>)));
  const filtered = filterGroupedLabels(grouped, kind);
  const byShipment = new Map(filtered.map((row) => [String(row.shipmentId || row.shipment_id), row]));
  const items = shipmentIds.map((id) => byShipment.get(id)).filter(Boolean);

  return {
    items,
    page,
    pageSize,
    total,
  };
}
