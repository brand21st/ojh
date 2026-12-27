import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { PlanPicker, type PublicPlan } from "@/components/billing/plan-picker";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));

const plans = ["starter", "pro"].map((slug, index) => ({
  id: slug, slug, name: slug, description: "", features: [], monthlyPricePaise: 49900 * (index + 1), yearlyPricePaise: 479040 * (index + 1), monthlyOrderLimit: 300,
})) as unknown as PublicPlan[];

const show = (props: Partial<Parameters<typeof PlanPicker>[0]>) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <PlanPicker plans={plans} cycle="monthly" currentPlanId="starter" currentCycle="monthly" subscriptionStatus="ACTIVE" {...props} />
    </QueryClientProvider>
  );

it("offers existing paid customers one-time payments only", () => {
  const html = show({ autopay: "by-hand" });
  expect(html).not.toContain("Renews every month");
  expect(html).not.toContain("Pay for next month");
  expect(html).toContain("Paying now keeps your unused days");
});

it("lets them pay for the next month near the end of the plan", () => {
  expect(show({ autopay: "by-hand", canPayNext: true })).toContain("Pay for next month");
});

it("still offers renewal to everyone else", () => {
  expect(show({ autopay: "offer" })).toContain("Renews every month");
});
