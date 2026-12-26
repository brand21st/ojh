import type { PGlite } from "@electric-sql/pglite";

/**
 * Test-only: runs the supabase-js calls used by the sandbox and webhook fan-out as real SQL on
 * PGlite, so the tests use the real migration and constraints. Records every table touched.
 */

function ident(name: string) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unsupported identifier ${name}`);
  return `"${name}"`;
}

const OPERATORS: Record<string, string> = { eq: "=", gt: ">", gte: ">=", lt: "<", lte: "<=" };

/** Keep timestamptz as text: a JS Date would drop the microseconds that cursors rely on. */
const TIME_AS_TEXT = {
  parsers: { 1184: (value: string) => value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00") },
};

class Query implements PromiseLike<unknown> {
  private op: "select" | "insert" | "update" | "delete" = "select";
  private columns = "*";
  private payload: Record<string, unknown> = {};
  /** Set by insert with a list. All rows must have the same keys. */
  private list: Record<string, unknown>[] | null = null;
  /** Set by upsert: rows to insert, skipping or changing any that clash on these columns. */
  private upserts: { rows: Record<string, unknown>[]; onConflict: string; ignoreDuplicates?: boolean } | null = null;
  private values: unknown[] = [];
  private where: string[] = [];
  private orders: string[] = [];
  private max: number | null = null;
  private head = false;
  private one: "no" | "single" | "maybe" = "no";

  constructor(private db: PGlite, private table: string) {}

  private param(value: unknown) {
    const isJson = value !== null && typeof value === "object" && !Array.isArray(value);
    this.values.push(isJson ? JSON.stringify(value) : value);
    return `$${this.values.length}`;
  }
  private compare(column: string, operator: string, value: unknown) {
    this.where.push(`${ident(column)} ${OPERATORS[operator]} ${this.param(value)}`);
    return this;
  }
  select(columns = "*", options?: { head?: boolean }) {
    // Joined tables are not modelled; callers here accept a missing join.
    this.columns = columns.replace(/,\s*[a-z_]+\([^)]*\)/g, "");
    this.head = Boolean(options?.head);
    return this;
  }
  insert(row: Record<string, unknown> | Record<string, unknown>[]) {
    this.op = "insert";
    if (Array.isArray(row)) this.list = row;
    else this.payload = row;
    return this;
  }
  /** All rows must have the same keys. Like PostgREST, a clash changes only the columns given. */
  upsert(rows: Record<string, unknown> | Record<string, unknown>[], options: { onConflict: string; ignoreDuplicates?: boolean }) {
    this.op = "insert";
    this.upserts = { rows: Array.isArray(rows) ? rows : [rows], ...options };
    return this;
  }
  update(row: Record<string, unknown>) {
    this.op = "update";
    this.payload = row;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(column: string, value: unknown) {
    return this.compare(column, "eq", value);
  }
  gte(column: string, value: unknown) {
    return this.compare(column, "gte", value);
  }
  lt(column: string, value: unknown) {
    return this.compare(column, "lt", value);
  }
  gt(column: string, value: unknown) {
    return this.compare(column, "gt", value);
  }
  is(column: string, value: null) {
    this.where.push(`${ident(column)} is ${String(value)}`);
    return this;
  }
  not(column: string, operator: "like", value: string) {
    this.where.push(`${ident(column)} not ${operator} ${this.param(value)}`);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.where.push(`${ident(column)}::text = any(${this.param(values.map(String))}::text[])`);
    return this;
  }
  /** Only the cursor shape, `a.gt.X,and(a.eq.X,id.gt.Y)`, and "no end or a later one", `a.is.null,a.gt.X`. */
  or(expression: string) {
    const open = /^([a-z_]+)\.is\.null,\1\.gt\.([^,]+)$/.exec(expression);
    if (open) {
      this.where.push(`(${ident(open[1])} is null or ${ident(open[1])} > ${this.param(open[2])})`);
      return this;
    }
    const match = /^([a-z_]+)\.(gt|lt)\.([^,]+),and\(\1\.eq\.\3,id\.\2\.([^)]+)\)$/.exec(expression);
    if (!match) throw new Error(`unsupported or() ${expression}`);
    const [, column, operator, at, id] = match;
    const sign = OPERATORS[operator];
    this.where.push(
      `(${ident(column)} ${sign} ${this.param(at)} or (${ident(column)} = ${this.param(at)} and id ${sign} ${this.param(id)}))`
    );
    return this;
  }
  order(column: string, options?: { ascending?: boolean }) {
    this.orders.push(`${ident(column)} ${options?.ascending === false ? "desc" : "asc"}`);
    return this;
  }
  limit(count: number) {
    this.max = count;
    return this;
  }
  single() {
    this.one = "single";
    return this;
  }
  maybeSingle() {
    this.one = "maybe";
    return this;
  }

  private async run() {
    try {
      const table = `public.${ident(this.table)}`;
      const columns =
        this.columns === "*" ? "*" : this.columns.split(",").map((column) => ident(column.trim())).join(", ");
      const where = this.where.length ? ` where ${this.where.join(" and ")}` : "";
      let sql: string;
      if (this.op === "insert") {
        const rows = this.upserts?.rows ?? this.list ?? [this.payload];
        const keys = Object.keys(rows[0]);
        const tuples = rows.map((row) => `(${keys.map((key) => this.param(row[key])).join(", ")})`);
        const skip = this.upserts
          ? ` on conflict (${this.upserts.onConflict.split(",").map((column) => ident(column.trim())).join(", ")}) do ${this.upserts.ignoreDuplicates ? "nothing" : `update set ${keys.map((key) => `${ident(key)} = excluded.${ident(key)}`).join(", ")}`}`
          : "";
        sql = `insert into ${table} (${keys.map(ident).join(", ")}) values ${tuples.join(", ")}${skip} returning ${columns}`;
      } else if (this.op === "update") {
        const set = Object.keys(this.payload).map((key) => `${ident(key)} = ${this.param(this.payload[key])}`);
        sql = `update ${table} set ${set.join(", ")}${where} returning ${columns}`;
      } else if (this.op === "delete") {
        sql = `delete from ${table}${where} returning ${columns}`;
      } else {
        sql = `select ${columns} from ${table}${where}`;
        if (this.orders.length) sql += ` order by ${this.orders.join(", ")}`;
        if (this.max != null) sql += ` limit ${this.max}`;
      }
      const { rows } = await this.db.query<Record<string, unknown>>(sql, this.values, TIME_AS_TEXT);
      if (this.head) return { data: null, count: rows.length, error: null };
      if (this.one === "no") return { data: rows, error: null };
      if (!rows.length && this.one === "single") {
        return { data: null, error: { code: "PGRST116", message: "no rows" } };
      }
      return { data: rows[0] ?? null, error: null };
    } catch (error) {
      const failure = error as { code?: string; message?: string };
      return { data: null, error: { code: failure.code, message: failure.message ?? "query failed" } };
    }
  }

  then<A, B>(
    resolve?: ((value: unknown) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null
  ) {
    return this.run().then(resolve, reject);
  }
}

export function createPgSupabase(db: PGlite, touched: string[]) {
  return {
    from(table: string) {
      touched.push(table);
      return new Query(db, table);
    },
    /** Like PostgREST: a plain value for a plain result, an array of rows for a set of rows. */
    async rpc(name: string, args: Record<string, unknown>) {
      try {
        const keys = Object.keys(args);
        const { rows, fields } = await db.query<Record<string, unknown>>(
          `select * from public.${ident(name)}(${keys.map((key, index) => `${ident(key)} => $${index + 1}`).join(", ")})`,
          keys.map((key) => args[key]),
          TIME_AS_TEXT
        );
        const plain = fields.length === 1 && fields[0].name === name;
        return { data: plain ? (rows[0]?.[name] ?? null) : rows, error: null };
      } catch (error) {
        const failure = error as { code?: string; message?: string };
        return { data: null, error: { code: failure.code, message: failure.message ?? "rpc failed" } };
      }
    },
  };
}
