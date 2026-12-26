/** Test-only: an in-memory Supabase client. */
import { expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

export type Row = Record<string, unknown>;
export type Write = { table: string; kind: "upsert" | "insert" | "update" | "delete" };

/** Unique columns besides `id`, checked on insert. */
const UNIQUE: Record<string, string[]> = { cod_reports: ["organization_id", "source_hash"] };

const PRIMARY_KEYS: Record<string, string[]> = {
  accounting_items: ["organization_id", "item_key"],
  accounting_item_costs: ["organization_id", "item_key", "effective_from"],
  accounting_settings: ["organization_id"],
  ledger_accounts: ["organization_id", "code"],
  gst_registrations: ["organization_id", "gstin", "effective_from"],
  gst_return_drafts: ["organization_id", "return_type", "period_month", "period_year"],
};

/** Deleting a row deletes the rows that point at it. */
const CHILDREN: Record<string, { table: string; column: string }> = {
  cod_reports: { table: "cod_report_rows", column: "report_id" },
  cod_report_rows: { table: "cod_reconciliations", column: "report_row_id" },
};

/** In-memory tables that, like PostgREST, return at most 1,000 rows a read. */
export function fakeDb(
  tables: Record<string, Row[]> = {},
  options: {
    fail?: (write: Write | { table: string; kind: "read" }) => boolean;
    /** An insert that is stored although its answer is an error. */
    lose?: (table: string) => boolean;
    /** Functions that write. Any other rpc name reads the table of that name. */
    rpc?: Record<string, (args: Row, tables: Record<string, Row[]>) => { data: unknown; error: { message: string } | null }>;
  } = {}
) {
  const writes: Write[] = [];
  const rpcs: Array<{ name: string; args: Row }> = [];
  let lastId = 0;
  const remove = (table: string, gone: Row[]) => {
    tables[table] = (tables[table] ?? []).filter((row) => !gone.includes(row));
    const child = CHILDREN[table];
    if (!child || !gone.length) return;
    const ids = gone.map((row) => row.id);
    remove(child.table, (tables[child.table] ?? []).filter((row) => ids.includes(row[child.column])));
  };
  /** A column, or `parent.column` for a filter on the row this one points at. */
  const valueOf = (row: Row, column: string) => {
    const [parent, name] = column.split(".");
    if (!name) return row[column];
    const link = Object.entries(CHILDREN).find(([table]) => table === parent)![1].column;
    return tables[parent!]?.find((candidate) => candidate.id === row[link])?.[name];
  };
  const failure = { data: null, error: { message: "database is down" } };

  function read(table: string, source: Row[]) {
    const filters: Array<(row: Row) => boolean> = [];
    const orders: Array<{ column: string; up: boolean }> = [];
    let range = [0, 999];
    let deleting = false;
    let patch: Row | null = null;
    let returning = false;
    let counted: { count?: string; head?: boolean } = {};
    const run = () => {
      const kind = deleting ? ("delete" as const) : patch ? ("update" as const) : ("read" as const);
      if (options.fail?.({ table, kind })) return failure;
      const hits = source.filter((row) => filters.every((test) => test(row)));
      if (deleting) {
        writes.push({ table, kind: "delete" });
        remove(table, hits);
        return { data: null, error: null };
      }
      if (patch) {
        writes.push({ table, kind: "update" });
        for (const row of hits) Object.assign(row, patch);
        return { data: returning ? hits.map((row) => ({ ...row })) : null, error: null };
      }
      hits.sort((a, b) => {
        for (const { column, up } of orders) {
          if (a[column] === b[column]) continue;
          return (a[column]! < b[column]! ? -1 : 1) * (up ? 1 : -1);
        }
        return 0;
      });
      return {
        data: counted.head ? null : hits.slice(range[0]!, Math.min(range[1]! + 1, range[0]! + 1000)),
        error: null,
        ...(counted.count ? { count: hits.length } : {}),
      };
    };
    const query = {
      select: (_columns?: string, how: { count?: string; head?: boolean } = {}) => ((returning = true), (counted = how), query),
      delete: () => ((deleting = true), query),
      update: (values: Row) => ((patch = values), query),
      eq: (column: string, value: unknown) => (filters.push((row) => valueOf(row, column) === value), query),
      is: (column: string, value: null) => (filters.push((row) => (row[column] ?? null) === value), query),
      neq: (column: string, value: unknown) => (filters.push((row) => row[column] !== value), query),
      in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), query),
      gte: (column: string, value: string) => (filters.push((row) => row[column] != null && (row[column] as string) >= value), query),
      lte: (column: string, value: string) => (filters.push((row) => row[column] != null && (row[column] as string) <= value), query),
      lt: (column: string, value: string) => (filters.push((row) => row[column] != null && (row[column] as string) < value), query),
      /** Only `column.in.(a,b)` parts, joined by commas. */
      or: (parts: string) => {
        const tests = [...parts.matchAll(/(\w+)\.in\.\(([^)]*)\)/g)].map(([, column, values]) => ({ column: column!, values: values!.split(",") }));
        filters.push((row) => tests.some(({ column, values }) => values.includes(row[column] as string)));
        return query;
      },
      not: (column: string, _is: "is", value: null) => (filters.push((row) => (row[column] ?? null) !== value), query),
      order: (column: string, how?: { ascending?: boolean }) => (orders.push({ column, up: how?.ascending ?? true }), query),
      range: (from: number, to: number) => ((range = [from, to]), query),
      limit: (count: number) => ((range = [0, count - 1]), query),
      maybeSingle: async () => {
        const result = run();
        return result.error ? result : { data: result.data?.[0] ?? null, error: null };
      },
      single: () => query.maybeSingle(),
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    };
    return query;
  }

  const client = {
    storage: { from: () => ({ upload: async () => ({ data: null, error: null }), createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://files.test/${path}` }, error: null }) }) },
    from: (table: string) => ({
      ...read(table, (tables[table] ??= [])),
      insert: (input: Row | Row[]) => {
        const failed = options.fail?.({ table, kind: "insert" });
        const rows = (Array.isArray(input) ? input : [input]).map((row): Row => ({ id: `${table}-${(lastId += 1)}`, ...row }));
        const ids = new Set(tables[table]!.map((row) => row.id));
        const unique = UNIQUE[table];
        const taken = rows.some((row) => ids.has(row.id) || (unique && tables[table]!.some((have) => unique.every((column) => have[column] === row[column]))));
        if (!failed && !taken) {
          writes.push({ table, kind: "insert" });
          tables[table]!.push(...rows);
        }
        const error = taken ? { message: "duplicate key value violates unique constraint", code: "23505" } : failed || options.lose?.(table) ? failure.error : null;
        const answer = <T>(data: T) => Promise.resolve(error ? { data: null, error } : { data, error: null });
        const copies = () => rows.map((row) => ({ ...row }));
        return {
          select: () => ({
            single: () => answer(copies()[0]),
            then: (resolve: (value: unknown) => unknown) => answer(copies()).then(resolve),
          }),
          then: (resolve: (value: unknown) => unknown) => answer(null).then(resolve),
        };
      },
      upsert: async (input: Row | Row[]) => {
        const rows = Array.isArray(input) ? input : [input];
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
      const run = options.rpc?.[name];
      if (run) return Promise.resolve(run(args, tables));
      return read(name, tables[name] ?? []);
    },
  };
  return { supabase: client as unknown as SupabaseClient, tables, writes, rpcs };
}
