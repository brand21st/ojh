import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { BillingPageData } from "@/components/shopify-app/types";

vi.mock("@/components/shopify-app/api", () => ({ useShopifyApi: () => async () => null, errorMessage: String }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

const { ShopifyBillingPage } = await import("@/components/shopify-app/billing-page");

const data: BillingPageData = {
  state: "active",
  testStore: false,
  planSlug: "starter",
  planName: "Starter",
  trialEndsAt: "2026-12-26T06:00:00Z",
  periodEndsAt: "2027-01-25T06:00:00Z",
  usage: { used: 500, limit: 500 },
  plans: [
    { slug: "starter", name: "Starter", price: 499, currency: "INR", orderLimit: 500 },
    { slug: "pro", name: "Pro", price: 1499, currency: "INR", orderLimit: 3000 },
  ],
};

function render(next: Partial<BillingPageData>) {
  const client = new QueryClient();
  client.setQueryData(["shopify-billing"], { ...data, ...next });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ShopifyBillingPage />
    </QueryClientProvider>
  );
}

it("shows the plan, the used-up limit, the upgrade and the way to cancel", () => {
  const html = render({});
  for (const text of ["500 of 500 orders used", "Booking is stopped", "Your plan", "Upgrade to Pro", "₹1,499 every 30 days", "Cancel plan"]) {
    expect(html).toContain(text);
  }
  expect(html).not.toContain("development store");
});

it("offers no Shopify charge to a workspace that pays PostBus directly", () => {
  const html = render({ state: "direct", planSlug: null });
  expect(html).not.toContain("Upgrade to");
  expect(html).not.toContain("Choose ");
  expect(html).not.toContain("Cancel plan");
});
