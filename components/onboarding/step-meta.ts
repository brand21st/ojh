import type { StepKey, StepStatus } from "@/modules/onboarding/steps";

export type StepMeta = {
  title: string;
  description: string;
  href: string;
  cta: string;
  /** Tour started from the step row, if any (lib/dashboard/tours.ts). */
  tourId?: "connect_india_post" | "book_first_order" | "print_label";
  /** Blocked reason code → plain-language next step. */
  blockedHelp?: Record<string, string>;
};

const INDIA_POST = "/dashboard/integrations/india-post#india-post-connection";

export const STEP_META: Record<StepKey, StepMeta> = {
  business_profile: {
    title: "Tell us about your business",
    description: "Answer the welcome questions and add a business phone so we can tailor your setup.",
    href: "/dashboard/settings",
    cta: "Open business settings",
  },
  india_post_credentials: {
    title: "Connect India Post",
    description: "Enter the India Post API username and password from your contract so PostBus can book for you.",
    href: INDIA_POST,
    cta: "Connect India Post",
    tourId: "connect_india_post",
    blockedHelp: {
      connection_error: "India Post rejected the saved login. Check the username and password, then reconnect.",
    },
  },
  contract_ids: {
    title: "Add Customer ID and Contract ID",
    description: "Your India Post Customer ID and the contract for each service you book.",
    href: INDIA_POST,
    cta: "Add contract details",
  },
  awb_series: {
    title: "Add your barcode (AWB) series",
    description: "The article number range India Post gave you. PostBus uses it for every booking.",
    href: INDIA_POST,
    cta: "Add barcode series",
    blockedHelp: {
      awb_exhausted: "Every active barcode series is used up. Ask your post office for a new range and add it.",
    },
  },
  sender_address: {
    title: "Set your sender and pickup address",
    description: "Printed on every label as the return address.",
    href: "/dashboard/settings",
    cta: "Add address",
  },
  shopify: {
    title: "Connect your Shopify store",
    description: "Import orders automatically. Skip this if you do not sell on Shopify.",
    href: "/dashboard/integrations/shopify",
    cta: "Connect Shopify",
    blockedHelp: { shopify_error: "Shopify stopped accepting our connection. Reconnect the store." },
  },
  first_booking: {
    title: "Book your first shipment",
    description: "Select an order and book it with India Post.",
    href: "/dashboard/orders",
    cta: "Go to orders",
    tourId: "book_first_order",
  },
  first_label: {
    title: "Print your first label",
    description: "Download or print the India Post label for a booked shipment.",
    href: "/dashboard/labels",
    cta: "Open labels",
    tourId: "print_label",
  },
  team_invite: {
    title: "Invite your team",
    description: "Add packers and operators with the access they need.",
    href: "/dashboard/team",
    cta: "Invite a teammate",
  },
};

export const STATUS_LABELS: Record<StepStatus, string> = {
  not_started: "Not Started",
  in_progress: "In Progress",
  completed: "Completed",
  skipped: "Skipped",
  blocked: "Blocked",
  needs_assistance: "Needs Assistance",
};
