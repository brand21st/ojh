/**
 * @vitest-environment happy-dom
 *
 * The top bar and other pages load settings into the shared cache before a form opens. A form must
 * show those saved values on its first render, not only after a full page reload.
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<typeof import("@/lib/hooks/use-api")>()),
  api: vi.fn(() => new Promise(() => {})),
}));
vi.mock("@/lib/hooks/use-plan-entitlements", async (original) => ({
  ...(await original<object>()),
  usePlanEntitlements: () => ({ allows: () => true }),
}));

import IndiaPostPage from "@/app/(site)/dashboard/integrations/india-post/page";
import { CoverStudio } from "@/components/dashboard/cover-studio";
import { IndiaPostParcelDefaultsSettings } from "@/components/dashboard/india-post-parcel-defaults-settings";
import { PoliciesSettings } from "@/components/dashboard/policies-settings";
import { InvoiceEditor } from "@/components/invoices/invoice-editor";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

async function openWithCached(key: readonly unknown[], data: unknown, page: ReactNode) {
  const client = new QueryClient();
  client.setQueryData(key, data);
  await act(async () => root.render(<QueryClientProvider client={client}>{page}</QueryClientProvider>));
  return [...host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].map((field) => field.value);
}

it("fills the India Post page from settings already loaded", async () => {
  const values = await openWithCached(
    ["india-post"],
    {
      hasPassword: true,
      bulkCustomerId: "4001908678",
      pickupOfficeId: "21360043",
      pickupDropoffOfficeId: "22660454",
      contracts: [{ serviceCode: "SP_INLAND_PARCEL", contractId: "40098765" }],
      contractId: "40098765",
      barcodeRanges: [],
    },
    <IndiaPostPage />
  );
  expect(values).toEqual(expect.arrayContaining(["4001908678", "21360043", "22660454"]));
});

it("fills the default parcel size from settings already loaded", async () => {
  const values = await openWithCached(
    ["india-post"],
    { defaultLengthCm: 21, defaultWidthCm: 16, defaultHeightCm: 7, defaultWeightGrams: 450 },
    <IndiaPostParcelDefaultsSettings />
  );
  expect(values).toEqual(["21", "16", "7", "450"]);
});

it("fills the store policies from settings already loaded", async () => {
  const values = await openWithCached(
    ["settings", "policies"],
    { shippingPolicyBody: "Ships in 2 days", returnsBody: "Returns in 7 days" },
    <PoliciesSettings />
  );
  expect(values).toEqual(expect.arrayContaining(["Ships in 2 days", "Returns in 7 days"]));
});

it("fills the invoice design from settings already loaded", async () => {
  const values = await openWithCached(
    ["invoice-template"],
    { appearance: {}, gstin: "32ABCDE1234F1Z5", businessEmail: "shop@example.in", website: "example.in" },
    <InvoiceEditor />
  );
  expect(values).toEqual(expect.arrayContaining(["32ABCDE1234F1Z5", "shop@example.in", "example.in"]));
});

it("opens a saved cover from data already loaded", async () => {
  const values = await openWithCached(["inventory-cover", "c1"], { id: "c1", title: "Onam sale", coverType: "homepage_hero" }, <CoverStudio coverId="c1" />);
  expect(values).toContain("Onam sale");
});
