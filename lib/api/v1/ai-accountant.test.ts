import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { ERROR_CODES } from "@/lib/api/errors";
import { permissionsFor } from "@/lib/permissions/rbac";

let entitlement: Record<string, unknown> | null = null;
const inserts: Array<Record<string, unknown>> = [];
const loadBooksContext = vi.fn(async () => ({ gstRegistered: true }));
vi.mock("@/modules/ai-accountant/books-context", async (original) => ({ ...(await original<typeof import("@/modules/ai-accountant/books-context")>()), loadBooksContext }));

function fakeAdmin() {
  const chain: Record<string, unknown> = {};
  for (const name of ["select", "eq", "in", "order", "limit"]) chain[name] = () => chain;
  chain.maybeSingle = async () => ({ data: entitlement, error: null });
  return { from: (table: string) => ({ ...chain, insert: async (row: Record<string, unknown>) => (inserts.push({ table, ...row }), { error: null }) }) } as unknown as SupabaseClient;
}

vi.mock("@/lib/supabase/admin", () => ({
  hasAdminClient: () => true,
  createAdminClient: () => fakeAdmin(),
}));
vi.mock("@/modules/ai-accountant/overview", () => ({ loadOverview: vi.fn(async () => ({ pnl: { netProfitPaise: 1 } })) }));
const createExpense = vi.fn(async () => ({ id: "e1" }));
vi.mock("@/modules/ai-accountant/expenses", () => ({ createExpense, listExpenses: vi.fn(), updateExpense: vi.fn(), deleteExpense: vi.fn() }));
const queueLedgerUpdate = vi.fn(async () => ({ queued: true }));
vi.mock("@/modules/ai-accountant/ledger/update-job", async (original) => ({
  ...(await original<typeof import("@/modules/ai-accountant/ledger/update-job")>()),
  queueLedgerUpdate,
}));
const askAiAccountant = vi.fn(async () => ({ answer: "ok" }));
vi.mock("@/modules/ai-accountant/assistant/run", () => ({
  askAiAccountant,
  getThread: vi.fn(),
  listThreads: vi.fn(),
  remainingAssistantQuota: vi.fn(),
}));

const listSoldItems = vi.fn(async () => ({ items: [], missingCost: 0, missingRate: 0 }));
const saveItems = vi.fn(async () => ({ saved: 1 }));
vi.mock("@/modules/ai-accountant/items", async (original) => ({
  ...(await original<typeof import("@/modules/ai-accountant/items")>()),
  listSoldItems,
  saveItems,
}));

const listCodReports = vi.fn(async () => ({ reports: [], reconciliations: [], summary: {} }));
vi.mock("@/modules/ai-accountant/cod/ingest", async (original) => ({ ...(await original<typeof import("@/modules/ai-accountant/cod/ingest")>()), listCodReports }));
const codOutstanding = vi.fn(async () => ({ totalPaise: 900 }));
vi.mock("@/modules/ai-accountant/cod/outstanding", async (original) => ({
  ...(await original<typeof import("@/modules/ai-accountant/cod/outstanding")>()),
  codOutstanding,
}));

const { handleAiAccountantRoutes } = await import("@/lib/api/v1/ai-accountant");
const { dispatchTenantRoutes } = await import("@/lib/api/v1/dispatch");

const ctx: TenantContext = {
  userId: "user-1",
  email: null,
  fullName: null,
  organizationId: "org-1",
  organizationName: "Org",
  role: "OWNER",
  permissions: permissionsFor("OWNER"),
};

function requestFor(method: string, path: string, body?: unknown) {
  return new NextRequest(`http://localhost/api/v1/${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? undefined : { "content-type": "application/json" },
  });
}

function call(method: string, path: string, body?: unknown) {
  const request = requestFor(method, path, body);
  const slugs = path.split("/");
  return handleAiAccountantRoutes(request, {} as SupabaseClient, ctx, `${method} ${path}`, method, slugs);
}

const future = new Date(Date.now() + 86_400_000).toISOString();
const past = new Date(Date.now() - 86_400_000).toISOString();

describe("AI Accountant routes", () => {
  beforeEach(() => {
    entitlement = null;
    createExpense.mockClear();
    saveItems.mockClear();
  });

  it("ignores other roots", async () => {
    expect(await call("GET", "orders")).toBeNull();
  });

  it("hides the module when the add-on was never bought", async () => {
    await expect(call("GET", "ai-accountant")).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
  });

  it("serves reads and blocks writes once the add-on has expired", async () => {
    entitlement = { status: "EXPIRED", current_period_end: past };
    await expect(call("GET", "ai-accountant")).resolves.toMatchObject({ accessMode: "READ_ONLY" });
    await expect(call("POST", "ai-accountant/expenses", {})).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });
    expect(createExpense).not.toHaveBeenCalled();
    // Asking questions does not change books, so read-only workspaces may still ask.
    await expect(call("POST", "ai-accountant/assistant", { question: "Profit?" })).resolves.toMatchObject({ answer: "ok" });
  });

  it("sends COD by age with the COD reports", async () => {
    entitlement = { status: "ACTIVE", current_period_end: future };
    await expect(call("GET", "ai-accountant/cod")).resolves.toMatchObject({ reports: [], outstanding: { totalPaise: 900 } });
    expect(codOutstanding).toHaveBeenCalledWith(expect.anything(), "org-1", expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
  });

  it("routes writes when active", async () => {
    entitlement = { status: "ACTIVE", current_period_end: future };
    await expect(call("POST", "ai-accountant/expenses", { amountPaise: 100 })).resolves.toEqual({ id: "e1" });
    expect(createExpense).toHaveBeenCalledWith(expect.anything(), "org-1", { amountPaise: 100 }, "user-1");
  });

  it("queues an update instead of running it in the request", async () => {
    entitlement = { status: "ACTIVE", current_period_end: future };
    await expect(call("POST", "ai-accountant/ledger/sync", {})).resolves.toEqual({ queued: true });
    expect(queueLedgerUpdate).toHaveBeenCalledWith(expect.anything(), "org-1", { userId: "user-1" });
  });

  it("validates ids and 404s unknown sub-routes", async () => {
    entitlement = { status: "ACTIVE", current_period_end: future };
    await expect(call("POST", "ai-accountant/journal/not-a-uuid/reverse")).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_ERROR });
    await expect(call("GET", "ai-accountant/nope")).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
  });

  describe("using the current GST rates for past orders", () => {
    const path = "ai-accountant/gst/apply-rates";
    const as = (role: "OWNER" | "VIEWER") =>
      dispatchTenantRoutes(requestFor("POST", path, { organizationId: "org-2", from: "2020-01-01" }), {} as SupabaseClient, { ...ctx, role, permissions: permissionsFor(role) }, { key: `POST ${path}`, path, method: "POST", slugs: path.split("/") });
    beforeEach(() => {
      queueLedgerUpdate.mockClear();
      inserts.length = 0;
      entitlement = { status: "ACTIVE", current_period_end: future };
    });

    it("queues it for the signed-in workspace only, and writes it down", async () => {
      await expect(as("OWNER")).resolves.toEqual({ queued: true });
      expect(queueLedgerUpdate.mock.calls).toEqual([[expect.anything(), "org-1", { userId: "user-1", retax: true }]]);
      expect(inserts).toMatchObject([{ table: "accounting_audit_logs", organization_id: "org-1", actor_id: "user-1", action: "gst.rates_applied_to_past_orders" }]);
    });

    it("writes it down also when it joins an update that waits", async () => {
      queueLedgerUpdate.mockResolvedValueOnce({ queued: false });
      await expect(as("OWNER")).resolves.toEqual({ queued: false });
      expect(inserts).toHaveLength(1);
    });

    it("is refused without write access, with a lapsed add-on and without a GSTIN", async () => {
      await expect(as("VIEWER")).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });
      loadBooksContext.mockResolvedValueOnce({ gstRegistered: false });
      await expect(as("OWNER")).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_ERROR });
      entitlement = { status: "EXPIRED", current_period_end: past };
      await expect(as("OWNER")).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });
      expect(queueLedgerUpdate).not.toHaveBeenCalled();
      expect(inserts).toEqual([]);
    });
  });

  describe("sold items", () => {
    const body = { organizationId: "org-2", items: [], appliesFrom: "today" };
    /** Through the dispatcher, which checks the member's role. */
    const as = (role: "OWNER" | "VIEWER", method: string, sent: unknown = body) => {
      const path = "ai-accountant/items";
      const route = { key: `${method} ${path}`, path, method, slugs: path.split("/") };
      return dispatchTenantRoutes(requestFor(method, path, method === "POST" ? sent : undefined), {} as SupabaseClient, { ...ctx, role, permissions: permissionsFor(role) }, route);
    };

    it("are read and saved for the signed-in workspace only", async () => {
      entitlement = { status: "ACTIVE", current_period_end: future };
      await expect(as("OWNER", "GET")).resolves.toEqual({ organizationId: "org-1", items: [], missingCost: 0, missingRate: 0 });
      expect(listSoldItems).toHaveBeenCalledWith(expect.anything(), "org-1", expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
      await expect(as("OWNER", "POST")).resolves.toEqual({ saved: 1 });
      expect(saveItems).toHaveBeenCalledWith(expect.anything(), "org-1", body, "user-1");
    });

    it("are refused when the edits belong to another workspace", async () => {
      entitlement = { status: "ACTIVE", current_period_end: future };
      await expect(as("OWNER", "POST", { ...body, expectedOrganizationId: "org-2" })).rejects.toMatchObject({
        status: 409,
        message: "You are signed in to a different workspace now. Nothing was saved.",
      });
      expect(saveItems).not.toHaveBeenCalled();
      await expect(as("OWNER", "POST", { ...body, expectedOrganizationId: "org-1" })).resolves.toEqual({ saved: 1 });
    });

    it("a viewer can read but not save", async () => {
      entitlement = { status: "ACTIVE", current_period_end: future };
      await expect(as("VIEWER", "GET")).resolves.toMatchObject({ items: [] });
      await expect(as("VIEWER", "POST")).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });
      expect(saveItems).not.toHaveBeenCalled();
    });

    it("a lapsed add-on can read but not save, and none sees nothing", async () => {
      entitlement = { status: "EXPIRED", current_period_end: past };
      await expect(as("OWNER", "GET")).resolves.toMatchObject({ items: [] });
      await expect(as("OWNER", "POST")).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });
      entitlement = null;
      await expect(as("OWNER", "GET")).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
      expect(saveItems).not.toHaveBeenCalled();
    });

    it("the old product routes are gone", async () => {
      entitlement = { status: "ACTIVE", current_period_end: future };
      for (const [method, path] of [["GET", "tax-profiles"], ["POST", "tax-profiles"], ["POST", "tax-profiles/import"], ["POST", "product-costs"]] as const) {
        await expect(call(method, `ai-accountant/${path}`, method === "POST" ? {} : undefined), path).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
      }
    });
  });
});
