import type { SupabaseClient } from "@supabase/supabase-js";
import { logInfo } from "@/lib/logger";
import { insertOnce } from "@/lib/supabase/insert-once";
import { InstagramError, getCustomer, type Card } from "@/modules/instagram/client";
import { loadToken, type Connection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import type { AiState, Sender } from "@/modules/instagram/types";
import type { IgEvent } from "@/modules/instagram/webhook";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Time for the customer to finish typing, so several quick messages get one answer. */
const REPLY_WAIT_SECONDS = 4;
/** Longer than any send takes. */
const SEND_MS = 2 * 60 * 1000;

type EventOf<K extends IgEvent["kind"]> = Extract<IgEvent, { kind: K }>;
type CustomerEvent = EventOf<"message"> | EventOf<"postback">;

type NewMessage = {
  chatId: string;
  sender: Sender;
  status: "received" | "sending" | "sent";
  at: Date;
  text: string | null;
  media?: string | null;
  cards?: Card[] | null;
  mid?: string;
  sentBy?: string | null;
};

/** Null when Instagram's message id was saved before; then nothing changes. */
async function saveMessage(admin: SupabaseClient, organizationId: string, message: NewMessage): Promise<string | null> {
  return unwrap(
    "save a message",
    await admin.rpc("instagram_save_message", {
      p_org: organizationId,
      p_chat: message.chatId,
      p_sender: message.sender,
      p_status: message.status,
      p_at: message.at.toISOString(),
      p_text: message.text,
      p_media: message.media ?? null,
      p_cards: message.cards ?? null,
      p_mid: message.mid ?? null,
      p_sent_by: message.sentBy ?? null,
      p_wait_seconds: REPLY_WAIT_SECONDS,
    })
  );
}

export async function findChat(admin: SupabaseClient, conn: Connection, igsid: string): Promise<string | null> {
  const row = unwrap<{ id: string } | null>(
    "find a chat",
    await admin
      .from("instagram_chats")
      .select("id")
      .eq("organization_id", conn.organizationId)
      .eq("connection_id", conn.id)
      .eq("customer_igsid", igsid)
      .maybeSingle()
  );
  return row?.id ?? null;
}

async function saveName(admin: SupabaseClient, conn: Connection, chatId: string, igsid: string) {
  try {
    const token = await loadToken(admin, conn.id);
    if (!token) return;
    const customer = await getCustomer(token, igsid);
    unwrap(
      "save a name",
      await admin.from("instagram_chats").update(customer).eq("organization_id", conn.organizationId).eq("id", chatId)
    );
  } catch (error) {
    // Instagram does not share every profile. The chat works without a name.
    logInfo("instagram.customer_name_missing", {
      connectionId: conn.id,
      kind: error instanceof InstagramError ? error.kind : "internal",
    });
  }
}

/** Saves the message in its chat, creating the chat first if needed. A new chat gets the customer's name, once. */
async function record(admin: SupabaseClient, conn: Connection, igsid: string, message: Omit<NewMessage, "chatId">) {
  let chatId = await findChat(admin, conn, igsid);
  let created = false;
  if (!chatId) {
    const { data, error } = await insertOnce(
      admin,
      "instagram_chats",
      { organization_id: conn.organizationId, connection_id: conn.id, customer_igsid: igsid },
      "connection_id,customer_igsid"
    );
    if (error && error.code !== "23505") unwrap("create a chat", { data, error });
    created = data !== null;
    chatId = data?.id ?? (await findChat(admin, conn, igsid));
  }
  if (!chatId) throw new Error("Instagram: the chat is missing.");
  await saveMessage(admin, conn.organizationId, { ...message, chatId });
  // Last, because Instagram can take 10 seconds and the message must not wait for it.
  if (created) await saveName(admin, conn, chatId, igsid);
  return { chatId };
}

/** Opens the 24-hour window and asks for a reply. The reply run decides whether AI may answer. */
export function recordCustomerMessage(admin: SupabaseClient, conn: Connection, event: CustomerEvent): Promise<{ chatId: string }> {
  const content =
    event.kind === "postback"
      ? { text: event.title || null, media: event.title ? null : "other" }
      : { text: event.text, media: event.mention ? "story_mention" : event.media };
  return record(admin, conn, event.igsid, { sender: "customer", status: "received", at: event.at, mid: event.mid, ...content });
}

/** A message the seller typed in the Instagram app. Pauses AI in that chat. */
export function recordSellerMessage(admin: SupabaseClient, conn: Connection, event: EventOf<"echo">): Promise<{ chatId: string }> {
  return record(admin, conn, event.igsid, {
    sender: "seller",
    status: "sent",
    at: event.at,
    mid: event.mid,
    text: event.text,
    media: event.text ? null : "other",
  });
}

export async function isKnownMessage(admin: SupabaseClient, conn: Connection, mid: string): Promise<boolean> {
  const row = unwrap(
    "find a message",
    await admin.from("instagram_messages").select("id").eq("organization_id", conn.organizationId).eq("ig_message_id", mid).maybeSingle()
  );
  return row !== null;
}

/** True while one of our own messages is on its way, so its Instagram id is not known yet. */
export async function isSending(admin: SupabaseClient, conn: Connection, chatId: string): Promise<boolean> {
  const rows = unwrap<unknown[]>(
    "find sends",
    await admin
      .from("instagram_messages")
      .select("id")
      .eq("organization_id", conn.organizationId)
      .eq("chat_id", chatId)
      .eq("send_status", "sending")
      .gt("created_at", new Date(Date.now() - SEND_MS).toISOString())
      .limit(1)
  );
  return rows.length > 0;
}

/**
 * An echo can show that a send without a clear answer did arrive. Without this, our own message would
 * count as the seller's and pause AI. Matches on the text, so it covers text messages only.
 */
export async function adoptOwnEcho(admin: SupabaseClient, conn: Connection, chatId: string, event: EventOf<"echo">): Promise<boolean> {
  if (!event.text) return false;
  const rows = unwrap<Array<{ id: string; text: string | null }>>(
    "find unclear sends",
    await admin
      .from("instagram_messages")
      .select("id, text")
      .eq("organization_id", conn.organizationId)
      .eq("chat_id", chatId)
      .in("send_status", ["sending", "unknown"])
      .is("ig_message_id", null)
      .gt("created_at", new Date(event.at.getTime() - SEND_MS).toISOString())
      .order("created_at", { ascending: false })
  );
  // Compared here, because a filter would put the text in a web address, and addresses end up in logs.
  const row = rows.find((item) => item.text === event.text);
  if (!row) return false;
  unwrap(
    "confirm a send",
    await admin
      .from("instagram_messages")
      .update({ send_status: "sent", ig_message_id: event.mid })
      .eq("organization_id", conn.organizationId)
      .eq("id", row.id)
  );
  return true;
}

type Content = { text: string | null; media: string | null };

/** Clears `reply_due_at` when every message since our last one was unsent. */
async function cancelEmptyReply(admin: SupabaseClient, organizationId: string, chatId: string) {
  const chat = unwrap<{ reply_due_at: string | null } | null>(
    "read a chat",
    await admin.from("instagram_chats").select("reply_due_at").eq("organization_id", organizationId).eq("id", chatId).maybeSingle()
  );
  if (!chat?.reply_due_at) return;
  const [answer] = unwrap<Array<{ created_at: string }>>(
    "find the last answer",
    await admin
      .from("instagram_messages")
      .select("created_at")
      .eq("organization_id", organizationId)
      .eq("chat_id", chatId)
      .in("send_status", ["sending", "sent", "unknown"])
      .order("created_at", { ascending: false })
      .limit(1)
  );
  let waiting = admin
    .from("instagram_messages")
    .select("text, media")
    .eq("organization_id", organizationId)
    .eq("chat_id", chatId)
    .eq("direction", "inbound");
  if (answer) waiting = waiting.gt("created_at", answer.created_at);
  const rows = unwrap<Content[]>("find waiting messages", await waiting);
  if (rows.some((row) => row.text !== null || row.media !== null)) return;
  unwrap(
    "cancel a reply",
    await admin
      .from("instagram_chats")
      .update({ reply_due_at: null })
      .eq("organization_id", organizationId)
      .eq("id", chatId)
      // A message that arrived since the read above has set a new time, which stays.
      .eq("reply_due_at", chat.reply_due_at)
  );
}

/** Removes what an unsent message said. The empty row stays, so the message is not saved again. */
export async function removeMessage(admin: SupabaseClient, conn: Connection, mid: string): Promise<void> {
  const row = unwrap<{ chat_id: string } | null>(
    "remove a message",
    await admin
      .from("instagram_messages")
      .update({ text: null, media: null, cards: null })
      .eq("organization_id", conn.organizationId)
      .eq("ig_message_id", mid)
      .select("chat_id")
      .maybeSingle()
  );
  if (row) await cancelEmptyReply(admin, conn.organizationId, row.chat_id);
}

/**
 * Call before every send. A seller's message pauses AI at once, even if the send then fails.
 * `chatId` must come from a row of the right workspace.
 */
export async function beginSend(
  admin: SupabaseClient,
  input: { chatId: string; sender: Sender; text: string | null; cards: Card[] | null; sentBy?: string | null }
): Promise<string> {
  const chat = unwrap<{ organization_id: string }>(
    "find a chat",
    await admin.from("instagram_chats").select("organization_id").eq("id", input.chatId).single()
  );
  const id = await saveMessage(admin, chat.organization_id, { ...input, status: "sending", at: new Date() });
  if (!id) throw new Error("Instagram: the message was not saved.");
  return id;
}

/** Changes only a message that is still being sent, so an answer that comes late or twice does nothing. */
export async function finishSend(
  admin: SupabaseClient,
  messageId: string,
  result: { igMessageId: string } | { failed: InstagramError }
): Promise<void> {
  const change =
    "failed" in result
      ? { send_status: result.failed.kind === "unknown" ? "unknown" : "failed" }
      : { send_status: "sent", ig_message_id: result.igMessageId };
  unwrap("finish a send", await admin.from("instagram_messages").update(change).eq("id", messageId).eq("send_status", "sending"));
}

/** `chatId` must come from a row of the right workspace. */
export async function setAiState(admin: SupabaseClient, chatId: string, state: AiState): Promise<void> {
  unwrap(
    "change who answers",
    await admin.from("instagram_chats").update({ ai_state: state, ai_state_at: new Date().toISOString() }).eq("id", chatId)
  );
}

/** Takes a row of instagram_chats. Use this and not `ai_state`: a pause ends by itself and the row does not change. */
export function effectiveAiState(
  chat: { ai_state: AiState; ai_state_at: string | Date; last_seller_at: string | Date | null },
  now: Date
): AiState {
  if (chat.ai_state !== "paused") return chat.ai_state;
  // Also counted from the pause itself: the seller may press Pause days after their last message.
  const since = Math.max(new Date(chat.ai_state_at).getTime(), chat.last_seller_at ? new Date(chat.last_seller_at).getTime() : 0);
  return now.getTime() - since >= DAY_MS ? "on" : "paused";
}
