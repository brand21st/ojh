import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { fetchAll } from "@/lib/supabase/fetch-all";
import { getAddonCatalogRow } from "@/modules/addons/catalog";
import { AI_ACCOUNTANT_SLUG } from "@/modules/addons/constants";
import { getAddonEntitlement } from "@/modules/addons/entitlements";
import { openRouterFetch, runAgentLoop, type ChatFetch, type ChatMessage } from "@/modules/agent-core/loop";
import { ASSISTANT_TOOLS, type AccountantToolContext } from "@/modules/ai-accountant/assistant/tools";
import { fiscalYearPeriod, istDate } from "@/modules/ai-accountant/period";
import { DEFAULT_OPENROUTER_MODEL, getPlatformOpenRouterConfig } from "@/modules/openrouter/platform-config";

export type { ChatFetch } from "@/modules/agent-core/loop";

const METRIC = "assistant_questions";
const MAX_TOOL_ROUNDS = 4;
const HISTORY_MESSAGES = 10;
const accountantFetch = openRouterFetch("PostBus AI Accountant");

export const askSchema = z.object({
  question: z.string().trim().min(3).max(1000),
  threadId: z.string().uuid().optional(),
});

export function systemPrompt(today: string, fiscalStartMonth: number) {
  const fy = fiscalYearPeriod(today, fiscalStartMonth);
  return [
    "You are the PostBus AI Accountant for an Indian e-commerce merchant who ships with India Post.",
    `Today is ${today} (IST). The current financial year is ${fy.label} (${fy.from} to ${fy.to}).`,
    "Answer only from tool results. Call tools to get figures; never estimate, invent or extrapolate totals, GST payable, profit or savings.",
    "Amounts in tool results are integer paise unless a field says rupees; show money as ₹ with Indian digit grouping (e.g. ₹1,23,456.78).",
    "If a result has completeness INCOMPLETE or a status of NEEDS_REVIEW, say the figure is not verified and name what is missing.",
    "COD outstanding means not matched to an uploaded India Post payment report; it may already be in the bank.",
    "GST figures are drafts, not filed returns. Do not give legal or tax-filing advice; suggest confirming with a chartered accountant for filing decisions.",
    "If the question is not about this merchant's books, say you can only help with their PostBus accounts.",
    "Be concise: a direct answer first, then up to five short bullet points.",
  ].join("\n");
}

/** Atomic per-period quota; returns the usage row to refund if the answer fails. */
async function consumeQuestion(supabase: SupabaseClient, organizationId: string) {
  const [entitlement, catalog] = await Promise.all([
    getAddonEntitlement(supabase, organizationId),
    getAddonCatalogRow(supabase, AI_ACCOUNTANT_SLUG),
  ]);
  const limit = Number(catalog?.included_assistant_questions ?? 0);
  const { data, error } = await supabase.rpc("consume_addon_question", {
    p_org: organizationId,
    p_slug: AI_ACCOUNTANT_SLUG,
    p_metric: METRIC,
    p_period_start: entitlement?.current_period_start ?? null,
    p_limit: limit,
  });
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not check your assistant quota.");
  const row = (Array.isArray(data) ? data[0] : data) as { usage_id: string | null; used: number; remaining: number } | null;
  if (!row?.usage_id) {
    throw new AppError(ERROR_CODES.RATE_LIMITED, "You have used all included AI Accountant questions for this billing period.");
  }
  return { usageId: row.usage_id, included: limit, used: row.used, remaining: row.remaining };
}

export async function remainingAssistantQuota(supabase: SupabaseClient, organizationId: string) {
  const [entitlement, catalog] = await Promise.all([
    getAddonEntitlement(supabase, organizationId),
    getAddonCatalogRow(supabase, AI_ACCOUNTANT_SLUG),
  ]);
  const included = Number(catalog?.included_assistant_questions ?? 0);
  const events = await fetchAll<{ quantity: number | null }>((from, to) =>
    supabase
      .from("addon_usage_events")
      .select("quantity")
      .eq("organization_id", organizationId)
      .eq("addon_slug", AI_ACCOUNTANT_SLUG)
      .eq("metric", METRIC)
      .gte("created_at", entitlement?.current_period_start ?? new Date(0).toISOString())
      .order("id")
      .range(from, to)
  );
  const used = events.reduce((sum, row) => sum + Number(row.quantity ?? 0), 0);
  return { included, used, remaining: Math.max(0, included - used) };
}

function assertRead(error: { message: string } | null) {
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load your conversation. Please try again.");
}

async function threadHistory(supabase: SupabaseClient, organizationId: string, threadId: string): Promise<ChatMessage[]> {
  const { data: thread, error: threadError } = await supabase
    .from("ai_accountant_threads")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("id", threadId)
    .maybeSingle();
  assertRead(threadError);
  if (!thread) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Conversation not found.");
  const { data, error } = await supabase
    .from("ai_accountant_messages")
    .select("role, content")
    .eq("organization_id", organizationId)
    .eq("thread_id", threadId)
    .in("role", ["user", "assistant"])
    .order("created_at", { ascending: false })
    .limit(HISTORY_MESSAGES);
  assertRead(error);
  return (data ?? [])
    .reverse()
    .map((row) => ({ role: row.role as "user" | "assistant", content: String((row.content as { text?: string })?.text ?? "") }))
    .filter((m) => m.content);
}

export async function askAiAccountant(
  supabase: SupabaseClient,
  input: { organizationId: string; userId: string; raw: unknown; chat?: ChatFetch }
) {
  const { organizationId } = input;
  const body = askSchema.parse(input.raw);
  const config = await getPlatformOpenRouterConfig();
  if (!config.enabled || !config.apiKey) {
    throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "The accounting assistant is not configured.");
  }
  const history = body.threadId ? await threadHistory(supabase, organizationId, body.threadId) : [];
  // Read before the question is counted, so a failure here does not cost one.
  const { data: settings, error: settingsError } = await supabase
    .from("accounting_settings")
    .select("fiscal_year_start_month")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (settingsError) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not load your accounting settings. Please try again.");
  const quota = await consumeQuestion(supabase, organizationId);

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(istDate(), Number(settings?.fiscal_year_start_month ?? 4)) },
    ...history,
    { role: "user", content: body.question },
  ];
  const model = config.model || DEFAULT_OPENROUTER_MODEL;
  let result: Awaited<ReturnType<typeof runAgentLoop<AccountantToolContext>>>;
  try {
    result = await runAgentLoop<AccountantToolContext>({
      messages,
      tools: ASSISTANT_TOOLS,
      ctx: { supabase, organizationId },
      model,
      apiKey: config.apiKey,
      chat: input.chat ?? accountantFetch,
      maxRounds: MAX_TOOL_ROUNDS,
    });
  } catch (error) {
    await supabase.from("addon_usage_events").delete().eq("organization_id", organizationId).eq("id", quota.usageId);
    logError("ai_accountant.assistant_failed", { organizationId, message: error instanceof Error ? error.message : "unknown" });
    throw new AppError(ERROR_CODES.PROVIDER_ERROR, "The accounting assistant is temporarily unavailable. Your question was not counted.");
  }
  const { answer, toolLog, tokensIn, tokensOut } = result;

  let threadId = body.threadId ?? null;
  if (!threadId) {
    const { data } = await supabase
      .from("ai_accountant_threads")
      .insert({ organization_id: organizationId, title: body.question.slice(0, 80), created_by: input.userId })
      .select("id")
      .single();
    threadId = (data?.id as string | undefined) ?? null;
  } else {
    await supabase.from("ai_accountant_threads").update({ updated_at: new Date().toISOString() }).eq("organization_id", organizationId).eq("id", threadId);
  }
  if (threadId) {
    await supabase.from("ai_accountant_messages").insert([
      { organization_id: organizationId, thread_id: threadId, role: "user", content: { text: body.question } },
      {
        organization_id: organizationId,
        thread_id: threadId,
        role: "assistant",
        content: { text: answer },
        tool_calls: toolLog.map(({ name, arguments: args, ok, error }) => ({ name, arguments: args, ok, error })),
        model,
        tokens_in: tokensIn,
        tokens_out: tokensOut,
      },
    ]);
  }
  return {
    threadId,
    answer,
    tools: toolLog.map(({ name, arguments: args, ok }) => ({ name, arguments: args, ok })),
    quota: { included: quota.included, used: quota.used, remaining: quota.remaining },
  };
}

export async function listThreads(supabase: SupabaseClient, organizationId: string) {
  const { data, error } = await supabase
    .from("ai_accountant_threads")
    .select("id, title, created_at, updated_at")
    .eq("organization_id", organizationId)
    .order("updated_at", { ascending: false })
    .limit(50);
  assertRead(error);
  return { threads: data ?? [] };
}

export async function getThread(supabase: SupabaseClient, organizationId: string, threadId: string) {
  const { data: thread, error: threadError } = await supabase
    .from("ai_accountant_threads")
    .select("id, title, created_at")
    .eq("organization_id", organizationId)
    .eq("id", threadId)
    .maybeSingle();
  assertRead(threadError);
  if (!thread) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Conversation not found.");
  const { data: messages, error: messagesError } = await supabase
    .from("ai_accountant_messages")
    .select("id, role, content, tool_calls, created_at")
    .eq("organization_id", organizationId)
    .eq("thread_id", threadId)
    .in("role", ["user", "assistant"])
    .order("created_at", { ascending: true })
    .limit(200);
  assertRead(messagesError);
  return { thread, messages: messages ?? [] };
}
