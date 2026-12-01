import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { TenantContext } from "@/lib/api/context";
import type { Permission } from "@/types/domain";
import { runTool } from "@/modules/agent-core/tools";

const mocks = vi.hoisted(() => ({
  getOrder: vi.fn(),
  evaluateOwnedBookingRetry: vi.fn(),
  bookingForceRetryEnabled: vi.fn(),
  walletEnabled: vi.fn(),
  loadRechargeLimits: vi.fn(),
  listQueueItems: vi.fn(),
  assertBookingQueueEnabled: vi.fn(),
  bookingQueueEnabledFor: vi.fn(),
  assertPlanFeature: vi.fn(),
}));

vi.mock("@/modules/orders/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/orders/service")>()),
  getOrder: mocks.getOrder,
}));
vi.mock("@/modules/booking-queue/service", () => ({
  listQueueItems: mocks.listQueueItems,
  assertBookingQueueEnabled: mocks.assertBookingQueueEnabled,
}));
vi.mock("@/modules/booking-queue/flags", () => ({ bookingQueueEnabledFor: mocks.bookingQueueEnabledFor }));
vi.mock("@/modules/india-post/booking-force-retry", () => ({
  FORCE_BOOK_ROLES: new Set(["OWNER", "ADMIN"]),
  FORCE_RETRY_BATCH_MAX: 25,
  evaluateOwnedBookingRetry: mocks.evaluateOwnedBookingRetry,
}));
vi.mock("@/modules/india-post/booking-recovery", () => ({ bookingForceRetryEnabled: mocks.bookingForceRetryEnabled }));
vi.mock("@/modules/wallet/constants", () => ({ walletEnabled: mocks.walletEnabled }));
vi.mock("@/modules/wallet/recharge", () => ({ loadRechargeLimits: mocks.loadRechargeLimits }));
vi.mock("@/modules/billing/entitlements", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/billing/entitlements")>()),
  assertPlanFeature: mocks.assertPlanFeature,
}));

import { ACTION_TOOLS } from "@/modules/sidekick/actions/propose";
import type { SidekickCtx } from "@/modules/sidekick/context";

const ORG = "11111111-1111-4111-8111-111111111111";
const ORDER_A = "22222222-2222-4222-8222-222222222222";
const ORDER_B = "33333333-3333-4333-8333-333333333333";
const ORDER_C = "44444444-4444-4444-8444-444444444444";
const THREAD = "55555555-5555-4555-8555-555555555555";

type Call = { table: string; method: string; args: unknown[] };

/** Chainable PostgREST stand-in: every call is recorded; awaiting gives the table's canned result. */
function fakeSupabase(results: Record<string, { data: unknown; error?: unknown }> = {}) {
  const calls: Call[] = [];
  const from = vi.fn((table: string) => {
    const result = { data: null, error: null, ...(results[table] ?? {}) };
    const chain: unknown = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "then") {
            return (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
              Promise.resolve(result).then(resolve, reject);
          }
          return (...args: unknown[]) => {
            calls.push({ table, method: String(prop), args });
            return chain;
          };
        },
      }
    );
    return chain;
  });
  const rpc = vi.fn((name: string, args: unknown) => {
    calls.push({ table: `rpc:${name}`, method: "rpc", args: [args] });
    return Promise.resolve({ data: null, error: null });
  });
  return { client: { from, rpc } as unknown as SupabaseClient, calls, from };
}

const WRITES = new Set(["insert", "update", "upsert", "delete"]);

function makeCtx(opts: { role?: string; permissions?: Permission[] } = {}) {
  const db = fakeSupabase();
  const admin = fakeSupabase({ sidekick_pending_actions: { data: { id: "action-1" } } });
  const tenant: TenantContext = {
    userId: "user-1",
    email: null,
    fullName: null,
    organizationId: ORG,
    organizationName: "Veyncult",
    role: (opts.role ?? "OWNER") as TenantContext["role"],
    permissions: opts.permissions ?? ["orders.write", "shipments.write", "org.billing"],
  };
  const ctx: SidekickCtx = { supabase: db.client, admin: admin.client, tenant, threadId: THREAD, page: { path: "/dashboard" } };
  return { ctx, db, admin };
}

function order(id: string, number: string, shipment: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
  return {
    id,
    orderNumber: number,
    source: "MANUAL",
    paymentStatus: "PAID",
    shipment,
    shipments: shipment ? [shipment] : [],
    shippingAddress: {
      line1: "12 MG Road",
      line2: null,
      city: "Kochi",
      state: "Kerala",
      pincode: "682001",
      country: "IN",
      name: "Asha",
      phone: "9876543210",
      address_validation_fingerprint: "fp-0123456789abcdef",
    },
    ...extra,
  };
}

function decision(shipmentId: string, eligible: boolean, reason = eligible ? "Booking can be retried." : "Booking in progress.") {
  return {
    eligible,
    action: eligible ? "SAFE_TO_REQUEUE" : "BOOKING_IN_PROGRESS",
    reason,
    shipmentId,
    requiresManualReview: false,
  };
}

async function call(ctx: SidekickCtx, name: string, args: unknown) {
  const out = await runTool(ACTION_TOOLS, ctx, name, JSON.stringify(args));
  return { ...out, value: out.result ? JSON.parse(out.result) : undefined };
}

function insertedRow(admin: ReturnType<typeof fakeSupabase>) {
  return admin.calls.find((c) => c.method === "insert")?.args[0] as Record<string, unknown> | undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.bookingForceRetryEnabled.mockReturnValue(true);
  mocks.walletEnabled.mockReturnValue(true);
  mocks.bookingQueueEnabledFor.mockReturnValue(true);
  mocks.assertBookingQueueEnabled.mockImplementation(() => undefined);
  mocks.assertPlanFeature.mockResolvedValue({ features: ["Bulk shipping tools"] });
  mocks.listQueueItems.mockImplementation(async (_s: unknown, _c: unknown, query: { page?: number }) =>
    (query.page ?? 1) === 1
      ? {
          enabled: true,
          total: 2,
          page: 1,
          pageSize: 100,
          items: [
            { id: "item-a", orderId: ORDER_A, orderNumber: "VEYNCULT-1", state: "READY_FOR_BOOKING", pincode: "682001" },
            { id: "item-x", orderId: "other-order", orderNumber: "VEYNCULT-9", state: "READY_FOR_BOOKING", pincode: "110001" },
          ],
        }
      : { enabled: true, total: 2, page: query.page, pageSize: 100, items: [] }
  );
  mocks.loadRechargeLimits.mockResolvedValue({
    presetsPaise: [50000],
    minPaise: 10000,
    maxPaise: 10000000,
    gstRateBps: 1800,
    placeOfSupply: "INTRA",
  });
  const orders: Record<string, unknown> = {
    [ORDER_A]: order(ORDER_A, "VEYNCULT-1", { id: "ship-a", status: "FAILED", last_error_code: "PRE_POST_TRANSIENT" }),
    [ORDER_B]: order(ORDER_B, "VEYNCULT-2", { id: "ship-b", status: "BOOKING", last_error_code: null }),
    [ORDER_C]: order(ORDER_C, "VEYNCULT-3", { id: "ship-c", status: "FAILED", last_error_code: "INVALID_CONTRACT" }),
  };
  mocks.getOrder.mockImplementation(async (_s: unknown, _c: unknown, id: string) => {
    if (orders[id]) return orders[id];
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");
  });
  mocks.evaluateOwnedBookingRetry.mockImplementation(async (_s: unknown, _org: string, shipmentId: string) =>
    decision(shipmentId, shipmentId !== "ship-b")
  );
});

describe("propose_retry_bookings", () => {
  it("retry refused for PACKER", async () => {
    const { ctx, admin } = makeCtx({ role: "PACKER", permissions: ["orders.write"] });

    const out = await call(ctx, "propose_retry_bookings", { orders: [ORDER_A] });

    expect(out.value).toEqual({ error: "Only the owner or an admin can retry bookings." });
    expect(mocks.evaluateOwnedBookingRetry).not.toHaveBeenCalled();
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("retry refused for ADMIN with orders.write revoked", async () => {
    const { ctx, admin } = makeCtx({ role: "ADMIN", permissions: ["shipments.write", "org.billing"] });

    const out = await call(ctx, "propose_retry_bookings", { orders: [ORDER_A] });

    expect(out.value).toEqual({ error: "You do not have permission to retry bookings." });
    expect(mocks.evaluateOwnedBookingRetry).not.toHaveBeenCalled();
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("retry refused without shipments.write", async () => {
    const { ctx, admin } = makeCtx({ role: "OWNER", permissions: ["orders.write", "org.billing"] });

    const out = await call(ctx, "propose_retry_bookings", { orders: [ORDER_A] });

    expect(out.value).toEqual({ error: "You do not have permission to retry bookings." });
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("retries at most 25 and skips the overflow", async () => {
    mocks.getOrder.mockImplementation(async (_s: unknown, _c: unknown, id: string) =>
      order(id, `VEYNCULT-${id}`, { id: `ship-${id}`, status: "FAILED", last_error_code: "PRE_POST_TRANSIENT" })
    );
    const { ctx, admin } = makeCtx();
    const ids = Array.from({ length: 27 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);

    const out = await call(ctx, "propose_retry_bookings", { orders: ids });

    expect(out.value.preview.items).toHaveLength(25);
    expect(out.value.preview.skipped).toEqual([
      { label: `VEYNCULT-${ids[25]}`, reason: "Too many at once — ask again for the rest" },
      { label: `VEYNCULT-${ids[26]}`, reason: "Too many at once — ask again for the rest" },
    ]);
    expect((insertedRow(admin)?.payload as { shipmentIds: string[] }).shipmentIds).toHaveLength(25);
  });

  it("is refused while retry booking is turned off", async () => {
    mocks.bookingForceRetryEnabled.mockReturnValue(false);
    const { ctx, admin } = makeCtx();

    const out = await call(ctx, "propose_retry_bookings", { orders: [ORDER_A] });

    expect(out.value.error).toBeTruthy();
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("retry splits eligible and skipped", async () => {
    const { ctx, admin } = makeCtx();

    const out = await call(ctx, "propose_retry_bookings", { orders: [ORDER_A, ORDER_B, ORDER_C, "VEYNCULT-404"] });

    expect(out.ok).toBe(true);
    expect(out.value.actionId).toBe("action-1");
    expect(mocks.evaluateOwnedBookingRetry).toHaveBeenCalledWith(ctx.supabase, ORG, "ship-a");
    expect(mocks.evaluateOwnedBookingRetry).toHaveBeenCalledWith(ctx.supabase, ORG, "ship-b");
    const preview = out.value.preview;
    expect(preview.items).toEqual([{ label: "VEYNCULT-1", detail: "Booking can be retried." }]);
    expect(preview.skipped).toEqual([
      { label: "VEYNCULT-2", reason: "Booking in progress." },
      { label: "VEYNCULT-3", reason: "Fix the order details first" },
      { label: "VEYNCULT-404", reason: "Order not found" },
    ]);
    const row = insertedRow(admin);
    expect(row).toMatchObject({
      organization_id: ORG,
      user_id: "user-1",
      thread_id: THREAD,
      kind: "retry_bookings",
      payload: { shipmentIds: ["ship-a"], orderIds: [ORDER_A] },
    });
    const expires = Date.parse(String(row?.expires_at));
    expect(expires - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(expires - Date.now()).toBeLessThanOrEqual(15 * 60_000);
  });

  it("does not store an action when nothing can be retried", async () => {
    const { ctx, admin } = makeCtx();

    const out = await call(ctx, "propose_retry_bookings", { orders: [ORDER_B] });

    expect(out.value.error).toBeTruthy();
    expect(out.value.skipped).toEqual([{ label: "VEYNCULT-2", reason: "Booking in progress." }]);
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("caps the list at 50 orders", async () => {
    const { ctx } = makeCtx();
    const out = await call(ctx, "propose_retry_bookings", { orders: Array.from({ length: 51 }, (_, i) => `X-${i}`) });
    expect(out.ok).toBe(false);
  });
});

describe("propose_book_ready_orders", () => {
  it("book ready refused without orders.write", async () => {
    const { ctx, admin } = makeCtx({ role: "VIEWER", permissions: [] });

    const out = await call(ctx, "propose_book_ready_orders", {});

    expect(out.value.error).toBeTruthy();
    expect(mocks.listQueueItems).not.toHaveBeenCalled();
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("book ready refused without shipments.write", async () => {
    const { ctx, admin } = makeCtx({ role: "ADMIN", permissions: ["orders.write"] as Permission[] });

    const out = await call(ctx, "propose_book_ready_orders", {});

    expect(out.value.error).toBe("You do not have permission to book orders.");
    expect(mocks.listQueueItems).not.toHaveBeenCalled();
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("is refused when the booking queue is off", async () => {
    mocks.assertBookingQueueEnabled.mockImplementation(() => {
      throw new AppError(ERROR_CODES.FORBIDDEN, "Bulk Booking queue is not enabled for this workspace yet.");
    });
    const { ctx, admin } = makeCtx();

    const out = await call(ctx, "propose_book_ready_orders", {});

    expect(out.value).toEqual({ error: "Bulk Booking queue is not enabled for this workspace yet." });
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("is refused with the dashboard's upgrade message when bulk booking is not on the plan", async () => {
    mocks.assertPlanFeature.mockRejectedValue(new AppError(ERROR_CODES.FORBIDDEN, "This feature is on a higher plan. Upgrade to continue."));
    const { ctx, db, admin } = makeCtx();

    const out = await call(ctx, "propose_book_ready_orders", {});

    expect(out.value).toEqual({ error: "This feature is on a higher plan. Upgrade to continue." });
    expect(mocks.assertPlanFeature).toHaveBeenCalledWith(db.client, ORG, "Bulk shipping tools");
    expect(mocks.listQueueItems).not.toHaveBeenCalled();
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("defaults to every ready item", async () => {
    const { ctx, admin } = makeCtx();

    const out = await call(ctx, "propose_book_ready_orders", {});

    expect(mocks.listQueueItems.mock.calls[0][2]).toMatchObject({ states: ["READY_FOR_BOOKING"], page: 1 });
    expect(out.value.preview.items.map((i: { label: string }) => i.label)).toEqual(["VEYNCULT-1", "VEYNCULT-9"]);
    expect(insertedRow(admin)).toMatchObject({ kind: "book_ready_orders", payload: { itemIds: ["item-a", "item-x"] } });
  });

  it("book ready lists ready items and skips non-ready", async () => {
    const { ctx, admin } = makeCtx();
    const queue: Record<string, { id: string; state: string } | null> = {
      [ORDER_A]: { id: "item-a", state: "READY_FOR_BOOKING" },
      [ORDER_B]: { id: "item-b", state: "INVALID" },
      [ORDER_C]: null,
    };
    const db = ctx.supabase as unknown as { from: ReturnType<typeof vi.fn> };
    const plain = fakeSupabase();
    db.from.mockImplementation((table: string) => {
      if (table !== "booking_queue_items") return plain.client.from(table);
      let orderId = "";
      const chain: unknown = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === "then") {
              return (resolve: (v: unknown) => unknown) => resolve({ data: queue[orderId] ?? null, error: null });
            }
            return (...args: unknown[]) => {
              if (prop === "eq" && args[0] === "order_id") orderId = String(args[1]);
              return chain;
            };
          },
        }
      );
      return chain;
    });

    const out = await call(ctx, "propose_book_ready_orders", { orders: [ORDER_A, ORDER_B, ORDER_C, "VEYNCULT-404"] });

    expect(mocks.listQueueItems).not.toHaveBeenCalled();
    expect(out.value.preview.items).toEqual([{ label: "VEYNCULT-1", detail: "Pincode 682001" }]);
    expect(out.value.preview.skipped).toEqual([
      { label: "VEYNCULT-2", reason: "Not ready to book (INVALID)" },
      { label: "VEYNCULT-3", reason: "Not in the booking queue" },
      { label: "VEYNCULT-404", reason: "Order not found" },
    ]);
    expect(insertedRow(admin)).toMatchObject({ kind: "book_ready_orders", payload: { itemIds: ["item-a"] } });
  });

  it("dedupes ready items by id across pages", async () => {
    mocks.listQueueItems.mockImplementation(async (_s: unknown, _c: unknown, query: { page?: number }) => ({
      enabled: true,
      total: 101,
      page: query.page,
      pageSize: 100,
      items:
        (query.page ?? 1) === 1
          ? Array.from({ length: 100 }, (_, i) => ({ id: `item-${i}`, orderId: `o-${i}`, orderNumber: `N-${i}`, pincode: null }))
          : [{ id: "item-99", orderId: "o-99", orderNumber: "N-99", pincode: null }],
    }));
    const { ctx, admin } = makeCtx();

    await call(ctx, "propose_book_ready_orders", {});

    expect(mocks.listQueueItems).toHaveBeenCalledTimes(2);
    expect((insertedRow(admin)?.payload as { itemIds: string[] }).itemIds).toHaveLength(100);
  });
});

describe("propose_fix_order_address", () => {
  it("fix address rejects 5-digit pincode", async () => {
    const { ctx, admin } = makeCtx();

    const out = await call(ctx, "propose_fix_order_address", { order: ORDER_A, pincode: "68200" });

    expect(out.ok).toBe(false);
    expect(mocks.getOrder).not.toHaveBeenCalled();
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("shows old -> new and stores the full validated address", async () => {
    const { ctx, admin } = makeCtx();

    const out = await call(ctx, "propose_fix_order_address", { order: ORDER_A, pincode: "682002", city: "Ernakulam" });

    expect(out.value.preview.items).toEqual([
      { label: "City", detail: "Kochi → Ernakulam" },
      { label: "Pincode", detail: "682001 → 682002" },
    ]);
    expect(insertedRow(admin)).toMatchObject({
      kind: "fix_order_address",
      payload: {
        orderId: ORDER_A,
        address: { line1: "12 MG Road", city: "Ernakulam", state: "Kerala", pincode: "682002", country: "IN" },
        expectedFingerprint: "fp-0123456789abcdef",
      },
    });
  });

  it("is refused without orders.write", async () => {
    const { ctx, admin } = makeCtx({ role: "VIEWER", permissions: [] });
    const out = await call(ctx, "propose_fix_order_address", { order: ORDER_A, pincode: "682002" });
    expect(out.value.error).toBeTruthy();
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("is refused once the shipment is booked", async () => {
    const { ctx, admin } = makeCtx();
    const out = await call(ctx, "propose_fix_order_address", { order: ORDER_B, pincode: "682002" });
    expect(out.value).toEqual({ error: "Address is locked after India Post booking." });
    expect(admin.from).not.toHaveBeenCalled();
  });
});

describe("propose_wallet_recharge", () => {
  it("recharge refused without org.billing", async () => {
    const { ctx, admin } = makeCtx({ role: "OPERATOR", permissions: ["orders.write"] });

    const out = await call(ctx, "propose_wallet_recharge", { amountRupees: 500 });

    expect(out.value).toEqual({ error: "Only members with billing access can recharge the wallet." });
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("quotes GST and stores amountPaise", async () => {
    const { ctx, admin } = makeCtx();

    const out = await call(ctx, "propose_wallet_recharge", { amountRupees: 1180 });

    expect(mocks.loadRechargeLimits).toHaveBeenCalledWith(ctx.admin);
    expect(out.value.preview.items).toEqual(
      expect.arrayContaining([
        { label: "You pay", detail: "₹1,180.00" },
        { label: "GST (18%)", detail: "₹180.00" },
        { label: "Wallet credit", detail: "₹1,000.00" },
      ])
    );
    expect(insertedRow(admin)).toMatchObject({ kind: "wallet_recharge", payload: { amountPaise: 118000 } });
  });

  it("rejects amounts outside the platform limits", async () => {
    mocks.loadRechargeLimits.mockResolvedValue({ presetsPaise: [], minPaise: 50000, maxPaise: 100000, gstRateBps: 1800, placeOfSupply: "INTRA" });
    const { ctx, admin } = makeCtx();
    const out = await call(ctx, "propose_wallet_recharge", { amountRupees: 200 });
    expect(out.value.error).toMatch(/Recharge between/);
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("rejects amounts outside 100-100000 rupees", async () => {
    const { ctx } = makeCtx();
    expect((await call(ctx, "propose_wallet_recharge", { amountRupees: 99 })).ok).toBe(false);
    expect((await call(ctx, "propose_wallet_recharge", { amountRupees: 100001 })).ok).toBe(false);
  });
});

describe("create_support_ticket", () => {
  it("any member can propose a ticket", async () => {
    const { ctx, admin } = makeCtx({ role: "PACKER", permissions: [] });
    const out = await call(ctx, "create_support_ticket", { summary: "Labels print blank since this morning." });
    expect(out.value.actionId).toBe("action-1");
    expect(insertedRow(admin)).toMatchObject({ kind: "create_ticket", payload: { summary: "Labels print blank since this morning." } });
  });

  it("rejects a too-short summary", async () => {
    const { ctx } = makeCtx();
    expect((await call(ctx, "create_support_ticket", { summary: "help" })).ok).toBe(false);
  });
});

describe("propose-only", () => {
  it("no merchant table is written", async () => {
    const { ctx, db, admin } = makeCtx();

    await call(ctx, "propose_retry_bookings", { orders: [ORDER_A, ORDER_B, ORDER_C] });
    await call(ctx, "propose_fix_order_address", { order: ORDER_A, line1: "14 MG Road" });
    await call(ctx, "propose_wallet_recharge", { amountRupees: 500 });
    await call(ctx, "propose_book_ready_orders", {});
    await call(ctx, "create_support_ticket", { summary: "Labels print blank since this morning." });

    expect(db.calls.filter((c) => WRITES.has(c.method) || c.method === "rpc")).toEqual([]);
    const adminWrites = admin.calls.filter((c) => WRITES.has(c.method) || c.method === "rpc");
    expect(adminWrites.length).toBe(5);
    expect(adminWrites.every((c) => c.table === "sidekick_pending_actions" && c.method === "insert")).toBe(true);
  });
});
