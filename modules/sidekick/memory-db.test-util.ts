import type { SupabaseClient } from "@supabase/supabase-js";
import { vi } from "vitest";

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

/** A column, or a "content->>key" JSON path. */
function valueAt(row: Row, col: string) {
  const [column, key] = col.split("->>");
  return key ? ((row[column] as Row | null) ?? {})[key] : row[col];
}

/** In-memory PostgREST stand-in with the filters these modules use. */
export function memoryDb(tables: Record<string, Row[]> = {}) {
  let seq = 0;
  /** Tables whose selects fail. */
  const failSelects = new Set<string>();
  function from(table: string) {
    const rows = (tables[table] ??= []);
    const filters: Filter[] = [];
    let op: "select" | "insert" | "update" = "select";
    let inserted: Row[] = [];
    let patch: Row = {};
    let sort: { col: string; asc: boolean } | null = null;
    let limit = Infinity;
    const run = () => {
      if (op === "insert") {
        const created = inserted.map((row) => ({
          id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
          created_at: new Date(Date.now() + seq).toISOString(),
          // The column default in the database.
          ...(table === "sidekick_pending_actions" ? { status: "pending" } : {}),
          ...row,
        }));
        rows.push(...created);
        return { data: created, error: null };
      }
      if (op === "select" && failSelects.has(table)) return { data: null, error: { message: "database is down" } };
      let hits = rows.filter((row) => filters.every((f) => f(row)));
      if (op === "update") {
        for (const row of hits) Object.assign(row, patch);
        return { data: hits, error: null };
      }
      if (sort) {
        const { col, asc } = sort;
        hits = [...hits].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0) * (asc ? 1 : -1));
      }
      return { data: hits.slice(0, limit).map((row) => ({ ...row })), error: null };
    };
    const builder: Record<string, unknown> = {
      select: () => builder,
      insert: (value: Row | Row[]) => ((op = "insert"), (inserted = Array.isArray(value) ? value : [value]), builder),
      update: (value: Row) => ((op = "update"), (patch = value), builder),
      eq: (col: string, v: unknown) => (filters.push((r) => valueAt(r, col) === v), builder),
      gte: (col: string, v: string) => (filters.push((r) => String(r[col]) >= v), builder),
      in: (col: string, v: unknown[]) => (filters.push((r) => v.includes(r[col])), builder),
      not: (col: string, _op: string, v: unknown) => (filters.push((r) => (r[col] ?? null) !== v), builder),
      order: (col: string, opts?: { ascending?: boolean }) => ((sort = { col, asc: opts?.ascending !== false }), builder),
      limit: (n: number) => ((limit = n), builder),
      maybeSingle: async () => ({ data: (run().data as Row[])[0] ?? null, error: null }),
      single: async () => {
        const row = (run().data as Row[])[0] ?? null;
        return { data: row, error: row ? null : { message: "no rows" } };
      },
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    };
    return builder;
  }
  return { client: { from: vi.fn(from) } as unknown as SupabaseClient, tables, failSelects };
}
