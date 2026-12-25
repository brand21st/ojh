import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { ACTION_TOOLS } from "@/modules/sidekick/actions/propose";
import type { createPendingAction } from "@/modules/sidekick/actions/store";
import { pageContextSchema } from "@/modules/sidekick/context";
import type { PendingCardContent, UserMessageContent } from "@/modules/sidekick/messages";
import { createThread, reopenTicket, type AskedAction } from "@/modules/sidekick/run";
import { ownedThread } from "@/modules/sidekick/threads";

export const proposeTicketSchema = z.object({
  threadId: z.string().uuid().optional(),
  summary: z.string().trim().min(10).max(1000),
  page: pageContextSchema,
});

const SAVE_FAILED = "Could not prepare the ticket. Try again.";

async function lastQuestion(admin: SupabaseClient, tenant: TenantContext, threadId: string) {
  const { data, error } = await admin
    .from("sidekick_messages")
    .select("content")
    .eq("organization_id", tenant.organizationId)
    .eq("thread_id", threadId)
    .eq("role", "user")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, SAVE_FAILED);
  return (data as { content: UserMessageContent } | null)?.content.text.trim() ?? null;
}

/**
 * The support-ticket card without the AI, so "Talk to PostBus team" works while the AI is down.
 * Like create_support_ticket it only proposes: the ticket is created when the merchant confirms.
 */
export async function proposeTicket(
  clients: { supabase: SupabaseClient; admin: SupabaseClient },
  tenant: TenantContext,
  raw: unknown
): Promise<{ threadId: string; actions: AskedAction[] }> {
  const { supabase, admin } = clients;
  const body = proposeTicketSchema.parse(raw);
  if (body.threadId) await ownedThread(admin, tenant, body.threadId);
  const threadId = body.threadId ?? (await createThread(admin, tenant, body.summary));

  const now = Date.now();
  const repeated = body.threadId ? (await lastQuestion(admin, tenant, threadId)) === body.summary : false;
  if (!repeated) {
    const content: UserMessageContent = { text: body.summary };
    const { error } = await admin.from("sidekick_messages").insert({
      organization_id: tenant.organizationId,
      thread_id: threadId,
      role: "user",
      content,
      page_context: body.page,
      created_at: new Date(now).toISOString(),
    });
    if (error) throw new AppError(ERROR_CODES.JOB_FAILED, SAVE_FAILED);
  }
  // A chat has one ticket: the message above reaches the team through it.
  if (body.threadId) await reopenTicket(admin, tenant, threadId);

  const ctx = { supabase, admin, tenant, threadId, page: body.page };
  // AgentToolDef.run is typed unknown; this tool returns createPendingAction's result.
  const { actionId, preview, expiresAt } = (await ACTION_TOOLS.create_support_ticket.run(ctx, {
    summary: body.summary,
  })) as Awaited<ReturnType<typeof createPendingAction>>;
  const card: PendingCardContent = { actionId, kind: "create_ticket", status: "pending", preview };
  const { error } = await admin.from("sidekick_messages").insert({
    organization_id: tenant.organizationId,
    thread_id: threadId,
    role: "action",
    content: card,
    created_at: new Date(now + 1).toISOString(),
  });
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, SAVE_FAILED);
  return { threadId, actions: [{ actionId, kind: "create_ticket", preview, expiresAt }] };
}
