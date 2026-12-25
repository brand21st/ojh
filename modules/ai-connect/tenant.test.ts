import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listConnectableWorkspaces, loadAiTenant } from "@/modules/ai-connect/tenant";

const ORG = "40000000-0000-4000-8000-00000000000a";
const OTHER = "40000000-0000-4000-8000-00000000000b";
const USER = "40000000-0000-4000-8000-0000000000aa";
type Row = Record<string, unknown>;
let members: Row[];
let organizations: Row[];
let fault: string | null;

const member = (extra: Row = {}): Row => ({
  organization_id: ORG, user_id: USER, role: "OPERATOR", status: "ACTIVE", extra_permissions: null, revoked_permissions: null, ...extra,
});

/** Applies eq/in filters to the rows above, so a missing filter shows up as a wrong result. */
const db = {
  from(table: string) {
    let rows = table === "organization_members" ? members : organizations;
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => ((rows = rows.filter((row) => row[column] === value)), query),
      in: (column: string, values: unknown[]) => ((rows = rows.filter((row) => values.includes(row[column]))), query),
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve(fault === table ? { data: null, error: { message: "down" } } : { data: rows, error: null }).then(resolve),
    };
    return query;
  },
} as unknown as SupabaseClient;

beforeEach(() => {
  fault = null;
  members = [member()];
  organizations = [
    { id: ORG, name: "Demo Shop", account_status: "ACTIVE" },
    { id: OTHER, name: "Other", account_status: "ACTIVE" },
  ];
  vi.stubEnv("AI_CONNECT_ENABLED", "true");
  vi.stubEnv("AI_CONNECT_ORG_ALLOWLIST", "*");
});
afterEach(() => vi.unstubAllEnvs());

describe("loadAiTenant", () => {
  it("loads the member's own role and permissions", async () => {
    expect(await loadAiTenant(db, USER, ORG)).toMatchObject({
      userId: USER, organizationId: ORG, organizationName: "Demo Shop", role: "OPERATOR",
      permissions: expect.arrayContaining(["orders.read"]),
    });
  });

  it("is null for no membership, a paused member and a blocked workspace", async () => {
    expect(await loadAiTenant(db, USER, OTHER)).toBeNull();
    expect(await loadAiTenant(db, "someone-else", ORG)).toBeNull();
    members = [member({ status: "SUSPENDED" })];
    expect(await loadAiTenant(db, USER, ORG)).toBeNull();
    members = [member()];
    for (const status of ["SUSPENDED", "DISABLED"]) {
      organizations = [{ id: ORG, name: "Demo Shop", account_status: status }];
      expect(await loadAiTenant(db, USER, ORG)).toBeNull();
    }
  });

  it("drops permissions the owner switched off", async () => {
    members = [member({ revoked_permissions: ["orders.read", "orders.write"] })];
    expect((await loadAiTenant(db, USER, ORG))!.permissions).not.toContain("orders.read");
  });

  it.each(["organization_members", "organizations"])("throws when %s cannot be read", async (table) => {
    fault = table;
    await expect(loadAiTenant(db, USER, ORG)).rejects.toThrow("down");
  });
});

describe("listConnectableWorkspaces", () => {
  it("lists only usable workspaces where the member can see orders and the feature is open", async () => {
    members = [member(), member({ organization_id: OTHER })];
    expect(await listConnectableWorkspaces(db, USER)).toEqual([{ id: ORG, name: "Demo Shop" }, { id: OTHER, name: "Other" }]);
    vi.stubEnv("AI_CONNECT_ORG_ALLOWLIST", ORG);
    expect(await listConnectableWorkspaces(db, USER)).toEqual([{ id: ORG, name: "Demo Shop" }]);
    members = [member({ revoked_permissions: ["orders.read", "orders.write"] })];
    expect(await listConnectableWorkspaces(db, USER)).toEqual([]);
    members = [member({ status: "SUSPENDED" })];
    expect(await listConnectableWorkspaces(db, USER)).toEqual([]);
  });
});
