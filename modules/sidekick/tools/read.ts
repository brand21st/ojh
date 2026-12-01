import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { orIlike } from "@/lib/api/filters";
import { getQuotaSnapshot } from "@/modules/billing/usage";
import { bookingQueueEnabledFor } from "@/modules/booking-queue/flags";
import { listQueueItems, queueSummary } from "@/modules/booking-queue/service";
import { listContracts } from "@/modules/india-post/contracts";
import { canonicalOrderNumber, isUuid } from "@/modules/orders/order-number";
import { getOrder } from "@/modules/orders/service";
import { searchHelp } from "@/modules/sidekick/help";
import { sidekickTool, type SidekickCtx } from "@/modules/sidekick/context";
import { NAV_LINKS, navigateTool } from "@/modules/sidekick/tools/navigate";
import { walletEnabled } from "@/modules/wallet/constants";
import { MICROS_PER_PAISA, toMicros } from "@/modules/wallet/money";
import { getWalletOverview, listWalletTransactions } from "@/modules/wallet/read";

/**
 * Read-only tools for Sidekick. Every read goes through ctx.supabase (the merchant's own request
 * client, so RLS applies) and takes the organization from ctx.tenant, never from tool arguments.
 * One exception: get_wallet uses ctx.admin, exactly as the dashboard's own wallet route does.
 * Results are compact: only the fields the model needs, never raw rows.
 */

const NO_ARGS = { type: "object", properties: {}, additionalProperties: false } as const;
const ORDER_NOT_FOUND = { error: "Order not found" } as const;
const ERROR_TEXT_MAX = 300;
const FIND_LIMIT_MAX = 20;
const NUMBER_SEARCH_LIMIT = 10;

/** find_orders status -> booking queue summary buckets (see QUEUE_SUMMARY_BUCKETS). */
const STATUS_BUCKETS = {
  failed: ["failed", "recovery"],
  ready: ["ready"],
  invalid: ["invalid"],
} as const;

type Row = Record<string, unknown>;

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!s) return null;
  return s.length > ERROR_TEXT_MAX ? `${s.slice(0, ERROR_TEXT_MAX)}…` : s;
}

function orderLink(id: string) {
  return `/dashboard/orders/${id}`;
}

function paise(micros: unknown): number {
  return Number(toMicros(micros) / MICROS_PER_PAISA);
}

function isNotFound(error: unknown) {
  return error instanceof AppError && error.code === ERROR_CODES.RESOURCE_NOT_FOUND;
}

async function loadOrder(ctx: SidekickCtx, key: string): Promise<Row | null> {
  try {
    return (await getOrder(ctx.supabase, ctx.tenant, key)) as Row;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/**
 * A visible number such as "1143" for VEYNCULT-1143: the orders page search (order_number or
 * source_order_id contains the term), scoped to the org. Only a whole match or a "-1143" / "#1143"
 * suffix counts, so 1143 never resolves to 11430.
 */
async function resolveOrderNumber(ctx: SidekickCtx, input: string): Promise<{ id: string } | { matches: string[] } | null> {
  const filter = orIlike(["order_number", "source_order_id"], input);
  if (!filter) return null;
  const { data, error } = await ctx.supabase
    .from("orders")
    .select("id, order_number, source_order_id")
    .eq("organization_id", ctx.tenant.organizationId)
    .or(filter)
    .limit(NUMBER_SEARCH_LIMIT);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  const wanted = canonicalOrderNumber(input);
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

async function queueItemForOrder(ctx: SidekickCtx, orderId: string) {
  if (!bookingQueueEnabledFor(ctx.tenant.organizationId)) return null;
  const { data, error } = await ctx.supabase
    .from("booking_queue_items")
    .select("state, last_error, last_error_code")
    .eq("organization_id", ctx.tenant.organizationId)
    .eq("order_id", orderId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  return (data as Row | null) ?? null;
}

async function getOrderSummary(ctx: SidekickCtx, input: string) {
  const key = input.trim();
  let order = await loadOrder(ctx, key);
  if (!order && !isUuid(key)) {
    const resolved = await resolveOrderNumber(ctx, key);
    if (resolved && "matches" in resolved) return { error: "More than one order matches", matches: resolved.matches };
    if (resolved) order = await loadOrder(ctx, resolved.id);
  }
  if (!order) return ORDER_NOT_FOUND;

  const id = String(order.id);
  const shipment = (order.shipment as Row | null) ?? null;
  const address = (order.shippingAddress as Row | null) ?? null;
  const queue = await queueItemForOrder(ctx, id);
  return {
    id,
    number: text(order.orderNumber ?? order.order_number),
    status: text(order.status),
    queueState: text(queue?.state),
    lastError: text(queue?.last_error) ?? text(shipment?.last_error),
    lastErrorCode: text(queue?.last_error_code) ?? text(shipment?.last_error_code),
    bookedAt: text(shipment?.booked_at),
    barcode: text(shipment?.barcode) ?? text(shipment?.tracking_number),
    address: {
      pincode: text(address?.pincode),
      city: text(address?.city),
      state: text(address?.state),
    },
    link: orderLink(id),
  };
}

/** Same reads as the India Post integration page (GET integrations/india-post), minus secrets. */
async function indiaPostSetup(ctx: SidekickCtx) {
  const org = ctx.tenant.organizationId;
  const { data: connection, error } = await ctx.supabase
    .from("india_post_connections")
    .select("status, encrypted_password, contract_id, pickup_office_id, pickup_dropoff_office_id")
    .eq("organization_id", org)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
  const row = (connection as Row | null) ?? null;
  const contracts = await listContracts(ctx.supabase, org);
  const queueOn = bookingQueueEnabledFor(org);
  const [quota, summary] = await Promise.all([getQuotaSnapshot(ctx.supabase, org), queueOn ? queueSummary(ctx.supabase, ctx.tenant) : null]);

  // Same predicate the India Post page uses for "logged in": saved password (hasPassword), or
  // status CONNECTED / PENDING. The ciphertext is only tested for presence and never returned.
  const connectionStatus = text(row?.status) ?? "NOT_CONNECTED";
  const connected = Boolean(row?.encrypted_password) || connectionStatus === "CONNECTED" || connectionStatus === "PENDING";
  const contractConfigured = contracts.some((contract) => Boolean(contract.contractId?.trim())) || Boolean(text(row?.contract_id));
  const pickupOfficeSet = Boolean(text(row?.pickup_office_id) || text(row?.pickup_dropoff_office_id));
  const readyToBook = summary?.counts?.ready ?? 0;
  const planShipmentsRemaining = quota.remaining ?? null;
  const settings = NAV_LINKS.india_post_settings.link;

  let nextStep: string;
  let link: string;
  if (!connected) {
    nextStep = "Log in to India Post with your customer ID and password on the India Post settings page.";
    link = settings;
  } else if (!contractConfigured) {
    nextStep = "Add your India Post contract ID on the India Post settings page.";
    link = settings;
  } else if (!pickupOfficeSet) {
    nextStep = "Choose your pickup post office on the India Post settings page.";
    link = settings;
  } else if (planShipmentsRemaining === 0) {
    nextStep = "Your plan has no orders left this period. Upgrade or wait for the next period on the Billing page.";
    link = NAV_LINKS.billing.link;
  } else if (queueOn && readyToBook > 0) {
    nextStep = `${readyToBook} order(s) are ready. Book them from Bulk Excel Booking.`;
    link = NAV_LINKS.booking_queue.link;
  } else {
    nextStep = "India Post is set up. Book orders from the Orders page.";
    link = NAV_LINKS.orders.link;
  }

  return {
    connected,
    connectionStatus,
    contractConfigured,
    pickupOfficeSet,
    bookingQueueEnabled: queueOn,
    readyToBook,
    planShipmentsRemaining,
    nextStep,
    link,
  };
}

/**
 * Wallet summary. Narrow exception to "read tools never use ctx.admin": the wallet_summary RPC is
 * granted to service_role only, and the dashboard's own read route does the same thing
 * (lib/api/v1/wallet.ts, GET wallet: getWalletOverview(createAdminClient(), ctx.organizationId),
 * open to any member). Always scoped to ctx.tenant.organizationId.
 */
async function walletSummary(ctx: SidekickCtx) {
  if (!walletEnabled()) return { enabled: false };
  const org = ctx.tenant.organizationId;
  let overview: Awaited<ReturnType<typeof getWalletOverview>>;
  try {
    overview = await getWalletOverview(ctx.admin, org);
  } catch (error) {
    if (isNotFound(error)) return { enabled: true, error: "Wallet is not set up yet." };
    throw error;
  }
  const transactions = await listWalletTransactions(ctx.admin, org, { page: 1, pageSize: 5 });
  return {
    enabled: true,
    status: overview.walletStatus,
    balancePaise: paise(overview.balanceMicros),
    availablePaise: paise(overview.availableMicros),
    reservedPaise: paise(overview.reservedMicros),
    monthSpendPaise: paise(overview.monthSpendMicros),
    monthWhatsappPaise: paise(overview.monthWhatsappMicros),
    monthAiPaise: paise(overview.monthAiMicros),
    monthRechargedPaise: paise(overview.monthRechargedMicros),
    lowBalance: overview.lowBalance,
    lowestOpenAlertPaise: overview.lowestOpenAlertMicros == null ? null : paise(overview.lowestOpenAlertMicros),
    lastRechargedAt: overview.lastRechargedAt,
    recent: transactions.entries.map((entry) => ({
      date: entry.date,
      label: entry.label,
      amountPaise: paise(entry.amountMicros),
      balanceAfterPaise: paise(entry.balanceAfterMicros),
    })),
  };
}

export const READ_TOOLS = {
  get_india_post_setup: sidekickTool({
    description:
      "India Post booking readiness: login connected, contract added, pickup office set, booking queue on, orders ready to book, plan orders left, and the next step with a link.",
    schema: z.object({}),
    parameters: NO_ARGS,
    run: (ctx) => indiaPostSetup(ctx),
  }),
  get_order: sidekickTool({
    description:
      "One order by its id or the number the merchant sees (e.g. VEYNCULT-1143 or 1143): status, booking queue state, last error, barcode, delivery pincode/city/state and a link.",
    schema: z.object({ order: z.string().trim().min(1).max(100) }),
    parameters: {
      type: "object",
      properties: { order: { type: "string", description: "Order id or visible order number" } },
      required: ["order"],
      additionalProperties: false,
    },
    run: (ctx, args) => getOrderSummary(ctx, args.order),
  }),
  find_orders: sidekickTool({
    description: "Orders in the booking queue, newest first, optionally only failed, ready or invalid ones (at most 20).",
    schema: z.object({
      status: z.enum(["failed", "ready", "invalid"]).optional(),
      limit: z.number().int().min(1).optional(),
    }),
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["failed", "ready", "invalid"] },
        limit: { type: "integer", minimum: 1, maximum: FIND_LIMIT_MAX },
      },
      additionalProperties: false,
    },
    run: async (ctx, args) => {
      const pageSize = Math.min(FIND_LIMIT_MAX, args.limit ?? 10);
      const result = await listQueueItems(ctx.supabase, ctx.tenant, {
        page: 1,
        pageSize,
        ...(args.status ? { states: [...STATUS_BUCKETS[args.status]] } : {}),
      });
      return {
        enabled: result.enabled,
        total: result.total,
        orders: result.items.map((item) => ({
          id: item.orderId,
          number: item.orderNumber,
          status: item.shipmentStatus,
          queueState: item.state,
          lastError: text(item.lastError),
          lastErrorCode: item.lastErrorCode,
          bookedAt: item.bookedAt,
          barcode: item.barcode,
          link: orderLink(item.orderId),
        })),
      };
    },
  }),
  get_booking_queue_summary: sidekickTool({
    description: "Booking queue counts by bucket (waiting approval, invalid, ready, processing, booked, failed, recovery, excluded), active runs and automation settings.",
    schema: z.object({}),
    parameters: NO_ARGS,
    run: (ctx) => queueSummary(ctx.supabase, ctx.tenant),
  }),
  get_wallet: sidekickTool({
    description: "Wallet status, balance and available amount, and the last 5 transactions. All amounts are integer paise.",
    schema: z.object({}),
    parameters: NO_ARGS,
    run: (ctx) => walletSummary(ctx),
  }),
  get_plan_usage: sidekickTool({
    description: "Subscription plan, orders used and left this billing period, period dates and whether booking is allowed.",
    schema: z.object({}),
    parameters: NO_ARGS,
    run: async (ctx) => {
      const quota = await getQuotaSnapshot(ctx.supabase, ctx.tenant.organizationId);
      return {
        status: quota.status,
        planName: quota.planName,
        ordersUsed: quota.ordersUsed,
        orderLimit: quota.orderLimit,
        remaining: quota.remaining,
        periodStart: quota.periodStart,
        periodEnd: quota.periodEnd,
        bookable: quota.bookable,
        coverageEnded: quota.coverageEnded,
      };
    },
  }),
  search_help: sidekickTool({
    description: "Search the PostBus help pages. Returns up to 3 pages with a short excerpt.",
    schema: z.object({ query: z.string().trim().min(1).max(200) }),
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
    run: async (_ctx, args) => ({ results: await searchHelp(args.query) }),
  }),
  navigate: navigateTool,
};
