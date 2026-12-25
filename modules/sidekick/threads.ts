import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { ChatMessage } from "@/modules/agent-core/loop";
import { lookupMessage } from "@/modules/sidekick/memory";
import type { ActionCard, ActionResult, CardStatus, PendingCardContent } from "@/modules/sidekick/messages";

/**
 * Sidekick threads for the merchant. Every query here runs with the service role (sidekick
 * tables are select-only for authenticated, and getThread writes merchant_seen_at), so every
 * query filters by the tenant's organization AND created_by = the current user explicitly.
 */

type Row = Record<string, unknown>;

const HISTORY_MESSAGES = 10;
/** Answers whose saved lookups are given back to the model. */
const HISTORY_LOOKUPS = 2;
/** Outcome rows (role 'action' without a preview) are skipped, so read a few extra. */
const HISTORY_FETCH = 30;
const THREAD_MESSAGES_MAX = 200;
const THREADS_MAX = 50;

const NOT_FOUND = "Conversation not found.";
const ADMIN_REPLY_PREFIX = "[PostBus team reply] ";

function isPendingCard(content: unknown): content is PendingCardContent {
  const c = content as Partial<PendingCardContent> | null;
  return Boolean(c && typeof c.actionId === "string" && c.preview && typeof c.preview === "object");
}

function isUnread(row: Row) {
  const reply = row.last_admin_reply_at ? String(row.last_admin_reply_at) : null;
  if (!reply) return false;
  const seen = row.merchant_seen_at ? String(row.merchant_seen_at) : null;
  return !seen || new Date(reply).getTime() > new Date(seen).getTime();
}

/** The thread if it belongs to this user in this org; otherwise RESOURCE_NOT_FOUND (never leaks). */
export async function ownedThread(admin: SupabaseClient, tenant: TenantContext, threadId: string) {
  const { data, error } = await admin
    .from("sidekick_threads")
    .select("id, title, created_at, updated_at, last_admin_reply_at, merchant_seen_at")
    .eq("id", threadId)
    .eq("organization_id", tenant.organizationId)
    .eq("created_by", tenant.userId)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load the conversation.");
  if (!data) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, NOT_FOUND);
  return data as Row;
}

/** Current status and result of each action id, for this user in this org. */
export async function actionStates(admin: SupabaseClient, tenant: TenantContext, actionIds: string[]) {
  const states = new Map<string, { status: CardStatus; result: ActionResult | null; expiresAt: string | null }>();
  if (!actionIds.length) return states;
  const { data } = await admin
    .from("sidekick_pending_actions")
    .select("id, status, result, expires_at")
    .eq("organization_id", tenant.organizationId)
    .eq("user_id", tenant.userId)
    .in("id", actionIds);
  const now = Date.now();
  for (const row of (data ?? []) as Row[]) {
    let status = String(row.status) as CardStatus;
    if (status === "pending" && new Date(String(row.expires_at)).getTime() <= now) status = "expired";
    states.set(String(row.id), {
      status,
      result: (row.result as ActionResult | null) ?? null,
      expiresAt: row.expires_at ? String(row.expires_at) : null,
    });
  }
  return states;
}

/**
 * The last HISTORY_MESSAGES user/assistant/admin turns for the model. Proposal cards become a short
 * assistant line with their current status, so the model knows what it already proposed; a
 * PostBus team reply becomes an assistant line prefixed "[PostBus team reply] ".
 * The latest HISTORY_LOOKUPS answers that used data are preceded by that data (lookupMessage).
 * excludeRequestId leaves out a question that is about to be asked again.
 */
export async function threadHistory(
  admin: SupabaseClient,
  tenant: TenantContext,
  threadId: string,
  options: { excludeRequestId?: string } = {}
): Promise<ChatMessage[]> {
  const { data, error } = await admin
    .from("sidekick_messages")
    .select("role, content, tool_calls, created_at")
    .eq("organization_id", tenant.organizationId)
    .eq("thread_id", threadId)
    .in("role", ["user", "assistant", "action", "admin"])
    .order("created_at", { ascending: false })
    .limit(HISTORY_FETCH);
  // Answering without the earlier messages would look like Sidekick forgot them.
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load the conversation. Try again.");
  const rows = ((data ?? []) as Row[])
    .filter((row) => row.role !== "action" || isPendingCard(row.content))
    .filter((row) => !options.excludeRequestId || (row.content as { requestId?: string } | null)?.requestId !== options.excludeRequestId)
    .slice(0, HISTORY_MESSAGES)
    .reverse();
  const cardIds = rows.flatMap((row) => (row.role === "action" ? [(row.content as PendingCardContent).actionId] : []));
  const states = await actionStates(admin, tenant, cardIds);
  const lookups = new Map<Row, ChatMessage>();
  for (const row of [...rows].reverse()) {
    if (lookups.size === HISTORY_LOOKUPS) break;
    const message = row.role === "assistant" ? lookupMessage(String(row.created_at), row.tool_calls) : null;
    if (message) lookups.set(row, message);
  }
  const toMessage = (row: Row): ChatMessage => {
    if (row.role === "action") {
      const card = row.content as PendingCardContent;
      const status = states.get(card.actionId)?.status ?? "expired";
      return { role: "assistant", content: `[Proposed: ${card.preview.title} — status ${status}]` };
    }
    const text = String((row.content as { text?: unknown } | null)?.text ?? "");
    if (row.role === "admin") return { role: "assistant", content: text ? `${ADMIN_REPLY_PREFIX}${text}` : "" };
    return { role: row.role as "user" | "assistant", content: text };
  };
  return rows
    .flatMap((row) => {
      const lookup = lookups.get(row);
      return lookup ? [lookup, toMessage(row)] : [toMessage(row)];
    })
    .filter((message) => Boolean(message.content));
}

export async function listThreads(admin: SupabaseClient, tenant: TenantContext) {
  const { data, error } = await admin
    .from("sidekick_threads")
    .select("id, title, created_at, updated_at, last_admin_reply_at, merchant_seen_at")
    .eq("organization_id", tenant.organizationId)
    .eq("created_by", tenant.userId)
    .order("updated_at", { ascending: false })
    .limit(THREADS_MAX);
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load conversations.");
  return {
    threads: ((data ?? []) as Row[]).map((row) => ({
      id: String(row.id),
      title: String(row.title ?? ""),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      unread: isUnread(row),
    })),
  };
}

/**
 * One thread with its newest messages (user, assistant, action, admin), oldest first. Each
 * proposal appears once, as its card, carrying the current status and result. Opening a thread
 * with an unread PostBus team reply marks it seen.
 */
export async function getThread(admin: SupabaseClient, tenant: TenantContext, threadId: string) {
  const thread = await ownedThread(admin, tenant, threadId);
  const [{ data: rows, error }, { data: ticket }] = await Promise.all([
    admin
      .from("sidekick_messages")
      .select("id, role, content, created_at")
      .eq("organization_id", tenant.organizationId)
      .eq("thread_id", threadId)
      .in("role", ["user", "assistant", "action", "admin"])
      .order("created_at", { ascending: false })
      .limit(THREAD_MESSAGES_MAX),
    admin
      .from("sidekick_tickets")
      .select("public_number, status")
      .eq("organization_id", tenant.organizationId)
      .eq("thread_id", threadId)
      .maybeSingle(),
  ]);
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load the conversation.");

  // Newest THREAD_MESSAGES_MAX, shown oldest first.
  const fetched = ((rows ?? []) as Row[]).reverse();
  const cardIds = fetched.flatMap((row) => (row.role === "action" && isPendingCard(row.content) ? [row.content.actionId] : []));
  const cards = new Set(cardIds);
  // execute.ts also writes an outcome 'action' row on confirm/cancel. Its status and result are
  // already on the card (read live below), so it is dropped; an outcome whose card is not in
  // this page of messages is kept so the result is still visible.
  const list = fetched.filter((row) => {
    if (row.role !== "action" || isPendingCard(row.content)) return true;
    const actionId = (row.content as { actionId?: unknown } | null)?.actionId;
    return !(typeof actionId === "string" && cards.has(actionId));
  });
  const states = await actionStates(admin, tenant, cardIds);
  const messages = list.map((row) => {
    if (row.role === "action" && isPendingCard(row.content)) {
      const state = states.get(row.content.actionId);
      const card: ActionCard = {
        ...row.content,
        status: state?.status ?? "expired",
        result: state?.result ?? null,
        expiresAt: state?.expiresAt ?? null,
      };
      return { id: String(row.id), role: "action" as const, content: card, createdAt: String(row.created_at) };
    }
    return { id: String(row.id), role: String(row.role), content: row.content, createdAt: String(row.created_at) };
  });

  // Only an unread thread is touched: the updated_at trigger would otherwise reorder the list on
  // every open.
  if (isUnread(thread)) {
    await admin
      .from("sidekick_threads")
      .update({ merchant_seen_at: new Date().toISOString() })
      .eq("id", threadId)
      .eq("organization_id", tenant.organizationId)
      .eq("created_by", tenant.userId);
  }

  const ticketRow = ticket as Row | null;
  return {
    thread: {
      id: String(thread.id),
      title: String(thread.title ?? ""),
      createdAt: String(thread.created_at),
      updatedAt: String(thread.updated_at),
    },
    ticket: ticketRow ? { publicNumber: String(ticketRow.public_number), status: String(ticketRow.status) } : null,
    messages,
  };
}

/** Threads of this user with a PostBus team reply they have not opened yet. */
export async function unreadCount(admin: SupabaseClient, tenant: TenantContext) {
  const { data, error } = await admin
    .from("sidekick_threads")
    .select("id, last_admin_reply_at, merchant_seen_at")
    .eq("organization_id", tenant.organizationId)
    .eq("created_by", tenant.userId)
    .not("last_admin_reply_at", "is", null);
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load unread replies.");
  return { unread: ((data ?? []) as Row[]).filter(isUnread).length };
}
