/**
 * Every dashboard page and settings tab Sidekick may link to. Paths are real routes
 * (pages.test.ts checks each one has a page.tsx); settings tabs use the ?tab= values
 * app/(site)/dashboard/settings/page.tsx accepts.
 */
export type SidekickPage = { label: string; link: string; about: string };

export const SIDEKICK_PAGES: SidekickPage[] = [
  { label: "Dashboard", link: "/dashboard", about: "overview, ready-to-ship count, pipeline" },
  { label: "Orders", link: "/dashboard/orders", about: "all orders, order errors, ship selected orders" },
  { label: "Bulk Excel Booking", link: "/dashboard/orders/bulk-excel", about: "bulk India Post booking from Excel, booking queue" },
  { label: "Shipments", link: "/dashboard/shipments", about: "booked shipments, barcodes, retry booking" },
  { label: "NDR & RTO", link: "/dashboard/ndr-rto", about: "failed deliveries and returns" },
  { label: "Labels", link: "/dashboard/labels", about: "print shipping labels" },
  { label: "Multi print", link: "/dashboard/labels/multi-print", about: "print many labels at once" },
  { label: "Packing", link: "/dashboard/packing", about: "scan-to-pack" },
  { label: "Manifest", link: "/dashboard/manifests", about: "India Post manifests" },
  { label: "Manifest settings", link: "/dashboard/manifests/settings", about: "manifest email and defaults" },
  { label: "Tracking", link: "/dashboard/tracking", about: "tracking updates" },
  { label: "Invoices", link: "/dashboard/invoices", about: "sales invoices" },
  { label: "Inventory", link: "/dashboard/inventory", about: "products and stock" },
  { label: "Automation", link: "/dashboard/automation", about: "automatic booking rules" },
  { label: "Support Center", link: "/dashboard/support", about: "the merchant's WhatsApp inbox for their own customers" },
  { label: "Integrations", link: "/dashboard/integrations", about: "connect Shopify, WooCommerce, WhatsApp, payments" },
  { label: "India Post settings", link: "/dashboard/integrations/india-post", about: "India Post login, pickup and drop-off office, barcode range, contracts" },
  { label: "Shopify", link: "/dashboard/integrations/shopify", about: "Shopify store connection and order sync" },
  { label: "WooCommerce", link: "/dashboard/integrations/woocommerce", about: "WooCommerce connection" },
  { label: "Wallet", link: "/dashboard/wallet", about: "wallet balance, recharge, WhatsApp and AI usage" },
  { label: "Billing", link: "/dashboard/billing", about: "SaaS plan, monthly order limit, upgrade (owner only)" },
  { label: "Team", link: "/dashboard/team", about: "team members and invites" },
  { label: "Settings", link: "/dashboard/settings", about: "organization details, security, notifications" },
  { label: "Printing settings", link: "/dashboard/settings?tab=printing", about: "label size, printers, print agent" },
  { label: "Shipping settings", link: "/dashboard/settings?tab=shipping", about: "default parcel weight and dimensions" },
  { label: "Policies settings", link: "/dashboard/settings?tab=policies", about: "store policies" },
  { label: "Team members settings", link: "/dashboard/settings?tab=members", about: "member access" },
  { label: "Roles settings", link: "/dashboard/settings?tab=roles", about: "roles and feature switches" },
  { label: "AI Accountant", link: "/dashboard/ai-accountant", about: "profit, GST, expenses, ledgers" },
  { label: "Tutorials", link: "/dashboard/tutorials", about: "video tutorials" },
];

/** The page list as prompt lines: "- [Label](/link) — about". */
export function pagesForPrompt() {
  return SIDEKICK_PAGES.map((page) => `- [${page.label}](${page.link}) — ${page.about}`).join("\n");
}
