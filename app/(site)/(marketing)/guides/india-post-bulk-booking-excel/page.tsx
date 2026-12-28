import type { Metadata } from "next";
import { GuideArticle } from "@/components/marketing/guide-article";
import { marketingMetadata } from "@/lib/seo/metadata";

const path = "/guides/india-post-bulk-booking-excel";
const description =
  "Download a sample India Post bulk booking Excel file, see what goes in each column, and avoid the mistakes that get a file rejected.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post Bulk Booking Excel Format: Free Download",
  description,
  path,
  keywords: [
    "India Post bulk booking",
    "India Post bulk booking Excel format",
    "India Post bulk booking Excel format download",
    "Speed Post bulk booking",
    "India Post ArticleDetails Excel",
    "India Post bulk customer upload",
  ],
});

const faqs = [
  {
    q: "What is India Post bulk booking?",
    a: "It lets a registered India Post customer book many parcels at once by sending a file or using software, so the counter clerk does not type each address.",
  },
  {
    q: "Can I use bulk booking without an India Post contract?",
    a: "The Excel file is for bulk customers. You need a Customer ID, a contract for the service and your own barcode range. Without them, you book at the counter at retail rates.",
  },
  {
    q: "How many parcels can one Excel file hold?",
    a: "Up to 5,000 articles, according to India Post's current integration limits. Split a bigger list into more files.",
  },
  {
    q: "Is weight in grams or kilograms?",
    a: "Grams. A 1.5 kg parcel is 1500. Length, breadth and height are in centimetres.",
  },
  {
    q: "Can one file be used for Speed Post and India Post Parcel?",
    a: "The sheet has no column for the service, so keep one file for each service.",
  },
  {
    q: "Can I make this file from Shopify or WooCommerce orders?",
    a: "Yes. PostBus fills it from your store orders, or books the orders directly so you do not need the file at all.",
  },
] as const;

export default function BulkBookingExcelGuide() {
  return (
    <GuideArticle
      title="India Post bulk booking: Excel format and how to fill it"
      description={description}
      path={path}
      published="2026-12-28"
      updated="2026-12-28"
      directAnswer="India Post bulk customers can book parcels with an Excel sheet named ArticleDetails. It has 49 columns, one row per parcel, and needs a barcode from your own India Post range on every row. Weight is in grams and size is in centimetres. You can download a filled sample below."
      sections={[
        {
          id: "download",
          title: "Download the sample Excel file",
          paragraphs: [
            "The sample has all 49 columns in the order used in December 2026, with two made-up parcels: one prepaid and one COD. Delete those rows before you add your own.",
          ],
          link: {
            href: "/downloads/india-post-bulk-booking-sample.xlsx",
            label: "Download the sample (.xlsx)",
            download: true,
          },
          after:
            "PostBus made this file. It is not an official India Post download. India Post changes the format from time to time, so ask your booking office which version it accepts before you send a large file.",
        },
        {
          id: "before-you-start",
          title: "What you need first",
          paragraphs: ["Bulk booking is for registered customers. Get these from your postal division."],
          bullets: [
            "A Customer ID, and a contract for each service",
            "A barcode range. Each parcel uses one barcode, once only",
            "A payment method, such as an advance deposit",
            "A COD agreement, if you collect cash on delivery",
          ],
          link: { href: "/india-post-customer-id", label: "How to become an India Post contract customer" },
        },
        {
          id: "columns",
          title: "What goes in each column",
          paragraphs: ["Do not rename, delete or move columns. These are the ones that need care."],
          tables: [
            {
              title: "Parcel columns",
              columns: ["Column", "What to enter", "Example"],
              rows: [
                ["SERIAL NUMBER", "1, 2, 3 and so on", "1"],
                ["BARCODE NO", "13 characters from your own range", "EA000000014IN"],
                ["PHYSICAL WEIGHT", "Whole grams, up to 35000", "500"],
                ["SHAPE OF ARTICLE", "NROL for a box or packet, ROLL for a tube, DOC for documents", "NROL"],
                ["LENGTH, BREADTH/DIAMETER, HEIGHT", "Centimetres", "20, 15, 5"],
                ["DECLARED VALUE", "Value of the goods in rupees", "799"],
                ["BULK REFERENCE", "Your own order number", "#1001"],
              ],
            },
            {
              title: "Buyer and sender columns",
              columns: ["Column", "What to enter", "Example"],
              rows: [
                ["RECEIVER NAME", "The buyer's full name", "Asha Rao"],
                ["RECEIVER ADD LINE 1 to 3", "Up to 80 characters each", "12 MG Road"],
                ["RECEIVER CITY, STATE/UT", "City and state", "Bengaluru, Karnataka"],
                ["RECEIVER PINCODE", "6 digits", "560001"],
                ["RECEIVER MOBILE NO", "10 digits, without +91", "9876543210"],
                ["SENDER columns", "Your name, address, PIN code and mobile", "Your registered details"],
              ],
            },
            {
              title: "COD and option columns",
              columns: ["Column", "What to enter", "Example"],
              rows: [
                ["CODR/COD", "cod for a COD parcel. Leave empty for prepaid", "cod"],
                ["VALUE FOR CODR/COD", "Cash to collect, in rupees. Leave empty for prepaid", "1199"],
                ["REG, ACK, OTP", "TRUE or FALSE for registration, acknowledgement and OTP delivery", "FALSE"],
                ["INSURANCE TYPE, VALUE OF INSURANCE", "Only if you insure the parcel", "Empty"],
                ["INSTRUCTION RTS", "What to do if it cannot be delivered: RTS or RTA", "RTS"],
                ["DELIVERY SLOT", "Only if your service offers it", "Empty"],
              ],
              note: "Each optional service can add to the postage. Turn on only the ones in your contract.",
            },
          ],
        },
        {
          id: "mistakes",
          title: "Mistakes that get rows rejected",
          paragraphs: ["Check these before you send the file."],
          bullets: [
            "A barcode used before, or typed with the wrong check digit",
            "Weight entered in kilograms, so 1.5 kg becomes 1.5 grams",
            "Barcodes, PIN codes or mobiles that Excel has changed, such as 9.87654E+09",
            "A COD row with no amount, or a prepaid row that still has one",
            "A PIN code that does not match the city",
            "An address longer than 80 characters on one line",
            "A sender PIN code that is not the one registered for your account",
          ],
        },
        {
          id: "steps",
          title: "How to book with the file",
          paragraphs: [
            "Fill one row per parcel and save the file as .xlsx. Print the matching barcode label for each parcel. Then upload the file or hand it over the way your booking office asks, and give in the parcels.",
            "Keep the file. It is your record of which barcode belongs to which order, and you need it to add tracking numbers to your store.",
          ],
          link: { href: "/india-post-shipping-label", label: "Print India Post labels with barcodes" },
        },
        {
          id: "without-the-file",
          title: "How to skip the Excel work",
          paragraphs: [
            "PostBus brings in your Shopify and WooCommerce orders with the address and COD amount already filled. You select the orders and book them together, and each gets the next barcode from your range.",
          ],
          bullets: [
            "Upload your own Excel list if orders come from WhatsApp or phone. PostBus matches the columns and shows errors before anything is booked",
            "Download booked parcels in the ArticleDetails layout if your post office asks for the sheet",
            "Print all the labels as one PDF",
            "Send the tracking numbers back to Shopify or WooCommerce",
          ],
          after: "Bulk tools are on the Pro and Business plans, and in the free trial.",
          link: { href: "/pricing", label: "See PostBus plans and prices" },
        },
      ]}
      sources={[
        {
          label: "India Post CEPT: integration with bulk customers (2021 process and document v6.1)",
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
          href: "/india-post-api-integration",
          label: "India Post API integration",
          description: "Book from your store or software instead of a file.",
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
