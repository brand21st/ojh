import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import {
  adoptCampaignEcho,
  adoptOwnEcho,
  findChat,
  isCampaignSending,
  isKnownMessage,
  isSending,
  recordCustomerMessage,
  recordSellerMessage,
  removeMessage,
} from "@/modules/instagram/chats";
import { handleComment } from "@/modules/instagram/comments";
import { loadConnection, type Connection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { handleStoryMessage } from "@/modules/instagram/stories";
import { eventKey, type IgEvent } from "@/modules/instagram/webhook";

const ECHO_RETRY_MS = 20_000;
/** A comment that comes back after so many tries is only closed. See instagram_claim_events_by_kind. */
const MAX_TRIES = 5;

/** A row this worker holds. It belongs to nobody else until `run_after`, 2 minutes after the claim. */
export type ClaimedEvent = {
  id: string;
  organization_id: string;
  connection_id: string;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
  run_after: string;
  created_at: string;
};

/** Takes due events for this worker. Pass each one to `processClaimedEvent`, never to `processEvent`. */
export async function claimEvents(admin: SupabaseClient, input: { limit: number; id?: string }): Promise<ClaimedEvent[]> {
  return unwrap("claim events", await admin.rpc("instagram_claim_events", { p_limit: input.limit, p_id: input.id ?? null }));
}

/** The same, but only comments, or only what is not a comment. */
export async function claimEventsByKind(admin: SupabaseClient, input: { limit: number; comments: boolean }): Promise<ClaimedEvent[]> {
  return unwrap("claim events", await admin.rpc("instagram_claim_events_by_kind", { p_limit: input.limit, p_comments: input.comments }));
}

/** Lets go of an event, unless another worker has taken it since. */
async function release(admin: SupabaseClient, event: ClaimedEvent, change: Record<string, unknown>) {
  unwrap(
    "release an event",
    await admin
      .from("instagram_events")
      .update(change)
      .eq("organization_id", event.organization_id)
      .eq("id", event.id)
      .eq("status", "working")
      .eq("run_after", event.run_after)
  );
}

/** Removes an unsent message from its chat and from the saved event that brought it. */
async function forget(admin: SupabaseClient, conn: Connection, mid: string) {
  await removeMessage(admin, conn, mid);
  for (const kind of ["message", "echo"] as const) {
    const events = () => admin.from("instagram_events");
    const key = eventKey(conn.igUserId, kind, mid);
    const saved = unwrap<{ payload: Record<string, unknown> } | null>(
      "find an event",
      await events().select("payload").eq("organization_id", conn.organizationId).eq("dedupe_key", key).maybeSingle()
    );
    if (!saved || (saved.payload.text == null && saved.payload.mentionUrl == null)) continue;
    unwrap(
      "clear an event",
      await events().update({ payload: { ...saved.payload, text: null, ...(saved.payload.mentionUrl ? { mentionUrl: null } : {}) } }).eq("organization_id", conn.organizationId).eq("dedupe_key", key)
    );
  }
}

/**
 * Meta may send "unsent" before the message itself. Checked after the message is saved: an unsend that
 * arrives later than this check finds the saved message and removes it.
 */
async function forgetIfUnsent(admin: SupabaseClient, conn: Connection, mid: string) {
  const unsent = unwrap(
    "find an unsend",
    await admin
      .from("instagram_events")
      .select("id")
      .eq("organization_id", conn.organizationId)
      .eq("dedupe_key", eventKey(conn.igUserId, "deleted", mid))
      .maybeSingle()
  );
  if (unsent) await forget(admin, conn, mid);
}

/** Every message the account sends comes back as an echo: ours, and those the seller types in the Instagram app. */
async function handleEcho(admin: SupabaseClient, conn: Connection, event: Extract<IgEvent, { kind: "echo" }>): Promise<"done" | "later"> {
  if (await isKnownMessage(admin, conn, event.mid)) return "done";
  if (await adoptCampaignEcho(admin, conn, event)) return "done";
  const chatId = await findChat(admin, conn, event.igsid);
  if (chatId) {
    if (await isSending(admin, conn, chatId)) return "later";
    if (await adoptOwnEcho(admin, conn, chatId, event)) return "done";
  } else if (await isCampaignSending(admin, conn)) return "later";
  await recordSellerMessage(admin, conn, event);
  return "done";
}

/**
 * Every step may run twice: a crash can come after the work and before the event is marked done.
 * A customer's message gives the chat that now waits for a reply. "later" and "until" have the event taken again.
 */
async function handle(admin: SupabaseClient, conn: Connection, event: IgEvent, arrivedAt: Date, giveUp: boolean): Promise<"done" | "later" | { until: Date } | { chatId: string }> {
  switch (event.kind) {
    case "message":
    case "postback": {
      const chat = await recordCustomerMessage(admin, conn, event);
      await forgetIfUnsent(admin, conn, event.mid);
      if (event.kind === "message" && (event.story || event.mention)) {
        const result = await handleStoryMessage(admin, conn, event, chat.chatId);
        if (typeof result === "object") return result;
      }
      // Also after a story's own answer: an earlier question can still wait.
      return chat;
    }
    case "echo": {
      const result = await handleEcho(admin, conn, event);
      if (result === "done") await forgetIfUnsent(admin, conn, event.mid);
      return result;
    }
    case "deleted":
      await forget(admin, conn, event.mid);
      return "done";
    case "comment":
      return handleComment(admin, conn, event, arrivedAt, giveUp);
  }
}

/**
 * Never throws. A failed event stays claimed and can be taken again after 2 minutes, 5 times in all. A comment then comes
 * back once more, to save that it failed.
 * Returns the chat in which a customer wrote, for `runDueReply`.
 */
export async function processClaimedEvent(admin: SupabaseClient, row: ClaimedEvent): Promise<string | null> {
  try {
    const conn = await loadConnection(admin, row.organization_id);
    if (!conn || conn.id !== row.connection_id || conn.status === "DISCONNECTED") {
      // Disconnected since the event was saved, so what it says is dropped too.
      await release(admin, row, { status: "done", payload: {} });
      return null;
    }
    const event = { ...row.payload, at: new Date(String(row.payload.at)) } as IgEvent;
    const result = await handle(admin, conn, event, new Date(row.created_at), row.attempts > MAX_TRIES);
    if (result === "later" || (typeof result === "object" && "until" in result)) {
      // Waiting is not a failure, so it does not use up an attempt.
      await release(admin, row, {
        status: "new",
        attempts: row.attempts - 1,
        run_after: (result === "later" ? new Date(Date.now() + ECHO_RETRY_MS) : result.until).toISOString(),
      });
      return null;
    }
    await release(admin, row, { status: "done" });
    return typeof result === "object" ? result.chatId : null;
  } catch (error) {
    logError("instagram.event_failed", {
      eventId: row.id,
      kind: row.kind,
      attempt: row.attempts,
      message: error instanceof Error ? error.message : "unknown",
    });
    return null;
  }
}

/** Claims this one event and processes it. Does nothing when it is done, not due, or held by another worker. */
export async function processEvent(admin: SupabaseClient, eventId: string): Promise<string | null> {
  const [event] = await claimEvents(admin, { limit: 1, id: eventId });
  return event ? processClaimedEvent(admin, event) : null;
}
