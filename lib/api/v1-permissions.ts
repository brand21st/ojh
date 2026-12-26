import { canAssignRole } from "@/lib/permissions/rbac";
import type { MemberRole, Permission } from "@/types/domain";

export function permissionForTenantRoute(
  method: string,
  path: string,
  slugs: string[]
): Permission | undefined {
  const key = `${method} ${path}`;
  const root = slugs[0];
  if (key === "GET india-post/tariff-capabilities") return "orders.read";
  if (key === "POST india-post/tariff-quotes") return "orders.write";
  if (method === "POST" && /^orders\/[^/]+\/tariff-quote$/.test(path)) return "orders.read";

  if (path.startsWith("dashboard/")) return "orders.read";
  // The mobile app registers a phone for new order alerts.
  if (root === "mobile") return "orders.read";

  // Workspace-wide rows-per-file limit for India Post Excel booking.
  if (key === "PATCH bookings/excel-settings") return "integrations.manage";
  // Bulk Booking automation decides whether orders book without a person: owners and admins.
  if (key === "PATCH booking-queue/settings") return "integrations.manage";
  // Export reads booked shipments; POST only because a selection can hold thousands of ids.
  if (method === "POST" && slugs[0] === "booking-queue" && slugs[1] === "export") return "shipments.read";
  if (key === "POST orders/error-status" || key === "POST orders/pin-warnings") return "orders.read";
  if (root === "bookings" || root === "booking-queue") {
    return method === "GET" ? "shipments.read" : "shipments.write";
  }

  if (root === "products") {
    if (method === "GET") return "products.read";
    return "products.write";
  }

  if (root === "inventory") {
    return method === "GET" ? "products.read" : "products.write";
  }

  if (root === "orders") {
    if (method === "POST" && slugs[1] === "bulk" && slugs[2] === "status") return "shipments.write";
    if (method === "PATCH" && slugs[2] === "service") return "orders.write";
    if (method === "PATCH" && slugs[2] === "weights") return "orders.write";
    if (method === "PATCH" && slugs[2] === "address") return "orders.write";
    return method === "POST" ? "orders.write" : "orders.read";
  }

  if (root === "shipments") {
    return method === "POST" ? "shipments.write" : "shipments.read";
  }

  if (root === "ndr-rto") {
    return method === "POST" ? "shipments.write" : "shipments.read";
  }

  if (root === "label-template") {
    if (method === "GET") return "labels.read";
    if (slugs[1] === "custom-preview" || slugs[1] === "custom-download" || slugs[1] === "multi-sheet") {
      return "labels.read";
    }
    return "labels.write";
  }

  if (root === "invoice-template") {
    return method === "GET" ? "orders.read" : "orders.write";
  }

  if (root === "sales-invoices" || root === "sales-invoice-settings") {
    return method === "GET" ? "orders.read" : "orders.write";
  }

  if (root === "invoices") {
    if (method === "POST" && (slugs[2] === "retry" || slugs[2] === "regenerate")) return "orders.write";
    return "orders.read";
  }

  if (root === "labels") {
    if (
      method === "POST" &&
      (slugs[1] === "retry-incomplete" ||
        slugs[1] === "bulk-print" ||
        slugs[2] === "print" ||
        slugs[2] === "regenerate" ||
        slugs[2] === "india-post" ||
        slugs[2] === "retry" ||
        slugs[2] === "packing-slip")
    ) {
      return "labels.write";
    }
    return "labels.read";
  }

  if (root === "print-station") {
    if (method === "GET") return undefined;
    return "automation.manage";
  }

  if (root === "print-devices") {
    if (method === "GET" && slugs.length === 1) return undefined;
    return "automation.manage";
  }

  if (root === "printers") {
    if (method === "GET") return undefined;
    if (method === "POST" && slugs[2] === "presence") return "labels.write";
    return "automation.manage";
  }

  if (root === "print-jobs") {
    if (method === "GET") return "labels.read";
    if (slugs[2] === "claim" || slugs[2] === "complete" || slugs[2] === "reprint") return "labels.write";
  }

  if (path === "manifests/email-settings" && method === "PATCH") return "automation.manage";
  if (path === "manifests/whatsapp-settings" && method === "PATCH") return "automation.manage";
  if (path === "manifests/whatsapp-settings/test" && method === "POST") return "automation.manage";

  if (root === "manifests") {
    return method === "GET" ? "manifests.read" : "manifests.write";
  }

  if (path === "tracking") return "tracking.read";

  if (key === "PATCH automation") return "automation.manage";
  if (key === "GET automation") return undefined;

  if (key === "PATCH integrations/india-post/booking-service") return "shipments.write";
  if (key === "PATCH integrations/india-post/default-service") return "integrations.manage";
  if (key === "PATCH integrations/india-post/parcel-defaults") return "org.manage";

  if (root === "integrations") {
    const readable =
      key === "GET integrations" ||
      key === "GET integrations/shopify" ||
      key === "GET integrations/woocommerce" ||
      key === "GET integrations/woocommerce/deliveries" ||
      key === "GET integrations/india-post" ||
      key === "GET integrations/india-post/offices" ||
      key === "GET integrations/wati" ||
      key === "GET integrations/wati/templates" ||
      key === "GET integrations/vachat";
    return readable ? undefined : "integrations.manage";
  }

  // Reading and answering chats, and reading campaigns and analytics, is its own permission. Connecting, settings,
  // changing campaigns and choosing posts are for managers of integrations.
  if (root === "instagram") {
    const report = method === "GET" && (slugs[1] === "campaigns" || slugs[1] === "analytics");
    const chat = key === "GET instagram" || slugs[1] === "chats" || slugs[1] === "stats" || report;
    return chat ? "instagram.chat" : "integrations.manage";
  }

  if (key === "PATCH organizations") return "org.manage";

  if (root === "addons") {
    if (method === "GET") return undefined;
    return "org.manage";
  }

  if (root === "ai-accountant") {
    // Asking the assistant and previewing a COD file read books without changing them.
    if (key === "POST ai-accountant/assistant" || key === "POST ai-accountant/cod/preview") return "accounting.read";
    return method === "GET" ? "accounting.read" : "accounting.write";
  }

  // Sidekick is open to every member; each proposed action checks its own permission when it is
  // proposed and again when it is confirmed.
  if (root === "sidekick") return undefined;

  // Onboarding checklist: every member reads it; welcome answers, skips and preferences are
  // workspace settings. Client analytics events are reads with a side effect only on telemetry.
  if (root === "onboarding") {
    if (method === "GET" || key === "POST onboarding/events") return "orders.read";
    return "settings.manage";
  }

  if (root === "ai-credits") return "orders.read";

  // Any member can see the wallet; paying into it is an owner action like billing.
  if (root === "wallet") {
    if (key === "POST wallet/recharge" || key === "POST wallet/recharge/verify" || key === "PATCH wallet/alerts") return "org.billing";
    return undefined;
  }

  if (root === "billing") {
    if (method === "GET") return undefined;
    return "org.billing";
  }

  if (path === "notifications") return undefined;

  if (key === "GET members") return undefined;
  if (root === "members") return "members.manage";
  // Team performance: who booked, packed and printed what, per day.
  if (root === "team") return "team.read";
  // Packing station: scan a parcel to mark it packed.
  if (root === "packing") return "packing.scan";
  // Packing videos: packers record; anyone who can see orders can find and download videos.
  if (root === "vms") return method === "GET" ? "orders.read" : "packing.scan";

  if (key === "GET settings/notifications") return undefined;
  if (key === "GET settings/policies") return undefined;
  if (key === "PATCH settings/policies") return "settings.manage";
  if (root === "settings") return "settings.manage";

  if (root === "api-keys" || root === "merchant-api") return "api_keys.manage";

  if (root === "webhooks") return "webhooks.manage";

  if (path === "audit-logs") return "audit.read";

  if (path === "search") return "orders.read";

  if (root === "shipment-presets" || root === "autopack") {
    return method === "GET" ? "orders.read" : "orders.write";
  }

  if (root === "order-defaults") {
    return method === "GET" ? "orders.read" : "orders.write";
  }

  if (root === "support") {
    if (method === "GET") return "support.read";
    if (slugs[1] === "settings") return "support.settings";
    if (slugs[3] === "messages" || slugs[3] === "templates" || slugs[3] === "read") return "support.reply";
    if (slugs[1] === "tickets" && slugs[3] === "notes") return "support.reply";
    if (slugs[1] === "tickets" && slugs[3] === "assign") return "support.assign";
    if (method === "POST" && slugs[1] === "tickets" && !slugs[2]) return "support.manage";
    return "support.manage";
  }

  if (root === "ui") return undefined;

  if (root === "tutorials") {
    return method === "GET" ? undefined : "org.manage";
  }

  return undefined;
}

export function canAssignMemberRole(actorRole: MemberRole, assignedRole: MemberRole) {
  return canAssignRole(actorRole, assignedRole);
}
