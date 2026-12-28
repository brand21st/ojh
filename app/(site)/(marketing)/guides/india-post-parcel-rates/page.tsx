import type { Metadata } from "next";
import { GuideArticle } from "@/components/marketing/guide-article";
import { ParcelChargeCalculator } from "@/components/marketing/parcel-charge-calculator";
import {
  PARCEL_DISTANCES,
  parcelCharge,
  parcelRateRows,
} from "@/lib/marketing/india-post-parcel-rates";
import { marketingMetadata } from "@/lib/seo/metadata";

const path = "/guides/india-post-parcel-rates";
const description =
  "Sending 1 kg to another state costs ₹114 by India Post Parcel or ₹143 by Speed Post Parcel. See every weight, and work out your price with box size.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post Parcel Charges Per Kg 2026: Calculator",
  description,
  path,
  keywords: [
    "India Post parcel charges per kg",
    "India Post parcel rates per kg",
    "post office parcel charges",
    "India Post courier charges",
    "1 kg parcel price India Post",
    "5 kg parcel cost India Post",
    "India Post parcel rates 2026",
    "India Post contractual parcel charges",
  ],
});

const columns = ["Weight", ...PARCEL_DISTANCES];

const OTHER_STATES = PARCEL_DISTANCES.indexOf("Other states");
const rupees = new Intl.NumberFormat("en-IN");
/** Counter prices to another state, for the weights people look up most. */
const perKgRows = [0.5, 1, 2, 3, 5, 10, 15, 20].map((kg) => [
  kg < 1 ? `${kg * 1000} g` : `${kg} kg`,
  ...(["indiaPostRetail", "speedPostRetail"] as const).map(
    (key) => `₹${rupees.format(parcelCharge(key, OTHER_STATES, kg * 1000))}`
  ),
]);

const faqs = [
  {
    q: "What does India Post charge for a 1 kg parcel?",
    a: "To another state, before GST: ₹114 by India Post Parcel or ₹143 by Speed Post Parcel at retail prices, and ₹57 or ₹71 on a contract. Local and within-state parcels cost less.",
  },
  {
    q: "How much does a 5 kg parcel cost by India Post?",
    a: "To another state, before GST: ₹515 by India Post Parcel or ₹686 by Speed Post Parcel at the counter. Within the same state it is ₹324 or ₹361.",
  },
  {
    q: "Can I send a 15 kg or 20 kg parcel by India Post?",
    a: "Yes, India Post takes parcels up to 35 kg. By India Post Parcel to another state, 15 kg costs ₹1,415 and 20 kg costs ₹1,865 at the counter, before GST.",
  },
  {
    q: "How are India Post parcel charges calculated?",
    a: "By weight, distance and service. India Post compares the actual weight with the volumetric weight of the box, and charges for the higher one. GST and any extra services are added on top.",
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
      title="India Post parcel charges per kg in 2026, with calculator"
      description={description}
      path={path}
      published="2026-12-23"
      updated="2026-12-28"
      directAnswer="At the post office counter, a 1 kg parcel to another state costs ₹114 by India Post Parcel or ₹143 by Speed Post Parcel. A 500 g parcel costs ₹72 or ₹90, and a 5 kg parcel ₹515 or ₹686. Sellers with an India Post contract pay about half. Prices are from 1 August 2026 and do not include GST."
      tool={{
        id: "calculator",
        title: "Parcel charge calculator",
        intro: "Enter the weight and where the parcel is going. Add the box size to see if it raises the price.",
        content: <ParcelChargeCalculator />,
      }}
      sections={[
        {
          id: "per-kg",
          title: "India Post parcel charges per kg",
          paragraphs: [
            "India Post does not charge one flat price per kg. The price goes up in steps, and above 5 kg you pay a fixed amount for each extra kg. These are counter prices to another state, before GST. Parcels within your own state cost less.",
          ],
          tables: [
            {
              title: "Cost to another state",
              compact: true,
              columns: ["Weight", "India Post Parcel", "Speed Post Parcel"],
              rows: perKgRows,
              note: "For a weight in between, use the next step up. A 1.2 kg parcel pays the 1 to 1.5 kg price.",
            },
          ],
        },
        {
          id: "retail-rates",
          title: "Post office counter rates (retail)",
          paragraphs: [
            "Anyone can pay these rates without an agreement. Prices are in rupees per parcel, before GST.",
          ],
          tables: [
            {
              title: "India Post Parcel, retail",
              columns,
              rows: parcelRateRows("indiaPostRetail"),
            },
            {
              title: "Speed Post Parcel, retail",
              columns,
              rows: parcelRateRows("speedPostRetail"),
            },
          ],
          after:
            "Speed Post also has a walk-in discount for one sender's bookings in a day: 5% from ₹2,000 to ₹1 lakh, and 10% above that.",
        },
        {
          id: "contract-rates",
          title: "Contract rates for sellers",
          paragraphs: [
            "You pay these rates after you sign an agreement with India Post and get a Customer ID and a Contract ID. Prices are in rupees per parcel, before GST.",
          ],
          tables: [
            {
              title: "India Post Parcel, contract",
              columns,
              rows: parcelRateRows("indiaPostContract"),
            },
            {
              title: "Speed Post Parcel, contract",
              columns,
              rows: parcelRateRows("speedPostContract"),
            },
          ],
          link: { href: "/india-post-customer-id", label: "How to get a Customer ID and contract" },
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
