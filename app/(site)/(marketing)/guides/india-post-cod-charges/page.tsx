import type { Metadata } from "next";
import { GuideArticle } from "@/components/marketing/guide-article";
import { marketingMetadata } from "@/lib/seo/metadata";

const path = "/guides/india-post-cod-charges";
const description =
  "How India Post cash on delivery works for online sellers: the 1.6% fee, the ₹50,000 limit, how you are billed and paid, and what happens on refusal.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post COD Charges and Payout for Sellers",
  description,
  path,
  keywords: [
    "India Post COD charges",
    "India Post cash on delivery",
    "Speed Post COD charges",
    "India Post COD for online sellers",
    "India Post COD payment",
    "India Post COD limit",
  ],
});

const faqs = [
  {
    q: "What is the India Post COD charge?",
    a: "1.6% of the amount collected, up to ₹6,500. Above that it is ₹100 plus 1% of the amount over ₹6,500. GST and normal postage are extra.",
  },
  {
    q: "What is the maximum COD amount?",
    a: "India Post lists a limit of ₹50,000 per parcel for contract India Post Parcel.",
  },
  {
    q: "How many days does India Post take to pay COD money?",
    a: "We did not find a fixed number of days published by India Post. Ask your postal division for the payment cycle in your agreement, then time your first few parcels.",
  },
  {
    q: "Is the COD fee charged if the buyer refuses the parcel?",
    a: "India Post's billing guide counts only delivered COD parcels when it works out the monthly commission. You have still paid the postage to send it.",
  },
  {
    q: "Can I offer COD without a contract?",
    a: "You need an agreement. The Post Office Regulations say that both retail customers and contract customers must sign one before using COD.",
  },
  {
    q: "Is COD the same as VPP?",
    a: "They do a similar job. VPP, or Value Payable Post, is the older service. The Post Office Regulations, 2024 cover collecting money at the door as Cash on Delivery.",
  },
] as const;

export default function CodChargesGuide() {
  return (
    <GuideArticle
      title="India Post COD charges: fees, limits and payout"
      description={description}
      path={path}
      published="2026-12-23"
      updated="2026-12-23"
      directAnswer="India Post charges 1.6% of the cash it collects, up to ₹6,500 per parcel. Above that, the fee is ₹100 plus 1% of the amount over ₹6,500. GST and postage are extra. You need a signed COD agreement, and the limit on contract India Post Parcel is ₹50,000 per parcel."
      sections={[
        {
          id: "fee",
          title: "What the COD fee comes to",
          paragraphs: [
            "The fee is set in the Post Office Regulations, 2024. It depends on the amount collected from the buyer, not on weight or distance.",
          ],
          tables: [
            {
              title: "COD fee examples",
              columns: ["Amount collected", "How it is worked out", "Fee before GST"],
              rows: [
                ["₹500", "1.6% of ₹500", "₹8.00"],
                ["₹999", "1.6% of ₹999", "₹15.98"],
                ["₹2,500", "1.6% of ₹2,500", "₹40.00"],
                ["₹6,500", "1.6% of ₹6,500", "₹104.00"],
                ["₹10,000", "₹100 + 1% of ₹3,500", "₹135.00"],
                ["₹50,000", "₹100 + 1% of ₹43,500", "₹535.00"],
              ],
              note: "Some websites quote 2%. The regulations and India Post's own billing guide both say 1.6%. Your agreement is the final word, so check the rate written there.",
            },
          ],
        },
        {
          id: "total-cost",
          title: "The full cost of one COD order",
          paragraphs: [
            "Take a ₹999 order that weighs 450 g and goes to another state by contract India Post Parcel. Postage is ₹35 and the COD fee is ₹15.98. That is ₹50.98 before GST and packaging.",
            "Now allow for refusals. If 2 in every 10 COD parcels come back, 8 sales have to cover the postage on 10. The postage for each successful sale rises from ₹35 to ₹43.75.",
          ],
          link: { href: "/guides/india-post-parcel-rates", label: "See all India Post parcel rates" },
        },
        {
          id: "who-can-use-it",
          title: "What you need to offer COD",
          paragraphs: [
            "COD is not something you can add at the counter on the day. The regulations require an agreement with India Post first.",
          ],
          bullets: [
            "Ask your postal division for cash on delivery when you apply for a contract",
            "Give the bank details where India Post should send the money",
            "Ask for a separate barcode range if your division uses one for COD parcels",
            "Do not send prohibited items. They are not allowed in COD parcels",
          ],
          link: { href: "/india-post-customer-id", label: "How to apply for an India Post contract" },
        },
        {
          id: "getting-paid",
          title: "How you are paid and billed",
          paragraphs: [
            "India Post's billing guide says the full amount collected is paid to the seller. The fee is not cut from each parcel. It comes as a monthly invoice, with GST, for the COD parcels delivered in the previous month.",
            "If you pay postage from an advance deposit, the guide says the COD fee is not taken from that deposit. You pay it separately.",
          ],
          bullets: [
            "Match each payment to a parcel by its 13-character article number",
            "Compare the number of parcels on the fee invoice with your delivered COD orders",
            "Ask about any parcel that shows Delivered but has not been paid",
          ],
          after:
            "We could not find a fixed payout time published by India Post. Get the payment cycle in writing before you depend on that cash.",
        },
        {
          id: "refusals",
          title: "When the buyer refuses or is not home",
          paragraphs: [
            "A buyer does not have to accept a COD parcel. If they refuse, the regulations say it goes back to the sender at once. If nobody is home, India Post can try again. After two failed attempts it stops going out for delivery, and it normally waits at the post office for seven days before it is returned.",
            "The regulations list no separate fee for returning a refused parcel, but your agreement may have its own terms. Ask before you sign.",
          ],
        },
        {
          id: "fewer-returns",
          title: "How to get fewer COD returns",
          paragraphs: ["Most of the work happens before you book the parcel."],
          bullets: [
            "Confirm the order on WhatsApp or by phone, and check the pincode and a landmark",
            "Tell the buyer the exact amount to keep ready",
            "Send the tracking link when you book",
            "Offer a small discount for paying online",
            "Call the buyer on the day the first delivery attempt fails",
            "Stop offering COD to buyers or pincodes that keep refusing",
          ],
        },
        {
          id: "with-postbus",
          title: "COD orders in PostBus",
          paragraphs: [
            "PostBus reads COD from your Shopify or WooCommerce order and books the parcel with the right amount to collect. You can add your own COD charge when you create an order by hand. Failed deliveries and returns appear in their own list, so your team knows who to call.",
          ],
          link: { href: "/features", label: "See what PostBus does" },
        },
      ]}
      sources={[
        {
          label: "Post Office Regulations, 2024: regulations 42, 62, 64 and 135, and Schedule IV, Table III",
          href: "https://thc.nic.in/Central%20Governmental%20Regulations/Office%20Regulations,2024.pdf",
        },
        {
          label: "India Post CEPT: COD commission and billing procedure",
          href: "https://utilities.cept.gov.in/csi/CSI-SOP/COD_Revised_Insurance_BIlling_Process_V1.pdf",
        },
        {
          label: "India Post: COD limit on India Post Parcel (Contractual)",
          href: "https://www.indiapost.gov.in/mail&Parcel/mailproducts/premiumservices/businessparcel",
        },
      ]}
      faqs={faqs}
      relatedLinks={[
        {
          href: "/guides/india-post-parcel-rates",
          label: "India Post parcel charges per kg",
          description: "Every weight at 2026 prices, with a free calculator.",
        },
        {
          href: "/india-post-customer-id",
          label: "India Post Customer ID",
          description: "The account you need before you can offer COD.",
        },
        {
          href: "/shopify-india-post",
          label: "India Post for Shopify",
          description: "How COD and pending payments come across from Shopify.",
        },
      ]}
    />
  );
}
