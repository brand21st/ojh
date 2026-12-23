import { connection } from "next/server";
import { PricingPlanGrid } from "@/components/landing/pricing-plan-grid";
import { Container } from "@/components/ui/container";
import { gstInclusiveLabelEnabled } from "@/modules/billing/inclusive-tax";
import { getPublicPlans } from "@/modules/billing/public-plans";

export async function PricingPreview() {
  // Request time: the GST label below reads a runtime env var that is absent at build.
  await connection();
  const plans = await getPublicPlans();

  return (
    <section id="pricing" className="bg-white py-14 sm:py-20 lg:py-24">
      <Container>
        <div className="mx-auto max-w-3xl text-center">
          <p className="inline-flex rounded-full bg-brand/10 px-4 py-1.5 text-xs font-bold uppercase tracking-[0.18em] text-brand-dark">
            Simple pricing
          </p>
          <h2 className="mt-4 text-3xl font-bold tracking-tight text-ink sm:text-4xl lg:text-[42px]">
            Choose a plan after a full-feature trial
          </h2>
          <p className="mt-3 text-base text-muted sm:text-lg">
            New accounts get 7 days with every PostBus feature unlocked. Then pick a plan by
            monthly India Post booking volume. Postage is billed by India Post, not PostBus.
          </p>
        </div>

        {plans.length ? (
          <PricingPlanGrid plans={plans} inclusiveLabel={gstInclusiveLabelEnabled()} />
        ) : (
          <p className="mt-10 text-center text-sm text-muted">
            Plans are loading from billing. Check{" "}
            <a href="/pricing" className="font-semibold text-brand hover:underline">
              the pricing page
            </a>{" "}
            or start a trial and choose a plan in the dashboard.
          </p>
        )}
      </Container>
    </section>
  );
}
