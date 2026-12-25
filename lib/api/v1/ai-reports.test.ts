import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { ERROR_CODES } from "@/lib/api/errors";
import type { TenantContext } from "@/lib/api/context";

const mocks = vi.hoisted(() => ({ load: vi.fn(), plan: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => "admin" }));
vi.mock("@/modules/ai-connect/reports/data", () => ({ loadReport: mocks.load }));
vi.mock("@/modules/sidekick/gates", async (original) => ({ ...(await original<object>()), routePlanRefusal: mocks.plan }));

import { dispatchTenantRoutes } from "@/lib/api/v1/dispatch";

const session = "session" as unknown as SupabaseClient;
const ctx = { organizationId: "o1", permissions: ["orders.read"] } as unknown as TenantContext;
function get(slug: string, method = "GET", member = ctx) {
  const path = `ai-reports/${slug}`;
  return dispatchTenantRoutes(new NextRequest(`https://www.postbus.in/api/v1/${path}`, { method }), session, member, {
    key: `${method} ${path}`, path, method, slugs: path.split("/"),
  }) as Promise<Response>;
}
const DAYS = "2026-12-01_2026-12-25_all";

beforeEach(() => {
  mocks.plan.mockReset().mockResolvedValue(null);
  mocks.load.mockReset().mockResolvedValue({ columns: [{ title: "Order number" }], rows: [["SHOP-1"]] });
});

it("downloads the report with the member's own access", async () => {
  const response = await get(`orders_${DAYS}_csv`);
  expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="orders-2026-12-01-to-2026-12-25.csv"');
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(await response.text()).toContain("SHOP-1");
  expect(mocks.load.mock.calls[0].slice(0, 2)).toEqual([session, "o1"]);
  // Only the revenue function is closed to members, so only it uses the server's own access.
  await get(`revenue_${DAYS}_csv`);
  expect(mocks.load.mock.calls[1].slice(0, 2)).toEqual(["admin", "o1"]);
});

it("refuses without the report's permission or plan, and reads nothing", async () => {
  await expect(get(`parcels_${DAYS}_csv`)).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });
  mocks.plan.mockResolvedValue("Upgrade to use this.");
  await expect(get(`orders_${DAYS}_csv`)).rejects.toThrow("Upgrade to use this.");
  expect(mocks.load).not.toHaveBeenCalled();
});

it("knows no other address", async () => {
  mocks.plan.mockResolvedValue(null);
  await expect(get("orders_csv")).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
  await expect(get(`orders_${DAYS}_csv`, "POST")).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
});
