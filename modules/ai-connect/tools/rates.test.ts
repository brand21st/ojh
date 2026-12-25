import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";

const mocks = vi.hoisted(() => ({ quote: vi.fn(), consume: vi.fn() }));
vi.mock("@/modules/merchant-api/rates", () => ({ quoteMerchantRate: mocks.quote, lookupMerchantPincode: vi.fn() }));
vi.mock("@/modules/merchant-api/rate-limit", async (original) => ({ ...(await original<object>()), consumeMerchantRate: mocks.consume }));

import { AI_TOOLS } from "@/modules/ai-connect/tools";

const ORG = "40000000-0000-4000-8000-00000000000a";
const tenant = { organizationId: ORG, organizationName: "Demo Shop" } as TenantContext;
const db = {} as SupabaseClient;
const RATE = { destination_pincode: "682001", weight_grams: 500, length_cm: 20, width_cm: 15, height_cm: 5 };
const tool = AI_TOOLS.find((item) => item.name === "get_shipping_rate")!;
const run = async (_name: string, args: Record<string, unknown>) => tool.run({ db, tenant, connectionId: "c1" }, tool.input.parse(args));

beforeEach(() => {
  mocks.consume.mockReset().mockResolvedValue({ remaining: 1, limit: 20 });
  mocks.quote.mockReset().mockResolvedValue({ total_amount: 82.6, currency: "INR", is_estimate: true });
});

it("limits rate quotes to 20 a minute per workspace", async () => {
  await run("get_shipping_rate", RATE);
  expect(mocks.consume).toHaveBeenCalledWith(db, `ai:rates:${ORG}`, 20, 60_000);
  mocks.consume.mockRejectedValue(new Error("Rate limit exceeded."));
  await expect(run("get_shipping_rate", RATE)).rejects.toThrow("Rate limit");
  expect(mocks.quote).toHaveBeenCalledTimes(1);
});

it("quotes for this workspace and marks the result as an estimate", async () => {
  expect(await run("get_shipping_rate", { ...RATE, cod_amount: 500 })).toMatchObject({ total_amount: 82.6, is_estimate: true });
  expect(mocks.quote).toHaveBeenCalledWith(
    db, expect.objectContaining({ organizationId: ORG, apiKeyId: null, mode: "live" }), { ...RATE, cod_amount: 500, service: "SP_INLAND_PARCEL" }
  );
});

it("refuses impossible parcels before asking India Post", async () => {
  await expect(run("get_shipping_rate", { ...RATE, destination_pincode: "082001" })).rejects.toThrow();
  await expect(run("get_shipping_rate", { ...RATE, weight_grams: 0 })).rejects.toThrow();
  expect(mocks.quote).not.toHaveBeenCalled();
});

it("passes on the service's own message when India Post is down", async () => {
  mocks.quote.mockRejectedValue(new Error("India Post is busy. Please try again later."));
  await expect(run("get_shipping_rate", RATE)).rejects.toThrow("India Post is busy.");
});

it("marks only tools that ask outside services as open world", () => {
  expect(AI_TOOLS.filter((item) => item.openWorld).map((item) => item.name).sort()).toEqual(["get_shipping_rate", "lookup_pincode"]);
});
