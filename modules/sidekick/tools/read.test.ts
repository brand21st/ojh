import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { TenantContext } from "@/lib/api/context";
import { runTool } from "@/modules/agent-core/tools";

const mocks = vi.hoisted(() => ({
  getOrder: vi.fn(),
  listQueueItems: vi.fn(),
  queueSummary: vi.fn(),
  bookingQueueEnabledFor: vi.fn(),
  listContracts: vi.fn(),
  getQuotaSnapshot: vi.fn(),
  getWalletOverview: vi.fn(),
  listWalletTransactions: vi.fn(),
  searchHelp: vi.fn(),
}));

vi.mock("@/modules/orders/service", () => ({ getOrder: mocks.getOrder }));
vi.mock("@/modules/booking-queue/service", () => ({
  listQueueItems: mocks.listQueueItems,
  queueSummary: mocks.queueSummary,
}));
vi.mock("@/modules/booking-queue/flags", () => ({ bookingQueueEnabledFor: mocks.bookingQueueEnabledFor }));
vi.mock("@/modules/india-post/contracts", () => ({ listContracts: mocks.listContracts }));
vi.mock("@/modules/billing/usage", () => ({ getQuotaSnapshot: mocks.getQuotaSnapshot }));
vi.mock("@/modules/wallet/read", () => ({
  getWalletOverview: mocks.getWalletOverview,
  listWalletTransactions: mocks.listWalletTransactions,
}));
vi.mock("@/modules/sidekick/help", () => ({ searchHelp: mocks.searchHelp }));

import { READ_TOOLS } from "@/modules/sidekick/tools/read";
import { NAV_DESTINATIONS, NAV_LINKS } from "@/modules/sidekick/tools/navigate";
import { pageContextSchema, type SidekickCtx } from "@/modules/sidekick/context";
import { sidebarNav, walletNav } from "@/lib/dashboard/nav";

const ORG = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";
const FOREIGN_ID = "33333333-3333-4333-8333-333333333333";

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
  return { client: { from } as unknown as SupabaseClient, calls, from };
}

function makeCtx(supabase: SupabaseClient, admin?: SupabaseClient): SidekickCtx {
  const tenant: TenantContext = {
    userId: "user-1",
    email: null,
    fullName: null,
    organizationId: ORG,
    organizationName: "Veyncult",
    role: "owner" as TenantContext["role"],
    permissions: [],
  };
  return {
    supabase,
    admin:
      admin ??
      ({ from: () => { throw new Error("read tools must not use admin"); }, rpc: () => { throw new Error("read tools must not use admin"); } } as unknown as SupabaseClient),
    tenant,
    threadId: "thread-1",
    page: { path: "/dashboard" },
  };
}

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    organization_id: ORG,
    orderNumber: "VEYNCULT-1143",
    status: "PROCESSING",
    shipment: { barcode: "EK123456789IN", booked_at: null, last_error: "Pincode not serviceable", last_error_code: "PINCODE" },
    shippingAddress: { pincode: "682001", city: "Kochi", state: "Kerala", line1: "secret street", phone: "9999999999" },
    customer: { name: "Asha", phone: "9999999999" },
    ...overrides,
  };
}

async function call(ctx: SidekickCtx, name: string, args: unknown) {
  const out = await runTool(READ_TOOLS, ctx, name, JSON.stringify(args));
  return { ...out, value: out.result ? JSON.parse(out.result) : undefined };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.bookingQueueEnabledFor.mockReturnValue(false);
});

describe("get_order", () => {
  it("is org-scoped: passes tenant, ignores an org in args, returns compact fields", async () => {
    const db = fakeSupabase();
    const ctx = makeCtx(db.client);
    mocks.getOrder.mockResolvedValue(orderRow());

    const out = await call(ctx, "get_order", { order: ORDER_ID, organizationId: "99999999-9999-4999-8999-999999999999" });

    expect(out.ok).toBe(true);
    expect(mocks.getOrder).toHaveBeenCalledTimes(1);
    expect(mocks.getOrder.mock.calls[0][0]).toBe(db.client);
    expect(mocks.getOrder.mock.calls[0][1].organizationId).toBe(ORG);
    expect(mocks.getOrder.mock.calls[0][2]).toBe(ORDER_ID);
    expect(out.value).toEqual({
      id: ORDER_ID,
      number: "VEYNCULT-1143",
      status: "PROCESSING",
      queueState: null,
      lastError: "Pincode not serviceable",
      lastErrorCode: "PINCODE",
      bookedAt: null,
      barcode: "EK123456789IN",
      address: { pincode: "682001", city: "Kochi", state: "Kerala" },
      link: `/dashboard/orders/${ORDER_ID}`,
    });
  });

  it('returns { error: "Order not found" } for a foreign id without searching', async () => {
    const db = fakeSupabase();
    mocks.getOrder.mockRejectedValue(new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found."));

    const out = await call(makeCtx(db.client), "get_order", { order: FOREIGN_ID });

    expect(out.ok).toBe(true);
    expect(out.value).toEqual({ error: "Order not found" });
    expect(db.from).not.toHaveBeenCalled();
  });

  it("resolves a short visible number through the org-scoped order search", async () => {
    const db = fakeSupabase({
      orders: { data: [{ id: ORDER_ID, order_number: "VEYNCULT-1143", source_order_id: "5551143" }] },
    });
    mocks.getOrder.mockImplementation(async (_s: unknown, _c: unknown, id: string) => {
      if (id === ORDER_ID) return orderRow();
      throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");
    });

    const out = await call(makeCtx(db.client), "get_order", { order: "1143" });

    expect(out.value.id).toBe(ORDER_ID);
    expect(db.calls).toContainEqual({ table: "orders", method: "eq", args: ["organization_id", ORG] });
    expect(db.calls.find((c) => c.method === "or")?.args[0]).toBe(
      "order_number.ilike.1143,order_number.ilike.#1143,order_number.ilike.%-1143,order_number.ilike.%#1143,source_order_id.ilike.1143,source_order_id.ilike.#1143"
    );
  });

  it("anchors the number search in the query, newest first, so a large org cannot cut the real order off", async () => {
    const db = fakeSupabase({ orders: { data: [{ id: ORDER_ID, order_number: "VEYNCULT-1143", source_order_id: null }] } });
    mocks.getOrder.mockImplementation(async (_s: unknown, _c: unknown, id: string) => {
      if (id === ORDER_ID) return orderRow();
      throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found.");
    });

    await call(makeCtx(db.client), "get_order", { order: "#1143" });

    const filter = String(db.calls.find((c) => c.method === "or")?.args[0]);
    expect(filter).not.toContain("%1143%");
    expect(filter.split(",").every((part) => part.endsWith("1143"))).toBe(true);
    expect(db.calls).toContainEqual({ table: "orders", method: "order", args: ["created_at", { ascending: false }] });
  });

  it("does not guess when a number only matches as a substring", async () => {
    const db = fakeSupabase({ orders: { data: [{ id: ORDER_ID, order_number: "VEYNCULT-11430", source_order_id: null }] } });
    mocks.getOrder.mockRejectedValue(new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Order not found."));

    const out = await call(makeCtx(db.client), "get_order", { order: "1143" });

    expect(out.value).toEqual({ error: "Order not found" });
  });

  it("adds the booking queue state when the queue is on", async () => {
    const db = fakeSupabase({
      booking_queue_items: { data: { state: "FAILED", last_error: "India Post rejected", last_error_code: "IP_400" } },
    });
    mocks.bookingQueueEnabledFor.mockReturnValue(true);
    mocks.getOrder.mockResolvedValue(orderRow());

    const out = await call(makeCtx(db.client), "get_order", { order: ORDER_ID });

    expect(out.value).toMatchObject({ queueState: "FAILED", lastError: "India Post rejected", lastErrorCode: "IP_400" });
    expect(db.calls).toContainEqual({ table: "booking_queue_items", method: "eq", args: ["organization_id", ORG] });
    expect(db.calls).toContainEqual({ table: "booking_queue_items", method: "eq", args: ["order_id", ORDER_ID] });
  });
});

describe("get_india_post_setup", () => {
  it("points at the India Post page when not connected", async () => {
    const db = fakeSupabase({ india_post_connections: { data: null } });
    mocks.listContracts.mockResolvedValue([]);
    mocks.getQuotaSnapshot.mockResolvedValue({ remaining: 40 });

    const out = await call(makeCtx(db.client), "get_india_post_setup", {});

    expect(out.ok).toBe(true);
    expect(out.value).toMatchObject({
      connected: false,
      connectionStatus: "NOT_CONNECTED",
      contractConfigured: false,
      pickupOfficeSet: false,
      bookingQueueEnabled: false,
      readyToBook: 0,
      planShipmentsRemaining: 40,
      link: "/dashboard/integrations/india-post",
    });
    expect(out.value.nextStep).toMatch(/log in/i);
    expect(mocks.listContracts).toHaveBeenCalledWith(db.client, ORG);
    expect(db.calls).toContainEqual({ table: "india_post_connections", method: "eq", args: ["organization_id", ORG] });
  });

  it("treats PENDING as logged in, like the India Post page, and reports the raw status", async () => {
    const db = fakeSupabase({
      india_post_connections: { data: { status: "PENDING", encrypted_password: null, contract_id: null, pickup_office_id: null } },
    });
    mocks.listContracts.mockResolvedValue([]);
    mocks.getQuotaSnapshot.mockResolvedValue({ remaining: 5 });

    const out = await call(makeCtx(db.client), "get_india_post_setup", {});

    expect(out.value).toMatchObject({ connected: true, connectionStatus: "PENDING", contractConfigured: false });
    expect(out.value.nextStep).toMatch(/contract/i);
    expect(JSON.stringify(out.value)).not.toContain("encrypted");
  });

  it("treats a saved password as logged in and never returns the ciphertext", async () => {
    const db = fakeSupabase({
      india_post_connections: { data: { status: "ERROR", encrypted_password: "v1:ciphertext", contract_id: "C-9", pickup_office_id: null } },
    });
    mocks.listContracts.mockResolvedValue([]);
    mocks.getQuotaSnapshot.mockResolvedValue({ remaining: 5 });

    const out = await call(makeCtx(db.client), "get_india_post_setup", {});

    expect(out.value).toMatchObject({ connected: true, connectionStatus: "ERROR", contractConfigured: true, pickupOfficeSet: false });
    expect(out.result).not.toContain("ciphertext");
  });

  it("is ready when connected, contracted, office set and orders are ready", async () => {
    const db = fakeSupabase({
      india_post_connections: { data: { status: "CONNECTED", contract_id: null, pickup_office_id: "12345678", pickup_dropoff_office_id: null } },
    });
    mocks.listContracts.mockResolvedValue([{ serviceCode: "SP_INLAND_PARCEL", contractId: "C-1", isActive: true }]);
    mocks.getQuotaSnapshot.mockResolvedValue({ remaining: null });
    mocks.bookingQueueEnabledFor.mockReturnValue(true);
    mocks.queueSummary.mockResolvedValue({ counts: { ready: 7 } });

    const out = await call(makeCtx(db.client), "get_india_post_setup", {});

    expect(out.value).toMatchObject({
      connected: true,
      contractConfigured: true,
      pickupOfficeSet: true,
      bookingQueueEnabled: true,
      readyToBook: 7,
      planShipmentsRemaining: null,
      link: "/dashboard/orders/bulk-excel",
    });
  });
});

describe("find_orders", () => {
  it("caps limit at 20 and maps status to queue buckets", async () => {
    const db = fakeSupabase();
    mocks.listQueueItems.mockResolvedValue({
      enabled: true,
      total: 1,
      items: [
        {
          orderId: ORDER_ID,
          orderNumber: "VEYNCULT-1143",
          state: "FAILED",
          shipmentStatus: "DRAFT",
          lastError: "x",
          lastErrorCode: "Y",
          bookedAt: null,
          barcode: null,
          phone: "9999999999",
          customerName: "Asha",
        },
      ],
    });

    const out = await call(makeCtx(db.client), "find_orders", { status: "failed", limit: 50 });

    expect(mocks.listQueueItems).toHaveBeenCalledWith(
      db.client,
      expect.objectContaining({ organizationId: ORG }),
      { page: 1, pageSize: 20, states: ["failed", "recovery"] }
    );
    expect(out.value).toEqual({
      enabled: true,
      total: 1,
      orders: [
        {
          id: ORDER_ID,
          number: "VEYNCULT-1143",
          status: "DRAFT",
          queueState: "FAILED",
          lastError: "x",
          lastErrorCode: "Y",
          bookedAt: null,
          barcode: null,
          link: `/dashboard/orders/${ORDER_ID}`,
        },
      ],
    });
  });
});

describe("navigate", () => {
  it("rejects an unknown destination", async () => {
    const out = await call(makeCtx(fakeSupabase().client), "navigate", { destination: "admin" });
    expect(out.ok).toBe(false);
  });

  it("returns the India Post settings link", async () => {
    const out = await call(makeCtx(fakeSupabase().client), "navigate", { destination: "india_post_settings" });
    expect(out.value).toEqual({ link: "/dashboard/integrations/india-post", label: "India Post settings" });
  });

  it("every destination except the India Post sub-page is a sidebar href", () => {
    const hrefs = new Set<string>();
    for (const item of [...sidebarNav, walletNav]) {
      hrefs.add(item.href);
      for (const child of item.children ?? []) hrefs.add(child.href);
    }
    for (const destination of NAV_DESTINATIONS) {
      if (destination === "india_post_settings") continue;
      expect(hrefs.has(NAV_LINKS[destination].link), destination).toBe(true);
    }
  });
});

describe("other read tools", () => {
  it("get_wallet uses the service-role read like the wallet route, scoped to the tenant org", async () => {
    vi.stubEnv("WALLET_ENABLED", "true");
    const db = fakeSupabase();
    const admin = { tag: "admin" } as unknown as SupabaseClient;
    mocks.getWalletOverview.mockResolvedValue({
      walletStatus: "ACTIVE",
      balanceMicros: "12345670000",
      reservedMicros: "10000",
      availableMicros: "12345660000",
      monthSpendMicros: "2500000",
      monthWhatsappMicros: "2000000",
      monthAiMicros: "500000",
      monthRechargedMicros: "10000000",
      lowBalance: true,
      lowestOpenAlertMicros: "20000000",
      lastRechargedAt: "2026-11-30",
    });
    mocks.listWalletTransactions.mockResolvedValue({
      entries: [{ id: "1", date: "2026-12-01", label: "Recharge", type: "RECHARGE", amountMicros: "5000000", balanceAfterMicros: "12345670000" }],
    });

    const out = await call(makeCtx(db.client, admin), "get_wallet", { organizationId: "99999999-9999-4999-8999-999999999999" });

    expect(mocks.getWalletOverview).toHaveBeenCalledWith(admin, ORG);
    expect(mocks.listWalletTransactions).toHaveBeenCalledWith(admin, ORG, { page: 1, pageSize: 5 });
    expect(out.value).toEqual({
      enabled: true,
      status: "ACTIVE",
      balancePaise: 1234567,
      availablePaise: 1234566,
      reservedPaise: 1,
      monthSpendPaise: 250,
      monthWhatsappPaise: 200,
      monthAiPaise: 50,
      monthRechargedPaise: 1000,
      lowBalance: true,
      lowestOpenAlertPaise: 2000,
      lastRechargedAt: "2026-11-30",
      recent: [{ date: "2026-12-01", label: "Recharge", amountPaise: 500, balanceAfterPaise: 1234567 }],
    });
    vi.unstubAllEnvs();
  });

  it("get_wallet says not set up when the wallet does not exist", async () => {
    vi.stubEnv("WALLET_ENABLED", "true");
    mocks.getWalletOverview.mockRejectedValue(new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Wallet is not set up yet."));
    const out = await call(makeCtx(fakeSupabase().client, {} as SupabaseClient), "get_wallet", {});
    expect(out.value).toEqual({ enabled: true, error: "Wallet is not set up yet." });
    vi.unstubAllEnvs();
  });

  it("get_plan_usage and get_booking_queue_summary pass the tenant", async () => {
    const db = fakeSupabase();
    mocks.getQuotaSnapshot.mockResolvedValue({ organizationId: ORG, subscriptionId: "s", planName: "Pro", remaining: 3 });
    mocks.queueSummary.mockResolvedValue({ enabled: false });

    const plan = await call(makeCtx(db.client), "get_plan_usage", {});
    const queue = await call(makeCtx(db.client), "get_booking_queue_summary", {});

    expect(mocks.getQuotaSnapshot).toHaveBeenCalledWith(db.client, ORG);
    expect(plan.value).toMatchObject({ planName: "Pro", remaining: 3 });
    expect(plan.value).not.toHaveProperty("subscriptionId");
    expect(queue.value).toEqual({ enabled: false });
  });

  it("search_help forwards the query", async () => {
    mocks.searchHelp.mockResolvedValue([{ slug: "order-errors", title: "Order errors", excerpt: "pincode" }]);
    const out = await call(makeCtx(fakeSupabase().client), "search_help", { query: "pincode" });
    expect(mocks.searchHelp).toHaveBeenCalledWith("pincode");
    expect(out.value).toEqual({ results: [{ slug: "order-errors", title: "Order errors", excerpt: "pincode" }] });
  });
});

describe("pageContextSchema", () => {
  it("accepts dashboard paths only", () => {
    expect(pageContextSchema.safeParse({ path: "/dashboard/orders/1", entityType: "order", entityId: "1" }).success).toBe(true);
    expect(pageContextSchema.safeParse({ path: "/admin" }).success).toBe(false);
    expect(pageContextSchema.safeParse({ path: "/dashboardx" }).success).toBe(false);
    expect(pageContextSchema.safeParse({ path: `/dashboard/${"a".repeat(200)}` }).success).toBe(false);
  });
});
