import { describe, expect, it } from "vitest";
import { permissionForTenantRoute } from "@/lib/api/v1-permissions";
import { effectivePermissions, hasPermission, permissionsFor } from "@/lib/permissions/rbac";

describe("rbac", () => {
  it("gives owners billing and viewers read-only", () => {
    expect(hasPermission("OWNER", "org.billing")).toBe(true);
    expect(hasPermission("ADMIN", "org.billing")).toBe(false);
    expect(hasPermission("VIEWER", "orders.write")).toBe(false);
    expect(hasPermission("OPERATOR", "orders.write")).toBe(true);
    expect(hasPermission("OPERATOR", "products.write")).toBe(false);
    expect(hasPermission("OPERATOR", "products.read")).toBe(true);
    expect(hasPermission("MANAGER", "products.write")).toBe(true);
    expect(hasPermission("VIEWER", "products.write")).toBe(false);
    expect(hasPermission("VIEWER", "products.read")).toBe(true);
    expect(hasPermission("VIEWER", "support.read")).toBe(true);
    expect(hasPermission("VIEWER", "support.settings")).toBe(false);
    expect(hasPermission("VIEWER", "support.reply")).toBe(false);
    expect(hasPermission("OPERATOR", "support.reply")).toBe(true);
    expect(hasPermission("OPERATOR", "support.assign")).toBe(false);
    expect(hasPermission("MANAGER", "support.assign")).toBe(true);
    expect(hasPermission("MANAGER", "support.settings")).toBe(false);
    expect(hasPermission("ADMIN", "support.settings")).toBe(true);
    expect(hasPermission("VIEWER", "accounting.read")).toBe(true);
    expect(hasPermission("VIEWER", "accounting.write")).toBe(false);
    expect(hasPermission("ADMIN", "accounting.write")).toBe(true);
  });

  it("lets operators and above answer Instagram chats", () => {
    expect(hasPermission("OWNER", "instagram.chat")).toBe(true);
    expect(hasPermission("ADMIN", "instagram.chat")).toBe(true);
    expect(hasPermission("MANAGER", "instagram.chat")).toBe(true);
    expect(hasPermission("OPERATOR", "instagram.chat")).toBe(true);
    expect(hasPermission("VIEWER", "instagram.chat")).toBe(false);
    expect(hasPermission("PACKER", "instagram.chat")).toBe(false);
  });

  it("lets an owner switch Instagram chats on or off for one member", () => {
    expect(effectivePermissions("VIEWER", { extra: ["instagram.chat"] })).toContain("instagram.chat");
    expect(effectivePermissions("OPERATOR", { revoked: ["instagram.chat"] })).not.toContain("instagram.chat");
  });

  it("lists permissions for a role", () => {
    expect(permissionsFor("VIEWER")).not.toContain("orders.write");
    expect(permissionsFor("VIEWER")).not.toContain("labels.write");
    expect(hasPermission("VIEWER", permissionForTenantRoute("POST", "labels/bulk-print", ["labels", "bulk-print"])!)).toBe(
      false
    );
    expect(hasPermission("OPERATOR", "labels.write")).toBe(true);
    expect(hasPermission("OPERATOR", "manifests.write")).toBe(true);
    expect(hasPermission("VIEWER", "manifests.read")).toBe(true);
    expect(hasPermission("VIEWER", "manifests.write")).toBe(false);
    expect(permissionsFor("OWNER")).toContain("org.billing");
  });
});
