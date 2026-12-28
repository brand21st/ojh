import type { Metadata } from "next";
import { IntentPage } from "@/components/marketing/intent-page";
import { marketingMetadata } from "@/lib/seo/metadata";

const description =
  "What an India Post Customer ID is, how it differs from a Contract ID, the documents India Post asks for, and how to get one for your online store.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post Customer ID: What It Is and How to Get One",
  description,
  path: "/india-post-customer-id",
  keywords: [
    "India Post Customer ID",
    "what is customer ID in India Post",
    "India Post Contract ID",
    "India Post contractual customer",
    "India Post contractual customer registration",
    "India Post bulk customer registration",
  ],
});

const faqs = [
  {
    q: "What is a Customer ID in India Post?",
    a: "It is the 10-digit number India Post gives your account. India Post uses it to link your bookings, contracts and bills to your business.",
  },
  {
    q: "How do I register as an India Post contractual customer?",
    a: "Apply at your local postal division as a bulk or contractual customer. Take your identity and address documents, choose the services and how you will pay, and sign the agreement. India Post then gives you the Customer ID and Contract IDs.",
  },
  {
    q: "Is a Customer ID the same as a Contract ID?",
    a: "No. You have one Customer ID for the account and a separate Contract ID for each service you signed up for, such as Speed Post Parcel or India Post Parcel.",
  },
  {
    q: "Is the Customer ID the same as a tracking number?",
    a: "No. A tracking number, also called an article number or AWB, is 13 characters long and belongs to one parcel. The Customer ID belongs to your account and stays the same.",
  },
  {
    q: "Where can I find my existing Customer ID?",
    a: "Look at your India Post agreement or monthly bill, or ask the post office or marketing executive who handles your account.",
  },
  {
    q: "Do I need GST to become a contractual customer?",
    a: "The application form we checked asks for a GST number and a PAN, TIN, CIN or Aadhaar number. If your business is not registered for GST, ask your postal division what it accepts instead.",
  },
  {
    q: "Can PostBus give me an India Post Customer ID?",
    a: "No. Only India Post issues Customer IDs and contracts. PostBus connects to the account you already have, and India Post keeps billing you for postage.",
  },
] as const;

export default function IndiaPostCustomerIdPage() {
  return (
    <IntentPage
      eyebrow="India Post Customer ID"
      title="India Post Customer ID: what it is and how to get one"
      description={description}
      directAnswer="An India Post Customer ID is the 10-digit number that identifies your business account with India Post. To get one for contract shipping, apply to your local postal division as a bulk (contractual) customer. India Post then creates your Customer ID, plus a Contract ID for each service you use."
      path="/india-post-customer-id"
      sections={[
        {
          title: "Who needs one",
          paragraphs: [
            "You can post a parcel at the counter without a contract. A contract starts to make sense when you ship regularly, because India Post charges contractual customers less per parcel and can offer credit, advance deposit and pickup.",
          ],
          bullets: [
            "Online stores that ship most days",
            "Sellers who offer cash on delivery",
            "Businesses that want one monthly bill instead of paying at the counter",
          ],
        },
        {
          title: "Documents to keep ready",
          paragraphs: [
            "The India Post parcel application form we checked, from the Nagpur division, lists the papers below. Your division's list may differ, so confirm it before you visit.",
          ],
          bullets: [
            "Proof of your business type, such as a registration, partnership or proprietor certificate",
            "PAN, TIN, CIN or Aadhaar number",
            "GST number",
            "Address proof for your registered office, the place you ship from and your correspondence address",
            "A rough number of parcels you expect to book each month",
          ],
        },
        {
          title: "Choose how you will pay",
          paragraphs: [
            "The application asks you to pick one payment method. It affects your discount: India Post gives a slightly higher rate to customers who pay in advance.",
          ],
          bullets: [
            "Credit: ship now and pay the monthly bill. The form asks private customers about a bank guarantee",
            "Advance deposit: keep a balance with India Post and book against it",
            "Pay at the time of booking",
          ],
        },
        {
          title: "Retail and contractual accounts differ",
          paragraphs: [
            "India Post's customer portal also gives an ID to retail users who register online. That ID is not linked to a contract, so it does not bring contract rates.",
          ],
          bullets: [
            "Ask for registration as a bulk (contractual) customer",
            "Ask for a Contract ID for every parcel service you plan to use",
            "Tick cash on delivery on the form if you need it",
          ],
        },
      ]}
      tables={[
        {
          title: "Customer ID, Contract ID and the other numbers",
          intro:
            "India Post uses several numbers that are easy to mix up. This is what each one is for.",
          columns: ["Number", "What it identifies", "How many you have"],
          rows: [
            ["Customer ID", "Your business account with India Post", "One for the account"],
            ["Contract ID", "The agreement for one service, such as Speed Post Parcel", "One for each service"],
            ["Barcode range", "The block of parcel numbers India Post allots to you", "One for each service"],
            ["Article number (AWB)", "A single parcel, used for tracking", "One for each parcel"],
          ],
        },
      ]}
      stepsTitle="How to get an India Post Customer ID"
      steps={[
        {
          title: "Contact your postal division",
          description:
            "Go to your head post office or postal division and ask for the marketing executive who handles business customers.",
        },
        {
          title: "Submit the application",
          description:
            "Choose Speed Post Parcel, India Post Parcel or both, add cash on delivery if you need it, and attach your documents.",
        },
        {
          title: "Sign the agreement",
          description:
            "India Post checks the papers and approves credit, advance deposit or payment at booking. Timing varies, so ask your division.",
        },
        {
          title: "Collect your details",
          description:
            "Get your Customer ID, each Contract ID, your barcode range and the login for your India Post booking account.",
        },
        {
          title: "Add them to PostBus",
          description:
            "Enter the Customer ID and password, your Contract IDs, booking office and barcode range on the India Post page in your dashboard.",
        },
        {
          title: "Book your first parcel",
          description:
            "Import a Shopify or WooCommerce order, or add one by hand, then book it on your own contract and print the label.",
        },
      ]}
      sources={[
        {
          label: "Department of Posts: integration process for ecommerce customers (PDF)",
          href: "https://utilities.cept.gov.in/dop/pdfbind.ashx?id=5778",
        },
        {
          label: "India Post: Speed Post Parcel features and rates",
          href: "https://www.indiapost.gov.in/mailproducts/domesticservices/speedpostparceldomestic",
        },
      ]}
      faqs={faqs}
      relatedLinks={[
        {
          href: "/india-post-shipping",
          label: "India Post for ecommerce",
          description: "Compare contract and retail rates and see the daily shipping workflow.",
        },
        {
          href: "/shopify-india-post",
          label: "Shopify India Post integration",
          description: "Book Shopify orders on your own India Post contract.",
        },
        {
          href: "/woocommerce-india-post",
          label: "WooCommerce India Post integration",
          description: "Book WooCommerce orders on your own India Post contract.",
        },
        {
          href: "/contact",
          label: "Ask about your setup",
          description: "Send us a question about connecting your India Post account.",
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
