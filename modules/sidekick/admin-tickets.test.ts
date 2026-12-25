import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { ERROR_CODES } from "@/lib/api/errors";
import type { Permission } from "@/types/domain";
import { getTicket, listTickets, replyToTicket, setTicketStatus } from "@/modules/sidekick/admin-tickets";
import { unreadCount } from "@/modules/sidekick/threads";

const ORG = "11111111-1111-4111-8111-111111111111";
const ORG_2 = "22222222-2222-4222-8222-222222222222";
const USER = "66666666-6666-4666-8666-666666666666";
const ADMIN = "88888888-8888-4888-8888-888888888888";
const THREAD = "55555555-5555-4555-8555-555555555555";
const THREAD_2 = "55555555-5555-4555-8555-000000000002";
const TICKET = "44444444-4444-4444-8444-444444444444";
const TICKET_2 = "44444444-4444-4444-8444-000000000002";
const MISSING = "00000000-0000-4000-8000-0000000000ff";

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

function likeToRegex(pattern: string) {
  const body = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".");
  return new RegExp(`^${body}$`, "i");
}

/** One PostgREST `or` condition: col.ilike.<pattern> or col.in.(a,b). */
function orCondition(part: string): Filter {
  const [col, op, ...rest] = part.split(".");
  const raw = rest.join(".");
  if (op === "ilike") {
    const re = likeToRegex(raw.replace(/^"|"$/g, ""));
    return (row) => re.test(String(row[col] ?? ""));
  }
  if (op === "in") {
    const values = raw.replace(/^\(|\)$/g, "").split(",").filter(Boolean);
    return (row) => values.includes(String(row[col]));
  }
  throw new Error(`unsupported or op ${op}`);
}

/** Splits an `or` string on top-level commas (not inside quotes or parentheses). */
function splitOr(filter: string) {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let current = "";
  for (const ch of filter) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && ch === "(") depth++;
    if (!quoted && ch === ")") depth--;
    if (ch === "," && !quoted && depth === 0) {
      parts.push(current);
      current = "";
    } else current += ch;
  }
  if (current) parts.push(current);
  return parts;
}

/** In-memory PostgREST stand-in with the filters admin-tickets and threads use. */
function memoryDb(tables: Record<string, Row[]> = {}) {
  let seq = 0;
  function from(table: string) {
    const rows = (tables[table] ??= []);
    const filters: Filter[] = [];
    let op: "select" | "insert" | "update" = "select";
    let inserted: Row[] = [];
    let patch: Row = {};
    const sorts: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let limit = Infinity;
    let counted = false;
    let head = false;
    const run = () => {
      if (op === "insert") {
        const created = inserted.map((row) => ({
          id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
          created_at: new Date(Date.now() + seq).toISOString(),
          ...row,
        }));
        rows.push(...created);
        return { data: created.map((row) => ({ ...row })), error: null, count: null };
      }
      let hits = rows.filter((row) => filters.every((f) => f(row)));
      if (op === "update") {
        for (const row of hits) Object.assign(row, patch);
        return { data: hits.map((row) => ({ ...row })), error: null, count: null };
      }
      for (const { col, asc } of [...sorts].reverse()) {
        hits = [...hits].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0) * (asc ? 1 : -1));
      }
      const count = counted ? hits.length : null;
      // PostgREST answers 416 / PGRST103 for an offset past the end of a non-empty range request.
      if (range && range[0] > 0 && range[0] >= hits.length) {
        return { data: null, error: { code: "PGRST103", message: "Requested range not satisfiable" }, count: null };
      }
      if (range) hits = hits.slice(range[0], range[1] + 1);
      if (head) return { data: null, error: null, count };
      return { data: hits.slice(0, limit).map((row) => ({ ...row })), error: null, count };
    };
    const builder: Record<string, unknown> = {
      select: (_cols?: string, opts?: { count?: string; head?: boolean }) => (
        (counted = counted || Boolean(opts?.count)), (head = head || Boolean(opts?.head)), builder
      ),
      insert: (value: Row | Row[]) => ((op = "insert"), (inserted = Array.isArray(value) ? value : [value]), builder),
      update: (value: Row) => ((op = "update"), (patch = value), builder),
      eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), builder),
      in: (col: string, v: unknown[]) => (filters.push((r) => v.includes(r[col])), builder),
      is: (col: string, v: unknown) => (filters.push((r) => (r[col] ?? null) === v), builder),
      not: (col: string, _op: string, v: unknown) => (filters.push((r) => (r[col] ?? null) !== v), builder),
      ilike: (col: string, pattern: string) => {
        const re = likeToRegex(pattern);
        filters.push((r) => re.test(String(r[col] ?? "")));
        return builder;
      },
      or: (filter: string) => {
        const conditions = splitOr(filter).map(orCondition);
        filters.push((r) => conditions.some((c) => c(r)));
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => (sorts.push({ col, asc: opts?.ascending !== false }), builder),
      range: (fromIndex: number, toIndex: number) => ((range = [fromIndex, toIndex]), builder),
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
  return { client: { from: vi.fn(from) } as unknown as SupabaseClient, tables };
}

function tenant(): TenantContext {
  return {
    userId: USER,
    email: null,
    fullName: null,
    organizationId: ORG,
    organizationName: "Acme",
    role: "OWNER",
    permissions: ["orders.read"] as Permission[],
  };
}

const old = "2026-12-01T10:00:00.000Z";
const later = "2026-12-01T11:00:00.000Z";

let db: ReturnType<typeof memoryDb>;

beforeEach(() => {
  db = memoryDb({
    organizations: [
      { id: ORG, name: "Acme Traders" },
      { id: ORG_2, name: "Kerala Spices" },
    ],
    profiles: [{ id: USER, full_name: "Asha Merchant", email: "asha@example.com" }],
    sidekick_threads: [
      { id: THREAD, organization_id: ORG, created_by: USER, title: "Labels", created_at: old, updated_at: old, last_admin_reply_at: null, merchant_seen_at: old },
      { id: THREAD_2, organization_id: ORG_2, created_by: USER, title: "COD", created_at: old, updated_at: old, last_admin_reply_at: null, merchant_seen_at: null },
    ],
    sidekick_tickets: [
      { id: TICKET, organization_id: ORG, thread_id: THREAD, public_number: "PBS-2026-0001", status: "open", summary: "Label will not print", page_context: { path: "/dashboard/orders" }, assigned_to: null, created_by: USER, created_at: old, updated_at: later, resolved_at: null },
      { id: TICKET_2, organization_id: ORG_2, thread_id: THREAD_2, public_number: "PBS-2026-0002", status: "resolved", summary: "COD remittance late", page_context: null, assigned_to: null, created_by: USER, created_at: old, updated_at: old, resolved_at: old },
    ],
    sidekick_messages: [
      { id: "m1", organization_id: ORG, thread_id: THREAD, role: "user", content: { text: "Labels broken" }, tool_calls: null, page_context: { path: "/dashboard/orders" }, created_at: old },
      { id: "m2", organization_id: ORG, thread_id: THREAD, role: "assistant", content: { text: "I can open a ticket." }, tool_calls: [{ name: "create_support_ticket", arguments: "{}", ok: true, result: "looked-up data" }], page_context: { path: "/dashboard/orders" }, created_at: "2026-12-01T10:00:01.000Z" },
      { id: "m3", organization_id: ORG, thread_id: THREAD, role: "action", content: { actionId: "a-1", kind: "create_ticket", status: "pending", preview: { title: "Create a support ticket", items: [], skipped: [], confirmLabel: "Create ticket" } }, tool_calls: null, page_context: null, created_at: "2026-12-01T10:00:02.000Z" },
      { id: "x1", organization_id: ORG_2, thread_id: THREAD_2, role: "user", content: { text: "other thread" }, created_at: old },
    ],
    sidekick_pending_actions: [
      { id: "a-1", organization_id: ORG, thread_id: THREAD, user_id: USER, status: "done", result: { message: "Ticket PBS-2026-0001 created.", applied: ["PBS-2026-0001"], skipped: [] }, expires_at: later },
    ],
  });
});

describe("admin tickets", () => {
  it("status filter", async () => {
    const open = await listTickets(db.client, { status: "open", page: 1 });
    expect(open.total).toBe(1);
    expect(open.tickets.map((t) => [t.publicNumber, t.status, t.organizationName])).toEqual([["PBS-2026-0001", "open", "Acme Traders"]]);

    const all = await listTickets(db.client, { page: 1 });
    expect(all.total).toBe(2);
    expect(all.tickets.map((t) => t.id)).toEqual([TICKET, TICKET_2]); // updated_at desc
  });

  it("searches public number, summary and org name", async () => {
    expect((await listTickets(db.client, { q: "0002", page: 1 })).tickets.map((t) => t.id)).toEqual([TICKET_2]);
    expect((await listTickets(db.client, { q: "will not", page: 1 })).tickets.map((t) => t.id)).toEqual([TICKET]);
    expect((await listTickets(db.client, { q: "kerala", page: 1 })).tickets.map((t) => t.id)).toEqual([TICKET_2]);
    expect((await listTickets(db.client, { q: "nothing", page: 1 })).total).toBe(0);
  });

  it("pages 20 at a time", async () => {
    for (let i = 3; i <= 25; i++) {
      db.tables.sidekick_tickets.push({
        id: `t-${i}`, organization_id: ORG, thread_id: `th-${i}`, public_number: `PBS-2026-${String(i).padStart(4, "0")}`,
        status: "open", summary: "", created_by: USER, created_at: old, updated_at: old,
      });
    }
    const second = await listTickets(db.client, { page: 2 });
    expect(second.total).toBe(25);
    expect(second.tickets).toHaveLength(5);
    expect(second.pageSize).toBe(20);
  });

  it.each(["PGRST205", "42P01"])("lists nothing when the ticket table is missing (%s)", async (code) => {
    const missing = {
      from: vi.fn(() => {
        const builder: Record<string, unknown> = {};
        for (const name of ["select", "eq", "or", "order", "range", "ilike", "limit"]) builder[name] = () => builder;
        builder.then = (resolve: (value: unknown) => unknown) =>
          resolve({ data: null, error: { code, message: "relation \"sidekick_tickets\" does not exist" }, count: null });
        return builder;
      }),
    } as unknown as SupabaseClient;

    await expect(listTickets(missing, { page: 2 })).resolves.toEqual({ tickets: [], total: 0, page: 2, pageSize: 20 });
  });

  it("a page past the end is empty, with the real total", async () => {
    const out = await listTickets(db.client, { page: 5 });
    expect(out).toMatchObject({ tickets: [], total: 2, page: 5 });
    const filtered = await listTickets(db.client, { status: "open", page: 3 });
    expect(filtered).toMatchObject({ tickets: [], total: 1 });
  });

  it("search keeps dots and colons", async () => {
    db.tables.sidekick_tickets[0].summary = "Error at 10:30 on label v2.1";
    expect((await listTickets(db.client, { q: "v2.1", page: 1 })).tickets.map((t) => t.id)).toEqual([TICKET]);
    expect((await listTickets(db.client, { q: "10:30", page: 1 })).tickets.map((t) => t.id)).toEqual([TICKET]);
  });

  it("getTicket keeps the newest 1000 messages, oldest first", async () => {
    db.tables.sidekick_messages = Array.from({ length: 1003 }, (_, i) => ({
      id: `n${i}`, organization_id: ORG, thread_id: THREAD, role: "user", content: { text: `q${i}` },
      created_at: new Date(Date.UTC(2026, 11, 1, 0, 0, 0, i)).toISOString(),
    }));
    const out = await getTicket(db.client, TICKET);
    expect(out.messages).toHaveLength(1000);
    expect(out.messages[0].id).toBe("n3");
    expect(out.messages.at(-1)?.id).toBe("n1002");
  });

  it("getTicket returns the ticket, org, creator and the full thread oldest first", async () => {
    const out = await getTicket(db.client, TICKET);
    expect(out.ticket).toMatchObject({ id: TICKET, publicNumber: "PBS-2026-0001", status: "open", summary: "Label will not print" });
    expect(out.organization).toEqual({ id: ORG, name: "Acme Traders" });
    expect(out.creator).toEqual({ id: USER, fullName: "Asha Merchant", email: "asha@example.com" });
    expect(out.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    // Removed from the admin view: saved lookup results are only for Sidekick's own memory.
    expect(JSON.stringify(out.messages)).not.toContain("looked-up data");
    expect(out.messages[1]).toMatchObject({ toolCalls: [{ name: "create_support_ticket", ok: true }], pageContext: { path: "/dashboard/orders" } });
    expect(out.messages[2].action).toEqual({ status: "done", result: { message: "Ticket PBS-2026-0001 created.", applied: ["PBS-2026-0001"], skipped: [] } });
    expect(out.messages[0].action).toBeNull();
  });

  it("getTicket of an unknown id → not found", async () => {
    await expect(getTicket(db.client, MISSING)).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
  });

  it("reply makes merchant unread count 1", async () => {
    expect(await unreadCount(db.client, tenant())).toEqual({ unread: 0 });
    const out = await replyToTicket(db.client, ADMIN, TICKET, "  We fixed your label printer.  ");

    expect(await unreadCount(db.client, tenant())).toEqual({ unread: 1 });
    const admin = db.tables.sidekick_messages.filter((m) => m.role === "admin");
    expect(admin).toHaveLength(1);
    expect(admin[0]).toMatchObject({ organization_id: ORG, thread_id: THREAD, content: { text: "We fixed your label printer." } });
    const ticket = db.tables.sidekick_tickets.find((t) => t.id === TICKET)!;
    expect(ticket).toMatchObject({ status: "waiting_merchant", resolved_at: null, assigned_to: ADMIN });
    expect(out.ticket.status).toBe("waiting_merchant");
    expect(db.tables.sidekick_threads.find((t) => t.id === THREAD)?.last_admin_reply_at).toBe(admin[0].created_at);
  });

  it("reply does not take over a ticket assigned to someone else", async () => {
    db.tables.sidekick_tickets[0].assigned_to = USER;
    await replyToTicket(db.client, ADMIN, TICKET, "Hello");
    expect(db.tables.sidekick_tickets[0].assigned_to).toBe(USER);
  });

  it("rejects an empty or too-long reply, and an unknown ticket", async () => {
    await expect(replyToTicket(db.client, ADMIN, TICKET, "   ")).rejects.toThrow();
    await expect(replyToTicket(db.client, ADMIN, TICKET, "x".repeat(4001))).rejects.toThrow();
    await expect(replyToTicket(db.client, ADMIN, MISSING, "Hello")).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
    expect(db.tables.sidekick_messages.some((m) => m.role === "admin")).toBe(false);
  });

  it("setTicketStatus sets resolved_at only for resolved", async () => {
    const resolved = await setTicketStatus(db.client, TICKET, "resolved");
    expect(resolved.status).toBe("resolved");
    expect(db.tables.sidekick_tickets[0].resolved_at).toEqual(expect.any(String));

    await setTicketStatus(db.client, TICKET, "open");
    expect(db.tables.sidekick_tickets[0]).toMatchObject({ status: "open", resolved_at: null });

    await expect(setTicketStatus(db.client, TICKET, "closed" as never)).rejects.toThrow();
    await expect(setTicketStatus(db.client, MISSING, "open")).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
  });
});
