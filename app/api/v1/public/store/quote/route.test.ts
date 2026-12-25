import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { POST } from "@/app/api/v1/public/store/quote/route";

vi.mock("@/modules/storefront/public", () => ({
  publicStoreClient: () => ({}),
  organizationFromLink: async () => "org-1",
  assertStorePublished: async () => {},
}));
vi.mock("@/modules/storefront/quote", () => ({ quotePublicStorePayment: async () => ({ total: 1 }) }));

it("allows 80 quotes a minute, since checkout asks for one per payment method", async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const body = JSON.stringify({ workspace: "demo", paymentPreference: "COD", items: [] });
  const statuses: number[] = [];
  for (let call = 0; call < 81; call++) {
    const response = await POST(new NextRequest("http://localhost/api/v1/public/store/quote", { method: "POST", body }), { params: Promise.resolve({}) });
    statuses.push(response.status);
  }
  expect(statuses.slice(0, 80).every((status) => status === 200)).toBe(true);
  expect(statuses[80]).toBe(429);
  vi.restoreAllMocks();
});
