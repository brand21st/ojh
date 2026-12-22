import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { istDate } from "@/lib/dashboard/manifests";
import { openRouterFetch, runAgentLoop, type ChatFetch, type ChatMessage, type ToolLogEntry } from "@/modules/agent-core/loop";
import { DEFAULT_OPENROUTER_MODEL, getPlatformOpenRouterConfig } from "@/modules/openrouter/platform-config";
import { ACTION_TOOLS } from "@/modules/sidekick/actions/propose";
import type { ActionKind, ActionPreview } from "@/modules/sidekick/actions/store";
import { pageContextSchema, type SidekickCtx } from "@/modules/sidekick/context";
import { helpForPrompt } from "@/modules/sidekick/help";
import type { AssistantMessageContent, PendingCardContent, UserMessageContent } from "@/modules/sidekick/messages";
import { pageContextMessage, sidekickSystemPrompt } from "@/modules/sidekick/prompt";
import { ownedThread, threadHistory } from "@/modules/sidekick/threads";
import { READ_TOOLS } from "@/modules/sidekick/tools/read";

export type { ChatFetch } from "@/modules/agent-core/loop";

const MAX_TOOL_ROUNDS = 4;
const TITLE_CHARS = 80;
export const PROVIDER_UNAVAILABLE = "Sidekick is temporarily unavailable. Try again, or tap Talk to PostBus team.";
const sidekickFetch = openRouterFetch("PostBus Sidekick");

export const askSidekickSchema = z.object({
  question: z.string().trim().min(2).max(1000),
  threadId: z.string().uuid().optional(),
  page: pageContextSchema,
});

/** Which pending-action kind each proposal tool creates. */
const ACTION_TOOL_KINDS: Record<keyof typeof ACTION_TOOLS, ActionKind> = {
  propose_retry_bookings: "retry_bookings",
  propose_book_ready_orders: "book_ready_orders",
  propose_fix_order_address: "fix_order_address",
  propose_wallet_recharge: "wallet_recharge",
  create_support_ticket: "create_ticket",
};

/** expiresAt: sidekick_pending_actions.expires_at, so the card expires when the action does. */
export type AskedAction = { actionId: string; kind: ActionKind; preview: ActionPreview; expiresAt: string | null };

type Clients = { supabase: SupabaseClient; admin: SupabaseClient };

/** Cards for the proposals made in this run: action tools whose result is { actionId, preview }. */
function collectActions(toolLog: ToolLogEntry[]): AskedAction[] {
  const actions: AskedAction[] = [];
  const seen = new Set<string>();
  for (const entry of toolLog) {
    if (!entry.ok || !entry.result || !Object.prototype.hasOwnProperty.call(ACTION_TOOL_KINDS, entry.name)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(entry.result);
    } catch {
      logError("sidekick.action_result_unparsed", { tool: entry.name });
      continue;
    }
    const value = parsed as { actionId?: unknown; preview?: unknown; expiresAt?: unknown } | null;
    if (!value || typeof value.actionId !== "string" || !value.preview || typeof value.preview !== "object") continue;
    if (seen.has(value.actionId)) continue;
    seen.add(value.actionId);
    actions.push({
      actionId: value.actionId,
      kind: ACTION_TOOL_KINDS[entry.name as keyof typeof ACTION_TOOL_KINDS],
      preview: value.preview as ActionPreview,
      expiresAt: typeof value.expiresAt === "string" ? value.expiresAt : null,
    });
  }
  return actions;
}

async function createThread(admin: SupabaseClient, tenant: TenantContext, question: string) {
  const { data, error } = await admin
    .from("sidekick_threads")
    .insert({ organization_id: tenant.organizationId, created_by: tenant.userId, title: question.slice(0, TITLE_CHARS) })
    .select("id")
    .single();
  if (error || !data) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not start the conversation. Try again.");
  return String((data as { id: string }).id);
}

/**
 * A merchant message in a ticketed thread puts the ticket back in the PostBus team's queue:
 * 'waiting_merchant' or 'resolved' becomes 'open'. A failure is logged, never shown to the merchant.
 */
async function reopenTicket(admin: SupabaseClient, tenant: TenantContext, threadId: string) {
  const { error } = await admin
    .from("sidekick_tickets")
    .update({ status: "open", resolved_at: null, updated_at: new Date().toISOString() })
    .eq("thread_id", threadId)
    .eq("organization_id", tenant.organizationId)
    .in("status", ["waiting_merchant", "resolved"]);
  if (error) logError("sidekick.ticket_reopen_failed", { threadId, message: error.message });
}

/**
 * Answers one merchant question. The user message is saved before the model runs and kept when
 * the provider fails; the assistant answer and any proposal cards are saved only on success.
 * Sidekick is free: no quota, credits or wallet charge. sidekick_* writes use the service role,
 * always with the tenant's org and user; merchant data is read through `supabase` (RLS).
 */
export async function askSidekick(clients: Clients, tenant: TenantContext, raw: unknown, chat?: ChatFetch) {
  const { supabase, admin } = clients;
  const body = askSidekickSchema.parse(raw);
  const config = await getPlatformOpenRouterConfig();
  if (!config.enabled || !config.apiKey) {
    throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Sidekick is not configured yet.");
  }

  let history: ChatMessage[] = [];
  let threadId: string;
  if (body.threadId) {
    await ownedThread(admin, tenant, body.threadId);
    threadId = body.threadId;
    history = await threadHistory(admin, tenant, threadId);
  } else {
    threadId = await createThread(admin, tenant, body.question);
  }

  // created_at comes from the app clock for the question, answer and cards alike, so their
  // order never depends on clock skew between the app and the database.
  const askedAt = Date.now();
  const userContent: UserMessageContent = { text: body.question };
  const { error: userError } = await admin.from("sidekick_messages").insert({
    organization_id: tenant.organizationId,
    thread_id: threadId,
    role: "user",
    content: userContent,
    page_context: body.page,
    created_at: new Date(askedAt).toISOString(),
  });
  if (userError) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not save your question. Try again.");
  if (body.threadId) await reopenTicket(admin, tenant, threadId);

  const model = config.model || DEFAULT_OPENROUTER_MODEL;
  const ctx: SidekickCtx = { supabase, admin, tenant, threadId, page: body.page };
  let result: Awaited<ReturnType<typeof runAgentLoop<SidekickCtx>>>;
  try {
    const system = sidekickSystemPrompt({ today: istDate(), tenant, help: await helpForPrompt() });
    result = await runAgentLoop<SidekickCtx>({
      messages: [
        { role: "system", content: system },
        ...history,
        { role: "user", content: pageContextMessage(body.page) },
        { role: "user", content: body.question },
      ],
      tools: { ...READ_TOOLS, ...ACTION_TOOLS },
      ctx,
      model,
      apiKey: config.apiKey,
      chat: chat ?? sidekickFetch,
      maxRounds: MAX_TOOL_ROUNDS,
    });
  } catch (error) {
    logError("sidekick.ask_failed", {
      organizationId: tenant.organizationId,
      threadId,
      message: error instanceof Error ? error.message : "unknown",
    });
    throw new AppError(ERROR_CODES.PROVIDER_ERROR, PROVIDER_UNAVAILABLE);
  }

  const { answer, toolLog, tokensIn, tokensOut } = result;
  const actions = collectActions(toolLog);
  // One insert shares one transaction time, so created_at is set explicitly to keep the answer
  // after the question and before its cards when the thread is read back in created_at order.
  const base = Math.max(Date.now(), askedAt + 1);
  const answerContent: AssistantMessageContent = { text: answer };
  const rows = [
    {
      organization_id: tenant.organizationId,
      thread_id: threadId,
      role: "assistant",
      content: answerContent,
      tool_calls: toolLog.map(({ name, arguments: args, ok, error }) => ({ name, arguments: args, ok, error })),
      page_context: body.page,
      model,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
      created_at: new Date(base).toISOString(),
    },
    ...actions.map((action, index) => {
      const card: PendingCardContent = { actionId: action.actionId, kind: action.kind, status: "pending", preview: action.preview };
      return {
        organization_id: tenant.organizationId,
        thread_id: threadId,
        role: "action",
        content: card,
        created_at: new Date(base + index + 1).toISOString(),
      };
    }),
  ];
  const { error: saveError } = await admin.from("sidekick_messages").insert(rows);
  if (saveError) logError("sidekick.answer_save_failed", { threadId, message: saveError.message });
  await admin
    .from("sidekick_threads")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", threadId)
    .eq("organization_id", tenant.organizationId)
    .eq("created_by", tenant.userId);

  return {
    threadId,
    answer,
    actions,
    tools: toolLog.map(({ name, ok }) => ({ name, ok })),
  };
}
