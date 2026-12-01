/**
 * Sales & Marketing staff: a limited admin role for the PostBus team.
 * Super admins (platform_admins / PLATFORM_ADMIN_EMAIL) keep full access; staff rows in admin_staff
 * may only use the sections below. The API check is the real lock; the page checks only hide UI.
 */
export type AdminRole = "super" | "sales_marketing";

export const ADMIN_ROLE_LABEL: Record<AdminRole, string> = {
  super: "Super Admin",
  sales_marketing: "Sales & Marketing",
};

export const STAFF_HOME = "/admin/sales";

/** Affiliate sections staff may read. Audit, payment evidence, reconciliation and email outbox stay super-only. */
export const STAFF_AFFILIATE_SECTIONS = new Set([
  "overview",
  "partners",
  "applications",
  "links",
  "campaigns",
  "referrals",
  "commissions",
  "conversions",
  "payouts",
  "policies",
  "settings",
]);

/** Can a Sales & Marketing user call /api/admin/<slugs> with this method? */
export function salesMarketingCanCall(slugs: string[], method: string): boolean {
  const [root, section] = slugs;
  const verb = method.toUpperCase();
  if (root === "session") return verb === "GET";
  if (root === "crm") return section !== "staff";
  if (root === "affiliates") return verb === "GET" && STAFF_AFFILIATE_SECTIONS.has(section || "partners");
  // Accounts: the list (workspaces, signups, abandoned tabs) only. No detail, export or account actions.
  if (root === "accounts") return verb === "GET" && slugs.length === 1;
  return false;
}

/** Can a Sales & Marketing user open this /admin page? */
export function salesMarketingCanView(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/admin/accounts") return true;
  return (
    path === "/admin/sales" ||
    path.startsWith("/admin/sales/") ||
    path === "/admin/affiliates" ||
    path.startsWith("/admin/affiliates/")
  );
}

/** Admin nav entries shown to Sales & Marketing users. */
export const STAFF_NAV_HREFS = new Set(["/admin/sales", "/admin/accounts", "/admin/affiliates"]);
