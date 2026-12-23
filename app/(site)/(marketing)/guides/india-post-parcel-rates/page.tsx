import type { Metadata } from "next";
import { GuideArticle } from "@/components/marketing/guide-article";
import { marketingMetadata } from "@/lib/seo/metadata";

const path = "/guides/india-post-parcel-rates";
const description =
  "India Post parcel charges from 1 August 2026: retail and contract prices by weight and distance, volumetric weight, discounts and worked examples.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post Parcel Rates 2026: Retail vs Contract",
  description,
  path,
  keywords: [
    "India Post parcel rates 2026",
    "India Post parcel charges",
    "India Post contract rates",
    "Speed Post Parcel rates",
    "India Post volumetric weight",
    "India Post business parcel rates",
  ],
});

const columns = ["Weight", "Local", "Within state", "Zone or metro", "Other states"] as const;

const faqs = [
  {
    q: "What does India Post charge for a 1 kg parcel?",
    a: "To another state, before GST: ₹114 by India Post Parcel or ₹143 by Speed Post Parcel at retail prices, and ₹57 or ₹71 on a contract. Local and within-state parcels cost less.",
  },
  {
    q: "Do India Post parcel rates include GST?",
    a: "No. India Post says GST is charged as applicable on top of the listed rates.",
  },
  {
    q: "How does India Post calculate volumetric weight?",
    a: "Multiply length, width and height in centimetres, then divide by 5,000. India Post charges for whichever is higher, that figure or the actual weight.",
  },
  {
    q: "Is Speed Post Parcel always dearer than India Post Parcel?",
    a: "No. Local rates are nearly the same for both, and on a contract they match exactly from 501 g upwards. The gap grows with distance.",
  },
  {
    q: "How much must I ship to get contract rates?",
    a: "India Post describes a contractual customer as one giving ₹10,000 of postage business in a calendar month. Ask your postal division how it applies this to a new seller.",
  },
  {
    q: "What is the largest parcel India Post accepts?",
    a: "Up to 35 kg and 1.5 metres long, with length and girth together no more than 3 metres. Girth is the distance around the parcel.",
  },
] as const;

export default function ParcelRatesGuide() {
  return (
    <GuideArticle
      title="India Post parcel rates 2026: retail and contract prices"
      description={description}
      path={path}
      published="2026-12-23"
      updated="2026-12-23"
      directAnswer="A 500 g parcel to another state costs ₹72 by India Post Parcel at the counter and ₹35 on a contract. Speed Post Parcel, the faster service, costs ₹90 and ₹47. These rates apply from 1 August 2026 and exclude GST. Bulky boxes are charged on size instead of weight."
      sections={[
        {
          id: "two-services",
          title: "The two services sellers use",
          paragraphs: [
            "India Post has two main parcel services. Speed Post Parcel normally goes by air. India Post Parcel normally goes by surface, so it is slower and costs less over long distances. The contract version of India Post Parcel used to be called Business Parcel, and many people still use that name.",
          ],
          tables: [
            {
              title: "Average delivery time",
              columns: ["Route", "Speed Post Parcel", "India Post Parcel (contract)"],
              rows: [
                ["Local", "1 to 2 days", "3 days"],
                ["Metro to metro", "1 to 3 days", "4 to 5 days"],
                ["Between state capitals", "1 to 4 days", "4 to 6 days"],
                ["Same state", "1 to 4 days", "3 to 6 days"],
                ["Rest of India", "4 to 5 days", "6 to 7 days"],
              ],
              note: "These are India Post's own averages, not a guarantee. Delivery through a branch office takes one more day.",
            },
          ],
        },
        {
          id: "contract-rates",
          title: "Contract rates",
          paragraphs: [
            "You pay these rates after you sign an agreement with India Post and get a Customer ID and a Contract ID. Prices are in rupees per parcel, before GST.",
          ],
          tables: [
            {
              title: "India Post Parcel, contract",
              columns,
              rows: [
                ["Up to 500 g", "27", "31", "34", "35"],
                ["501 g to 1 kg", "31", "44", "51", "57"],
                ["1 to 1.5 kg", "36", "58", "70", "80"],
                ["1.5 to 2 kg", "45", "80", "100", "115"],
                ["2 to 3 kg", "57", "100", "125", "145"],
                ["3 to 4 kg", "69", "120", "150", "175"],
                ["4 to 5 kg", "81", "140", "175", "205"],
                ["Each extra kg", "15", "20", "25", "30"],
              ],
            },
            {
              title: "Speed Post Parcel, contract",
              columns,
              rows: [
                ["Up to 500 g", "28", "36", "40", "47"],
                ["501 g to 1 kg", "31", "49", "65", "71"],
                ["1 to 1.5 kg", "36", "64", "110", "150"],
                ["1.5 to 2 kg", "45", "89", "140", "190"],
                ["2 to 3 kg", "57", "111", "190", "250"],
                ["3 to 4 kg", "69", "133", "235", "305"],
                ["4 to 5 kg", "81", "156", "275", "350"],
                ["Each extra kg", "15", "25", "60", "65"],
              ],
            },
          ],
          link: { href: "/india-post-customer-id", label: "How to get a Customer ID and contract" },
        },
        {
          id: "retail-rates",
          title: "Retail rates at the counter",
          paragraphs: [
            "Anyone can pay these rates without an agreement. Prices are in rupees per parcel, before GST.",
          ],
          tables: [
            {
              title: "India Post Parcel, retail",
              columns,
              rows: [
                ["Up to 500 g", "28", "65", "70", "72"],
                ["501 g to 1 kg", "48", "91", "106", "114"],
                ["1 to 1.5 kg", "60", "117", "142", "171"],
                ["1.5 to 2 kg", "87", "160", "198", "239"],
                ["2 to 3 kg", "116", "219", "277", "337"],
                ["3 to 4 kg", "145", "268", "344", "420"],
                ["4 to 5 kg", "174", "324", "420", "515"],
                ["Each extra kg", "30", "50", "70", "90"],
              ],
            },
            {
              title: "Speed Post Parcel, retail",
              columns,
              rows: [
                ["Up to 500 g", "28", "76", "82", "90"],
                ["501 g to 1 kg", "48", "101", "137", "143"],
                ["1 to 1.5 kg", "60", "130", "182", "228"],
                ["1.5 to 2 kg", "87", "178", "254", "319"],
                ["2 to 3 kg", "116", "243", "355", "450"],
                ["3 to 4 kg", "145", "298", "441", "560"],
                ["4 to 5 kg", "174", "361", "539", "686"],
                ["Each extra kg", "35", "60", "95", "120"],
              ],
            },
          ],
          after:
            "Speed Post also has a walk-in discount for one sender's bookings in a day: 5% from ₹2,000 to ₹1 lakh, and 10% above that.",
        },
        {
          id: "volumetric-weight",
          title: "Why a light box can cost more",
          paragraphs: [
            "India Post charges for the higher of actual weight and volumetric weight. Since December 2025 the formula for all domestic parcels is length × width × height in centimetres, divided by 5,000. There is no longer an exemption for small boxes.",
            "Take an 800 g parcel in a 30 × 25 × 15 cm box. The volumetric weight is 11,250 ÷ 5,000 = 2.25 kg, so you pay the 2 to 3 kg rate. On contract India Post Parcel to another state, that is ₹145 instead of ₹57.",
          ],
          bullets: [
            "Measure the packed box, not the product",
            "Use the smallest box that protects the item",
            "Use a flat mailer for clothes when you can",
          ],
        },
        {
          id: "what-you-save",
          title: "What a contract saves",
          paragraphs: [
            "Say you send 300 parcels a month to other states by India Post Parcel, each under 500 g. At retail you pay 300 × ₹72 = ₹21,600. On a contract you pay 300 × ₹35 = ₹10,500. That is ₹11,100 less each month, before GST.",
            "Contract customers also earn a discount once monthly postage reaches ₹50,000.",
          ],
          tables: [
            {
              title: "Monthly discount for contract customers",
              columns: ["Monthly postage", "On credit", "On advance deposit"],
              rows: [
                ["₹50,000 to ₹5 lakh", "5%", "7%"],
                ["Above ₹5 lakh, to ₹25 lakh", "7%", "9%"],
                ["Above ₹25 lakh, to ₹1 crore", "10%", "12%"],
                ["Above ₹1 crore, to ₹5 crore", "12%", "14%"],
                ["Above ₹5 crore", "15%", "17%"],
              ],
            },
          ],
        },
        {
          id: "extra-costs",
          title: "Costs that are not in the table",
          paragraphs: ["Add these before you set the shipping price in your store."],
          bullets: [
            "GST on the postage",
            "Cash on delivery fee, starting at 1.6% of the amount collected",
            "Proof of delivery, ₹10 per parcel, if you ask for it",
            "Insurance, if you choose it",
            "Packaging, and postage already spent on parcels that come back",
          ],
          link: { href: "/guides/india-post-cod-charges", label: "How India Post COD charges work" },
        },
      ]}
      sources={[
        {
          label: "India Post: India Post Parcel (Contractual) rates and transit norms",
          href: "https://www.indiapost.gov.in/mail&Parcel/mailproducts/premiumservices/businessparcel",
        },
        {
          label: "India Post: India Post Parcel (Retail) rates",
          href: "https://www.indiapost.gov.in/mail&Parcel/mailproducts/domesticservices/indiapostparcel",
        },
        {
          label: "India Post: Speed Post Parcel rates and discounts",
          href: "https://www.indiapost.gov.in/mailproducts/domesticservices/speedpostparceldomestic",
        },
        {
          label: "Department of Posts order on volumetric weight, 11 December 2025 (copy on a postal union site)",
          href: "https://www.fnpo.org/files/Revised%20Volumetric%20weight%20formula%2011.12.2025.pdf",
        },
        {
          label: "India Post: who counts as a contractual customer",
          href: "https://www.indiapost.gov.in/business-services",
        },
      ]}
      faqs={faqs}
      relatedLinks={[
        {
          href: "/guides/india-post-cod-charges",
          label: "India Post COD charges",
          description: "The fee, the limit and how the money reaches you.",
        },
        {
          href: "/india-post-customer-id",
          label: "India Post Customer ID",
          description: "The account you need for contract rates.",
        },
        {
          href: "/india-post-shipping",
          label: "India Post for ecommerce",
          description: "From opening an account to daily shipping.",
        },
      ]}
    />
  );
}
