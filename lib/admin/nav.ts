import {
  LayoutDashboard,
  Building2,
  Repeat,
  Layers,
  Sparkles,
  CreditCard,
  TrendingUp,
  Gauge,
  Landmark,
  Timer,
  Clapperboard,
  ScrollText,
  FileText,
  Receipt,
  Settings,
  Radio,
  Truck,
  Sheet,
  Wallet,
  Headset,
  LifeBuoy,
  Rocket,
  type LucideIcon,
} from "lucide-react";

export type AdminNavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
};

/** Nav entries that only make sense while a server feature flag is on. */
const FLAGGED_HREFS: Record<string, "sidekick" | "onboarding"> = {
  "/admin/support-tickets": "sidekick",
  "/admin/onboarding": "onboarding",
};

export const adminNav: AdminNavItem[] = [
  { label: "Dashboard", href: "/admin", icon: LayoutDashboard },
  { label: "Accounts", href: "/admin/accounts", icon: Building2 },
  { label: "Sales & Support", href: "/admin/sales", icon: Headset },
  { label: "Affiliates", href: "/admin/affiliates", icon: TrendingUp },
  { label: "Subscriptions", href: "/admin/subscriptions", icon: Repeat },
  { label: "Plans", href: "/admin/plans", icon: Layers },
  { label: "Add-ons", href: "/admin/addons", icon: Sparkles },
  { label: "Tax policy", href: "/admin/tax", icon: Receipt },
  { label: "Tax invoices", href: "/admin/invoices", icon: FileText },
  { label: "AI Credits", href: "/admin/ai-credits", icon: Sparkles },
  { label: "Wallet Management", href: "/admin/wallet", icon: Wallet },
  { label: "Payments", href: "/admin/payments", icon: CreditCard },
  { label: "Revenue", href: "/admin/revenue", icon: TrendingUp },
  { label: "Usage", href: "/admin/usage", icon: Gauge },
  { label: "Razorpay", href: "/admin/razorpay", icon: Landmark },
  { label: "Trial Settings", href: "/admin/trial", icon: Timer },
  { label: "Onboarding", href: "/admin/onboarding", icon: Rocket },
  { label: "Tutorials", href: "/admin/tutorials", icon: Clapperboard },
  { label: "Support tickets", href: "/admin/support-tickets", icon: LifeBuoy },
  { label: "India Post webhooks", href: "/admin/india-post-webhooks", icon: Radio },
  { label: "Integrations", href: "/admin/integrations/google-sheets", icon: Sheet },
  { label: "Booking queue", href: "/admin/booking-queue", icon: Truck },
  { label: "Audit Logs", href: "/admin/audit", icon: ScrollText },
  { label: "System Settings", href: "/admin/settings", icon: Settings },
];

/**
 * adminNav without entries whose feature is off. Flags come from GET /api/admin/overview
 * (`features`); until they arrive (or if missing) flagged entries stay hidden.
 */
export function visibleAdminNav(features: { sidekick?: boolean; onboarding?: boolean } | null | undefined): AdminNavItem[] {
  return adminNav.filter((item) => {
    const flag = FLAGGED_HREFS[item.href];
    return !flag || features?.[flag] === true;
  });
}
