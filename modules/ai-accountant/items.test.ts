import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  itemKey,
  listSoldItems,
  loadCostBook,
  loadOrderLines,
  orderCogsPaise,
  saveItems,
  saveItemsSchema,
  unitCostOn,
  type CostBook,
  type ItemLine,
} from "@/modules/ai-accountant/items";
import { ITEM_KEY_CASES } from "@/modules/ai-accountant/items.testkit";
import { orderContribution } from "@/modules/ai-accountant/profit";

const ORG = "org-1";
const OTHER = "org-2";
const TODAY = "2026-12-25";
type Row = Record<string, unknown>;
type Write = { table: string; kind: "upsert" | "insert" | "delete" };

const PRIMARY_KEYS: Record<string, string[]> = {
  accounting_items: ["organization_id", "item_key"],
  accounting_item_costs: ["organization_id", "item_key", "effective_from"],
};

/** In-memory tables that, like PostgREST, return at most 1,000 rows a read. */
function fakeDb(tables: Record<string, Row[]> = {}, options: { fail?: (write: Write | { table: string; kind: "read" }) => boolean } = {}) {
  const writes: Write[] = [];
  const rpcs: Array<{ name: string; args: Row }> = [];
  const failure = { data: null, error: { message: "database is down" } };

  function read(table: string, source: Row[]) {
    const filters: Array<(row: Row) => boolean> = [];
    const orders: Array<{ column: string; up: boolean }> = [];
    let range = [0, 999];
    let deleting = false;
    const run = () => {
      const kind = deleting ? ("delete" as const) : ("read" as const);
      if (options.fail?.({ table, kind })) return failure;
      const hits = source.filter((row) => filters.every((test) => test(row)));
      if (deleting) {
        writes.push({ table, kind: "delete" });
        tables[table] = source.filter((row) => !hits.includes(row));
        return { data: null, error: null };
      }
      hits.sort((a, b) => {
        for (const { column, up } of orders) {
          if (a[column] === b[column]) continue;
          return (a[column]! < b[column]! ? -1 : 1) * (up ? 1 : -1);
        }
        return 0;
      });
      return { data: hits.slice(range[0]!, Math.min(range[1]! + 1, range[0]! + 1000)), error: null };
    };
    const query = {
      select: () => query,
      delete: () => ((deleting = true), query),
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), query),
      neq: (column: string, value: unknown) => (filters.push((row) => row[column] !== value), query),
      in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), query),
      order: (column: string, how?: { ascending?: boolean }) => (orders.push({ column, up: how?.ascending ?? true }), query),
      range: (from: number, to: number) => ((range = [from, to]), query),
      limit: (count: number) => ((range = [0, count - 1]), query),
      maybeSingle: async () => {
        const result = run();
        return result.error ? result : { data: result.data?.[0] ?? null, error: null };
      },
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    };
    return query;
  }

  const client = {
    from: (table: string) => ({
      ...read(table, (tables[table] ??= [])),
      insert: async (row: Row) => {
        writes.push({ table, kind: "insert" });
        tables[table]!.push(row);
        return { error: null };
      },
      upsert: async (rows: Row[]) => {
        if (options.fail?.({ table, kind: "upsert" })) return failure;
        writes.push({ table, kind: "upsert" });
        // PostgREST writes the columns of every row in the list, so rows must share one shape.
        expect(new Set(rows.map((row) => Object.keys(row).sort().join())).size).toBe(1);
        for (const row of rows) {
          const old = tables[table]!.find((have) => PRIMARY_KEYS[table]!.every((column) => have[column] === row[column]));
          if (old) Object.assign(old, row);
          else tables[table]!.push({ ...row });
        }
        return { error: null };
      },
    }),
    rpc: (name: string, args: Row) => {
      rpcs.push({ name, args });
      return read(name, tables[name] ?? []);
    },
  };
  return { supabase: client as unknown as SupabaseClient, tables, writes, rpcs };
}

const cost = (key: string, from: string, paise: number, org = ORG): Row => ({
  organization_id: org,
  item_key: key,
  effective_from: from,
  unit_cost_paise: paise,
});
const costRows = (db: ReturnType<typeof fakeDb>, org = ORG) =>
  (db.tables.accounting_item_costs ?? [])
    .filter((row) => row.organization_id === org)
    .map((row) => [row.item_key, row.effective_from, row.unit_cost_paise]);
const item = (key: string, extra: Row = {}) => ({ itemKey: key, title: "Blue Tee", ...extra });
const tee: ItemLine = { variantId: null, sku: null, title: "Blue Tee", variant: "M", quantity: 2 };
const TEE = "t:blue tee|m";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 25 December in India, still the 24th in UTC.
  vi.setSystemTime(new Date("2026-12-24T19:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("itemKey", () => {
  it.each(ITEM_KEY_CASES)("$name", ({ line, key }) => {
    expect(itemKey(line)).toBe(key);
  });
});

describe("cost book", () => {
  const book: CostBook = new Map([
    [TEE, [{ effectiveFrom: "2000-01-01", unitCostPaise: 5000 }, { effectiveFrom: "2026-12-10", unitCostPaise: 6000 }]],
    ["s:mug", [{ effectiveFrom: "2026-12-10", unitCostPaise: 900 }]],
  ]);

  it("uses the latest cost on or before the date", () => {
    expect(unitCostOn(book, TEE, "2026-12-09")).toBe(5000);
    expect(unitCostOn(book, TEE, "2026-12-10")).toBe(6000);
    expect(unitCostOn(book, "s:mug", "2026-12-09")).toBeNull();
    expect(unitCostOn(book, "s:cap", "2026-12-10")).toBeNull();
  });

  it("adds up cost times quantity for every line", () => {
    expect(orderCogsPaise([tee, { ...tee, sku: "MUG", quantity: 3 }], book, "2026-12-10")).toBe(14700);
  });

  it("any item without a cost gives null", () => {
    expect(orderCogsPaise([tee, { ...tee, title: "Cap" }], book, "2026-12-10")).toBeNull();
    expect(orderCogsPaise([], book, "2026-12-10")).toBeNull();
  });

  it("reads more than 1,000 costs, oldest first, for one workspace", async () => {
    const rows = Array.from({ length: 1200 }, (_, i) => cost(`v:${String(i).padStart(4, "0")}`, "2000-01-01", i + 1));
    const db = fakeDb({ accounting_item_costs: [cost(TEE, "2026-12-10", 6000), cost(TEE, "2000-01-01", 5000), ...rows, cost("s:theirs", "2000-01-01", 1, OTHER)] });
    const loaded = await loadCostBook(db.supabase, ORG);
    expect(loaded.size).toBe(1201);
    expect(loaded.get(TEE)).toEqual(book.get(TEE));
  });

  it("throws when costs or order items cannot be read", async () => {
    const db = fakeDb({}, { fail: ({ kind }) => kind === "read" });
    await expect(loadCostBook(db.supabase, ORG)).rejects.toThrow("database is down");
    await expect(loadOrderLines(db.supabase, ORG, ["o1"])).rejects.toThrow("database is down");
  });
});

describe("saveItems", () => {
  it("first cost covers past orders", async () => {
    const db = fakeDb();
    expect(await saveItems(db.supabase, ORG, { items: [item(TEE, { unitCostPaise: 5000 })], appliesFrom: "today" }, "user-1")).toEqual({ saved: 1 });
    expect(costRows(db)).toEqual([[TEE, "2000-01-01", 5000]]);
    expect(unitCostOn(await loadCostBook(db.supabase, ORG), TEE, "2025-04-01")).toBe(5000);
    expect(db.tables.accounting_audit_logs).toMatchObject([{ organization_id: ORG, actor_id: "user-1", action: "items.saved" }]);
  });

  it("a cost from today leaves earlier orders alone", async () => {
    const db = fakeDb({ accounting_item_costs: [cost(TEE, "2000-01-01", 5000), cost("s:mug", "2000-01-01", 800, OTHER)] });
    // The mug has a cost only in another workspace, so here it is a first cost.
    const items = [item(TEE, { unitCostPaise: 6000 }), item("s:mug", { unitCostPaise: 900 })];
    await saveItems(db.supabase, ORG, { items, appliesFrom: "today" }, "user-1");
    const book = await loadCostBook(db.supabase, ORG);
    expect(unitCostOn(book, TEE, "2026-12-24")).toBe(5000);
    expect(unitCostOn(book, TEE, TODAY)).toBe(6000);
    expect(book.get("s:mug")).toEqual([{ effectiveFrom: "2000-01-01", unitCostPaise: 900 }]);
    expect(costRows(db, OTHER)).toEqual([["s:mug", "2000-01-01", 800]]);
  });

  it("a cost from the start replaces every earlier cost of that item only", async () => {
    const others = [cost("s:mug", "2026-12-01", 900), cost(TEE, "2026-12-01", 1, OTHER)];
    const db = fakeDb({ accounting_item_costs: [cost(TEE, "2000-01-01", 50000), cost(TEE, "2026-12-01", 60000), ...others] });
    const request = { items: [item(TEE, { unitCostPaise: 5000 })], appliesFrom: "start" };
    await saveItems(db.supabase, ORG, request, "user-1");
    await saveItems(db.supabase, ORG, request, "user-1");
    expect(costRows(db)).toEqual([[TEE, "2000-01-01", 5000], ["s:mug", "2026-12-01", 900]]);
    expect(costRows(db, OTHER)).toHaveLength(1);
  });

  it("keeps a cost when the clean-up of old rows fails", async () => {
    const db = fakeDb({ accounting_item_costs: [cost(TEE, "2026-12-01", 60000)] }, { fail: ({ kind }) => kind === "delete" });
    await expect(saveItems(db.supabase, ORG, { items: [item(TEE, { unitCostPaise: 5000 })], appliesFrom: "start" }, "user-1")).rejects.toThrow(/Could not save/);
    expect(costRows(db)).toEqual([[TEE, "2026-12-01", 60000], [TEE, "2000-01-01", 5000]]);
    expect(db.tables.accounting_audit_logs ?? []).toEqual([]);
  });

  it("keeps a stored HSN or rate that the request leaves out, and null clears it", async () => {
    const stored = { organization_id: ORG, title: "Old", hsn_sac: "6109", rate_bps: 500 };
    const db = fakeDb({ accounting_items: [{ ...stored, item_key: "v:1" }, { ...stored, item_key: "v:2" }, { ...stored, item_key: "v:3" }] });
    const items = [
      item("v:1", { variant: "M", sku: "TEE-M" }),
      item("v:2", { rateBps: 1200 }),
      item("v:3", { hsnSac: null, rateBps: null }),
      item("v:4", { hsnSac: "6110" }),
    ];
    await saveItems(db.supabase, ORG, { items, appliesFrom: "today" }, "user-1");
    expect(db.tables.accounting_items).toMatchObject([
      { item_key: "v:1", title: "Blue Tee", variant: "M", sku: "TEE-M", hsn_sac: "6109", rate_bps: 500 },
      { item_key: "v:2", hsn_sac: "6109", rate_bps: 1200 },
      { item_key: "v:3", hsn_sac: null, rate_bps: null },
      { item_key: "v:4", hsn_sac: "6110" },
    ]);
    expect(costRows(db)).toEqual([]);
  });

  it("saves nothing when costs cannot be read", async () => {
    const db = fakeDb({}, { fail: ({ kind }) => kind === "read" });
    await expect(saveItems(db.supabase, ORG, { items: [item(TEE, { unitCostPaise: 1 })], appliesFrom: "today" }, "user-1")).rejects.toThrow();
    expect(db.writes).toEqual([]);
  });
});

describe("saveItemsSchema", () => {
  const accepts = (extra: Row, key = TEE) => saveItemsSchema.safeParse({ items: [item(key, extra)], appliesFrom: "today" }).success;

  it("rejects a zero cost", () => {
    expect(accepts({ unitCostPaise: 0 })).toBe(false);
    expect(accepts({ unitCostPaise: 10.5 })).toBe(false);
    expect(accepts({ unitCostPaise: 1_000_000_001 })).toBe(false);
    expect(accepts({ unitCostPaise: 1_000_000_000 })).toBe(true);
  });

  it("accepts every key a sold item can have and no other", () => {
    for (const { key } of ITEM_KEY_CASES) expect(accepts({}, key)).toBe(true);
    for (const key of ["", "v:", "s:", "t:tee", "x:1", "4401", `v:${"1".repeat(1000)}`]) expect(accepts({}, key)).toBe(false);
  });

  it("checks HSN, rate, the number of items and repeated items", () => {
    expect(accepts({ hsnSac: "61" })).toBe(false);
    expect(accepts({ rateBps: 4001 })).toBe(false);
    const many = (count: number) => Array.from({ length: count }, (_, i) => item(`v:${i}`));
    const parse = (items: unknown[], appliesFrom = "today") => saveItemsSchema.safeParse({ items, appliesFrom }).success;
    expect(parse([])).toBe(false);
    expect(parse(many(500))).toBe(true);
    expect(parse(many(501))).toBe(false);
    expect(parse([item(TEE), item(TEE)])).toBe(false);
    expect(parse([item(TEE)], "yesterday")).toBe(false);
  });
});

describe("listSoldItems", () => {
  it("reads every sold item for 90 days and counts what is missing", async () => {
    const sold = Array.from({ length: 1100 }, (_, i) => ({
      item_key: `v:${String(i).padStart(4, "0")}`,
      title: `Item ${i}`,
      variant: null,
      sku: null,
      orders: i === 1099 ? 9 : 1,
      quantity: 2,
      last_sold: "2026-12-20",
      hsn_sac: null,
      rate_bps: i < 100 ? 0 : null,
      unit_cost_paise: i < 1050 ? 5000 : null,
    }));
    const db = fakeDb({ accounting_sold_items: sold });
    const result = await listSoldItems(db.supabase, ORG, TODAY);
    expect(db.rpcs).toEqual(Array(2).fill({ name: "accounting_sold_items", args: { p_org: ORG, p_since: "2026-09-26" } }));
    expect(new Set(result.items.map((row) => row.itemKey)).size).toBe(1100);
    expect(result).toMatchObject({ missingCost: 50, missingRate: 1000 });
    expect(result.items.slice(0, 2)).toEqual([
      { itemKey: "v:1099", title: "Item 1099", variant: null, sku: null, orders: 9, quantity: 2, lastSold: "2026-12-20", hsnSac: null, rateBps: null, unitCostPaise: null },
      { itemKey: "v:0000", title: "Item 0", variant: null, sku: null, orders: 1, quantity: 2, lastSold: "2026-12-20", hsnSac: null, rateBps: 0, unitCostPaise: 5000 },
    ]);
  });
});

describe("orderContribution", () => {
  const tables = () => ({
    orders: [{ id: "o1", organization_id: ORG, order_number: "#1001", total_amount: "500.00", tax_amount: "0" }],
    order_line_items: [{ id: "l1", organization_id: ORG, order_id: "o1", title: "Blue Tee", variant: "M", sku: null, shopify_variant_id: null, quantity: 2 }],
    shipments: [
      { id: "s2", organization_id: ORG, order_id: "o1", tariff_amount: "40.00", status: "BOOKED", booked_at: "2026-12-09T19:00:00Z" },
      { id: "s1", organization_id: ORG, order_id: "o1", tariff_amount: null, status: "CANCELLED", booked_at: "2026-12-01T06:00:00Z" },
    ],
    accounting_item_costs: [cost(TEE, "2000-01-01", 5000), cost(TEE, "2026-12-10", 6000)],
  });

  it("uses the cost on the booking day for an item without a SKU", async () => {
    // Booked at 00:30 on 10 December in India; the cancelled parcel does not set the date.
    expect(await orderContribution(fakeDb(tables()).supabase, ORG, { orderNumber: "1001" })).toMatchObject({
      completeness: "ACTUAL",
      cogsPaise: 12000,
      contributionPaise: 50000 - 12000 - 4000,
    });
  });

  it("is incomplete without a cost and throws when a read fails", async () => {
    const missing = fakeDb({ ...tables(), accounting_item_costs: [] });
    expect(await orderContribution(missing.supabase, ORG, { orderId: "o1" })).toMatchObject({ completeness: "INCOMPLETE", reason: "missing_product_cost" });
    for (const table of ["orders", "order_line_items", "shipments", "accounting_item_costs", "cod_reconciliations"]) {
      const broken = fakeDb(tables(), { fail: (call) => call.table === table });
      await expect(orderContribution(broken.supabase, ORG, { orderId: "o1" })).rejects.toThrow("database is down");
    }
  });
});
