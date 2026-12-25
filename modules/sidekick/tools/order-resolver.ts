import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { sanitizePostgrestValue } from "@/lib/api/filters";
import { bookingQueueEnabledFor } from "@/modules/booking-queue/flags";
import { canonicalOrderNumber, isUuid } from "@/modules/orders/order-number";
import { getOrder } from "@/modules/orders/service";
import type { SidekickCtx } from "@/modules/sidekick/context";

/**
 * Finds one of the merchant's orders from what the merchant typed: the order id, the full
 * number (SHOPCULT-1143) or the short visible number (1143). Shared by the read and propose
 * tools. Always scoped to ctx.tenant.organizationId through ctx.supabase.
 */

type Row = Record<string, unknown>;
type OrderCtx = Pick<SidekickCtx, "supabase" | "tenant"> & { fillImages?: boolean };
const NUMBER_SEARCH_LIMIT = 10;

export type ResolvedOrder = { order: Row } | { error: "Order not found" } | { error: "More than one order matches"; matches: string[] };

function isNotFound(error: unknown) {
  return error instanceof AppError && error.code === ERROR_CODES.RESOURCE_NOT_FOUND;
}

async function loadOrder(ctx: OrderCtx, key: string): Promise<Row | null> {
  try {
    return (await getOrder(ctx.supabase, ctx.tenant, key, { fillImages: ctx.fillImages })) as Row;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/**
 * A visible number such as "1143" for SHOPCULT-1143. The match is anchored in the query itself
 * (whole value, or ending in "-1143" / "#1143"), newest first, so a large org cannot push the
 * real order out of the result window. 1143 never resolves to 11430.
 */
export async function resolveOrderNumber(
  ctx: OrderCtx,
  input: string
): Promise<{ id: string } | { matches: string[] } | null> {
  const wanted = canonicalOrderNumber(input);
  const term = sanitizePostgrestValue(wanted);
  if (!term) return null;
  const filter = [
    `order_number.ilike.${term}`,
    `order_number.ilike.#${term}`,
    `order_number.ilike.%-${term}`,
    `order_number.ilike.%#${term}`,
    `source_order_id.ilike.${term}`,
    `source_order_id.ilike.#${term}`,
  ].join(",");
  const { data, error } = await ctx.supabase
    .from("orders")
    .select("id, order_number, source_order_id")
    .eq("organization_id", ctx.tenant.organizationId)
    .or(filter)
    .order("created_at", { ascending: false })
    .limit(NUMBER_SEARCH_LIMIT);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  const rows = (data ?? []) as Array<{ id: string; order_number: string | null; source_order_id: string | null }>;
  const exact = rows.filter(
    (row) => canonicalOrderNumber(row.order_number ?? "") === wanted || canonicalOrderNumber(row.source_order_id ?? "") === wanted
  );
  const suffix = rows.filter((row) => {
    const number = canonicalOrderNumber(row.order_number ?? "");
    return number.endsWith(`-${wanted}`) || number.endsWith(`#${wanted}`);
  });
  const candidates = exact.length ? exact : suffix;
  if (candidates.length === 1) return { id: String(candidates[0].id) };
  if (candidates.length > 1) return { matches: candidates.map((row) => String(row.order_number ?? row.id)).slice(0, 5) };
  return null;
}

/** The full order (getOrder shape) for an id or visible number, or why it could not be found. */
export async function resolveOrder(ctx: OrderCtx, input: string): Promise<ResolvedOrder> {
  const key = input.trim();
  let order = await loadOrder(ctx, key);
  if (!order && !isUuid(key)) {
    const resolved = await resolveOrderNumber(ctx, key);
    if (resolved && "matches" in resolved) return { error: "More than one order matches", matches: resolved.matches };
    if (resolved) order = await loadOrder(ctx, resolved.id);
  }
  return order ? { order } : { error: "Order not found" };
}

/** The order's latest booking queue item (state and last error), or null when the queue is off. */
export async function queueItemForOrder(ctx: OrderCtx, orderId: string) {
  if (!bookingQueueEnabledFor(ctx.tenant.organizationId)) return null;
  const { data, error } = await ctx.supabase
    .from("booking_queue_items")
    .select("id, state, last_error, last_error_code")
    .eq("organization_id", ctx.tenant.organizationId)
    .eq("order_id", orderId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  return (data as Row | null) ?? null;
}
