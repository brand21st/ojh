import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { TenantContext } from "@/lib/api/context";
import type { Permission } from "@/types/domain";

const mocks = vi.hoisted(() => ({
  evaluateOwnedBookingRetry: vi.fn(),
  forceRetryBookingBatch: vi.fn(),
  bookingForceRetryEnabled: vi.fn(),
  dispatchItems: vi.fn(),
  revalidateItems: vi.fn(),
  assertBookingQueueEnabled: vi.fn(),
  bookingQueueEnabledFor: vi.fn(),
  updateOrderShippingAddress: vi.fn(),
  walletEnabled: vi.fn(),
  assertPlanFeature: vi.fn(),
}));

vi.mock("@/modules/orders/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/orders/service")>()),
  updateOrderShippingAddress: mocks.updateOrderShippingAddress,
}));
vi.mock("@/modules/booking-queue/actions", () => ({
  QUEUE_ACTION_MAX_ITEMS: 5000,
  dispatchItems: mocks.dispatchItems,
  revalidateItems: mocks.revalidateItems,
}));
vi.mock("@/modules/booking-queue/service", () => ({
  listQueueItems: vi.fn(),
  assertBookingQueueEnabled: mocks.assertBookingQueueEnabled,
}));
vi.mock("@/modules/booking-queue/flags", () => ({
  bookingQueueEnabledFor: mocks.bookingQueueEnabledFor,
}));
vi.mock("@/modules/india-post/booking-force-retry", () => ({
  FORCE_BOOK_ROLES: new Set(["OWNER", "ADMIN"]),
  FORCE_RETRY_BATCH_MAX: 25,
  evaluateOwnedBookingRetry: mocks.evaluateOwnedBookingRetry,
  forceRetryBookingBatch: mocks.forceRetryBookingBatch,
}));
vi.mock("@/modules/india-post/booking-recovery", () => ({
  bookingForceRetryEnabled: mocks.bookingForceRetryEnabled,
}));
vi.mock("@/modules/wallet/constants", () => ({
  walletEnabled: mocks.walletEnabled,
}));
vi.mock("@/modules/wallet/recharge", () => ({ loadRechargeLimits: vi.fn() }));
vi.mock("@/modules/billing/entitlements", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/billing/entitlements")>()),
  assertPlanFeature: mocks.assertPlanFeature,
}));

import { cancelAction, confirmAction } from "@/modules/sidekick/actions/execute";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "99999999-9999-4999-8999-999999999999";
const USER = "66666666-6666-4666-8666-666666666666";
const OTHER_USER = "77777777-7777-4777-8777-777777777777";
const THREAD = "55555555-5555-4555-8555-555555555555";
const ACTION = "88888888-8888-4888-8888-888888888888";
const SHIP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SHIP_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ORDER_A = "22222222-2222-4222-8222-222222222222";

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

/**
 * In-memory PostgREST stand-in: select / insert / update with eq / neq / gt / lt / in / is
 * filters, so the compare-and-set claim really behaves like one. rpc results are canned.
 */
function memoryDb(tables: Record<string, Row[]> = {}, rpcs: Record<string, () => { data: unknown; error: unknown }> = {}) {
  const writes: Array<{ table: string; op: string; value: unknown }> = [];
  /** Updates whose patch matches this fail with a database error, this many times. */
  const failUpdates = { match: null as null | ((patch: Row) => boolean), times: 0 };
  let seq = 0;
  function from(table: string) {
    const rows = (tables[table] ??= []);
    const filters: Filter[] = [];
    let op: "select" | "update" | "insert" = "select";
    let patch: Row = {};
    let inserted: Row[] = [];
    let limit = Infinity;
    const run = () => {
      if (op === "insert") {
        for (const row of inserted) {
          if (table === "sidekick_tickets" && rows.some((r) => r.thread_id === row.thread_id)) {
            return {
              data: null,
              error: {
                code: "23505",
                message: "duplicate key value violates unique constraint",
              },
            };
          }
        }
        const created = inserted.map((row) => ({
          id: `row-${++seq}`,
          created_at: new Date().toISOString(),
          ...row,
        }));
        rows.push(...created);
        writes.push({ table, op, value: created });
        return { data: created, error: null };
      }
      if (op === "update" && failUpdates.times > 0 && failUpdates.match?.(patch)) {
        failUpdates.times -= 1;
        return { data: null, error: { message: "connection reset" } };
      }
      const hits = rows.filter((row) => filters.every((f) => f(row))).slice(0, limit);
      if (op === "update") {
        for (const row of hits) Object.assign(row, patch);
        if (hits.length) writes.push({ table, op, value: { ...patch } });
      }
      return { data: hits.map((row) => ({ ...row })), error: null };
    };
    const builder: Record<string, unknown> = {
      select: () => builder,
      insert: (value: Row | Row[]) => {
        op = "insert";
        inserted = Array.isArray(value) ? value : [value];
        return builder;
      },
      update: (value: Row) => {
        op = "update";
        patch = value;
        return builder;
      },
      eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), builder),
      neq: (col: string, v: unknown) => (filters.push((r) => r[col] !== v), builder),
      gt: (col: string, v: string) => (filters.push((r) => String(r[col]) > v), builder),
      lt: (col: string, v: string) => (filters.push((r) => String(r[col]) < v), builder),
      in: (col: string, v: unknown[]) => (filters.push((r) => v.includes(r[col])), builder),
      is: (col: string, v: unknown) => (filters.push((r) => (r[col] ?? null) === v), builder),
      order: () => builder,
      limit: (n: number) => ((limit = n), builder),
      maybeSingle: async () => {
        const out = run();
        return {
          data: (out.data as Row[] | null)?.[0] ?? null,
          error: out.error,
        };
      },
      single: async () => {
        const out = run();
        const row = (out.data as Row[] | null)?.[0] ?? null;
        return {
          data: row,
          error: out.error ?? (row ? null : { message: "no rows" }),
        };
      },
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    };
    return builder;
  }
  const rpc = vi.fn(async (name: string) => (rpcs[name] ? rpcs[name]() : { data: null, error: { message: "unknown rpc" } }));
  return {
    client: { from: vi.fn(from), rpc } as unknown as SupabaseClient,
    tables,
    writes,
    failUpdates,
    rpc,
  };
}

const ALL: Permission[] = ["orders.read", "orders.write", "shipments.read", "shipments.write", "org.billing"] as Permission[];

function tenantOf(
  opts: {
    userId?: string;
    org?: string;
    role?: string;
    permissions?: Permission[];
  } = {},
): TenantContext {
  return {
    userId: opts.userId ?? USER,
    email: null,
    fullName: null,
    organizationId: opts.org ?? ORG,
    organizationName: "Acme",
    role: (opts.role ?? "OWNER") as TenantContext["role"],
    permissions: opts.permissions ?? ALL,
  };
}

function actionRow(overrides: Row = {}): Row {
  return {
    id: ACTION,
    organization_id: ORG,
    user_id: USER,
    thread_id: THREAD,
    kind: "retry_bookings",
    payload: { shipmentIds: [SHIP_A, SHIP_B], orderIds: ["o1", "o2"] },
    preview: {
      title: "Retry India Post booking for 2 orders",
      items: [{ label: "#1001" }, { label: "#1002" }],
      skipped: [],
      confirmLabel: "Retry booking",
    },
    status: "pending",
    result: null,
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    decided_at: null,
    ...overrides,
  };
}

function setup(row: Row = actionRow(), extra: { shipments?: Row[]; queue?: Row[]; tickets?: Row[] } = {}) {
  let ticketSeq = 0;
  const admin = memoryDb(
    {
      sidekick_pending_actions: [row],
      sidekick_messages: [],
      sidekick_tickets: extra.tickets ?? [],
    },
    {
      next_sidekick_ticket_number: () => ({
        data: `PBS-2026-${String(++ticketSeq).padStart(4, "0")}`,
        error: null,
      }),
    },
  );
  const user = memoryDb({
    shipments: extra.shipments ?? [
      { id: SHIP_A, organization_id: ORG, last_error_code: "PROVIDER_TIMEOUT" },
      { id: SHIP_B, organization_id: ORG, last_error_code: null },
    ],
    booking_queue_items: extra.queue ?? [],
  });
  return {
    clients: { supabase: user.client, admin: admin.client },
    admin,
    user,
  };
}

function actionMessages(admin: ReturnType<typeof memoryDb>) {
  return (admin.tables.sidekick_messages ?? []).filter((m) => m.role === "action");
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as AppError;
  }
  throw new Error("expected a refusal");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.bookingForceRetryEnabled.mockReturnValue(true);
  mocks.walletEnabled.mockReturnValue(true);
  mocks.bookingQueueEnabledFor.mockReturnValue(true);
  mocks.assertBookingQueueEnabled.mockReturnValue(undefined);
  mocks.assertPlanFeature.mockResolvedValue({ features: ["Bulk shipping tools"] });
  mocks.evaluateOwnedBookingRetry.mockResolvedValue({
    eligible: true,
    action: "SAFE_TO_REQUEUE",
    reason: "Safe to retry",
  });
  mocks.forceRetryBookingBatch.mockImplementation(async (_s: unknown, _c: unknown, ids: string[]) => ({
    eligible: ids.length,
    scheduled: ids.length,
    alreadyProcessing: 0,
    needsReview: 0,
    failedValidation: 0,
    results: ids.map((shipmentId) => ({
      shipmentId,
      action: "SAFE_TO_REQUEUE",
      message: "Retry scheduled.",
    })),
  }));
});

describe("confirmAction", () => {
  it("confirm is idempotent: a second confirm returns the stored result and schedules nothing", async () => {
    const { clients, admin } = setup();
    const first = await confirmAction(clients, tenantOf(), ACTION);
    const second = await confirmAction(clients, tenantOf(), ACTION);

    expect(first.status).toBe("done");
    expect(first.result.applied).toEqual(["#1001", "#1002"]);
    expect(second).toEqual({ status: "done", result: first.result });
    expect(mocks.forceRetryBookingBatch).toHaveBeenCalledTimes(1);
    expect(mocks.forceRetryBookingBatch.mock.calls[0][2]).toEqual([SHIP_A, SHIP_B]);
    expect(admin.tables.sidekick_pending_actions[0]).toMatchObject({
      status: "done",
      result: first.result,
    });
    expect(actionMessages(admin)).toHaveLength(1);
    expect(actionMessages(admin)[0]).toMatchObject({
      organization_id: ORG,
      thread_id: THREAD,
      content: {
        actionId: ACTION,
        kind: "retry_bookings",
        status: "done",
        result: first.result,
      },
    });
  });

  it("runs the retry with the user-scoped client and the current tenant", async () => {
    const { clients, user } = setup();
    const tenant = tenantOf();
    await confirmAction(clients, tenant, ACTION);
    expect(mocks.forceRetryBookingBatch.mock.calls[0][0]).toBe(user.client);
    expect(mocks.forceRetryBookingBatch.mock.calls[0][1]).toBe(tenant);
    expect(mocks.evaluateOwnedBookingRetry).toHaveBeenCalledWith(user.client, ORG, SHIP_A);
  });

  it("rechecks state at confirm: a shipment that is now ineligible is skipped and not scheduled", async () => {
    mocks.evaluateOwnedBookingRetry.mockImplementation(async (_s: unknown, _o: unknown, id: string) =>
      id === SHIP_A
        ? {
            eligible: false,
            action: "ALREADY_BOOKED",
            reason: "Already booked with India Post.",
          }
        : {
            eligible: true,
            action: "SAFE_TO_REQUEUE",
            reason: "Safe to retry",
          },
    );
    const { clients } = setup();
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(mocks.forceRetryBookingBatch).toHaveBeenCalledTimes(1);
    expect(mocks.forceRetryBookingBatch.mock.calls[0][2]).toEqual([SHIP_B]);
    expect(out.result.applied).toEqual(["#1002"]);
    expect(out.result.skipped).toEqual([{ label: "#1001", reason: "Already booked with India Post." }]);
  });

  it("skips shipments whose error now needs the order fixed first", async () => {
    const { clients } = setup(actionRow(), {
      shipments: [
        {
          id: SHIP_A,
          organization_id: ORG,
          last_error_code: "INVALID_PINCODE",
        },
        { id: SHIP_B, organization_id: ORG, last_error_code: null },
      ],
    });
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(mocks.forceRetryBookingBatch.mock.calls[0][2]).toEqual([SHIP_B]);
    expect(out.result.skipped).toEqual([{ label: "#1001", reason: "Fix the order details first" }]);
  });

  it("batch results that were not scheduled go to skipped", async () => {
    mocks.forceRetryBookingBatch.mockResolvedValue({
      results: [
        {
          shipmentId: SHIP_A,
          action: "SAFE_TO_REQUEUE",
          message: "Retry scheduled.",
        },
        {
          shipmentId: SHIP_B,
          action: "INVALID_SHIPMENT",
          message: "Payment must be confirmed as Prepaid or COD before booking.",
        },
      ],
    });
    const { clients } = setup();
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out.status).toBe("done");
    expect(out.result.applied).toEqual(["#1001"]);
    expect(out.result.skipped).toEqual([
      {
        label: "#1002",
        reason: "Payment must be confirmed as Prepaid or COD before booking.",
      },
    ]);
  });

  it("chunks retries by FORCE_RETRY_BATCH_MAX", async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `ship-${i}`);
    const { clients } = setup(
      actionRow({
        payload: { shipmentIds: ids, orderIds: ids },
        preview: {
          title: "t",
          items: ids.map((id) => ({ label: id })),
          skipped: [],
          confirmLabel: "x",
        },
      }),
      {
        shipments: ids.map((id) => ({
          id,
          organization_id: ORG,
          last_error_code: null,
        })),
      },
    );
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(mocks.forceRetryBookingBatch).toHaveBeenCalledTimes(2);
    expect(mocks.forceRetryBookingBatch.mock.calls[0][2]).toHaveLength(25);
    expect(mocks.forceRetryBookingBatch.mock.calls[1][2]).toHaveLength(5);
    expect(out.result.applied).toHaveLength(30);
  });

  it("re-checks permission as of now: a demoted user's confirm fails and nothing runs", async () => {
    const { clients, admin } = setup();
    const out = await confirmAction(clients, tenantOf({ role: "PACKER" }), ACTION);
    expect(out.status).toBe("failed");
    expect(out.result.message).toBe("Only the owner or an admin can retry bookings.");
    expect(mocks.forceRetryBookingBatch).not.toHaveBeenCalled();
    expect(admin.tables.sidekick_pending_actions[0].status).toBe("failed");
  });

  it("a thrown executor error becomes failed, never left running", async () => {
    mocks.forceRetryBookingBatch.mockRejectedValue(new AppError(ERROR_CODES.FORBIDDEN, "Retry booking is turned off."));
    const { clients, admin } = setup();
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(admin.tables.sidekick_pending_actions[0].status).toBe("failed");
    expect(out.status).toBe("failed");
    expect(out.result.skipped.map((s) => s.reason)).toEqual(["Retry booking is turned off.", "Retry booking is turned off."]);
  });

  it("rejects other user's action", async () => {
    const { clients, admin } = setup(actionRow({ user_id: OTHER_USER }));
    const error = await refusal(confirmAction(clients, tenantOf(), ACTION));
    expect(error.code).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
    expect(admin.tables.sidekick_pending_actions[0].status).toBe("pending");
    expect(mocks.forceRetryBookingBatch).not.toHaveBeenCalled();
  });

  it("rejects another org's action for the same user", async () => {
    const { clients } = setup(actionRow({ organization_id: OTHER_ORG }));
    const error = await refusal(confirmAction(clients, tenantOf(), ACTION));
    expect(error.code).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
    expect(mocks.forceRetryBookingBatch).not.toHaveBeenCalled();
  });

  it("expired action refused and marked expired", async () => {
    const { clients, admin } = setup(actionRow({ expires_at: new Date(Date.now() - 1000).toISOString() }));
    const error = await refusal(confirmAction(clients, tenantOf(), ACTION));
    expect(error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(error.message).toBe("This suggestion expired. Ask Sidekick again.");
    expect(admin.tables.sidekick_pending_actions[0].status).toBe("expired");
    const again = await refusal(confirmAction(clients, tenantOf(), ACTION));
    expect(again.message).toBe("This suggestion expired. Ask Sidekick again.");
    expect(mocks.forceRetryBookingBatch).not.toHaveBeenCalled();
  });

  it("cancel then confirm is refused", async () => {
    const { clients, admin } = setup();
    expect(await cancelAction(clients, tenantOf(), ACTION)).toEqual({
      status: "cancelled",
    });
    const error = await refusal(confirmAction(clients, tenantOf(), ACTION));
    expect(error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(error.message).toBe("This suggestion was cancelled.");
    expect(mocks.forceRetryBookingBatch).not.toHaveBeenCalled();
    expect(actionMessages(admin)).toHaveLength(1);
    expect(actionMessages(admin)[0].content).toMatchObject({
      actionId: ACTION,
      status: "cancelled",
    });
  });

  it("an action already running reports Already in progress and runs nothing", async () => {
    const { clients } = setup(actionRow({ status: "running", decided_at: new Date().toISOString() }));
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out.status).toBe("running");
    expect(out.result.message).toBe("Already in progress");
    expect(mocks.forceRetryBookingBatch).not.toHaveBeenCalled();
  });

  it("a booking row running for 6 minutes is still in progress (30-minute threshold)", async () => {
    const { clients, admin } = setup(actionRow({ status: "running", decided_at: new Date(Date.now() - 6 * 60 * 1000).toISOString() }));
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out.status).toBe("running");
    expect(admin.tables.sidekick_pending_actions[0].status).toBe("running");
  });

  it("a non-booking row stuck in running for more than 5 minutes is reported as failed", async () => {
    const { clients, admin } = setup(
      actionRow({
        kind: "fix_order_address",
        status: "running",
        decided_at: new Date(Date.now() - 6 * 60 * 1000).toISOString(),
      }),
    );
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out.status).toBe("failed");
    expect(admin.tables.sidekick_pending_actions[0].status).toBe("failed");
    expect(mocks.updateOrderShippingAddress).not.toHaveBeenCalled();
  });

  it("a booking row stuck in running for more than 30 minutes is reported as failed", async () => {
    const { clients, admin } = setup(
      actionRow({
        status: "running",
        decided_at: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
      }),
    );
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out.status).toBe("failed");
    expect(admin.tables.sidekick_pending_actions[0].status).toBe("failed");
    expect(mocks.forceRetryBookingBatch).not.toHaveBeenCalled();
  });

  it("a failed final write is retried once", async () => {
    const { clients, admin } = setup();
    admin.failUpdates.match = (patch) => patch.status === "done";
    admin.failUpdates.times = 1;
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out.status).toBe("done");
    expect(admin.tables.sidekick_pending_actions[0]).toMatchObject({ status: "done", result: out.result });
    expect(actionMessages(admin)).toHaveLength(1);
  });

  it("when the final write keeps failing, the real outcome is still returned and the action message appended", async () => {
    const { clients, admin } = setup();
    admin.failUpdates.match = (patch) => patch.status === "done";
    admin.failUpdates.times = 5;
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out.status).toBe("done");
    expect(out.result.applied).toEqual(["#1001", "#1002"]);
    expect(mocks.forceRetryBookingBatch).toHaveBeenCalledTimes(1);
    expect(admin.failUpdates.times).toBe(3);
    expect(actionMessages(admin)).toHaveLength(1);
    expect(actionMessages(admin)[0].content).toMatchObject({ status: "done", result: out.result });
  });

  it("two concurrent confirms run the action once", async () => {
    const { clients } = setup();
    const [a, b] = await Promise.all([confirmAction(clients, tenantOf(), ACTION), confirmAction(clients, tenantOf(), ACTION)]);
    expect(mocks.forceRetryBookingBatch).toHaveBeenCalledTimes(1);
    expect([a.status, b.status].sort()).toEqual(["done", "running"]);
  });

  it("book_ready_orders dispatches with the action's idempotency key", async () => {
    mocks.dispatchItems.mockResolvedValue({
      runId: "run-1",
      replayed: false,
      dispatched: [{ itemId: "item-1", shipmentId: SHIP_A, jobId: "job-1" }],
      skipped: [{ itemId: "item-2", reason: "Not ready to book" }],
    });
    const { clients, user } = setup(
      actionRow({
        kind: "book_ready_orders",
        payload: { itemIds: ["item-1", "item-2"] },
        preview: {
          title: "Book 2",
          items: [{ label: "#1" }, { label: "#2" }],
          skipped: [],
          confirmLabel: "Book now",
        },
      }),
    );
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(mocks.dispatchItems).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchItems.mock.calls[0][0]).toBe(user.client);
    expect(mocks.dispatchItems.mock.calls[0][2]).toEqual({
      itemIds: ["item-1", "item-2"],
      idempotencyKey: `sidekick-${ACTION}`,
    });
    expect(out.status).toBe("done");
    expect(out.result.applied).toEqual(["#1"]);
    expect(out.result.skipped).toEqual([{ label: "#2", reason: "Not ready to book" }]);
  });

  it("book_ready_orders refused without shipments.write", async () => {
    const { clients } = setup(
      actionRow({
        kind: "book_ready_orders",
        payload: { itemIds: ["item-1"] },
      }),
    );
    const out = await confirmAction(clients, tenantOf({ permissions: ["orders.write"] as Permission[] }), ACTION);
    expect(out.status).toBe("failed");
    expect(mocks.dispatchItems).not.toHaveBeenCalled();
  });

  it("book_ready_orders fails with the upgrade message when bulk booking is no longer on the plan", async () => {
    mocks.assertPlanFeature.mockRejectedValue(new AppError(ERROR_CODES.FORBIDDEN, "This feature is on a higher plan. Upgrade to continue."));
    const { clients, user } = setup(actionRow({ kind: "book_ready_orders", payload: { itemIds: ["item-1"] } }));
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out.status).toBe("failed");
    expect(out.result.message).toBe("This feature is on a higher plan. Upgrade to continue.");
    expect(mocks.assertPlanFeature).toHaveBeenCalledWith(user.client, ORG, "Bulk shipping tools");
    expect(mocks.dispatchItems).not.toHaveBeenCalled();
  });

  it("fix_order_address saves the address but skips the re-check when bulk booking is not on the plan", async () => {
    mocks.assertPlanFeature.mockRejectedValue(new AppError(ERROR_CODES.FORBIDDEN, "This feature is on a higher plan. Upgrade to continue."));
    mocks.updateOrderShippingAddress.mockResolvedValue({});
    const { clients } = setup(
      actionRow({
        kind: "fix_order_address",
        payload: { orderId: ORDER_A, address: { line1: "12 MG Road", city: "Kochi", state: "Kerala", pincode: "682001", country: "IN" } },
        preview: { title: "Update the delivery address for #1001", items: [], skipped: [], confirmLabel: "Update address" },
      }),
      { queue: [{ id: "item-9", organization_id: ORG, order_id: ORDER_A, state: "INVALID" }] },
    );
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(mocks.updateOrderShippingAddress).toHaveBeenCalledTimes(1);
    expect(mocks.revalidateItems).not.toHaveBeenCalled();
    expect(out.status).toBe("done");
    expect(out.result.applied).toEqual(["#1001"]);
    expect(out.result.message).toBe(
      "Delivery address updated. Bulk booking isn't on your plan, so the booking queue did not check this order again."
    );
  });

  it("fix_order_address passes the stored fingerprint and revalidates the queue item", async () => {
    mocks.updateOrderShippingAddress.mockResolvedValue({});
    mocks.revalidateItems.mockResolvedValue({
      applied: ["item-9"],
      skipped: [],
    });
    const address = {
      line1: "12 MG Road",
      city: "Kochi",
      state: "Kerala",
      pincode: "682001",
      country: "IN",
    };
    const { clients, user } = setup(
      actionRow({
        kind: "fix_order_address",
        payload: {
          orderId: ORDER_A,
          address,
          expectedFingerprint: "f".repeat(32),
        },
        preview: {
          title: "Update the delivery address for #1001",
          items: [],
          skipped: [],
          confirmLabel: "Update address",
        },
      }),
      {
        queue: [
          {
            id: "item-9",
            organization_id: ORG,
            order_id: ORDER_A,
            state: "INVALID",
          },
        ],
      },
    );
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(mocks.updateOrderShippingAddress).toHaveBeenCalledWith(user.client, expect.anything(), ORDER_A, {
      ...address,
      expectedFingerprint: "f".repeat(32),
    });
    expect(mocks.revalidateItems).toHaveBeenCalledWith(user.client, expect.anything(), ["item-9"]);
    expect(out.status).toBe("done");
  });

  it("fix_order_address: a changed address is skipped", async () => {
    mocks.updateOrderShippingAddress.mockRejectedValue(
      new AppError(ERROR_CODES.CONFLICT, "This address was changed. Reload and review it again."),
    );
    const { clients } = setup(
      actionRow({
        kind: "fix_order_address",
        payload: {
          orderId: ORDER_A,
          address: { line1: "x" },
          expectedFingerprint: "f".repeat(32),
        },
        preview: {
          title: "Update the delivery address for #1001",
          items: [],
          skipped: [],
          confirmLabel: "Update address",
        },
      }),
    );
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out.status).toBe("failed");
    expect(out.result.skipped).toEqual([
      {
        label: "#1001",
        reason: "The address changed since Sidekick suggested this",
      },
    ]);
    expect(mocks.revalidateItems).not.toHaveBeenCalled();
  });

  it("wallet_recharge runs nothing on the server and returns the client effect", async () => {
    const { clients } = setup(actionRow({ kind: "wallet_recharge", payload: { amountPaise: 50000 } }));
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out).toMatchObject({
      status: "done",
      clientEffect: { openRecharge: { amountPaise: 50000 } },
    });
  });

  it("wallet_recharge refused without org.billing", async () => {
    const { clients } = setup(actionRow({ kind: "wallet_recharge", payload: { amountPaise: 50000 } }));
    const out = await confirmAction(clients, tenantOf({ permissions: ["orders.read"] as Permission[] }), ACTION);
    expect(out.status).toBe("failed");
    expect(out.clientEffect).toBeUndefined();
  });

  it("ticket gets PBS number", async () => {
    const page = { path: "/dashboard/orders" };
    const { clients, admin } = setup(
      actionRow({
        kind: "create_ticket",
        payload: { summary: "Labels print blank.", page },
      }),
    );
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out.status).toBe("done");
    expect(out.result.message).toBe("Ticket PBS-2026-0001 created. The PostBus team will reply here.");
    expect(admin.tables.sidekick_tickets).toHaveLength(1);
    expect(admin.tables.sidekick_tickets[0]).toMatchObject({
      organization_id: ORG,
      thread_id: THREAD,
      public_number: "PBS-2026-0001",
      status: "open",
      summary: "Labels print blank.",
      page_context: page,
      created_by: USER,
    });
    const assistant = admin.tables.sidekick_messages.filter((m) => m.role === "assistant");
    expect(assistant).toHaveLength(1);
    expect(JSON.stringify(assistant[0].content)).toContain("Ticket PBS-2026-0001 created. The PostBus team will reply here.");
  });

  it("a thread that already has a ticket returns that ticket's number", async () => {
    const { clients, admin } = setup(
      actionRow({
        kind: "create_ticket",
        payload: { summary: "Labels print blank." },
      }),
      {
        tickets: [
          {
            id: "t1",
            organization_id: ORG,
            thread_id: THREAD,
            public_number: "PBS-2026-0042",
          },
        ],
      },
    );
    const out = await confirmAction(clients, tenantOf(), ACTION);
    expect(out.status).toBe("done");
    expect(out.result.message).toContain("PBS-2026-0042");
    expect(admin.tables.sidekick_tickets).toHaveLength(1);
  });
});

describe("cancelAction", () => {
  it("cancels a pending action once; cancelling again is a no-op", async () => {
    const { clients, admin } = setup();
    expect(await cancelAction(clients, tenantOf(), ACTION)).toEqual({
      status: "cancelled",
    });
    expect(await cancelAction(clients, tenantOf(), ACTION)).toEqual({
      status: "cancelled",
    });
    expect(admin.tables.sidekick_pending_actions[0].status).toBe("cancelled");
    expect(actionMessages(admin)).toHaveLength(1);
  });

  it("cannot cancel another user's action", async () => {
    const { clients, admin } = setup(actionRow({ user_id: OTHER_USER }));
    const error = await refusal(cancelAction(clients, tenantOf(), ACTION));
    expect(error.code).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
    expect(admin.tables.sidekick_pending_actions[0].status).toBe("pending");
  });

  it("cancelling an expired pending action marks it expired and refuses", async () => {
    const { clients, admin } = setup(actionRow({ expires_at: new Date(Date.now() - 1000).toISOString() }));
    const error = await refusal(cancelAction(clients, tenantOf(), ACTION));
    expect(error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(error.message).toBe("This suggestion expired. Ask Sidekick again.");
    expect(admin.tables.sidekick_pending_actions[0].status).toBe("expired");
    expect(actionMessages(admin)).toHaveLength(0);
  });

  it("cannot cancel a finished action", async () => {
    const { clients } = setup(
      actionRow({
        status: "done",
        result: { message: "ok", applied: [], skipped: [] },
      }),
    );
    const error = await refusal(cancelAction(clients, tenantOf(), ACTION));
    expect(error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
