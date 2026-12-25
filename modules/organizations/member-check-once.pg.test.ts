/** Tenant isolation before and after 20261223100000, on in-process PGlite. Never connects to a hosted project. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const TABLES = ["orders", "shipments", "order_line_items", "background_jobs", "labels", "customers", "addresses"];
const ORG_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const USERS = {
  memberOfA: "11111111-1111-1111-1111-111111111111",
  memberOfB: "22222222-2222-2222-2222-222222222222",
  memberOfBoth: "33333333-3333-3333-3333-333333333333",
  suspendedInA: "44444444-4444-4444-4444-444444444444",
  noWorkspace: "55555555-5555-5555-5555-555555555555",
  signedOut: "",
};
const VISIBLE: Record<keyof typeof USERS, string[]> = {
  memberOfA: [ORG_A],
  memberOfB: [ORG_B],
  memberOfBoth: [ORG_A, ORG_B],
  suspendedInA: [],
  noWorkspace: [],
  signedOut: [],
};

let db: PGlite;

async function as<T>(user: string, sql: string) {
  await db.query("begin");
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
    await db.exec(`set local role ${user ? "authenticated" : "anon"}`);
    return await db.query<T>(sql);
  } finally {
    await db.query("rollback");
  }
}

function expectSameAccess() {
  for (const [name, user] of Object.entries(USERS)) {
    it.each(TABLES)(`${name} sees only their workspaces in %s`, async (table) => {
      const { rows } = await as<{ organization_id: string }>(
        user,
        `select distinct organization_id from public.${table} order by 1`
      );
      expect(rows.map((row) => row.organization_id)).toEqual(VISIBLE[name as keyof typeof USERS]);
    });
  }

  it("cannot change, delete, insert or move rows into another workspace", async () => {
    const a = USERS.memberOfA;
    expect((await as(a, `update public.orders set note = 'x' where organization_id = '${ORG_B}'`)).affectedRows).toBe(0);
    expect((await as(a, `delete from public.orders where organization_id = '${ORG_B}'`)).affectedRows).toBe(0);
    await expect(as(a, `insert into public.orders (organization_id) values ('${ORG_B}')`)).rejects.toThrow(/row-level security/);
    await expect(as(a, `update public.orders set organization_id = '${ORG_B}'`)).rejects.toThrow(/row-level security/);
  });

  it("can still write in their own workspace", async () => {
    const a = USERS.memberOfA;
    expect((await as(a, "update public.orders set note = 'x'")).affectedRows).toBe(50);
    expect((await as(a, `insert into public.orders (organization_id) values ('${ORG_A}')`)).affectedRows).toBe(1);
  });
}

async function plan() {
  const { rows } = await as<{ "QUERY PLAN": string }>(USERS.memberOfA, "explain select count(*) from public.orders");
  return rows.map((row) => row["QUERY PLAN"]).join("\n");
}

describe("member check once per query", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to anon, authenticated;
      create table public.organization_members (organization_id uuid, user_id uuid, status text);
      alter table public.organization_members enable row level security;
      insert into public.organization_members values
        ('${ORG_A}', '${USERS.memberOfA}', 'ACTIVE'), ('${ORG_B}', '${USERS.memberOfB}', 'ACTIVE'),
        ('${ORG_A}', '${USERS.memberOfBoth}', 'ACTIVE'), ('${ORG_B}', '${USERS.memberOfBoth}', 'ACTIVE'),
        ('${ORG_A}', '${USERS.suspendedInA}', 'SUSPENDED');
      create function public.is_org_member(org_id uuid) returns boolean
      language sql stable security definer set search_path = public as $$
        select exists (select 1 from public.organization_members m
          where m.organization_id = org_id and m.user_id = auth.uid() and m.status = 'ACTIVE') $$;
    `);
    for (const table of TABLES) {
      await db.exec(`
        create table public.${table} (id uuid default gen_random_uuid(), organization_id uuid, note text);
        insert into public.${table} (organization_id)
          select o from unnest(array['${ORG_A}', '${ORG_B}', null]::uuid[]) o, generate_series(1, 50);
        alter table public.${table} enable row level security;
        grant all on public.${table} to anon, authenticated;
        create policy ${table}_tenant_all on public.${table} for all
          using (public.is_org_member(organization_id)) with check (public.is_org_member(organization_id));
      `);
    }
  });
  afterAll(() => db.close());

  describe("before the migration", () => {
    expectSameAccess();
    it("checks membership for every row", async () => expect(await plan()).toContain("is_org_member(organization_id)"));
  });

  describe("after the migration", () => {
    beforeAll(async () => {
      const sql = readFileSync(
        path.join(process.cwd(), "supabase/migrations/20261223100000_member_check_once_per_query.sql"),
        "utf8"
      );
      await db.exec(`begin; ${sql} commit;`);
    });
    expectSameAccess();
    it("looks up membership once", async () => {
      const text = await plan();
      expect(text).toContain("InitPlan");
      expect(text).not.toContain("is_org_member");
    });
  });
});
