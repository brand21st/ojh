import type { Metadata } from "next";
import { IntentPage } from "@/components/marketing/intent-page";
import { marketingMetadata } from "@/lib/seo/metadata";

const description =
  "How to get India Post API access, what you need before you start, and how to book parcels, print labels and get tracking without building it all yourself.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post API Integration: Access and Setup",
  description,
  path: "/india-post-api-integration",
  keywords: [
    "India Post API",
    "India Post API integration",
    "India Post API documentation",
    "India Post tracking API",
    "India Post booking API",
    "India Post API for ecommerce",
    "Speed Post API",
  ],
});

const faqs = [
  {
    q: "Does India Post have an API?",
    a: "Yes. India Post offers business customers an API for booking, tracking, tariffs and PIN codes. It is given on request to customers with an account. It is not an open API with instant sign-up.",
  },
  {
    q: "Is the India Post API free?",
    a: "We did not find a published fee for API access. You need an India Post account and you pay India Post for postage. Ask your sales contact at India Post to confirm before you start.",
  },
  {
    q: "Where can I get the India Post API documentation?",
    a: "India Post's own process says its sales team shares the latest API document prepared by CEPT, its technology centre. Ask your postal division or marketing executive. Copies on other websites are often out of date.",
  },
  {
    q: "Can I get an India Post tracking API without booking through it?",
    a: "Yes. India Post's onboarding document says a customer can receive tracking data without sending bookings through the API, and the other way round.",
  },
  {
    q: "Do I need a developer to connect Shopify or WooCommerce?",
    a: "Not with PostBus. You connect the store and your India Post account on screen. You only need a developer if you want to connect your own software through the PostBus API.",
  },
  {
    q: "Can I test before I book real parcels?",
    a: "Yes. PostBus has test keys. Test orders, bookings, labels and tracking work the same way, but nothing is sent to India Post.",
  },
] as const;

export default function IndiaPostApiIntegrationPage() {
  return (
    <IntentPage
      eyebrow="India Post API integration"
      title="India Post API integration for online sellers"
      description={description}
      directAnswer="An India Post API integration sends orders from your store or software to India Post, and brings back labels and tracking. You can ask India Post for direct API access and build it yourself, or connect through PostBus, which works with Shopify, WooCommerce or your own software. Both ways use your own India Post Customer ID."
      path="/india-post-api-integration"
      sections={[
        {
          title: "What the integration does for you",
          paragraphs: [
            "Without it, someone types each address into the India Post portal or an Excel sheet, then copies the tracking number back to the store. A good integration removes both jobs.",
          ],
          bullets: [
            "Books each order as an India Post article with its own barcode",
            "Prints a label with the barcode and address",
            "Sends the tracking number back to the store",
            "Shows price estimates and checks PIN codes before you book",
          ],
        },
        {
          title: "What you need before you start",
          paragraphs: [
            "Software cannot replace the account. India Post will only accept bookings from a registered customer.",
          ],
          bullets: [
            "A 10-digit India Post Customer ID",
            "A Contract ID for each service you use, such as Speed Post Parcel or India Post Parcel",
            "A barcode range given to you by India Post",
            "Your India Post login, and a sender address with the correct post office",
            "For a direct integration, the public IP address of your server",
          ],
        },
        {
          title: "Ask for booking and tracking access together",
          paragraphs: [
            "In our experience, India Post can allow booking for a Customer ID while its tracking API still refuses the same account. The parcels move, but no scans come back.",
            "When you apply, ask your India Post contact to enable tracking as well as booking, and get it confirmed in writing.",
          ],
        },
        {
          title: "Connect your own software with the PostBus API",
          paragraphs: [
            "If you have an ERP, a CRM, a custom website or a Google Sheet, use one REST API instead of building the India Post connection.",
          ],
          bullets: [
            "Create orders, book them and download the label PDF",
            "Read tracking, price estimates and PIN code details",
            "Get signed webhooks when an order or parcel changes",
            "Build with a free test key, then switch to a live key",
          ],
        },
      ]}
      tables={[
        {
          title: "Direct India Post API or PostBus?",
          intro: "Both use your own India Post account, and India Post bills you for postage either way.",
          columns: ["", "Direct India Post API", "PostBus"],
          rows: [
            ["How you get access", "Request through India Post's sales team, then test tasks with CEPT", "Sign up and connect your account"],
            ["Who builds it", "Your developer", "Already built for Shopify and WooCommerce"],
            ["Labels", "You design and print them", "Included"],
            ["Failed bookings", "You write the checks and retries", "Shown with the reason, and you can retry"],
            ["Changes to India Post's API", "You update your code", "We update PostBus"],
            ["Software cost", "Developer time and hosting", "A monthly plan"],
            ["Best for", "Large companies with a technical team", "Stores and small teams"],
          ],
        },
        {
          title: "What you can do with the PostBus API",
          intro: "Full details, with copy-and-paste examples, are in our developer documentation.",
          columns: ["Job", "What you send", "What you get"],
          rows: [
            ["Create an order", "Customer, address and items", "An order in PostBus. Nothing is booked yet"],
            ["Book with India Post", "The order and its weight", "A shipment, booked in the background"],
            ["Get the label", "The shipment", "A label PDF"],
            ["Track", "The shipment", "The India Post scans PostBus has received"],
            ["Estimate postage", "PIN codes, weight and size", "Price estimates"],
            ["Check an address", "A PIN code", "City, state and post offices"],
          ],
        },
      ]}
      stepsTitle="How to get direct India Post API access"
      steps={[
        {
          title: "Open an India Post business account",
          description: "Apply at your postal division for a Customer ID and a contract for each service.",
        },
        {
          title: "Ask for the API document",
          description: "India Post's sales team shares the current version prepared by CEPT.",
        },
        {
          title: "Raise the integration request",
          description:
            "Your sales contact submits it with your Customer ID, the services you use, API or SFTP, and your server's public IP address.",
        },
        {
          title: "Finish the test tasks, then go live",
          description: "CEPT emails you the tasks. When the tests pass, it sets a date for live use.",
        },
      ]}
      sources={[
        {
          label: "India Post CEPT: how ecommerce customers get API access (2021 process and document v6.1)",
          href: "https://utilities.cept.gov.in/dop/pdfbind.ashx?id=5778",
        },
      ]}
      faqs={faqs}
      relatedLinks={[
        {
          href: "/developers",
          label: "PostBus developer docs",
          description: "Quick start, test mode, rates, webhooks and the full API reference.",
        },
        {
          href: "/shopify-india-post",
          label: "India Post for Shopify",
          description: "Import orders and send tracking back, with no code.",
        },
        {
          href: "/india-post-customer-id",
          label: "India Post Customer ID",
          description: "The account you need before any API can book a parcel.",
        },
        {
          href: "/guides/india-post-bulk-booking-excel",
          label: "Bulk booking by Excel",
          description: "The file route, if you do not want an API.",
        },
      ]}
    />
  );
}
