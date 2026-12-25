import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { AssistantMessageContent, PendingCardContent, UserMessageContent } from "@/modules/sidekick/messages";
import type { AskResult } from "@/modules/sidekick/run";
import { actionStates, ownedThread } from "@/modules/sidekick/threads";

/** How far back a repeated requestId is recognised. */
const LOOKBACK_MS = 24 * 60 * 60 * 1000;
/** A run older than this is dead: a little longer than the answer time limit in run.ts. */
export const RUNNING_MAX_MS = 80_000;

type Row = Record<string, unknown>;

export type FoundRequest =
  | { state: "none" }
  | { state: "running" }
  | { state: "failed"; threadId: string; messageId: string }
  | { state: "answered"; response: AskResult };

const LOAD_FAILED = "Could not load the conversation. Try again.";

/**
 * An earlier run of the same question. The browser sends one requestId per question and repeats it
 * when the connection drops, so a repeat finds the saved answer instead of asking again. A
 * requestId used by another member of the organization is not found.
 */
export async function findRequest(admin: SupabaseClient, tenant: TenantContext, requestId: string): Promise<FoundRequest> {
  const { data: question, error } = await admin
    .from("sidekick_messages")
    .select("id, thread_id, content")
    .eq("organization_id", tenant.organizationId)
    .eq("role", "user")
    .eq("content->>requestId", requestId)
    .gte("created_at", new Date(Date.now() - LOOKBACK_MS).toISOString())
    .limit(1)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, LOAD_FAILED);
  if (!question) return { state: "none" };
  const row = question as Row;
  const threadId = String(row.thread_id);
  await ownedThread(admin, tenant, threadId);

  const { data: replies, error: repliesError } = await admin
    .from("sidekick_messages")
    .select("role, content, tool_calls, created_at")
    .eq("organization_id", tenant.organizationId)
    .eq("thread_id", threadId)
    .eq("content->>requestId", requestId)
    .in("role", ["assistant", "action"])
    .order("created_at", { ascending: true });
  if (repliesError) throw new AppError(ERROR_CODES.JOB_FAILED, LOAD_FAILED);
  const rows = (replies ?? []) as Row[];
  const answer = rows.find((reply) => reply.role === "assistant");
  if (answer) {
    const cards = rows.filter((reply) => reply.role === "action").map((reply) => reply.content as PendingCardContent);
    const states = await actionStates(admin, tenant, cards.map((card) => card.actionId));
    const tools = (answer.tool_calls ?? []) as Array<{ name: string; ok: boolean }>;
    return {
      state: "answered",
      response: {
        threadId,
        answer: (answer.content as AssistantMessageContent).text,
        actions: cards.map(({ actionId, kind, preview }) => ({ actionId, kind, preview, expiresAt: states.get(actionId)?.expiresAt ?? null })),
        tools: tools.map(({ name, ok }) => ({ name, ok })),
      },
    };
  }

  const content = row.content as UserMessageContent;
  const startedAt = content.startedAt ? new Date(content.startedAt).getTime() : 0;
  if (!content.failedAt && Date.now() - startedAt < RUNNING_MAX_MS) return { state: "running" };
  return { state: "failed", threadId, messageId: String(row.id) };
}
