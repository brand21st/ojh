import {
  BookOpenCheck,
  FileSpreadsheet,
  LayoutDashboard,
  type LucideIcon,
  Landmark,
  PackageSearch,
  PieChart,
  Receipt,
  Settings2,
  Sparkles,
  Truck,
} from "lucide-react";
import type { Tone } from "@/components/ai-accountant/look";

/** Single source for nav and the feature guide. */
export type FeatureKey = "overview" | "assistant" | "products" | "reports" | "ledger" | "expenses" | "gst" | "cod" | "exports" | "settings";

export type Feature = {
  key: FeatureKey;
  href: string;
  label: string;
  icon: LucideIcon;
  /** The colour of its tab and page. */
  tone: Tone;
  group: "Start" | "Books" | "Tax & COD" | "Data & setup";
  summary: string;
  /** What a merchant can do here, in plain words. */
  actions: string[];
  /** Where the settings that affect this feature live. */
  configuredIn?: string;
};

const BASE = "/dashboard/ai-accountant";

/** Products & costs with only the products that miss one of the two. */
export const MISSING_COSTS_HREF = `${BASE}/products?missing=cost`;
export const MISSING_RATES_HREF = `${BASE}/products?missing=rate`;

export const FEATURES: Feature[] = [
  {
    key: "overview",
    href: BASE,
    label: "Overview",
    icon: LayoutDashboard,
    tone: "rose",
    group: "Start",
    summary: "Your profit this month, COD still with India Post and GST to keep aside.",
    actions: ["See this month's profit, COD and GST", "Work through what is left to do", "Update your books with new orders and postage"],
  },
  {
    key: "assistant",
    href: `${BASE}/assistant`,
    label: "Ask AI",
    icon: Sparkles,
    tone: "violet",
    group: "Start",
    summary: "Ask questions about your books in plain language. Answers use only your PostBus data.",
    actions: ["“What was my profit last month?”", "“How much GST do I owe?”", "“Which COD payments are pending?”"],
    configuredIn: "Settings → AI assistant (quota and reset date)",
  },
  {
    key: "products",
    href: `${BASE}/products`,
    label: "Products & costs",
    icon: PackageSearch,
    tone: "blue",
    group: "Books",
    summary: "What each product costs you, with its GST rate and HSN. Profit depends on it.",
    actions: ["Type costs for products you shipped, with or without SKUs", "Paste costs from Excel", "Set a GST rate and HSN per product"],
    configuredIn: "Settings → Tax defaults (GST rate and HSN for products without their own)",
  },
  {
    key: "reports",
    href: `${BASE}/reports`,
    label: "Reports",
    icon: PieChart,
    tone: "indigo",
    group: "Books",
    summary: "Profit & loss, cash flow and balance sheet for any period.",
    actions: ["Compare months and financial years", "Download for your CA (Excel or CSV)"],
    configuredIn: "Settings → Financial year & books",
  },
  {
    key: "ledger",
    href: `${BASE}/ledger`,
    label: "Ledger",
    icon: BookOpenCheck,
    tone: "teal",
    group: "Books",
    summary: "Every entry in your books, the trial balance and manual adjustments.",
    actions: ["Add opening balances or owner capital", "Reverse a wrong entry", "Export to Tally Prime"],
    configuredIn: "Settings → Financial year & books (books start date)",
  },
  {
    key: "expenses",
    href: `${BASE}/expenses`,
    label: "Expenses",
    icon: Receipt,
    tone: "orange",
    group: "Books",
    summary: "Record expenses and supplier invoices, attach receipts and track GST input credit.",
    actions: ["Add rent, ads, packaging and other costs", "Record stock purchases with GST", "Attach bills and receipts"],
  },
  {
    key: "gst",
    href: `${BASE}/gst`,
    label: "GST",
    icon: Landmark,
    tone: "fuchsia",
    group: "Tax & COD",
    summary: "Prepare GSTR-1 and GSTR-3B drafts from your sales, purchases and expenses.",
    actions: ["Prepare monthly return drafts for your CA", "See which orders a draft leaves out"],
    configuredIn: "Settings → Business & GST and Tax defaults",
  },
  {
    key: "cod",
    href: `${BASE}/cod`,
    label: "COD",
    icon: Truck,
    tone: "amber",
    group: "Tax & COD",
    summary: "Upload India Post COD remittance reports and match them to your shipments.",
    actions: ["Upload Excel, CSV or PDF reports", "Resolve short or missing payments"],
  },
  {
    key: "exports",
    href: `${BASE}/exports`,
    label: "Exports",
    icon: FileSpreadsheet,
    tone: "cyan",
    group: "Data & setup",
    summary: "Download reports, GST drafts, expenses and Tally files.",
    actions: ["Excel and CSV for your CA", "Tally Prime XML import"],
  },
  {
    key: "settings",
    href: `${BASE}/settings`,
    label: "Settings",
    icon: Settings2,
    tone: "slate",
    group: "Data & setup",
    summary: "GST registration, tax defaults, financial year, automation, AI quota and access.",
    actions: ["Add your GSTIN", "Choose a default GST rate", "Set your financial year and books start date"],
  },
];

export const FEATURE_GROUPS = ["Start", "Books", "Tax & COD", "Data & setup"] as const;

export function featureFor(pathname: string | null) {
  if (!pathname) return FEATURES[0]!;
  return [...FEATURES].reverse().find((f) => (f.key === "overview" ? pathname === f.href : pathname.startsWith(f.href))) ?? FEATURES[0]!;
}

export const SETUP_STEP_COPY: Record<string, { title: string; why: string; href: string }> = {
  gst: {
    title: "Confirm GST registration",
    why: "Decides whether sales carry GST and whether you can claim input credit.",
    href: `${BASE}/settings#gst`,
  },
  tax_rates: {
    title: "Give products a GST rate",
    why: "Needed for GST drafts. Set a default rate or a rate per product.",
    href: MISSING_RATES_HREF,
  },
  costs: {
    title: "Add product costs",
    why: "Without costs, your profit looks higher than it is.",
    href: MISSING_COSTS_HREF,
  },
  sync: {
    title: "Bring orders and postage into your books",
    why: "Adds booked shipments, returns, COD and PostBus fees. Press Update now on the Overview once; after that it runs every day.",
    href: BASE,
  },
  cod: {
    title: "Clear the COD review queue",
    why: "Short, missing or duplicate India Post remittances need a decision.",
    href: `${BASE}/cod`,
  },
};

export const GLOSSARY: Array<{ term: string; meaning: string }> = [
  { term: "Input tax credit (ITC)", meaning: "GST you paid on business purchases that you can subtract from GST you collected." },
  { term: "GSTR-1", meaning: "Monthly return listing your sales invoices. PostBus prepares a draft; you or your CA file it." },
  { term: "GSTR-3B", meaning: "Monthly summary of GST collected, credit claimed and tax payable." },
  { term: "COGS", meaning: "Cost of goods sold: what the products you shipped cost you." },
  { term: "RTO", meaning: "Return to origin. The sale is reversed in your books when India Post returns the parcel." },
  { term: "Reversal", meaning: "Posted entries are never edited. A mirror entry cancels a wrong one so history stays intact." },
];
