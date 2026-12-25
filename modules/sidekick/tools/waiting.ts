import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { SidekickCtx } from "@/modules/sidekick/context";
import { indianTime } from "@/modules/sidekick/indian-time";

const DAY_MS = 24 * 60 * 60 * 1000;
const DASHBOARD_DAYS = 30;

/** Orders waiting to be booked: status Ready, the count behind "Ready to ship" on the dashboard. */
async function countReady(ctx: SidekickCtx, range?: { from: string; to: string }) {
  let query = ctx.supabase
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", ctx.tenant.organizationId)
    .eq("status", "READY");
  if (range) query = query.gte("created_at", range.from).lte("created_at", range.to);
  const { count, error } = await query;
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message || "Could not count the orders.");
  return count ?? 0;
}

export const waitingOrdersTotal = (ctx: SidekickCtx) => countReady(ctx);

/** All dates, and the dashboard's default window so Sidekick and the dashboard show one number. */
export async function waitingOrders(ctx: SidekickCtx) {
  const now = Date.now();
  const indianDay = (time: number) => indianTime(new Date(time).toISOString())!.slice(0, 10);
  // The dashboard sends Indian dates and reads them as UTC days (rangeIso in modules/dashboard/service.ts).
  const range = {
    from: `${indianDay(now - (DASHBOARD_DAYS - 1) * DAY_MS)}T00:00:00.000Z`,
    to: `${indianDay(now)}T23:59:59.999Z`,
  };
  const [total, last30Days] = await Promise.all([countReady(ctx), countReady(ctx, range)]);
  return { total, last30Days };
}
