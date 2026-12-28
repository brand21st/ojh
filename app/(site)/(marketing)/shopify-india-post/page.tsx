import type { Metadata } from "next";
import { IntentPage } from "@/components/marketing/intent-page";
import { marketingMetadata } from "@/lib/seo/metadata";

const description =
  "Connect Shopify to India Post with your own Customer ID. Import orders, book Speed Post or Business Parcel, print labels and send tracking back to Shopify.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post Shopify Integration: Setup and Tracking",
  description,
  path: "/shopify-india-post",
  keywords: [
    "India Post Shopify integration",
    "Shopify India Post integration",
    "India Post integration with Shopify",
    "India Post Shopify app",
    "Shopify India Post shipping",
    "Shopify Speed Post integration",
    "India Post COD Shopify",
  ],
});

const faqs = [
  {
    q: "Can I use India Post shipping with Shopify?",
    a: "Yes. PostBus imports your Shopify orders, books them through your own India Post Customer ID, creates the shipping labels and adds the tracking number to the Shopify order.",
  },
  {
    q: "Do I need an India Post Customer ID?",
    a: "Yes. Shopify supplies the order, and your India Post Customer ID supplies the carrier account, contracts and rates. PostBus does not create an India Post account for you or charge India Post postage.",
  },
  {
    q: "How do I connect Shopify to PostBus?",
    a: "Create an app in your Shopify Dev Dashboard, copy its Client ID and Client secret into PostBus under Integrations → Shopify, save them, then click Connect Shopify and approve access.",
  },
  {
    q: "Which Shopify orders are imported?",
    a: "When you connect, PostBus imports open orders that are unfulfilled or partially fulfilled. New and updated orders then arrive automatically. Orders you fulfilled earlier are not imported.",
  },
  {
    q: "Does India Post COD work with Shopify orders?",
    a: "Yes. Cash on Delivery orders arrive marked as COD. If Shopify shows a payment as pending, PostBus asks you to choose Prepaid or COD before the order can be booked. Your India Post account must be set up for COD.",
  },
  {
    q: "Does the India Post tracking number go back to Shopify?",
    a: "Yes. With Auto Shopify fulfillment on, which is the default, PostBus adds the tracking number and a tracking link to the Shopify order after booking. In-transit and delivered updates follow from India Post scans.",
  },
  {
    q: "Are orders booked automatically?",
    a: "Not unless you turn that on. Orders are imported automatically, but auto booking is off by default, so you check each parcel and choose when to book.",
  },
  {
    q: "Can I book many Shopify orders at once?",
    a: "Yes. Select the orders and use Bulk book. Each order keeps its own service, weight and size.",
  },
  {
    q: "Can I mix Shopify and manual orders?",
    a: "Yes. Shopify orders and shipments you create by hand are managed together in one workspace.",
  },
] as const;

export default function ShopifyIndiaPostPage() {
  return (
    <IntentPage
      eyebrow="Shopify integration"
      title="India Post integration for Shopify stores"
      description={description}
      directAnswer="To ship Shopify orders with India Post, connect your store and your India Post Customer ID to PostBus. Unfulfilled orders are imported, you book them as Speed Post or Business Parcel and print the labels, and the tracking number is added to each Shopify order."
      path="/shopify-india-post"
      video={{
        name: "Watch: connect Shopify to India Post",
        description:
          "A 90-second walkthrough of connecting a Shopify store, booking an order with India Post, and sending tracking back to Shopify. It uses sample data.",
        src: "/videos/postbus-shopify-setup.mp4",
        poster: "/videos/postbus-shopify-setup-poster.webp",
        duration: "PT1M29S",
        uploadDate: "2026-12-05",
      }}
      sections={[
        {
          title: "What you need before you start",
          paragraphs: [
            "The Shopify side takes a few minutes. The India Post account takes longer, so start there if you don’t have one.",
          ],
          bullets: [
            "An India Post Customer ID, its password and at least one Contract ID",
            "A barcode (AWB) range from India Post for the services you use",
            "Owner or staff access that can create apps for your Shopify store",
            "Your store’s myshopify.com address",
          ],
        },
        {
          title: "Orders arrive ready to check",
          paragraphs: [
            "PostBus brings in the customer, products, quantities, shipping address and payment status, so nobody retypes an address into a booking form.",
          ],
          bullets: [
            "Unfulfilled and partially fulfilled orders on first import",
            "New and changed orders without a manual refresh",
            "A sync button on the Orders page when you want to check now",
          ],
        },
        {
          title: "COD and pending payments",
          paragraphs: [
            "Booking a prepaid parcel as COD, or the other way round, is an expensive mistake. PostBus reads the payment from Shopify and stops when it isn’t clear.",
          ],
          bullets: [
            "Paid orders are marked Paid, and Cash on Delivery orders COD",
            "Partly paid orders are marked Partial",
            "Pending orders wait until you choose Prepaid or COD",
          ],
        },
        {
          title: "Tracking your customer can follow",
          paragraphs: [
            "After booking, PostBus fulfils the Shopify order with the India Post article number and a tracking link, so you don’t paste tracking numbers one at a time.",
          ],
          bullets: [
            "Tracking number and link on the Shopify order",
            "In-transit and delivered updates from India Post scans",
            "One switch to turn this off if you fulfil orders another way",
          ],
        },
      ]}
      tables={[
        {
          title: "What syncs between Shopify and India Post",
          intro: "What PostBus does at each stage, and what stays under your control.",
          columns: ["Stage", "What happens", "Automatic?"],
          rows: [
            ["Import orders", "Open, unfulfilled Shopify orders appear in PostBus", "Yes, on by default"],
            ["Confirm payment", "Pending payments are set to Prepaid or COD", "No, you choose"],
            ["Book the parcel", "India Post booking with your Customer ID and contract", "Off by default"],
            ["Create the label", "India Post label with barcode, ready to print", "Yes, on by default"],
            ["Fulfil in Shopify", "Tracking number and link added to the order", "Yes, on by default"],
            ["Update delivery status", "In-transit and delivered scans sent to Shopify", "Yes, with fulfilment on"],
          ],
          note: "You can change these switches on the Automation page in PostBus. One Shopify store connects to each PostBus workspace.",
        },
      ]}
      stepsTitle="How to connect Shopify to India Post"
      steps={[
        {
          title: "Add your India Post account",
          description:
            "In PostBus, enter your Customer ID, password and Contract ID, then add your barcode range and pickup address.",
        },
        {
          title: "Create an app in Shopify",
          description:
            "In the Shopify Dev Dashboard, create an app for your store. PostBus shows the scopes and webhook URL to copy into it.",
        },
        {
          title: "Save the credentials in PostBus",
          description:
            "Open Integrations → Shopify. Enter your shop domain, Client ID and Client secret, then click Save credentials. The secret is stored encrypted.",
        },
        {
          title: "Connect and approve",
          description:
            "Click Connect Shopify and approve access in your Shopify admin. The status changes to Connected and your open orders start importing.",
        },
        {
          title: "Check and book",
          description:
            "Select an order, check the weight, size and service, and click Ship. For several orders, select them and use Bulk book.",
        },
        {
          title: "Print and hand over",
          description:
            "Print the label, pack the parcel and hand it to India Post. The tracking number is already on the Shopify order.",
        },
      ]}
      sources={[
        {
          label: "Shopify: manage your app’s Client ID and Client secret",
          href: "https://shopify.dev/docs/apps/build/authentication-authorization/manage-credentials",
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
          href: "/woocommerce-india-post",
          label: "India Post for WooCommerce",
          description: "Selling on WordPress instead? See the WooCommerce setup.",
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
