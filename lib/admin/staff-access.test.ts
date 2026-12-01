import { describe, expect, it } from "vitest";
import { salesMarketingCanCall, salesMarketingCanView } from "@/lib/admin/staff-access";

describe("salesMarketingCanCall", () => {
  it("allows the session probe and all Sales & Support calls", () => {
    expect(salesMarketingCanCall(["session"], "GET")).toBe(true);
    expect(salesMarketingCanCall(["crm", "overview"], "GET")).toBe(true);
    expect(salesMarketingCanCall(["crm", "followups"], "POST")).toBe(true);
    expect(salesMarketingCanCall(["crm", "followups", "abc"], "PATCH")).toBe(true);
    expect(salesMarketingCanCall(["crm", "accounts", "abc"], "PATCH")).toBe(true);
  });

  it("keeps staff management super-only", () => {
    expect(salesMarketingCanCall(["crm", "staff"], "GET")).toBe(false);
    expect(salesMarketingCanCall(["crm", "staff"], "POST")).toBe(false);
  });

  it("allows only the accounts list, read-only", () => {
    expect(salesMarketingCanCall(["accounts"], "GET")).toBe(true);
    expect(salesMarketingCanCall(["accounts", "export"], "GET")).toBe(false);
    expect(salesMarketingCanCall(["accounts", "org-1"], "GET")).toBe(false);
    expect(salesMarketingCanCall(["accounts", "org-1", "block"], "POST")).toBe(false);
    expect(salesMarketingCanCall(["accounts", "org-1", "change-plan"], "POST")).toBe(false);
  });

  it("allows affiliate reads but not sensitive sections or any write", () => {
    expect(salesMarketingCanCall(["affiliates"], "GET")).toBe(true);
    expect(salesMarketingCanCall(["affiliates", "overview"], "GET")).toBe(true);
    expect(salesMarketingCanCall(["affiliates", "partners", "p1"], "GET")).toBe(true);
    for (const section of ["audit", "evidence", "reconciliation", "emails", "report"]) {
      expect(salesMarketingCanCall(["affiliates", section], "GET")).toBe(false);
    }
    expect(salesMarketingCanCall(["affiliates", "settings"], "GET")).toBe(true);
    expect(salesMarketingCanCall(["affiliates", "payouts", "p1"], "POST")).toBe(false);
    expect(salesMarketingCanCall(["affiliates", "settings"], "POST")).toBe(false);
  });

  it("blocks everything else", () => {
    for (const slugs of [["overview"], ["dashboard"], ["revenue"], ["plans"], ["wallet"], ["settings", "razorpay"], ["subscriptions"], ["audit-logs"]]) {
      expect(salesMarketingCanCall(slugs, "GET")).toBe(false);
    }
  });
});

describe("salesMarketingCanView", () => {
  it("allows the three sections", () => {
    expect(salesMarketingCanView("/admin/sales")).toBe(true);
    expect(salesMarketingCanView("/admin/sales/accounts/x")).toBe(true);
    expect(salesMarketingCanView("/admin/affiliates")).toBe(true);
    expect(salesMarketingCanView("/admin/accounts")).toBe(true);
    expect(salesMarketingCanView("/admin/accounts/")).toBe(true);
  });
  it("blocks account detail and other admin pages", () => {
    expect(salesMarketingCanView("/admin/accounts/org-1")).toBe(false);
    expect(salesMarketingCanView("/admin")).toBe(false);
    expect(salesMarketingCanView("/admin/salesforce")).toBe(false);
    expect(salesMarketingCanView("/admin/wallet")).toBe(false);
  });
});
