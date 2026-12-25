import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const orgA = "50000000-0000-4000-8000-00000000000a";
const orgB = "50000000-0000-4000-8000-00000000000b";
const manager = "60000000-0000-4000-8000-000000000001";
const operator = "60000000-0000-4000-8000-000000000002";
const other = "60000000-0000-4000-8000-000000000003";
const migration = "supabase/migrations/20261224130000_storefront_pages.sql";
let db: PGlite;

async function as<T>(uid: string, fn: () => Promise<T>) {
  await db.exec(`set role authenticated; select set_config('test.uid', '${uid}', false);`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role;");
  }
}

const insertPage = (org: string, slug: string, kind = "custom") =>
  db.query<{ id: string }>(
    "insert into public.storefront_pages (organization_id, slug, kind, draft) values ($1, $2, $3, '{\"title\":\"Page\"}') returning id",
    [org, slug, kind]
  );

const slugs = async (org: string) =>
  (await db.query<{ slug: string }>("select slug from public.storefront_pages where organization_id = $1 order by slug", [org])).rows.map((row) => row.slug);

describe("storefront pages migration", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
      create type public.member_role as enum ('OWNER','ADMIN','MANAGER','OPERATOR','VIEWER');
      create table public.organizations(id uuid primary key);
      create table public.organization_members(organization_id uuid, user_id uuid, role public.member_role);
      insert into public.organization_members values ('${orgA}', '${manager}', 'MANAGER'), ('${orgA}', '${operator}', 'OPERATOR'), ('${orgB}', '${other}', 'OWNER');
      create function public.has_org_role(org_id uuid, roles public.member_role[]) returns boolean language sql stable security definer set search_path = public as $$
        select exists (select 1 from public.organization_members where organization_id = org_id and user_id = auth.uid() and role = any(roles)) $$;
      create function public.is_org_member(org_id uuid) returns boolean language sql stable security definer set search_path = public as $$
        select exists (select 1 from public.organization_members where organization_id = org_id and user_id = auth.uid()) $$;
      create function public.inventory_writer(org_id uuid) returns boolean language sql stable security definer set search_path = public as $$
        select public.has_org_role(org_id, array['OWNER','ADMIN','MANAGER']::public.member_role[]) $$;
      create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
      grant usage on schema public, auth to anon, authenticated, service_role;
      -- Supabase grants new tables to anon by default; the migration has to take that back.
      alter default privileges in schema public grant all on tables to anon;
    `);
    await db.exec(readFileSync(migration, "utf8"));
    await db.exec(readFileSync(migration, "utf8")); // re-runnable
  }, 30000);

  beforeEach(async () => {
    await db.exec(`delete from public.organizations; insert into public.organizations values ('${orgA}'), ('${orgB}');`);
  });

  afterAll(async () => { await db?.close(); });

  it("gives up after 3 seconds instead of waiting behind a busy table, in its own transaction only", async () => {
    const show = "show lock_timeout";
    const before = await db.query(show);
    const during = await db.transaction(async (tx) => {
      await tx.exec(readFileSync(migration, "utf8"));
      return tx.query(show);
    });
    expect(during.rows).toEqual([{ lock_timeout: "3s" }]);
    expect((await db.query(show)).rows).toEqual(before.rows);
  });

  it("manager can insert, update and delete a page of their store", async () => {
    await as(manager, async () => {
      const { rows } = await insertPage(orgA, "about", "about");
      const updated = await db.query<{ published: { title: string } }>(
        "update public.storefront_pages set published = draft where id = $1 returning published", [rows[0].id]
      );
      expect(updated.rows).toEqual([{ published: { title: "Page" } }]);
      const deleted = await db.query("delete from public.storefront_pages where id = $1 returning id", [rows[0].id]);
      expect(deleted.rows).toHaveLength(1);
    });
    expect(await slugs(orgA)).toEqual([]);
  });

  it("a manager cannot move a page to another store", async () => {
    await insertPage(orgA, "offers");
    await expect(as(manager, () => db.query("update public.storefront_pages set organization_id = $1", [orgB]))).rejects.toThrow(/row-level security/);
  });

  it("operator can read but not write", async () => {
    await insertPage(orgA, "offers");
    await as(operator, async () => {
      expect(await slugs(orgA)).toEqual(["offers"]);
      await expect(insertPage(orgA, "sale")).rejects.toThrow(/row-level security/);
      expect((await db.query("update public.storefront_pages set published = draft returning id")).rows).toHaveLength(0);
      expect((await db.query("delete from public.storefront_pages returning id")).rows).toHaveLength(0);
    });
    expect(await slugs(orgA)).toEqual(["offers"]);
  });

  it("another store's owner sees no rows and cannot write", async () => {
    await insertPage(orgA, "offers");
    await as(other, async () => {
      expect(await slugs(orgA)).toEqual([]);
      await expect(insertPage(orgA, "sale")).rejects.toThrow(/row-level security/);
      expect((await db.query("update public.storefront_pages set published = draft returning id")).rows).toHaveLength(0);
      expect((await db.query("delete from public.storefront_pages returning id")).rows).toHaveLength(0);
    });
    expect(await slugs(orgA)).toEqual(["offers"]);
  });

  it("anon has no access", async () => {
    await db.exec("set role anon;");
    try {
      await expect(db.query("select id from public.storefront_pages")).rejects.toThrow(/permission denied/);
      await expect(insertPage(orgA, "sale")).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec("reset role;");
    }
  });

  it("the server role reads pages of every store", async () => {
    await insertPage(orgA, "offers");
    await db.exec("set role service_role;");
    try {
      expect(await slugs(orgA)).toEqual(["offers"]);
    } finally {
      await db.exec("reset role;");
    }
  });

  it("one about, contact and faq per store, many custom pages", async () => {
    for (const kind of ["about", "contact", "faq"]) {
      await insertPage(orgA, kind, kind);
      await expect(insertPage(orgA, `${kind}-2`, kind)).rejects.toThrow(/duplicate key/);
      await insertPage(orgB, kind, kind);
    }
    await insertPage(orgA, "offers");
    await insertPage(orgA, "sale");
    expect(await slugs(orgA)).toEqual(["about", "contact", "faq", "offers", "sale"]);
    await expect(insertPage(orgA, "news", "blog")).rejects.toThrow(/check constraint/);
  });

  it("the same slug is allowed in two stores but not twice in one", async () => {
    await insertPage(orgA, "offers");
    await insertPage(orgB, "offers");
    await expect(insertPage(orgA, "offers")).rejects.toThrow(/duplicate key/);
  });

  it.each(["About", "a--b", "-a", "a/b", "", "a".repeat(61)])("rejects the slug %j", async (slug) => {
    await expect(insertPage(orgA, slug)).rejects.toThrow(/storefront_pages_slug_chk/);
  });

  it("accepts a 60 character slug", async () => {
    await insertPage(orgA, "a".repeat(60));
    expect(await slugs(orgA)).toEqual(["a".repeat(60)]);
  });

  it("rejects a page with neither a draft nor a published copy", async () => {
    const insert = db.query("insert into public.storefront_pages (organization_id, slug, kind) values ($1, 'offers', 'custom')", [orgA]);
    await expect(insert).rejects.toThrow(/storefront_pages_content_chk/);
  });

  it("updating a page moves updated_at", async () => {
    await db.query(
      "insert into public.storefront_pages (organization_id, slug, kind, draft, updated_at) values ($1, 'offers', 'custom', '{}', '2026-01-01T00:00:00Z')", [orgA]
    );
    const { rows } = await db.query<{ moved: boolean }>(
      "update public.storefront_pages set published = draft returning updated_at > '2026-01-02' as moved"
    );
    expect(rows).toEqual([{ moved: true }]);
  });

  it("deleting the organization deletes its pages", async () => {
    await insertPage(orgA, "offers");
    await insertPage(orgB, "offers");
    await db.query("delete from public.organizations where id = $1", [orgA]);
    expect(await slugs(orgA)).toEqual([]);
    expect(await slugs(orgB)).toEqual(["offers"]);
  });
});
