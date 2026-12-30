import { describe, expect, it } from "vitest";
import { canAssignMemberRole, permissionForTenantRoute } from "@/lib/api/v1-permissions";

describe("permissionForTenantRoute", () => {
  it("requires write permissions for mutating commerce routes", () => {
    expect(permissionForTenantRoute("GET", "orders", ["orders"])).toBe("orders.read");
    expect(permissionForTenantRoute("POST", "orders", ["orders"])).toBe("orders.write");
    expect(permissionForTenantRoute("POST", "orders/whatsapp-parse", ["orders", "whatsapp-parse"])).toBe(
      "orders.write"
    );
    expect(permissionForTenantRoute("GET", "ai-credits", ["ai-credits"])).toBe("orders.read");
    expect(permissionForTenantRoute("POST", "vms/start", ["vms", "start"])).toBe("packing.scan");
    expect(permissionForTenantRoute("GET", "vms", ["vms"])).toBe("orders.read");
    expect(permissionForTenantRoute("GET", "vms/zip", ["vms", "zip"])).toBe("orders.read");
    expect(permissionForTenantRoute("GET", "ai-credits/ledger", ["ai-credits", "ledger"])).toBe("orders.read");
    expect(permissionForTenantRoute("POST", "ai-credits/quote", ["ai-credits", "quote"])).toBe("orders.read");
    expect(permissionForTenantRoute("GET", "shipment-presets", ["shipment-presets"])).toBe("orders.read");
    expect(permissionForTenantRoute("POST", "shipment-presets", ["shipment-presets"])).toBe("orders.write");
    expect(permissionForTenantRoute("GET", "order-defaults", ["order-defaults"])).toBe("orders.read");
    expect(permissionForTenantRoute("PUT", "order-defaults", ["order-defaults"])).toBe("orders.write");
    expect(
      permissionForTenantRoute("DELETE", "shipment-presets/abc", ["shipment-presets", "abc"])
    ).toBe("orders.write");
    expect(permissionForTenantRoute("GET", "products", ["products"])).toBe("products.read");
    expect(permissionForTenantRoute("POST", "products", ["products"])).toBe("products.write");
    expect(permissionForTenantRoute("POST", "products/ai-copy", ["products", "ai-copy"])).toBe("products.write");
    expect(permissionForTenantRoute("GET", "products/ai-image/quote", ["products", "ai-image", "quote"])).toBe(
      "products.read"
    );
    expect(permissionForTenantRoute("POST", "products/ai-image/jobs", ["products", "ai-image", "jobs"])).toBe(
      "products.write"
    );
    expect(
      permissionForTenantRoute("POST", "products/ai-image/enhance-prompt", ["products", "ai-image", "enhance-prompt"])
    ).toBe("products.write");
    expect(permissionForTenantRoute("GET", "inventory/covers", ["inventory", "covers"])).toBe("products.read");
    expect(permissionForTenantRoute("POST", "inventory/covers/jobs", ["inventory", "covers", "jobs"])).toBe(
      "products.write"
    );
    expect(permissionForTenantRoute("POST", "inventory/covers/ai-copy", ["inventory", "covers", "ai-copy"])).toBe(
      "products.write"
    );
    expect(permissionForTenantRoute("GET", "inventory/covers/analytics", ["inventory", "covers", "analytics"])).toBe(
      "products.read"
    );
    expect(permissionForTenantRoute("PATCH", "inventory/storefront/slides/abc", ["inventory", "storefront", "slides", "abc"])).toBe(
      "products.write"
    );
    const pages = (method: string, ...rest: string[]) =>
      permissionForTenantRoute(method, ["inventory", "storefront", "pages", ...rest].join("/"), ["inventory", "storefront", "pages", ...rest]);
    expect(pages("GET")).toBe("products.read");
    expect(pages("GET", "facts")).toBe("products.read");
    expect(pages("GET", "abc")).toBe("products.read");
    for (const [method, ...rest] of [["POST"], ["POST", "image"], ["DELETE", "abc"], ["PUT", "abc", "draft"], ["DELETE", "abc", "draft"], ["POST", "abc", "publish"], ["POST", "abc", "hide"], ["POST", "abc", "duplicate"]]) {
      expect(pages(method, ...rest)).toBe("products.write");
    }
    expect(permissionForTenantRoute("PATCH", "products/abc", ["products", "abc"])).toBe("products.write");
    expect(permissionForTenantRoute("DELETE", "products/abc", ["products", "abc"])).toBe("products.write");
    expect(permissionForTenantRoute("POST", "products/abc/adjustments", ["products", "abc", "adjustments"])).toBe(
      "products.write"
    );
    expect(permissionForTenantRoute("GET", "inventory/movements", ["inventory", "movements"])).toBe("products.read");
    expect(permissionForTenantRoute("GET", "inventory/analytics", ["inventory", "analytics"])).toBe("products.read");
    expect(permissionForTenantRoute("POST", "products/bulk", ["products", "bulk"])).toBe("products.write");
    expect(permissionForTenantRoute("GET", "inventory/categories", ["inventory", "categories"])).toBe("products.read");
    expect(permissionForTenantRoute("POST", "inventory/categories", ["inventory", "categories"])).toBe("products.write");
    expect(permissionForTenantRoute("PATCH", "inventory/storefront", ["inventory", "storefront"])).toBe(
      "products.write"
    );
    expect(permissionForTenantRoute("POST", "orders/abc/shopify-payment", ["orders", "abc", "shopify-payment"])).toBe(
      "orders.write"
    );
    expect(permissionForTenantRoute("POST", "orders/bulk/status", ["orders", "bulk", "status"])).toBe(
      "shipments.write"
    );
    expect(permissionForTenantRoute("POST", "bookings/validate", ["bookings", "validate"])).toBe("shipments.write");
    expect(permissionForTenantRoute("POST", "orders/error-status", ["orders", "error-status"])).toBe("orders.read");
    expect(permissionForTenantRoute("POST", "orders/pin-warnings", ["orders", "pin-warnings"])).toBe("orders.read");
    expect(permissionForTenantRoute("GET", "bookings/summary", ["bookings", "summary"])).toBe("shipments.read");
    expect(permissionForTenantRoute("POST", "bookings/excel-imports", ["bookings", "excel-imports"])).toBe(
      "shipments.write"
    );
    expect(permissionForTenantRoute("GET", "bookings/excel-template", ["bookings", "excel-template"])).toBe(
      "shipments.read"
    );
    expect(permissionForTenantRoute("PATCH", "orders/abc/service", ["orders", "abc", "service"])).toBe(
      "orders.write"
    );
    expect(permissionForTenantRoute("PATCH", "orders/abc/address", ["orders", "abc", "address"])).toBe(
      "orders.write"
    );
    expect(
      permissionForTenantRoute("PATCH", "integrations/india-post/booking-service", [
        "integrations",
        "india-post",
        "booking-service",
      ])
    ).toBe("shipments.write");
    expect(
      permissionForTenantRoute("PATCH", "integrations/india-post/parcel-defaults", [
        "integrations",
        "india-post",
        "parcel-defaults",
      ])
    ).toBe("org.manage");
    expect(permissionForTenantRoute("POST", "shipments/abc/retry", ["shipments", "abc", "retry"])).toBe(
      "shipments.write"
    );
    expect(permissionForTenantRoute("GET", "support/conversations", ["support", "conversations"])).toBe(
      "support.read"
    );
    expect(
      permissionForTenantRoute("POST", "support/conversations/abc/messages", [
        "support",
        "conversations",
        "abc",
        "messages",
      ])
    ).toBe("support.reply");
    expect(
      permissionForTenantRoute("POST", "support/tickets/abc/assign", ["support", "tickets", "abc", "assign"])
    ).toBe("support.assign");
    expect(permissionForTenantRoute("PATCH", "support/settings", ["support", "settings"])).toBe(
      "support.settings"
    );
    expect(permissionForTenantRoute("PATCH", "support/tickets/abc", ["support", "tickets", "abc"])).toBe(
      "support.manage"
    );
    expect(permissionForTenantRoute("GET", "ndr-rto", ["ndr-rto"])).toBe("shipments.read");
    expect(permissionForTenantRoute("GET", "ndr-rto/summary", ["ndr-rto", "summary"])).toBe("shipments.read");
    expect(permissionForTenantRoute("POST", "ndr-rto/abc/sync", ["ndr-rto", "abc", "sync"])).toBe(
      "shipments.write"
    );
    expect(permissionForTenantRoute("POST", "ndr-rto/sync-visible", ["ndr-rto", "sync-visible"])).toBe(
      "shipments.write"
    );
    expect(permissionForTenantRoute("POST", "manifests", ["manifests"])).toBe("manifests.write");
    expect(permissionForTenantRoute("GET", "manifests/abc/export", ["manifests", "abc", "export"])).toBe("manifests.read");
    expect(permissionForTenantRoute("GET", "manifests/abc/india-post-excel", ["manifests", "abc", "india-post-excel"])).toBe(
      "manifests.read"
    );
    expect(permissionForTenantRoute("POST", "manifests/abc/close", ["manifests", "abc", "close"])).toBe("manifests.write");
    expect(
      permissionForTenantRoute("DELETE", "manifests/abc/shipments/def", ["manifests", "abc", "shipments", "def"])
    ).toBe("manifests.write");
    expect(permissionForTenantRoute("GET", "addons", ["addons"])).toBeUndefined();
    expect(permissionForTenantRoute("POST", "addons/ai-accountant/checkout", ["addons", "ai-accountant", "checkout"])).toBe(
      "org.manage"
    );
    expect(permissionForTenantRoute("GET", "ai-accountant", ["ai-accountant"])).toBe("accounting.read");
    expect(permissionForTenantRoute("POST", "ai-accountant/assistant", ["ai-accountant", "assistant"])).toBe(
      "accounting.read"
    );
    expect(permissionForTenantRoute("POST", "ai-accountant/expenses", ["ai-accountant", "expenses"])).toBe("accounting.write");
    expect(
      permissionForTenantRoute("POST", "ai-accountant/journal/x/reverse", ["ai-accountant", "journal", "x", "reverse"])
    ).toBe("accounting.write");
  });

  it("protects admin surfaces and keeps status reads open to members", () => {
    expect(permissionForTenantRoute("GET", "integrations", ["integrations"])).toBeUndefined();
    expect(permissionForTenantRoute("GET", "integrations/shopify/connect", ["integrations", "shopify", "connect"])).toBe(
      "integrations.manage"
    );
    expect(permissionForTenantRoute("POST", "integrations/shopify/sync", ["integrations", "shopify", "sync"])).toBe(
      "integrations.manage"
    );
    expect(permissionForTenantRoute("GET", "integrations/wati", ["integrations", "wati"])).toBeUndefined();
    expect(permissionForTenantRoute("GET", "integrations/vachat", ["integrations", "vachat"])).toBeUndefined();
    expect(permissionForTenantRoute("POST", "integrations/vachat", ["integrations", "vachat"])).toBe(
      "integrations.manage"
    );
    expect(
      permissionForTenantRoute("POST", "integrations/vachat/send-test", ["integrations", "vachat", "send-test"])
    ).toBe("integrations.manage");
    expect(
      permissionForTenantRoute("GET", "integrations/india-post/offices", ["integrations", "india-post", "offices"])
    ).toBeUndefined();
    expect(
      permissionForTenantRoute("PATCH", "integrations/india-post/office", ["integrations", "india-post", "office"])
    ).toBe("integrations.manage");
    expect(
      permissionForTenantRoute("PATCH", "integrations/india-post/pickup-office", [
        "integrations",
        "india-post",
        "pickup-office",
      ])
    ).toBe("integrations.manage");
    expect(
      permissionForTenantRoute("PATCH", "integrations/india-post/contracts", [
        "integrations",
        "india-post",
        "contracts",
      ])
    ).toBe("integrations.manage");
    expect(
      permissionForTenantRoute("PATCH", "integrations/india-post/barcode-range", [
        "integrations",
        "india-post",
        "barcode-range",
      ])
    ).toBe("integrations.manage");
    expect(
      permissionForTenantRoute("DELETE", "integrations/india-post", ["integrations", "india-post"])
    ).toBe("integrations.manage");
    expect(permissionForTenantRoute("POST", "integrations/wati", ["integrations", "wati"])).toBe(
      "integrations.manage"
    );
    expect(permissionForTenantRoute("DELETE", "integrations/wati", ["integrations", "wati"])).toBe(
      "integrations.manage"
    );
    expect(permissionForTenantRoute("GET", "members", ["members"])).toBeUndefined();
    expect(permissionForTenantRoute("POST", "members/invites", ["members", "invites"])).toBe(
      "members.manage"
    );
    expect(permissionForTenantRoute("POST", "api-keys", ["api-keys"])).toBe("api_keys.manage");
    expect(permissionForTenantRoute("GET", "merchant-api/usage", ["merchant-api", "usage"])).toBe(
      "api_keys.manage"
    );
    expect(permissionForTenantRoute("GET", "webhooks", ["webhooks"])).toBe("webhooks.manage");
    expect(permissionForTenantRoute("POST", "webhooks/abc/test", ["webhooks", "abc", "test"])).toBe("webhooks.manage");
    expect(permissionForTenantRoute("GET", "audit-logs", ["audit-logs"])).toBe("audit.read");
    expect(permissionForTenantRoute("PATCH", "automation", ["automation"])).toBe("automation.manage");
    expect(permissionForTenantRoute("GET", "automation", ["automation"])).toBeUndefined();
    expect(permissionForTenantRoute("GET", "print-station", ["print-station"])).toBeUndefined();
    expect(permissionForTenantRoute("PATCH", "print-station", ["print-station"])).toBe("automation.manage");
    expect(permissionForTenantRoute("GET", "printers", ["printers"])).toBeUndefined();
    expect(permissionForTenantRoute("POST", "printers", ["printers"])).toBe("automation.manage");
    expect(permissionForTenantRoute("PATCH", "printers/printer-1", ["printers", "printer-1"])).toBe(
      "automation.manage"
    );
    expect(permissionForTenantRoute("DELETE", "printers/printer-1", ["printers", "printer-1"])).toBe(
      "automation.manage"
    );
    expect(permissionForTenantRoute("POST", "printers/printer-1/presence", ["printers", "printer-1", "presence"])).toBe(
      "labels.write"
    );
    expect(permissionForTenantRoute("GET", "print-jobs", ["print-jobs"])).toBe("labels.read");
    expect(permissionForTenantRoute("POST", "print-jobs/job-1/claim", ["print-jobs", "job-1", "claim"])).toBe(
      "labels.write"
    );
    expect(permissionForTenantRoute("POST", "print-jobs/job-1/complete", ["print-jobs", "job-1", "complete"])).toBe(
      "labels.write"
    );
    expect(permissionForTenantRoute("POST", "print-jobs/job-1/reprint", ["print-jobs", "job-1", "reprint"])).toBe(
      "labels.write"
    );
    expect(permissionForTenantRoute("POST", "labels/abc/print", ["labels", "abc", "print"])).toBe(
      "labels.write"
    );
    expect(permissionForTenantRoute("POST", "labels/abc/regenerate", ["labels", "abc", "regenerate"])).toBe(
      "labels.write"
    );
    expect(permissionForTenantRoute("POST", "labels/abc/india-post", ["labels", "abc", "india-post"])).toBe(
      "labels.write"
    );
    expect(permissionForTenantRoute("POST", "labels/abc/retry", ["labels", "abc", "retry"])).toBe("labels.write");
    expect(
      permissionForTenantRoute("POST", "labels/retry-incomplete", ["labels", "retry-incomplete"])
    ).toBe("labels.write");
    expect(permissionForTenantRoute("POST", "labels/bulk-print", ["labels", "bulk-print"])).toBe("labels.write");
    expect(permissionForTenantRoute("POST", "labels/bulk-download", ["labels", "bulk-download"])).toBe(
      "labels.read"
    );
    expect(permissionForTenantRoute("GET", "labels/summary", ["labels", "summary"])).toBe("labels.read");
    expect(
      permissionForTenantRoute("POST", "labels/abc/packing-slip", ["labels", "abc", "packing-slip"])
    ).toBe("labels.write");
    expect(
      permissionForTenantRoute("POST", "shipments/abc/india-post-label", ["shipments", "abc", "india-post-label"])
    ).toBe("shipments.write");
    expect(permissionForTenantRoute("GET", "label-template", ["label-template"])).toBe("labels.read");
    expect(permissionForTenantRoute("PUT", "label-template", ["label-template"])).toBe("labels.write");
    expect(
      permissionForTenantRoute("PUT", "label-template/multi-print-default", ["label-template", "multi-print-default"])
    ).toBe("labels.write");
    expect(permissionForTenantRoute("GET", "sales-invoices", ["sales-invoices"])).toBe("orders.read");
    expect(permissionForTenantRoute("POST", "sales-invoices/abc/issue", ["sales-invoices", "abc", "issue"])).toBe("orders.write");
    expect(permissionForTenantRoute("GET", "invoices", ["invoices"])).toBe("orders.read");
    expect(permissionForTenantRoute("GET", "invoices/abc/download", ["invoices", "abc", "download"])).toBe(
      "orders.read"
    );
    expect(permissionForTenantRoute("POST", "invoices/abc/retry", ["invoices", "abc", "retry"])).toBe(
      "orders.write"
    );
    expect(permissionForTenantRoute("POST", "invoices/abc/regenerate", ["invoices", "abc", "regenerate"])).toBe(
      "orders.write"
    );
    expect(permissionForTenantRoute("GET", "invoice-template", ["invoice-template"])).toBe("orders.read");
    expect(permissionForTenantRoute("PUT", "invoice-template", ["invoice-template"])).toBe("orders.write");
    expect(permissionForTenantRoute("POST", "label-template/print-test", ["label-template", "print-test"])).toBe(
      "labels.write"
    );
    expect(
      permissionForTenantRoute("POST", "label-template/custom-preview", ["label-template", "custom-preview"])
    ).toBe("labels.read");
    expect(
      permissionForTenantRoute("POST", "label-template/custom-download", ["label-template", "custom-download"])
    ).toBe("labels.read");
    expect(permissionForTenantRoute("POST", "label-template/custom-print", ["label-template", "custom-print"])).toBe(
      "labels.write"
    );
    expect(permissionForTenantRoute("POST", "label-template/multi-sheet", ["label-template", "multi-sheet"])).toBe(
      "labels.read"
    );
    expect(permissionForTenantRoute("GET", "label-template/custom-data", ["label-template", "custom-data"])).toBe(
      "labels.read"
    );
    expect(permissionForTenantRoute("GET", "notifications", ["notifications"])).toBeUndefined();
    expect(permissionForTenantRoute("GET", "settings/policies", ["settings", "policies"])).toBeUndefined();
    expect(permissionForTenantRoute("PATCH", "settings/policies", ["settings", "policies"])).toBe(
      "settings.manage"
    );
    expect(permissionForTenantRoute("GET", "billing", ["billing"])).toBeUndefined();
    expect(permissionForTenantRoute("GET", "billing/plans", ["billing", "plans"])).toBeUndefined();
    expect(permissionForTenantRoute("POST", "billing/subscribe", ["billing", "subscribe"])).toBe("org.billing");
    expect(
      permissionForTenantRoute("POST", "billing/ai-credits/checkout", ["billing", "ai-credits", "checkout"])
    ).toBe("org.billing");
    expect(permissionForTenantRoute("POST", "billing/cancel", ["billing", "cancel"])).toBe("org.billing");
    expect(permissionForTenantRoute("GET", "tutorials", ["tutorials"])).toBeUndefined();
    expect(permissionForTenantRoute("GET", "tutorials/categories", ["tutorials", "categories"])).toBeUndefined();
    expect(permissionForTenantRoute("GET", "tutorials/getting-started", ["tutorials", "getting-started"])).toBeUndefined();
    expect(permissionForTenantRoute("POST", "tutorials", ["tutorials"])).toBe("org.manage");
    expect(permissionForTenantRoute("PATCH", "tutorials/abc", ["tutorials", "abc"])).toBe("org.manage");
    expect(permissionForTenantRoute("DELETE", "tutorials/abc", ["tutorials", "abc"])).toBe("org.manage");
  });

  it("prevents admins from assigning owner or admin roles", () => {
    expect(canAssignMemberRole("OWNER", "ADMIN")).toBe(true);
    expect(canAssignMemberRole("ADMIN", "OPERATOR")).toBe(true);
    expect(canAssignMemberRole("ADMIN", "OWNER")).toBe(false);
    expect(canAssignMemberRole("OPERATOR", "VIEWER")).toBe(false);
  });
});

describe("onboarding routes", () => {
  it("lets every member read and only managers change onboarding", async () => {
    const { hasPermission } = await import("@/lib/permissions/rbac");
    expect(permissionForTenantRoute("GET", "onboarding", ["onboarding"])).toBe("orders.read");
    expect(permissionForTenantRoute("GET", "onboarding/support-summary", ["onboarding", "support-summary"])).toBe("orders.read");
    expect(permissionForTenantRoute("POST", "onboarding/events", ["onboarding", "events"])).toBe("orders.read");
    expect(permissionForTenantRoute("POST", "onboarding/welcome", ["onboarding", "welcome"])).toBe("settings.manage");
    expect(permissionForTenantRoute("PATCH", "onboarding/steps/awb_series", ["onboarding", "steps", "awb_series"])).toBe(
      "settings.manage"
    );
    expect(permissionForTenantRoute("PATCH", "onboarding/preferences", ["onboarding", "preferences"])).toBe("settings.manage");
    for (const role of ["OPERATOR", "PACKER", "VIEWER"] as const) {
      expect(hasPermission(role, "settings.manage")).toBe(false);
      expect(hasPermission(role, "orders.read")).toBe(true);
    }
    expect(hasPermission("OWNER", "settings.manage")).toBe(true);
  });
});
