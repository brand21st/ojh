import type { Metadata } from "next";
import { IntentPage } from "@/components/marketing/intent-page";
import { marketingMetadata } from "@/lib/seo/metadata";

const description =
  "Connect WooCommerce to India Post without a plugin. Import orders, book with your own Customer ID, print labels and send tracking back to WooCommerce.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post WooCommerce Integration, No Plugin",
  description,
  path: "/woocommerce-india-post",
  keywords: [
    "India Post WooCommerce plugin",
    "India Post WooCommerce integration",
    "WooCommerce India Post integration",
    "WooCommerce India Post shipping plugin",
    "WooCommerce Speed Post integration",
    "India Post tracking for WooCommerce",
    "WooCommerce shipping label India Post",
    "WordPress India Post shipping",
  ],
});

const faqs = [
  {
    q: "Is there an India Post plugin for WooCommerce?",
    a: "PostBus does the job without a plugin. It connects through the WooCommerce REST API with a key you create in WooCommerce settings, so there is nothing to install or update on your WordPress site.",
  },
  {
    q: "How do I connect WooCommerce to India Post?",
    a: "Create a Read/Write REST API key in WooCommerce, then paste your store URL, consumer key and consumer secret into PostBus. Add your India Post Customer ID and you can book orders from one screen.",
  },
  {
    q: "Which WooCommerce orders are imported?",
    a: "The first import brings in Processing and On hold orders from the last 30 days. You can change the statuses and choose 7, 30 or 90 days. New and updated orders then arrive automatically.",
  },
  {
    q: "Are COD orders supported?",
    a: "Yes. Orders paid with WooCommerce Cash on Delivery are imported as COD, and refunds are taken off the amount to collect. Your India Post account must be set up for COD.",
  },
  {
    q: "Do I need an India Post Customer ID?",
    a: "Yes. PostBus books shipments through your own India Post Customer ID. It does not create an India Post account for you or charge India Post postage.",
  },
  {
    q: "Does the tracking number go back to WooCommerce?",
    a: "Yes, if you turn it on. Send AWB to WooCommerce saves the tracking number to the order, and Add a customer tracking note adds a note with the tracking link that you and the customer can see. Both are off by default.",
  },
  {
    q: "Does PostBus change the WooCommerce order status?",
    a: "No. Booking a parcel does not mark the WooCommerce order as Completed. You stay in charge of when an order is completed in your store.",
  },
  {
    q: "The connection fails. What should I check?",
    a: "Check that the store URL starts with https:// and that the API key has Read/Write permission. A read-only key cannot set up instant order updates. Then use Test connection before connecting.",
  },
  {
    q: "Can I use WooCommerce and Shopify together?",
    a: "Yes. A PostBus workspace can connect one WooCommerce store and one Shopify store, and you can add orders by hand. They all appear in the same Orders list.",
  },
] as const;

export default function WooCommerceIndiaPostPage() {
  return (
    <IntentPage
      eyebrow="WooCommerce integration"
      title="India Post shipping for WooCommerce, without a plugin"
      description={description}
      directAnswer="You don’t need an India Post plugin for WooCommerce. Create a Read/Write REST API key in WooCommerce and paste it into PostBus. Your orders are imported, you book them with your own India Post Customer ID and print the labels, and PostBus can add the tracking number to each WooCommerce order."
      path="/woocommerce-india-post"
      video={{
        name: "Watch: connect WooCommerce to India Post",
        description:
          "A 90-second walkthrough of creating the API key, connecting the store, booking an order and sending tracking back to WooCommerce. It uses sample data.",
        src: "/videos/postbus-woocommerce-setup.mp4",
        poster: "/videos/postbus-woocommerce-setup-poster.webp",
        duration: "PT1M29S",
        uploadDate: "2026-12-23",
      }}
      sections={[
        {
          title: "What you need before you start",
          paragraphs: [
            "Creating the WooCommerce key takes a few minutes. The India Post account takes longer, so start there if you don’t have one.",
          ],
          bullets: [
            "An India Post Customer ID, its password and at least one Contract ID",
            "A barcode (AWB) range from India Post for the services you use",
            "A WordPress login that can open WooCommerce settings",
            "A store address that starts with https://",
          ],
        },
        {
          title: "Orders arrive ready to check",
          paragraphs: [
            "PostBus brings in the customer, products, variations, shipping address and totals, so nobody retypes an address or pincode into a booking form.",
          ],
          bullets: [
            "You choose which order statuses to import",
            "Weights converted from your store’s unit setting",
            "The billing address is used when shipping is empty",
          ],
        },
        {
          title: "COD amounts that match the order",
          paragraphs: [
            "WooCommerce Cash on Delivery orders are imported as COD, and paid orders as Paid. If you refund part of an order, the refund is taken off the amount India Post collects.",
          ],
          bullets: [
            "COD read from the WooCommerce payment method",
            "Refunds taken off the amount to collect",
            "The same order is never imported twice",
          ],
        },
        {
          title: "A simple, secure connection",
          paragraphs: [
            "PostBus uses the official WooCommerce REST API. Your consumer secret is stored encrypted and is not shown again after you connect.",
          ],
          bullets: [
            "No plugin to install or keep updated",
            "Signed order updates from your store",
            "Imported orders stay in PostBus if you disconnect",
          ],
        },
      ]}
      tables={[
        {
          title: "What syncs between WooCommerce and India Post",
          intro: "What PostBus does at each stage, and what stays under your control.",
          columns: ["Stage", "What happens", "Automatic?"],
          rows: [
            ["Import orders", "Orders in your chosen statuses appear in PostBus", "Yes, on by default"],
            ["Book the parcel", "India Post booking with your Customer ID and contract", "Off by default"],
            ["Create the label", "India Post label with barcode, ready to print", "Yes, on by default"],
            ["Save the tracking number", "AWB and tracking link saved to the WooCommerce order", "Off by default"],
            ["Tell the customer", "Order note with the tracking link", "Off by default"],
            ["Complete the order", "The WooCommerce status stays as it is", "No, you choose"],
          ],
          note: "Turn on both tracking options to see the number in WooCommerce. The saved AWB is a hidden order field, and the note is the part you and the customer can read.",
        },
      ]}
      stepsTitle="How to connect WooCommerce to India Post"
      steps={[
        {
          title: "Add your India Post account",
          description:
            "In PostBus, enter your Customer ID, password and Contract ID, then add your barcode range and pickup address.",
        },
        {
          title: "Create a WooCommerce API key",
          description:
            "In WordPress, go to WooCommerce → Settings → Advanced → REST API. Add a key and set its permission to Read/Write.",
        },
        {
          title: "Connect the store",
          description:
            "In PostBus, open Integrations → WooCommerce. Paste the store URL, consumer key and consumer secret, click Test connection, then Connect store.",
        },
        {
          title: "Choose what to import",
          description:
            "Pick the order statuses and how far back to go. The import starts straight away, and new orders arrive automatically after that.",
        },
        {
          title: "Check and book",
          description:
            "Select an order, check the weight, size and service, and click Ship. For several orders, select them and use Bulk book.",
        },
        {
          title: "Print and share tracking",
          description:
            "Print the label and hand the parcel to India Post. With both tracking options on, the customer gets a note with the tracking link.",
        },
      ]}
      sources={[
        {
          label: "WooCommerce: how to create REST API keys",
          href: "https://woocommerce.com/document/woocommerce-rest-api/",
        },
      ]}
      faqs={faqs}
      relatedLinks={[
        {
          href: "/india-post-customer-id",
          label: "India Post Customer ID",
          description: "What it is, which documents you need and how to get one.",
        },
        {
          href: "/india-post-shipping",
          label: "India Post rates and services",
          description: "Compare Speed Post and parcel prices, weight limits and discounts.",
        },
        {
          href: "/india-post-shipping-label",
          label: "India Post shipping labels",
          description: "How labels and barcodes work for each parcel.",
        },
        {
          href: "/shopify-india-post",
          label: "India Post for Shopify",
          description: "Selling on Shopify too? See the Shopify setup.",
        },
        {
          href: "/guides/india-post-parcel-rates",
          label: "India Post parcel charges per kg",
          description: "Every weight at 2026 prices, with a free calculator.",
        },
        {
          href: "/guides/india-post-cod-charges",
          label: "India Post COD charges",
          description: "The fee, the limit and how you are paid.",
        },
      ]}
    />
  );
}
