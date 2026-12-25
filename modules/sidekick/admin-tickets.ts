import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { ActionResult, AdminMessageContent, CardStatus } from "@/modules/sidekick/messages";

/**
 * PostBus team view of Sidekick tickets. Called only from the platform-admin API
 * (requirePlatformAdmin runs first) with the service-role client, so nothing here filters by org.
 */

type Row = Record<string, unknown>;

export const TICKET_STATUSES = ["open", "waiting_merchant", "resolved"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKETS_PAGE_SIZE = 20;
/** A ticket thread is short; this only bounds a pathological one (its newest messages are kept). */
const TICKET_MESSAGES_MAX = 1000;
/** Org-name search matches at most this many orgs. */
const ORG_SEARCH_MAX = 200;

const NOT_FOUND = "Ticket not found.";
const TICKET_COLUMNS =
  "id, organization_id, thread_id, public_number, status, summary, page_context, assigned_to, created_by, created_at, updated_at, resolved_at";

export const ticketStatusSchema = z.enum(TICKET_STATUSES);

export const listTicketsSchema = z.object({
  status: ticketStatusSchema.optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});

export const replySchema = z.object({ text: z.string().trim().min(1).max(4000) });
export const statusBodySchema = z.object({ status: ticketStatusSchema });

function mapTicket(row: Row) {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    threadId: String(row.thread_id),
    publicNumber: String(row.public_number),
    status: String(row.status) as TicketStatus,
    summary: String(row.summary ?? ""),
    pageContext: row.page_context ?? null,
    assignedTo: row.assigned_to ? String(row.assigned_to) : null,
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
  };
}

async function loadTicketRow(admin: SupabaseClient, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, NOT_FOUND);
  const { data, error } = await admin.from("sidekick_tickets").select(TICKET_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load the ticket.");
  if (!data) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, NOT_FOUND);
  return data as Row;
}

async function orgNames(admin: SupabaseClient, ids: string[]) {
  const names = new Map<string, string>();
  if (!ids.length) return names;
  const { data } = await admin.from("organizations").select("id, name").in("id", ids);
  for (const row of (data ?? []) as Row[]) names.set(String(row.id), String(row.name ?? ""));
  return names;
}

async function profilesById(admin: SupabaseClient, ids: string[]) {
  const people = new Map<string, { fullName: string | null; email: string | null }>();
  if (!ids.length) return people;
  const { data } = await admin.from("profiles").select("id, full_name, email").in("id", ids);
  for (const row of (data ?? []) as Row[]) {
    people.set(String(row.id), {
      fullName: row.full_name ? String(row.full_name) : null,
      email: row.email ? String(row.email) : null,
    });
  }
  return people;
}

/**
 * Characters that would break the quoted PostgREST or/ilike value (or act as wildcards) are
 * dropped from the search. Dots and colons are safe inside the quotes and are kept.
 */
function safeSearch(q: string | undefined) {
  return (q ?? "").replace(/[%_*,()"\\]/g, " ").replace(/\s+/g, " ").trim();
}

/** PostgREST: the requested range starts past the last row (HTTP 416). */
const RANGE_NOT_SATISFIABLE = "PGRST103";
/** Postgres reports 42P01; PostgREST reports PGRST205 when the table is not in its schema cache. */
const MISSING_TABLE = new Set(["42P01", "PGRST205"]);

/** Tickets newest-activity first, 20 a page, with org and creator names. */
export async function listTickets(admin: SupabaseClient, raw: { status?: TicketStatus; q?: string; page?: number }) {
  const input = listTicketsSchema.parse(raw);
  const from = (input.page - 1) * TICKETS_PAGE_SIZE;
  const search = safeSearch(input.q);
  let searchFilter: string | null = null;
  if (search) {
    const pattern = `"%${search}%"`;
    const { data: orgs } = await admin.from("organizations").select("id").ilike("name", `%${search}%`).limit(ORG_SEARCH_MAX);
    const orgIds = ((orgs ?? []) as Row[]).map((row) => String(row.id));
    const conditions = [`public_number.ilike.${pattern}`, `summary.ilike.${pattern}`];
    if (orgIds.length) conditions.push(`organization_id.in.(${orgIds.join(",")})`);
    searchFilter = conditions.join(",");
  }
  const filtered = (columns: string, head = false) => {
    let query = admin.from("sidekick_tickets").select(columns, { count: "exact", head });
    if (input.status) query = query.eq("status", input.status);
    if (searchFilter) query = query.or(searchFilter);
    return query;
  };

  const { data, error, count } = await filtered(TICKET_COLUMNS)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, from + TICKETS_PAGE_SIZE - 1);
  // Sidekick migrations not applied yet (e.g. production before launch): nothing to list.
  if (error?.code && MISSING_TABLE.has(error.code)) return { tickets: [], total: 0, page: input.page, pageSize: TICKETS_PAGE_SIZE };
  if (error?.code === RANGE_NOT_SATISFIABLE) {
    // A page past the end (e.g. after tickets were resolved away): empty page, real total.
    const { count: total, error: countError } = await filtered("id", true);
    if (countError) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load tickets.");
    return { tickets: [], total: total ?? 0, page: input.page, pageSize: TICKETS_PAGE_SIZE };
  }
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load tickets.");

  const rows = (data ?? []) as unknown as Row[];
  const [names, people] = await Promise.all([
    orgNames(admin, [...new Set(rows.map((row) => String(row.organization_id)))]),
    profilesById(admin, [...new Set(rows.map((row) => String(row.created_by)))]),
  ]);
  return {
    tickets: rows.map((row) => {
      const creator = people.get(String(row.created_by));
      return {
        ...mapTicket(row),
        organizationName: names.get(String(row.organization_id)) ?? null,
        creatorName: creator?.fullName ?? null,
        creatorEmail: creator?.email ?? null,
      };
    }),
    total: count ?? 0,
    page: input.page,
    pageSize: TICKETS_PAGE_SIZE,
  };
}

/** Tool calls without the looked-up data, which is kept only for Sidekick's own memory. */
function withoutResults(toolCalls: unknown) {
  if (!Array.isArray(toolCalls)) return toolCalls ?? null;
  return toolCalls.map((call) => {
    if (!call || typeof call !== "object") return call;
    const shown: Row = { ...(call as Row) };
    delete shown.result;
    return shown;
  });
}

/**
 * One ticket with its org, creator and the whole thread oldest first: every role, tool calls and
 * page context included. A proposal card carries `action`, the live status and result of its
 * pending action; other messages have `action: null`.
 */
export async function getTicket(admin: SupabaseClient, id: string) {
  const ticket = await loadTicketRow(admin, id);
  const orgId = String(ticket.organization_id);
  const creatorId = String(ticket.created_by);
  const [names, people, messagesResult] = await Promise.all([
    orgNames(admin, [orgId]),
    profilesById(admin, [creatorId]),
    admin
      .from("sidekick_messages")
      .select("id, role, content, tool_calls, page_context, model, tokens_in, tokens_out, created_at")
      .eq("thread_id", String(ticket.thread_id))
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .limit(TICKET_MESSAGES_MAX),
  ]);
  if (messagesResult.error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load the conversation.");
  // Newest TICKET_MESSAGES_MAX, shown oldest first.
  const rows = ((messagesResult.data ?? []) as Row[]).reverse();

  const actionIds = [
    ...new Set(
      rows.flatMap((row) => {
        const actionId = row.role === "action" ? (row.content as { actionId?: unknown } | null)?.actionId : null;
        return typeof actionId === "string" ? [actionId] : [];
      })
    ),
  ];
  const states = new Map<string, { status: CardStatus; result: ActionResult | null }>();
  if (actionIds.length) {
    const { data } = await admin
      .from("sidekick_pending_actions")
      .select("id, status, result, expires_at")
      .eq("organization_id", orgId)
      .in("id", actionIds);
    const now = Date.now();
    for (const row of (data ?? []) as Row[]) {
      let status = String(row.status) as CardStatus;
      if (status === "pending" && new Date(String(row.expires_at)).getTime() <= now) status = "expired";
      states.set(String(row.id), { status, result: (row.result as ActionResult | null) ?? null });
    }
  }

  const creator = people.get(creatorId);
  return {
    ticket: mapTicket(ticket),
    organization: { id: orgId, name: names.get(orgId) ?? null },
    creator: { id: creatorId, fullName: creator?.fullName ?? null, email: creator?.email ?? null },
    messages: rows.map((row) => {
      const actionId = row.role === "action" ? (row.content as { actionId?: unknown } | null)?.actionId : null;
      return {
        id: String(row.id),
        role: String(row.role),
        content: row.content,
        toolCalls: withoutResults(row.tool_calls),
        pageContext: row.page_context ?? null,
        model: row.model ?? null,
        tokensIn: row.tokens_in ?? null,
        tokensOut: row.tokens_out ?? null,
        createdAt: String(row.created_at),
        action: typeof actionId === "string" ? (states.get(actionId) ?? { status: "expired" as CardStatus, result: null }) : null,
      };
    }),
  };
}

/**
 * Posts a PostBus team reply into the merchant's thread. The thread's last_admin_reply_at is set to
 * the reply's time (unreadCount compares it with merchant_seen_at), the ticket moves to
 * 'waiting_merchant', and an unassigned ticket is assigned to the replying admin.
 */
export async function replyToTicket(admin: SupabaseClient, adminUserId: string, id: string, text: string) {
  const body = replySchema.parse({ text });
  const ticket = await loadTicketRow(admin, id);
  const orgId = String(ticket.organization_id);
  const threadId = String(ticket.thread_id);
  const at = new Date().toISOString();

  const content: AdminMessageContent = { text: body.text };
  const { data: message, error: insertError } = await admin
    .from("sidekick_messages")
    .insert({ organization_id: orgId, thread_id: threadId, role: "admin", content, created_at: at })
    .select("id, role, content, created_at")
    .single();
  if (insertError || !message) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not send the reply. Try again.");

  const { error: threadError } = await admin
    .from("sidekick_threads")
    .update({ last_admin_reply_at: at })
    .eq("id", threadId)
    .eq("organization_id", orgId);
  if (threadError) throw new AppError(ERROR_CODES.JOB_FAILED, "Reply saved, but the merchant was not notified. Try again.");

  const { data: updated, error: ticketError } = await admin
    .from("sidekick_tickets")
    .update({ status: "waiting_merchant", resolved_at: null, updated_at: at })
    .eq("id", id)
    .select(TICKET_COLUMNS)
    .single();
  if (ticketError || !updated) throw new AppError(ERROR_CODES.JOB_FAILED, "Reply sent, but the ticket status was not updated.");
  if (!ticket.assigned_to) {
    await admin.from("sidekick_tickets").update({ assigned_to: adminUserId }).eq("id", id).is("assigned_to", null);
  }

  const row = message as Row;
  return {
    message: { id: String(row.id), role: "admin" as const, content: row.content, createdAt: String(row.created_at) },
    ticket: { ...mapTicket(updated as Row), assignedTo: ticket.assigned_to ? String(ticket.assigned_to) : adminUserId },
  };
}

/** Sets a ticket's status; 'resolved' stamps resolved_at, any other status clears it. */
export async function setTicketStatus(admin: SupabaseClient, id: string, status: TicketStatus) {
  const next = ticketStatusSchema.parse(status);
  await loadTicketRow(admin, id);
  const at = new Date().toISOString();
  const { data, error } = await admin
    .from("sidekick_tickets")
    .update({ status: next, resolved_at: next === "resolved" ? at : null, updated_at: at })
    .eq("id", id)
    .select(TICKET_COLUMNS)
    .single();
  if (error || !data) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not update the ticket.");
  return mapTicket(data as Row);
}
