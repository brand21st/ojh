import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { AppError, ERROR_CODES } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), member: vi.fn(), dispatch: vi.fn(), from: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: async () => ({ from: mocks.from }) }));
vi.mock("@/lib/api/v1/dispatch", () => ({ dispatchTenantRoutes: mocks.dispatch }));
vi.mock("@/lib/supabase/request-auth", () => ({
  getRequestAuthUser: async () => ({ supabase: { from: mocks.from }, user: mocks.getUser(), classification: null }),
}));

import { handleV1 } from "@/lib/api/v1/handle";

const ACTIVE = "40000000-0000-4000-8000-00000000000a";
const LINKED = "40000000-0000-4000-8000-00000000000b";
const FILE = "50000000-0000-4000-8000-000000000001";
let updates = 0;

function open(path: string, method = "GET") {
  const request = new NextRequest(`https://www.postbus.in/api/v1/${path}`, { method, headers: { "x-forwarded-for": `${Math.random()}` } });
  return handleV1(request, path.split("/"));
}

beforeEach(() => {
  updates = 0;
  mocks.getUser.mockReset().mockReturnValue({ id: "u1", email: "a@example.com" });
  mocks.dispatch.mockReset().mockResolvedValue(new Response("file"));
  mocks.member.mockReset().mockImplementation((organizationId: string) =>
    organizationId === LINKED ? { role: "VIEWER", status: "ACTIVE", organizations: { id: LINKED, name: "Second Shop" } } : null
  );
  mocks.from = (table: string) => {
    const filters: Record<string, string> = {};
    const query = {
      select: () => query,
      update: () => ((updates += 1), query),
      eq: (column: string, value: string) => ((filters[column] = value), query),
      maybeSingle: async () => ({
        data: table === "profiles" ? { id: "u1", active_organization_id: ACTIVE } : mocks.member(filters.organization_id),
        error: null,
      }),
    };
    return query;
  };
});

it("opens each file from the workspace in the link, not the one in use, and switches nothing", async () => {
  const expected: Record<string, [string, string]> = {
    "shipping-label": [`labels/${FILE}/shipping-slip`, ""],
    "india-post-label": [`labels/${FILE}/latest`, ""],
    "manifest-excel": [`manifests/${FILE}/export`, "?format=xlsx"],
    "manifest-india-post-excel": [`manifests/${FILE}/india-post-excel`, ""],
    "manifest-csv": [`manifests/${FILE}/export`, "?format=csv"],
    "manifest-pdf": [`manifests/${FILE}/export`, "?format=pdf"],
    "sales-invoice": [`sales-invoices/${FILE}/download`, ""],
    "shipping-invoice": [`invoices/${FILE}/download`, ""],
  };
  for (const [kind, [path, search]] of Object.entries(expected)) {
    mocks.dispatch.mockClear();
    await open(`ai-files/${LINKED}/${kind}/${FILE}`);
    const [request, , ctx, route] = mocks.dispatch.mock.calls[0];
    expect(route).toEqual({ key: `GET ${path}`, path, method: "GET", slugs: path.split("/") });
    expect(request.nextUrl.pathname + request.nextUrl.search).toBe(`/api/v1/${path}${search}`);
    expect(ctx).toMatchObject({ organizationId: LINKED, role: "VIEWER", userId: "u1" });
    // The Labels page filter "not downloaded" must know about it.
    expect(request.headers.get("x-label-download")).toBe("1");
  }
  expect(updates).toBe(0);
});

it("opens a report from the workspace in the link", async () => {
  const report = "orders_2026-12-01_2026-12-25_all_csv";
  await open(`ai-files/${LINKED}/report/${report}`);
  const [, , ctx, route] = mocks.dispatch.mock.calls[0];
  expect(route.path).toBe(`ai-reports/${report}`);
  expect(ctx.organizationId).toBe(LINKED);
  await expect(open(`ai-files/${LINKED}/report/orders_x`)).rejects.toBeInstanceOf(AppError);
});

it("refuses people outside the workspace, paused members and signed-out visitors", async () => {
  mocks.member.mockReturnValue(null);
  await expect(open(`ai-files/${LINKED}/sales-invoice/${FILE}`)).rejects.toMatchObject({ code: ERROR_CODES.TENANT_ACCESS_DENIED });
  mocks.member.mockReturnValue({ role: "OWNER", status: "SUSPENDED", organizations: null });
  await expect(open(`ai-files/${LINKED}/sales-invoice/${FILE}`)).rejects.toMatchObject({ code: ERROR_CODES.TENANT_ACCESS_DENIED });
  mocks.getUser.mockReturnValue(null);
  await expect(open(`ai-files/${LINKED}/sales-invoice/${FILE}`)).rejects.toMatchObject({ code: ERROR_CODES.AUTH_REQUIRED });
  expect(mocks.dispatch).not.toHaveBeenCalled();
});

it("reaches nothing but the listed files", async () => {
  for (const [path, method] of [
    [`ai-files/${LINKED}/orders/${FILE}`, "GET"], [`ai-files/${LINKED}/constructor/${FILE}`, "GET"], [`ai-files/x/sales-invoice/${FILE}`, "GET"],
    [`ai-files/${LINKED}/sales-invoice/..`, "GET"], [`ai-files/${LINKED}/sales-invoice/${FILE}/extra`, "GET"], [`ai-files/${LINKED}/sales-invoice/${FILE}`, "POST"],
  ]) {
    await expect(open(path, method)).rejects.toBeInstanceOf(AppError);
  }
  expect(mocks.dispatch).not.toHaveBeenCalled();
});

it("leaves every other address on the workspace in use", async () => {
  mocks.member.mockImplementation((id: string) => ({ role: "OWNER", status: "ACTIVE", organizations: { id, name: "First" } }));
  await open("orders");
  expect(mocks.dispatch.mock.calls[0][2]).toMatchObject({ organizationId: ACTIVE });
});
