import type { Metadata } from "next";
import { connection } from "next/server";
import { FinalCta } from "@/components/landing/final-cta";
import { SeoFaq } from "@/components/marketing/seo-faq";
import { Container } from "@/components/ui/container";
import { SectionHeading } from "@/components/ui/section-heading";
import { PricingToggle } from "@/app/(site)/(marketing)/pricing/pricing-toggle";
import {
  entityIds,
  faqJsonLd,
  serializeJsonLd,
  webPageJsonLd,
} from "@/lib/seo/json-ld";
import { absoluteUrl, marketingMetadata } from "@/lib/seo/metadata";
import { gstInclusiveLabelEnabled } from "@/modules/billing/inclusive-tax";
import { siteConfig } from "@/lib/site-config";
import { getPublicPlans } from "@/modules/billing/public-plans";

export const metadata: Metadata = marketingMetadata({
  title: "India Post Shipping Software Pricing",
  description:
    "PostBus plans for India Post shipping management — Starter, Pro and Business with monthly or yearly billing and a 7-day full-feature trial.",
  path: "/pricing",
});

const pricingFaqs = [
  {
    q: "Is India Post postage included in PostBus pricing?",
    a: "No. PostBus is shipping management software. India Post bills your business separately for postage and carrier services.",
  },
  {
    q: "What is included in the 7-day trial?",
    a: "New workspaces receive a 7-day trial with every PostBus feature unlocked. One trial is available per email address or WhatsApp number.",
  },
  {
    q: "Can I pay yearly?",
    a: "Yes. PostBus offers monthly billing and yearly billing with a 20% discount.",
  },
  {
    q: "How do order limits work?",
    a: "Each plan has an order allowance that resets every month, on monthly and yearly plans. Choose the plan that matches your India Post shipping volume.",
  },
] as const;

export default async function PricingPage() {
  // Request time: the GST label below reads a runtime env var that is absent at build.
  await connection();
  const plans = await getPublicPlans();
  const offerSchema =
    plans.length > 0
      ? {
          "@context": "https://schema.org",
          "@type": "SoftwareApplication",
          "@id": entityIds.application,
          name: siteConfig.name,
          applicationCategory: "BusinessApplication",
          operatingSystem: "Web",
          offers: plans.flatMap((plan) => [
            {
              "@type": "Offer",
              name: `${plan.name} monthly`,
              url: absoluteUrl("/pricing"),
              price: (plan.monthlyPricePaise / 100).toFixed(2),
              priceCurrency: "INR",
              category: "monthly subscription",
              availability: "https://schema.org/InStock",
            },
            {
              "@type": "Offer",
              name: `${plan.name} yearly`,
              url: absoluteUrl("/pricing"),
              price: (plan.yearlyPricePaise / 100).toFixed(2),
              priceCurrency: "INR",
              category: "yearly subscription",
              availability: "https://schema.org/InStock",
            },
          ]),
        }
      : null;

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd(
            [
              webPageJsonLd({
                name: "PostBus pricing",
                description:
                  "Monthly and yearly plans for PostBus India Post shipping management software.",
                path: "/pricing",
              }),
              offerSchema,
              faqJsonLd(pricingFaqs),
            ].filter(Boolean)
          ),
        }}
      />
      <section className="border-b border-border bg-white py-16 sm:py-20">
        <Container>
          <SectionHeading
            as="h1"
            title={
              <>
                Simple shipping software.
                <br />
                Built to grow with you.
              </>
            }
            description="Three plans billed in INR. New workspaces get a 7-day trial with every PostBus feature unlocked. Monthly or yearly (20% off). Order limits reset each billing period. India Post postage is billed separately."
          />
        </Container>
      </section>
      <section className="bg-surface py-16 sm:py-20">
        <Container>
          <PricingToggle plans={plans} inclusiveLabel={gstInclusiveLabelEnabled()} />
        </Container>
      </section>
      <SeoFaq title="PostBus pricing questions" entries={pricingFaqs} />
      <FinalCta />
    </>
  );
}
