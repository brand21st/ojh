import type { Metadata } from "next";
import { GuideArticle } from "@/components/marketing/guide-article";
import { marketingMetadata } from "@/lib/seo/metadata";

const path = "/guides/india-post-tracking-status-meaning";
const description =
  "What India Post tracking messages mean, including Item Kept on Hold, Door Locked, Addressee Absent and Returned to Sender, and what to do next.";

export const metadata: Metadata = marketingMetadata({
  title: "India Post Tracking Status Meaning: On Hold, Door Locked",
  description,
  path,
  keywords: [
    "India Post tracking status meaning",
    "India Post item on hold meaning",
    "item kept on hold India Post",
    "India Post door locked intimation served",
    "addressee absent for enquiry meaning",
    "India Post return to sender",
    "Speed Post tracking status meaning",
  ],
});

const faqs = [
  {
    q: "What does Item Kept on Hold mean in India Post?",
    a: "The parcel is at the delivery post office and was not delivered on that visit. The words after it give the reason, such as Door Locked or Addressee Absent.",
  },
  {
    q: "What does Door Locked, Intimation Served mean?",
    a: "The postman found the door locked and left a notice, or sent a message, that the item is waiting. Collect it from the delivery post office, or be ready for the next visit.",
  },
  {
    q: "How many times does India Post try to deliver?",
    a: "Twice for tracked items. The Post Office Regulations, 2024 say an item that is not delivered the first time goes out once more, and not again after two failed attempts.",
  },
  {
    q: "How many days does India Post keep a parcel before returning it?",
    a: "Normally seven days after India Post has failed to find the receiver. If the receiver refuses the parcel, it goes back at once.",
  },
  {
    q: "Why is my India Post tracking not updating?",
    a: "Tracking changes only when the parcel is scanned. It can stay the same for a day or more while a bag is travelling. If nothing changes for several days, ask India Post with the article number.",
  },
  {
    q: "What does Item Invoiced to BO mean?",
    a: "BO is short for Branch Office, a small post office that is often in a village. The parcel has been handed over to it for delivery.",
  },
] as const;

export default function TrackingStatusGuide() {
  return (
    <GuideArticle
      title="India Post tracking status meaning: what each message says"
      description={description}
      path={path}
      published="2026-12-28"
      updated="2026-12-28"
      directAnswer="Most India Post messages only show the parcel moving between offices. The ones that need action start with Item Kept on Hold. They mean the parcel reached the delivery post office but was not handed over, often because the door was locked or the receiver was away. India Post tries twice, then normally keeps the item for seven days before returning it."
      sections={[
        {
          id: "moving",
          title: "Messages that mean the parcel is moving",
          paragraphs: ["You do not need to do anything when you see these."],
          tables: [
            {
              title: "Booking to destination",
              columns: ["Tracking message", "What it means"],
              rows: [
                ["Item Booked", "India Post has accepted the parcel"],
                ["Item Bagged", "It was put in a bag for the next office"],
                ["Item Dispatched", "It has left that office"],
                ["Bag Received", "The bag reached the next office"],
                ["Bag Received for Forwarding", "The bag is passing through and will be sent on"],
                ["Item Received", "The parcel was scanned at an office on the way"],
                ["Item Received at Destination", "It reached the office that serves the delivery address"],
                ["Item Invoiced to BO", "It was sent to a Branch Office for delivery"],
                ["Taken Out for Delivery", "The postman has it today"],
                ["Item Delivered (Addressee)", "It was handed over at the delivery address"],
              ],
            },
          ],
        },
        {
          id: "on-hold",
          title: "Item Kept on Hold: reasons and what to do",
          paragraphs: [
            "The parcel is safe at the delivery post office. The sooner the buyer answers or collects it, the less likely it is to come back.",
          ],
          tables: [
            {
              title: "On hold reasons",
              columns: ["Reason shown", "What it usually means", "What to do"],
              rows: [
                ["Door Locked", "The house or shop was closed", "Buyer should collect it or be there for the next visit"],
                ["Addressee Absent", "The receiver was not there to take it", "Agree on a time, or let someone else receive it"],
                ["Addressee Absent [For Enquiry]", "The receiver was away and the postman needs to check again", "Call the buyer today and confirm the address"],
                ["Intimation Delivered or Served", "A notice was left to say the item is waiting", "Collect it with photo ID and the article number"],
                ["Direct Deposit", "The item is being kept at the post office for collection", "Collect it from that post office"],
                ["Local Holiday", "No delivery that day", "Wait for the next working day"],
              ],
              note: "India Post does not publish a full list of these reasons. The meanings come from the wording and from the Post Office Regulations. The delivery post office has the final answer.",
            },
          ],
        },
        {
          id: "returned",
          title: "Redirected and returned messages",
          paragraphs: ["These mean the parcel has changed direction."],
          tables: [
            {
              title: "Changed direction",
              columns: ["Tracking message", "What it means", "What to do"],
              rows: [
                ["Item Redirected, Missent", "It went to the wrong office and is being sent to the right one", "Wait, and expect a delay"],
                ["Returned to Sender, Unclaimed", "The receiver did not collect it in time", "Call the buyer before you send it again"],
                ["Returned to Sender, Insufficient Address", "The postman could not find the place", "Get the house number and a landmark"],
                ["Returned to Sender, Refused", "The buyer said no", "Ask why. Take payment before sending again"],
                ["Item Delivered (Returned to Sender)", "The parcel is back with you", "Check it and update your stock"],
              ],
            },
          ],
        },
        {
          id: "how-long",
          title: "How long India Post keeps a parcel",
          paragraphs: [
            "The Post Office Regulations, 2024 set the basic rule. A tracked item that is not delivered goes out once more. After two failed attempts it does not go out again, and the receiver gets a notice to collect it.",
            "It is normally kept for seven days and then returned to the sender. A refused item goes back straight away.",
          ],
          after:
            "So a seller has about a week from the first failed visit to save the order. The first day matters most, because a second visit is still possible.",
        },
        {
          id: "buyers",
          title: "If you are waiting for a parcel",
          paragraphs: ["Check the latest message, then do one of these."],
          bullets: [
            "Keep your phone on when it says Taken Out for Delivery",
            "Go to the delivery post office with photo ID and the 13-character article number if it is on hold",
            "Ask the seller to check your address and mobile number if it says Insufficient Address",
            "Do not pay through a link in an SMS that says your parcel is stuck. Check on India Post's website or at the post office",
          ],
          link: { href: "/track", label: "Track an India Post parcel" },
        },
        {
          id: "sellers",
          title: "If you are the seller: how to reduce returns",
          paragraphs: ["Every returned parcel costs you the postage and the sale. A short daily routine helps."],
          bullets: [
            "List every parcel on hold each morning, and call or WhatsApp the buyer the same day",
            "Tell the buyer the post office name and the last day to collect",
            "Confirm COD orders, the PIN code and a landmark before you book",
            "Send the tracking link when you book, so the buyer expects the parcel",
            "Note the PIN codes that return often, and ask for payment first there",
          ],
          after:
            "PostBus keeps India Post scans beside each order and lists failed deliveries and returns, so your team knows who to call. India Post must first allow tracking access for your Customer ID.",
          link: { href: "/india-post-tracking", label: "India Post tracking for sellers" },
        },
      ]}
      sources={[
        {
          label: "Post Office Regulations, 2024: regulations 42, 53, 62, 64 and 65",
          href: "https://thc.nic.in/Central%20Governmental%20Regulations/Office%20Regulations,2024.pdf",
        },
      ]}
      faqs={faqs}
      relatedLinks={[
        {
          href: "/track",
          label: "Track a parcel",
          description: "Enter the article number to see the latest scan.",
        },
        {
          href: "/guides/india-post-cod-charges",
          label: "India Post COD charges",
          description: "What a refused COD parcel costs, and how to get fewer.",
        },
        {
          href: "/india-post-shipping-label",
          label: "India Post shipping labels",
          description: "Print a clear address and barcode on every parcel.",
        },
      ]}
    />
  );
}
