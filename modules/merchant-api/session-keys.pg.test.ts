import { PGlite } from "@electric-sql/pglite";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { handleWorkspaceRoutes } from "@/lib/api/v1/workspace";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";

const org = "40000000-0000-4000-8000-00000000000a";
const other = "40000000-0000-4000-8000-00000000000b";
const user = "40000000-0000-4000-8000-0000000000aa";
let db: PGlite;

async function call(method: string, path: string, body?: unknown, organizationId = org) {
  const request = new NextRequest(`http://localhost/api/v1/${path}`, {
    method,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await handleWorkspaceRoutes(
    request,
    createPgSupabase(db, []) as never,
    { organizationId, organizationName: "Shop", userId: user, email: null, fullName: null, role: "OWNER", permissions: [] },
    `${method} ${path}`,
    method,
    path.split("/")
  );
  return result as { id: string; secret: string; key_prefix: string };
}

describe("developer portal key routes", () => {
  beforeAll(async () => {
    process.env.API_KEY_PEPPER ??= "test-pepper-test-pepper-test-pepper";
    db = new PGlite();
    await db.exec(`
      create table api_keys(id uuid primary key default gen_random_uuid(), organization_id uuid, name text, key_prefix text,
        lookup_id text, secret_hash text, hash_version text, scopes text[], expires_at timestamptz, created_by uuid,
        status text default 'ACTIVE', revoked_at timestamptz, last_used_at timestamptz, created_at timestamptz default now());
      create table audit_logs(id uuid primary key default gen_random_uuid(), organization_id uuid, actor_id uuid, action text,
        entity_type text, entity_id uuid);
    `);
  }, 60_000);
  afterAll(() => db.close());
  afterEach(() => {
    delete process.env.MERCHANT_API_ORG_ALLOWLIST;
    delete process.env.MERCHANT_API_SANDBOX_ENABLED;
  });

  it("gives any workspace a test key, and a live key only when live access is on", async () => {
    const test = await call("POST", "api-keys", { name: "Site", scopes: ["orders:read"], mode: "test" });
    expect(test.secret).toMatch(/^pb_test_/);
    await expect(call("POST", "api-keys", { name: "Site", scopes: ["orders:read"], mode: "live" })).rejects.toThrow(
      "Live API access is not enabled"
    );
    process.env.MERCHANT_API_ORG_ALLOWLIST = org;
    const live = await call("POST", "api-keys", { name: "Site", scopes: ["orders:read"], mode: "live" });
    expect(live.secret).toMatch(/^pb_live_/);
    await expect(
      call("POST", "api-keys", { name: "Site", scopes: ["orders:read"], mode: "live" }, other)
    ).rejects.toThrow("Live API access is not enabled");
  });

  it("keeps a key's mode when it is rotated and stores only a hash", async () => {
    const created = await call("POST", "api-keys", { name: "Rotate", scopes: ["orders:read"], mode: "test" });
    const rotated = await call("POST", `api-keys/${created.id}/rotate`);
    expect(rotated.secret).toMatch(/^pb_test_/);
    expect(rotated.secret).not.toBe(created.secret);
    const { rows } = await db.query("select * from api_keys where id = $1", [created.id]);
    expect(JSON.stringify(rows)).not.toContain(rotated.secret);
    await expect(call("POST", `api-keys/${created.id}/rotate`, undefined, other)).rejects.toThrow("not found");
  });

  it("stops test keys when test mode is switched off", async () => {
    process.env.MERCHANT_API_ORG_ALLOWLIST = org;
    process.env.MERCHANT_API_SANDBOX_ENABLED = "false";
    await expect(call("POST", "api-keys", { name: "Site", scopes: ["orders:read"], mode: "test" })).rejects.toThrow(
      "Test mode is not available"
    );
  });
});
