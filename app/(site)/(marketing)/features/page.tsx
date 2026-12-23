import type { Metadata } from "next";
import Link from "next/link";
import {
  Activity,
  Barcode,
  Boxes,
  Check,
  FileText,
  PackageCheck,
  RefreshCw,
  ShoppingBag,
  Zap,
} from "lucide-react";
import { FinalCta } from "@/components/landing/final-cta";
import { buttonVariants } from "@/components/ui/button";
import { Container } from "@/components/ui/container";
import { SectionHeading } from "@/components/ui/section-heading";
import { breadcrumbJsonLd, serializeJsonLd, webPageJsonLd } from "@/lib/seo/json-ld";
import { marketingMetadata } from "@/lib/seo/metadata";
import { siteConfig } from "@/lib/site-config";
import { cn } from "@/lib/utils";

const description =
  "India Post shipping software for ecommerce: order sync, India Post booking, labels, manifests, tracking and invoices.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post Booking, Label and Tracking Features",
  description,
  path: "/features",
});

const deepFeatures = [
  {
    icon: ShoppingBag,
    title: "Shopify and WooCommerce order sync",
    description:
      "New and updated store orders arrive in PostBus on their own, so nobody retypes addresses into a booking screen.",
    points: [
      "Shopify and WooCommerce orders in one list",
      "Manual orders for phone, WhatsApp and marketplace sales",
      "A shareable order link customers can fill in themselves",
    ],
    link: { href: "/shopify-india-post", label: "Shopify integration" },
  },
  {
    icon: PackageCheck,
    title: "India Post booking",
    description:
      "Book shipments through the India Post Customer ID and service contracts you already have. India Post keeps billing you for postage.",
    points: [
      "Uses your own barcode range and pickup office",
      "Prepaid and COD parcels",
      "Booking errors shown on the order, ready to fix and retry",
    ],
    link: { href: "/india-post-customer-id", label: "How the Customer ID works" },
  },
  {
    icon: Boxes,
    title: "Bulk processing",
    description:
      "Select a day's orders and move them through booking and labels together. Bulk tools are available on eligible plans.",
    points: [
      "Book many selected orders in one go",
      "Upload orders from an Excel sheet",
      "Print or download many labels as one PDF",
    ],
    link: { href: "/pricing", label: "Compare plans" },
  },
  {
    icon: Barcode,
    title: "Labels and automatic printing",
    description:
      "Each booked shipment gets its India Post barcode label and a shipping slip, ready to print or reprint.",
    points: [
      "A6, 4×6 and A4 paper sizes",
      "Several labels arranged on one sheet",
      "Windows Print Agent that prints labels as orders are booked",
    ],
    link: { href: "/india-post-shipping-label", label: "India Post shipping labels" },
  },
  {
    icon: FileText,
    title: "Manifests",
    description:
      "Labelled parcels are grouped by booking office and date, so the pickup list is ready when India Post arrives.",
    points: [
      "Export as India Post Excel, CSV or PDF",
      "Email the manifest to your post office",
      "Record who received the parcels at handover",
    ],
    link: { href: "/india-post-shipping", label: "India Post shipping workflow" },
  },
  {
    icon: RefreshCw,
    title: "Tracking and delivery updates",
    description:
      "India Post scans appear beside each order, and failed deliveries and returns are listed separately.",
    points: [
      "Tracking numbers sent back to Shopify and WooCommerce",
      "A branded tracking page for your customers",
      "NDR and RTO parcels in their own view",
    ],
    link: { href: "/india-post-tracking", label: "India Post tracking" },
  },
  {
    icon: Zap,
    title: "Automation",
    description:
      "Switch on only the steps you want PostBus to handle. Some switches depend on your plan.",
    points: [
      "Create shipments and queue bookings for imported orders",
      "Generate labels and add parcels to the day's manifest",
      "WhatsApp messages when a parcel is booked, moving or delivered",
    ],
    link: { href: "/woocommerce-india-post", label: "WooCommerce integration" },
  },
  {
    icon: Activity,
    title: "Invoices and shipping analytics",
    description:
      "Create invoices next to the order they belong to, and see shipping activity and delivery status over time.",
    points: [
      "Invoices linked to orders and shipments",
      "Shipment status breakdown",
      "Filter activity by date",
    ],
    link: { href: "/pricing", label: "See what each plan includes" },
  },
] as const;

export default function FeaturesPage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd([
            webPageJsonLd({ name: "PostBus features", description, path: "/features" }),
            breadcrumbJsonLd([
              { name: "Home", path: "/" },
              { name: "Features", path: "/features" },
            ]),
          ]),
        }}
      />
      <section className="border-b border-border bg-white py-16 sm:py-20">
        <Container>
          <SectionHeading
            align="left"
            as="h1"
            eyebrow="Features"
            title="Everything between order and delivery."
            description="PostBus connects India Post Customer ID bookings to Shopify, WooCommerce and manual orders — labels, manifests, tracking and invoices in one workspace."
            className="max-w-3xl"
          />
          <Link
            href={siteConfig.getStartedUrl}
            className={cn(buttonVariants({ variant: "primary", size: "lg" }), "mt-8 inline-flex")}
          >
            Start Free Trial
          </Link>
        </Container>
      </section>

      <section className="bg-surface py-16 sm:py-20">
        <Container>
          <div className="grid gap-5 md:grid-cols-2">
            {deepFeatures.map((feature) => (
              <article
                key={feature.title}
                className="flex flex-col rounded-[24px] border border-border bg-white p-6 card-shadow sm:p-8"
              >
                <feature.icon className="mb-4 size-5 text-brand" aria-hidden="true" />
                <h2 className="text-xl font-semibold text-ink">{feature.title}</h2>
                <p className="mt-2 leading-relaxed text-muted">
                  {feature.description}
                </p>
                <ul className="mt-5 space-y-2.5">
                  {feature.points.map((point) => (
                    <li key={point} className="flex gap-3 text-sm leading-relaxed text-zinc-700">
                      <Check className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden="true" />
                      <span>{point}</span>
                    </li>
                  ))}
                </ul>
                <Link
                  href={feature.link.href}
                  className="mt-auto pt-6 text-sm font-semibold text-brand hover:underline"
                >
                  {feature.link.label} →
                </Link>
              </article>
            ))}
          </div>
        </Container>
      </section>

      <FinalCta />
    </>
  );
}
