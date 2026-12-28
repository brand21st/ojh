import type { Metadata } from "next";
import { IntentPage } from "@/components/marketing/intent-page";
import { marketingMetadata } from "@/lib/seo/metadata";

const description =
  "How to ship online orders with India Post: current contract and retail parcel rates, discounts, size limits, COD and the daily booking workflow.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post for Ecommerce: Rates, Setup and Shipping",
  description,
  path: "/india-post-shipping",
  keywords: [
    "India Post for ecommerce",
    "India Post ecommerce shipping",
    "India Post contractual parcel rates",
    "India Post ecommerce delivery",
    "India Post shipping software",
  ],
});

const faqs = [
  {
    q: "Can I use India Post for my online store?",
    a: "Yes. You can post parcels at the counter, or sign a contract with India Post for lower parcel rates, monthly discounts, cash on delivery and pickup where you are eligible.",
  },
  {
    q: "How much cheaper is an India Post contract?",
    a: "It depends on weight and distance. A 1 kg Speed Post Parcel to another state is ₹143 at retail and ₹71 on contract, before GST, at the rates effective from 1 August 2026.",
  },
  {
    q: "What is the maximum parcel weight and size?",
    a: "A Speed Post Parcel can weigh up to 35 kg. Its length can be up to 1.5 metres, and length plus girth up to 3 metres.",
  },
  {
    q: "Does India Post offer cash on delivery?",
    a: "Yes. India Post lists cash on delivery for ecommerce and online sellers. Ask your postal division about its COD charges and how it pays the money out to you.",
  },
  {
    q: "How long does India Post take to deliver?",
    a: "India Post's published averages for parcels are 1 to 2 days for local, 1 to 3 days between metros, 1 to 4 days within a state and 4 to 5 days for the rest of the country. Village branch offices take one more day.",
  },
  {
    q: "Does PostBus replace India Post?",
    a: "No. India Post carries your parcels and bills you for postage. PostBus is the software you use to import orders, book them on your own contract, print labels and follow tracking.",
  },
] as const;

export default function IndiaPostShippingPage() {
  return (
    <IntentPage
      eyebrow="India Post for ecommerce"
      title="India Post for ecommerce: rates, setup and daily shipping"
      description={description}
      directAnswer="Online stores can ship with India Post at the counter or on a contract. A contract usually costs less per parcel and can add monthly discounts, credit and pickup. You need an India Post Customer ID and a Contract ID for each service. PostBus then books your store orders on that contract, prints the labels and follows the tracking."
      path="/india-post-shipping"
      sections={[
        {
          title: "Which India Post service to use",
          paragraphs: [
            "Most online orders go by one of two parcel services. PostBus books both when you have a contract for them.",
          ],
          bullets: [
            "Speed Post Parcel: usually sent by air, for orders where delivery time matters",
            "India Post Parcel (Contractual): the lower-priority parcel service, for orders that can wait longer",
            "You can choose a default service and change it for a shipment",
          ],
        },
        {
          title: "Limits to check before you pack",
          paragraphs: [
            "These are India Post's published limits for a domestic Speed Post Parcel. Large, light boxes can also be charged by volume instead of actual weight.",
          ],
          bullets: [
            "Weight up to 35 kg",
            "Length up to 1.5 metres",
            "Length and girth together up to 3 metres",
            "Insurance available up to ₹5 lakh",
          ],
        },
        {
          title: "What a contract adds",
          paragraphs: [
            "India Post lists these extras for contractual and bulk customers. Several depend on eligibility, so confirm them with your postal division.",
          ],
          bullets: [
            "Lower rates per parcel and monthly volume discounts",
            "Book now and pay later, or an advance deposit",
            "Free pickup from your premises",
            "Cash on delivery for online sellers",
          ],
        },
        {
          title: "Where PostBus saves time",
          paragraphs: [
            "Without software, someone retypes each order into a booking screen, prints a label and copies the tracking number back to the store. PostBus does those steps from one list.",
          ],
          bullets: [
            "Shopify, WooCommerce and manual orders together",
            "Labels, manifests and invoices from the same order",
            "Bulk booking on eligible plans",
          ],
        },
      ]}
      tables={[
        {
          title: "Speed Post Parcel rates: contract and retail",
          intro:
            "Contract price first, retail price in brackets. Prices are in rupees per parcel, before GST.",
          columns: ["Weight", "Local", "Within state", "Zone or metro", "Other states"],
          rows: [
            ["Up to 500 g", "28 (28)", "36 (76)", "40 (82)", "47 (90)"],
            ["501 g to 1 kg", "31 (48)", "49 (101)", "65 (137)", "71 (143)"],
            ["1 to 1.5 kg", "36 (60)", "64 (130)", "110 (182)", "150 (228)"],
            ["1.5 to 2 kg", "45 (87)", "89 (178)", "140 (254)", "190 (319)"],
            ["2 to 3 kg", "57 (116)", "111 (243)", "190 (355)", "250 (450)"],
            ["3 to 4 kg", "69 (145)", "133 (298)", "235 (441)", "305 (560)"],
            ["4 to 5 kg", "81 (174)", "156 (361)", "275 (539)", "350 (686)"],
            ["Each extra kg", "15 (35)", "25 (60)", "60 (95)", "65 (120)"],
          ],
          note: "Rates effective from 1 August 2026, checked on 23 December 2026. Proof of delivery is ₹10 extra per article. India Post can change its rates, so check its tariff page before you set shipping prices.",
        },
        {
          title: "Monthly discounts for contract customers",
          intro:
            "India Post also gives contractual customers a discount based on the postage they spend in a month. Paying by advance deposit earns 2% more than credit.",
          columns: ["Monthly postage", "On credit", "On advance deposit"],
          rows: [
            ["₹50,000 to ₹5 lakh", "5%", "7%"],
            ["Above ₹5 lakh, to ₹25 lakh", "7%", "9%"],
            ["Above ₹25 lakh, to ₹1 crore", "10%", "12%"],
            ["Above ₹1 crore, to ₹5 crore", "12%", "14%"],
            ["Above ₹5 crore", "15%", "17%"],
          ],
          note: "Applies to India Post Parcel and Speed Post Parcel from 1 August 2026. India Post reviews these discounts from time to time.",
        },
      ]}
      stepsTitle="How to ship store orders with India Post"
      steps={[
        {
          title: "Get your India Post account",
          description:
            "Apply to your postal division for a Customer ID, a Contract ID for each service and a barcode range.",
        },
        {
          title: "Connect it to PostBus",
          description:
            "Add those details once on the India Post page, with your booking office and sender address.",
        },
        {
          title: "Bring in orders",
          description:
            "Connect Shopify or WooCommerce, or add phone, WhatsApp and marketplace orders by hand.",
        },
        {
          title: "Book and print",
          description:
            "Check the address and weight, book on your contract, and print the India Post barcode label.",
        },
        {
          title: "Hand over the parcels",
          description:
            "Use the day's manifest to match parcels with the list you give your post office.",
        },
        {
          title: "Follow delivery",
          description:
            "See tracking beside each order, with failed deliveries and returns listed separately.",
        },
      ]}
      sources={[
        {
          label: "India Post: Speed Post Parcel limits, features, rates and discounts",
          href: "https://www.indiapost.gov.in/mailproducts/domesticservices/speedpostparceldomestic",
        },
      ]}
      faqs={faqs}
      relatedLinks={[
        {
          href: "/india-post-customer-id",
          label: "India Post Customer ID",
          description: "What it is, which documents you need and how to apply.",
        },
        {
          href: "/india-post-shipping-label",
          label: "India Post shipping labels",
          description: "How labels and barcodes fit into booking.",
        },
        {
          href: "/shopify-india-post",
          label: "Shopify and India Post",
          description: "Book Shopify orders on your India Post contract.",
        },
        {
          href: "/woocommerce-india-post",
          label: "WooCommerce and India Post",
          description: "Import WooCommerce orders and send tracking back to the store.",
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
