import type { Metadata } from "next";
import { GuideCards } from "@/components/marketing/guide-article";
import { Container } from "@/components/ui/container";
import { breadcrumbJsonLd, serializeJsonLd, webPageJsonLd } from "@/lib/seo/json-ld";
import { marketingMetadata } from "@/lib/seo/metadata";

const description =
  "Plain guides to selling online with India Post: opening an account, parcel rates, cash on delivery, and connecting Shopify or WooCommerce.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post Guides for Online Sellers",
  description,
  path: "/guides",
});

const groups = [
  {
    title: "Costs and accounts",
    links: [
      {
        href: "/india-post-customer-id",
        label: "India Post Customer ID",
        description: "What it is, how it differs from a Contract ID, and how to get one.",
      },
      {
        href: "/guides/india-post-parcel-rates",
        label: "India Post parcel charges per kg",
        description: "2026 prices for every weight, at the counter and on a contract, with a free calculator.",
      },
      {
        href: "/guides/india-post-cod-charges",
        label: "India Post COD charges",
        description: "The fee, the ₹50,000 limit, how you are billed and what happens on refusal.",
      },
    ],
  },
  {
    title: "Booking and delivery",
    links: [
      {
        href: "/guides/india-post-bulk-booking-excel",
        label: "India Post bulk booking Excel format",
        description: "Free sample file, what goes in each column, and mistakes to avoid.",
      },
      {
        href: "/guides/india-post-tracking-status-meaning",
        label: "India Post tracking status meaning",
        description: "On hold, door locked, addressee absent and returned, and what to do next.",
      },
      {
        href: "/india-post-api-integration",
        label: "India Post API integration",
        description: "How to get API access, and how to connect without building it yourself.",
      },
    ],
  },
  {
    title: "Tools and store setup",
    links: [
      {
        href: "/guides/choose-india-post-shipping-tool",
        label: "Choosing an India Post shipping tool",
        description: "Five ways to book parcels, and the questions to ask before you pay.",
      },
      {
        href: "/shopify-india-post",
        label: "Connect Shopify",
        description: "Import Shopify orders, book them and send tracking back.",
      },
      {
        href: "/woocommerce-india-post",
        label: "Connect WooCommerce",
        description: "Link your store with an API key. There is no plugin to install.",
      },
    ],
  },
] as const;

export default function GuidesPage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd([
            webPageJsonLd({ name: "India Post guides for online sellers", description, path: "/guides" }),
            breadcrumbJsonLd([
              { name: "Home", path: "/" },
              { name: "Guides", path: "/guides" },
            ]),
          ]),
        }}
      />
      <section className="border-b border-border bg-white py-14 sm:py-20">
        <Container className="max-w-5xl">
          <h1 className="max-w-3xl text-balance text-4xl font-extrabold tracking-tight text-ink sm:text-5xl">
            India Post guides for online sellers
          </h1>
          <p className="mt-6 max-w-3xl text-lg leading-relaxed text-muted">
            What sellers ask before they start shipping with India Post. Rates and fees come from
            India Post&apos;s own pages and rules, and each guide shows when we last checked them.
          </p>
        </Container>
      </section>
      <section className="bg-surface py-16 sm:py-20">
        <Container className="max-w-5xl space-y-14">
          {groups.map((group) => (
            <div key={group.title}>
              <h2 className="text-2xl font-bold tracking-tight text-ink">{group.title}</h2>
              <GuideCards links={group.links} />
            </div>
          ))}
        </Container>
      </section>
    </>
  );
}
