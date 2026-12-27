import type { Metadata } from "next";
import { GuideArticle } from "@/components/marketing/guide-article";
import { marketingMetadata } from "@/lib/seo/metadata";

const path = "/guides/choose-india-post-shipping-tool";
const description =
  "Post office counter, India Post API, store plugin, courier aggregator or booking software: how each works, who it suits and what to ask before you pay.";

export const metadata: Metadata = marketingMetadata({
  title: "How to Choose an India Post Shipping Tool",
  description,
  path,
  keywords: [
    "India Post shipping tool",
    "India Post API integration",
    "India Post plugin",
    "India Post vs courier aggregator",
    "India Post booking software comparison",
  ],
});

const faqs = [
  {
    q: "Do I need software to ship with India Post?",
    a: "No. If you send a few parcels a week, the post office counter is enough. Software helps when copying addresses, printing labels and sending tracking numbers starts to take up your day.",
  },
  {
    q: "Can I use the India Post API myself?",
    a: "Yes, if you have a Customer ID and a developer. India Post's onboarding document describes a request through its sales team, then testing with its technology centre before you go live.",
  },
  {
    q: "Is a courier aggregator the same as an India Post contract?",
    a: "No. With an aggregator you usually ship on its account and pay its price. With a contract, the account, the rates and the bill are between you and India Post.",
  },
  {
    q: "Will a tool give me cheaper India Post rates?",
    a: "A tool that books on your own contract does not change your rates. Those come from India Post. Be careful with any offer that does not say whose contract your parcels travel on.",
  },
] as const;

export default function ChooseToolGuide() {
  return (
    <GuideArticle
      title="How to choose an India Post shipping tool"
      description={description}
      path={path}
      published="2026-12-23"
      updated="2026-12-23"
      directAnswer="Start with how many parcels you send and whose account you want to use. A few a week: go to the counter. Several couriers and no India Post contract: look at an aggregator. Your own contract and regular orders: use a store plugin or booking software. Build on the API only if you have a developer."
      sections={[
        {
          id: "who-wrote-this",
          title: "Who wrote this",
          paragraphs: [
            "We make PostBus, which is one of the options below, so read this with that in mind. We compare types of tool instead of naming rivals, because their prices and features change often. We also say when PostBus is the wrong choice.",
          ],
        },
        {
          id: "five-options",
          title: "The five options side by side",
          paragraphs: ["Tools within a type differ, so treat this as a starting point."],
          tables: [
            {
              title: "Ways to book India Post parcels",
              columns: ["Option", "Whose account", "Good for", "Main drawback"],
              rows: [
                ["Post office counter", "None needed", "A few parcels a week", "Retail rates, and tracking is copied by hand"],
                ["India Post API", "Yours", "Large sellers with developers", "You build it, test it and maintain it"],
                ["Store plugin", "Usually yours", "One WooCommerce or Shopify store", "Tied to that store, and updates are your job"],
                ["Courier aggregator", "Usually the aggregator's", "Sellers who want many couriers", "You pay the aggregator's price, not your contract rate"],
                ["India Post booking software", "Usually yours", "Regular shipping on your own contract", "A software fee on top of postage"],
              ],
            },
          ],
        },
        {
          id: "api",
          title: "What using the India Post API involves",
          paragraphs: [
            "India Post lets business customers connect their own systems. Its onboarding document describes a request raised through the India Post sales team, with your Customer ID, the services you use and the public IP address of your server. You then work through test tasks with CEPT, India Post's technology centre.",
            "After that you still need labels, error handling and tracking updates, and someone to fix things when the API changes. That is worth it for a large business. For most stores it costs more than buying a tool.",
          ],
          link: { href: "/india-post-api-integration", label: "India Post API integration, step by step" },
        },
        {
          id: "questions",
          title: "Questions to ask before you pay",
          paragraphs: ["Put these to any seller of shipping software, including us."],
          bullets: [
            "Whose India Post contract will my parcels travel on?",
            "Who bills me for postage, and at what rate?",
            "Who receives my COD money, and when?",
            "Does it support both Speed Post Parcel and India Post Parcel?",
            "What happens when a booking fails? Can I see the reason and try again?",
            "Does the tracking number go back to my store by itself?",
            "Is there a limit on orders, stores or team members?",
            "How are my India Post password and customer addresses protected?",
            "Can I take my order data with me if I leave?",
          ],
        },
        {
          id: "when-postbus-fits",
          title: "When PostBus fits, and when it does not",
          paragraphs: [
            "PostBus is booking software for sellers who have their own India Post account, or are getting one. It imports Shopify and WooCommerce orders, books them on your contract, prints labels and follows delivery. India Post bills you for postage directly.",
          ],
          bullets: [
            "Good fit: you ship regularly with India Post and copy orders by hand today",
            "Good fit: you sell on Shopify or WooCommerce and also take phone or WhatsApp orders",
            "Poor fit: you want to compare several couriers for every order",
            "Poor fit: you send only a few parcels a month",
            "Poor fit: you do not want an India Post contract of your own",
          ],
          link: { href: "/pricing", label: "See PostBus plans and prices" },
        },
        {
          id: "test-first",
          title: "Test before you commit",
          paragraphs: [
            "Use a free trial with real orders. Book three or four parcels: one prepaid, one COD, one heavy and one to a difficult pincode. Check that the label is accepted at your post office, that tracking reaches your store, and that the postage matches India Post's rate table.",
          ],
          link: { href: "/guides/india-post-parcel-rates", label: "Check India Post's current rates" },
        },
      ]}
      sources={[
        {
          label: "India Post CEPT: how ecommerce customers get API access",
          href: "https://utilities.cept.gov.in/dop/pdfbind.ashx?id=5778",
        },
        {
          label: "India Post: India Post Parcel (Contractual)",
          href: "https://www.indiapost.gov.in/mail&Parcel/mailproducts/premiumservices/businessparcel",
        },
      ]}
      faqs={faqs}
      relatedLinks={[
        {
          href: "/shopify-india-post",
          label: "India Post for Shopify",
          description: "What syncs, and how to connect your store.",
        },
        {
          href: "/woocommerce-india-post",
          label: "India Post for WooCommerce",
          description: "Connect with an API key instead of a plugin.",
        },
        {
          href: "/india-post-customer-id",
          label: "India Post Customer ID",
          description: "Get your own account and contract.",
        },
      ]}
    />
  );
}
