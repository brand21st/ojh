import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { AppError } from "@/lib/api/errors";
import { logWarn } from "@/lib/logger";
import { handleInventoryRoutes } from "@/lib/api/v1/inventory";
import { duplicateProduct, mapProduct, PRODUCT_SELECT } from "@/modules/products/service";
import { getVariantGroup, saveVariantGroup, ungroupVariants } from "@/modules/products/variant-groups";
import type { VariantGroupInput } from "@/modules/products/variant-options";

vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logInfo: vi.fn(), logWarn: vi.fn() }));
beforeEach(() => vi.mocked(logWarn).mockClear());

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GROUP = "99999999-9999-4999-8999-999999999999";
const SMALL = "11111111-1111-4111-8111-111111111111";
const MEDIUM = "22222222-2222-4222-8222-222222222222";

const ctx: TenantContext = {
  userId: "user-1",
  email: "owner@example.com",
  fullName: "Owner",
  organizationId: ORG,
  organizationName: "PostBus",
  role: "OWNER",
  permissions: ["products.read", "products.write"],
};
const otherCtx = { ...ctx, organizationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };

type Row = Record<string, unknown>;
const options = [{ name: "Size", values: ["S", "M"] }, { name: "Colour", values: ["Red"] }];
const product = (over: Row): Row => ({
  organization_id: ORG,
  price: "499.00",
  compare_at_price: null,
  active: true,
  prepaid_enabled: true,
  cod_enabled: true,
  group_id: GROUP,
  product_groups: { id: GROUP, name: "Tee", options },
  ...over,
});
const small = product({ id: SMALL, name: "Tee S", sku: "TEE-S", option_values: { Colour: "Red", Size: "S" }, variant_position: 0, inventory_balances: { on_hand: 3, reserved: 0 } });
const medium = product({ id: MEDIUM, name: "Tee M", sku: "TEE-M", option_values: { Colour: "Red", Size: "M" }, variant_position: 1, inventory_balances: null });

const input: VariantGroupInput = {
  baseProductId: SMALL,
  name: "Tee",
  options,
  expected: [{ productId: SMALL, sku: "TEE-S", price: 450, compareAtPrice: null }],
  variants: [
    { productId: SMALL, values: { Size: "S", Colour: "Red" }, sku: "TEE-S", price: 499.005, compareAtPrice: 699.999, stock: 3 },
    { productId: null, values: { Size: "M", Colour: "Red" }, sku: "TEE-M", price: 499, compareAtPrice: null, stock: 0 },
  ],
};

/** Filters rows by every eq() like the database does. */
function client(over: { rpcError?: { code?: string; message: string }; readError?: { message: string }; readErrorAfterSave?: { message: string }; deleteError?: { code?: string; message: string }; canDelete?: boolean; tables?: Record<string, Row[] | { code: string; message: string }> } = {}) {
  const tables: Record<string, Row[]> = {
    products: [medium, small],
    product_groups: [{ id: GROUP, organization_id: ORG, name: "Tee", options }],
  };
  const inserts: Array<{ table: string; rows: unknown }> = [];
  const rpcs: Array<{ name: string; args: Row }> = [];
  const updates: Row[] = [];
  const deletes: string[] = [];
  const reads: string[] = [];
  const failed = (deleting: boolean) => (deleting ? over.deleteError : over.readError ?? (rpcs.length ? over.readErrorAfterSave : null)) ?? null;
  return {
    inserts,
    reads,
    rpcs,
    updates,
    deletes,
    rpc: async (name: string, args: Row) => {
      rpcs.push({ name, args });
      if (over.rpcError) return { data: null, error: over.rpcError };
      return { data: name === "save_product_group" ? GROUP : MEDIUM, error: null };
    },
    from: (table: string) => {
      reads.push(table);
      const filters: Row = {};
      let order = "";
      let deleting = false;
      const extra = over.tables?.[table];
      const missing = extra && !Array.isArray(extra) ? extra : null;
      const rows = () => {
        if (deleting && over.canDelete === false) return [];
        const found = (tables[table] ?? (Array.isArray(extra) ? extra : [])).filter((row) => Object.entries(filters).every(([key, value]) => row[key] === value));
        return order ? [...found].sort((a, b) => Number(a[order]) - Number(b[order])) : found;
      };
      const query: Row = {
        select: () => query,
        in: () => query,
        limit: () => query,
        upsert: () => query,
        insert: (rows: unknown) => { inserts.push({ table, rows }); return query; },
        eq: (key: string, value: unknown) => { filters[key] = value; return query; },
        order: (key: string) => { order ||= key; return query; },
        update: (row: Row) => { updates.push(row); return query; },
        delete: () => { deleting = true; deletes.push(table); return query; },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: failed(deleting) }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(missing ? { data: null, error: missing } : { data: rows(), error: failed(deleting), count: 0 }).then(resolve),
      };
      return query;
    },
  };
}
const failure = async (work: Promise<unknown>) => {
  const error = await work.then(() => null, (reason) => reason);
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
};

describe("mapProduct", () => {
  it("adds the group and this product's options in option order", () => {
    const mapped = mapProduct(small);
    expect(mapped.group).toEqual({ id: GROUP, name: "Tee", options });
    expect(Object.entries(mapped.optionValues)).toEqual([["Size", "S"], ["Colour", "Red"]]);
    expect(mapProduct(medium).variantPosition).toBe(1);
    expect(mapProduct({ ...small, product_groups: [small.product_groups] }).group?.id).toBe(GROUP);
  });

  it("ignores options left behind on a product without a group", () => {
    expect(mapProduct({ ...medium, group_id: null, product_groups: null })).toMatchObject({
      group: null,
      optionValues: {},
      variantPosition: 0,
    });
  });

  it("names the foreign key in the select", () => {
    expect(PRODUCT_SELECT).toContain("group_id, option_values, variant_position, product_groups!products_group_fk(id, name, options)");
  });
});

describe("duplicateProduct", () => {
  it("copies a variant as a product without a group", async () => {
    const db = client();
    await duplicateProduct(db as never, ctx, SMALL);
    expect(db.rpcs.map((call) => call.name)).toEqual(["create_inventory_product"]);
    const written = JSON.stringify([db.rpcs, db.updates]);
    expect(written).not.toMatch(/group|option_values|variant_position/);
  });
});

describe("variant groups", () => {
  it("returns the group and its variants in order", async () => {
    expect(await getVariantGroup(client() as never, ctx, GROUP)).toEqual({
      id: GROUP,
      name: "Tee",
      options,
      variants: [
        { productId: SMALL, name: "Tee S", values: { Size: "S", Colour: "Red" }, sku: "TEE-S", price: 499, compareAtPrice: null, stock: 3 },
        { productId: MEDIUM, name: "Tee M", values: { Size: "M", Colour: "Red" }, sku: "TEE-M", price: 499, compareAtPrice: null, stock: 0 },
      ],
    });
  });

  it("copies the tax profile and cost to variants it created, not to products that joined", async () => {
    const profile = { hsn_sac: "6109", rate_bps: 500, cess_bps: 0, effective_from: "2026-04-01", created_at: "2026-04-01T00:00:00Z" };
    const cost = { unit_cost: "210.00", effective_from: "2026-04-01", created_at: "2026-04-01T00:00:00Z" };
    const own = { organization_id: ORG, product_id: SMALL };
    const tables = { product_tax_profiles: [{ ...own, ...profile }, { ...own, ...profile, product_id: GROUP }], product_costs: [{ ...own, ...cost }] };
    const db = client({ tables });
    await saveVariantGroup(db as never, ctx, null, input);
    expect(db.inserts).toEqual([
      { table: "product_tax_profiles", rows: [{ organization_id: ORG, product_id: MEDIUM, ...profile }] },
      { table: "product_costs", rows: [{ organization_id: ORG, product_id: MEDIUM, ...cost }] },
    ]);

    const joined = client({ tables });
    await saveVariantGroup(joined as never, ctx, null, { ...input, variants: [input.variants[0], { ...input.variants[1], productId: MEDIUM }] });
    expect(joined.inserts).toEqual([]);
    expect(joined.reads).not.toContain("product_costs");
  });

  it("saves the variants when tax and cost cannot be copied", async () => {
    const missing = { code: "PGRST205", message: "Could not find the table" };
    const db = client({ tables: { product_tax_profiles: missing, product_costs: missing } });
    await expect(saveVariantGroup(db as never, ctx, null, input)).resolves.toMatchObject({ id: GROUP });
    expect(vi.mocked(logWarn).mock.calls.map(([event, fields]) => [event, fields.table])).toEqual([
      ["products.variants.copy_failed", "product_tax_profiles"], ["products.variants.copy_failed", "product_costs"],
    ]);
  });

  it("hides another workspace's group", async () => {
    const db = client();
    expect(await failure(getVariantGroup(db as never, otherCtx, GROUP))).toMatchObject({ code: "RESOURCE_NOT_FOUND", status: 404 });
    expect(await failure(ungroupVariants(db as never, otherCtx, GROUP))).toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    expect(db.deletes).toEqual([]);
  });

  it("saves through save_product_group for the signed-in workspace, with rounded money", async () => {
    const db = client();
    const saved = await saveVariantGroup(db as never, ctx, null, input);
    expect(saved.id).toBe(GROUP);
    expect(db.rpcs).toEqual([
      {
        name: "save_product_group",
        args: {
          p_organization_id: ORG,
          p_group_id: null,
          p_base_product_id: SMALL,
          p_name: "Tee",
          p_options: options,
          p_members: [{ ...input.variants[0], price: 499.01, compareAtPrice: 700 }, input.variants[1]],
          p_expected: input.expected,
        },
      },
    ]);
  });

  it.each([
    ["23505", "The SKU TEE-M is already used by another product.", "CONFLICT", "The SKU TEE-M is already used by another product."],
    ["23505", 'duplicate key value violates unique constraint "products_group_options_uidx"', "CONFLICT", "These variants were changed by someone else. Refresh the page and try again."],
    ["P0002", "This group of variants was not found. Refresh the page and try again.", "RESOURCE_NOT_FOUND", "This group of variants was not found. Refresh the page and try again."],
    ["P0002", "Product not found. Refresh the page and try again.", "RESOURCE_NOT_FOUND", "Product not found. Refresh the page and try again."],
    ["P0001", '"Mug" already belongs to another group of variants. Remove it from that group first.', "VALIDATION_ERROR", '"Mug" already belongs to another group of variants. Remove it from that group first.'],
    ["42501", "permission denied for function save_product_group", "FORBIDDEN", "You do not have permission to change products."],
    ["22P05", "unsupported Unicode escape sequence", "VALIDATION_ERROR", "Could not save these variants. Try again."],
    ["40P01", "deadlock detected", "VALIDATION_ERROR", "Could not save these variants. Try again."],
  ])("turns a %s error into plain English: %s", async (code, message, expectedCode, expected) => {
    const db = client({ rpcError: { code, message } });
    expect(await failure(saveVariantGroup(db as never, ctx, GROUP, input))).toMatchObject({ code: expectedCode, message: expected });
  });

  it("does not show database text when reading fails", async () => {
    const db = client({ readError: { message: "relation product_groups does not exist" } });
    expect((await failure(getVariantGroup(db as never, ctx, GROUP))).message).toBe("Could not load these variants. Try again.");
  });

  it("says the variants were saved when only reading them back fails", async () => {
    const db = client({ readErrorAfterSave: { message: "timeout" } });
    expect(await failure(saveVariantGroup(db as never, ctx, GROUP, input))).toMatchObject({
      message: "These variants were saved, but could not be loaded again. Refresh the page.",
      details: { saved: true },
    });
  });

  it("ungroups by deleting only the group, without loading its products", async () => {
    const db = client();
    await expect(ungroupVariants(db as never, ctx, GROUP)).resolves.toEqual({ id: GROUP });
    expect(db.reads).not.toContain("products");
    expect(db.deletes).toEqual(["product_groups"]);
  });

  it("does not talk about saving when ungrouping fails", async () => {
    const db = client({ deleteError: { code: "40P01", message: "deadlock detected" } });
    expect((await failure(ungroupVariants(db as never, ctx, GROUP))).message).toBe("Could not ungroup these variants. Try again.");
    const unreadable = client({ readError: { message: "timeout" } });
    expect((await failure(ungroupVariants(unreadable as never, ctx, GROUP))).message).toBe("Could not ungroup these variants. Try again.");
  });

  it("says when the database does not allow ungrouping", async () => {
    expect(await failure(ungroupVariants(client({ canDelete: false }) as never, ctx, GROUP))).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("variant group routes", () => {
  const call = (db: unknown, method: string, slugs: string[], body?: unknown) => {
    const path = slugs.join("/");
    const request = new NextRequest(`http://localhost:3000/api/v1/${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    return handleInventoryRoutes(request, db as never, ctx, `${method} ${path}`, method, slugs);
  };
  const base = ["inventory", "variant-groups"];

  it("creates, reads, updates and ungroups", async () => {
    const db = client();
    await expect(call(db, "POST", base, input)).resolves.toMatchObject({ id: GROUP });
    await expect(call(db, "PATCH", [...base, GROUP], input)).resolves.toMatchObject({ id: GROUP });
    expect(db.rpcs.map((rpc) => rpc.args.p_group_id)).toEqual([null, GROUP]);
    await expect(call(db, "GET", [...base, GROUP])).resolves.toMatchObject({ id: GROUP });
    await expect(call(db, "DELETE", [...base, GROUP])).resolves.toEqual({ id: GROUP });
  });

  it("rejects bad input and unknown routes before touching the database", async () => {
    const db = client();
    await expect(call(db, "POST", base, { ...input, options: [] })).rejects.toThrow(/Add between 1 and 3 options/);
    await expect(call(db, "GET", [...base, "abc"])).rejects.toThrow(/uuid/i);
    await expect(call(db, "GET", base)).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    await expect(call(db, "PATCH", [...base, GROUP, "x"], input)).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    expect(db.rpcs).toEqual([]);
  });
});
