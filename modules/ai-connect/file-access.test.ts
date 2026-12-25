import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { permissionForTenantRoute } from "@/lib/api/v1-permissions";
import { handleWorkspaceRoutes } from "@/lib/api/v1/workspace";
import { fileAccess } from "@/modules/ai-connect/file-access";
import { switchOrganization } from "@/modules/organizations/service";

const HERE = "40000000-0000-4000-8000-00000000000a";
const THERE = "40000000-0000-4000-8000-00000000000b";
const USER = "40000000-0000-4000-8000-0000000000aa";

function database(member: Record<string, unknown> | null, memberError: { message: string } | null = null) {
  const updates: unknown[] = [];
  const db = {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => ((filters[column] = value), query),
        update: (row: unknown) => ({ eq: async () => (updates.push(row), { error: null }) }),
        maybeSingle: async () => {
          if (table === "profiles") return { data: { active_organization_id: HERE }, error: null };
          const mine = filters.organization_id === THERE && filters.user_id === USER;
          return { data: mine ? member : null, error: memberError };
        },
      };
      return query;
    },
  } as unknown as SupabaseClient;
  return { db, updates };
}

it("opens a file of the workspace the member is in", async () => {
  expect(await fileAccess(database(null).db, USER, HERE)).toEqual({ state: "open" });
});

it("asks before switching to another workspace of the member", async () => {
  const { db, updates } = database({ id: "m", status: "ACTIVE", organizations: { name: "Second Shop" } });
  expect(await fileAccess(db, USER, THERE)).toEqual({ state: "switch", workspaceName: "Second Shop" });
  expect(updates).toEqual([]);
});

it("refuses people who are not active members, without naming the workspace", async () => {
  expect(await fileAccess(database(null).db, USER, THERE)).toEqual({ state: "none" });
  const paused = database({ id: "m", status: "SUSPENDED", organizations: { name: "Second Shop" } });
  expect(await fileAccess(paused.db, USER, THERE)).toEqual({ state: "none" });
});

it("does not turn a database fault into a refusal", async () => {
  await expect(fileAccess(database(null, { message: "timeout" }).db, USER, THERE)).rejects.toThrow("timeout");
});

it("switches active members only", async () => {
  const active = database({ id: "m", status: "ACTIVE" });
  await switchOrganization(active.db, USER, THERE);
  expect(active.updates).toEqual([{ active_organization_id: THERE }]);
  const paused = database({ id: "m", status: "SUSPENDED" });
  await expect(switchOrganization(paused.db, USER, THERE)).rejects.toThrow();
  expect(paused.updates).toEqual([]);
});

it("really switches through the dashboard address, for any role", async () => {
  const { db, updates } = database({ id: "m", status: "ACTIVE" });
  const path = "organizations/switch";
  const request = new Request(`https://www.postbus.in/api/v1/${path}`, { method: "POST", body: JSON.stringify({ organizationId: THERE }) });
  const ctx = { userId: USER, organizationId: HERE } as TenantContext;
  const answer = await handleWorkspaceRoutes(request as never, db, ctx, `POST ${path}`, "POST", path.split("/"));
  expect(answer).toEqual({ switched: true });
  expect(updates).toEqual([{ active_organization_id: THERE }]);
  expect(permissionForTenantRoute("POST", path, path.split("/"))).toBeUndefined();
});
