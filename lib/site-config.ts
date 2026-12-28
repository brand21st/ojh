export const siteConfig = {
  name: "PostBus",
  legalName: "PostBus",
  tagline: "India Post Shipping Management for Ecommerce",
  seoTitle: "India Post Shipping Software for Ecommerce | PostBus",
  description:
    "India Post shipping software for ecommerce. Use your own Customer ID to book Shopify, WooCommerce and manual orders, print labels and track parcels.",
  url: "https://www.postbus.in",
  contactEmail: "hello@postbus.in",
  supportWhatsapp: "918848772371",
  locale: "en_IN",
  language: "en-IN",
  country: "IN",
  ogImage: "/opengraph-image",
  loginUrl: "/login",
  getStartedUrl: "/register",
  bookDemoUrl: "/contact?intent=demo",
  keywords: [
    "India Post shipping",
    "India Post ecommerce shipping",
    "India Post shipping software",
    "India Post Customer ID shipping",
    "India Post Shopify shipping",
    "India Post WooCommerce shipping",
    "WooCommerce India Post integration",
    "India Post shipping label generator",
    "PostBus",
  ],
} as const;

export const navLinks = [
  { label: "How it works", href: "/#how-it-works" },
  { label: "Features", href: "/features" },
  { label: "Integrations", href: "/#integrations" },
  { label: "Pricing", href: "/pricing" },
  { label: "Track", href: "/track" },
  { label: "FAQ", href: "/#faq" },
  { label: "Support", href: "/contact" },
] as const;

export const footerLinks = {
  product: [
    { label: "How it works", href: "/#how-it-works" },
    { label: "Features", href: "/features" },
    { label: "Track shipment", href: "/track" },
    { label: "Pricing", href: "/pricing" },
    { label: "Shopify integration", href: "/shopify-india-post" },
    { label: "WooCommerce integration", href: "/woocommerce-india-post" },
    { label: "India Post API integration", href: "/india-post-api-integration" },
    { label: "Print Agent download", href: "/print-agent" },
    { label: "Developers", href: "/developers" },
  ],
  indiaPost: [
    { label: "India Post shipping", href: "/india-post-shipping" },
    { label: "Customer ID guide", href: "/india-post-customer-id" },
    { label: "Shipping labels", href: "/india-post-shipping-label" },
    { label: "Parcel tracking", href: "/india-post-tracking" },
    { label: "Parcel charges per kg", href: "/guides/india-post-parcel-rates" },
    { label: "COD charges", href: "/guides/india-post-cod-charges" },
    { label: "Bulk booking Excel", href: "/guides/india-post-bulk-booking-excel" },
    { label: "Tracking status meaning", href: "/guides/india-post-tracking-status-meaning" },
    { label: "All guides", href: "/guides" },
  ],
  company: [
    { label: "About", href: "/about" },
    { label: "Contact", href: "/contact" },
    { label: "Book a demo", href: "/contact?intent=demo" },
  ],
  legal: [
    { label: "Privacy", href: "/privacy" },
    { label: "Terms", href: "/terms" },
  ],
} as const;
