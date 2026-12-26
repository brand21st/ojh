import type { SupabaseClient } from "@supabase/supabase-js";
import { logError, logInfo } from "@/lib/logger";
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
  sendKey?: string;
  answers?: string[];
  chargeable?: boolean;
};

/** Null when Instagram's message id or the send key was saved before; then nothing changes. */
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
      p_send_key: message.sendKey ?? null,
      p_answers: message.answers ?? null,
      p_chargeable: message.chargeable ?? false,
    })
  );
}

type FoundChat = { id: string; name: string | null; last_customer_at: string | null };

async function readChat(admin: SupabaseClient, conn: Connection, igsid: string): Promise<FoundChat | null> {
  return unwrap(
    "find a chat",
    await admin
      .from("instagram_chats")
      .select("id, name, last_customer_at")
      .eq("organization_id", conn.organizationId)
      .eq("connection_id", conn.id)
      .eq("customer_igsid", igsid)
      .maybeSingle()
  );
}

export async function findChat(admin: SupabaseClient, conn: Connection, igsid: string): Promise<string | null> {
  return (await readChat(admin, conn, igsid))?.id ?? null;
}

/** A campaign's DM made this chat, and the person writes for the first time. Only now does Instagram share the name. */
async function startedByCampaign(admin: SupabaseClient, conn: Connection, chat: FoundChat): Promise<boolean> {
  if (chat.name || chat.last_customer_at) return false;
  const rows = unwrap<unknown[]>(
    "find a campaign's message",
    await admin.from("instagram_messages").select("id").eq("organization_id", conn.organizationId).eq("chat_id", chat.id).eq("sender", "rule").limit(1)
  );
  return rows.length > 0;
}

async function saveName(admin: SupabaseClient, conn: Connection, chatId: string, igsid: string) {
  try {
    const token = await loadToken(admin, conn.id);
    if (!token) return;
    // What Instagram leaves out must not erase the username that came with a comment.
    const customer = Object.fromEntries(Object.entries(await getCustomer(token, igsid)).filter(([, value]) => value));
    if (!Object.keys(customer).length) return;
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

/** Saves the message in its chat, creating the chat first if needed. A new chat gets the customer's name, once: one that a campaign made, when the customer first writes. */
async function record(admin: SupabaseClient, conn: Connection, igsid: string, message: Omit<NewMessage, "chatId">) {
  const chat = await readChat(admin, conn, igsid);
  let chatId = chat?.id ?? null;
  let nameless = chat !== null && message.sender === "customer" && (await startedByCampaign(admin, conn, chat));
  if (!chatId) {
    const { data, error } = await insertOnce(
      admin,
      "instagram_chats",
      { organization_id: conn.organizationId, connection_id: conn.id, customer_igsid: igsid },
      "connection_id,customer_igsid"
    );
    if (error && error.code !== "23505") unwrap("create a chat", { data, error });
    nameless = data !== null;
    chatId = data?.id ?? (await findChat(admin, conn, igsid));
  }
  if (!chatId) throw new Error("Instagram: the chat is missing.");
  await saveMessage(admin, conn.organizationId, { ...message, chatId });
  if (message.sender === "customer") await markAnswers(admin, conn.organizationId, chatId);
  // Last, because Instagram can take 10 seconds and the message must not wait for it.
  if (nameless) await saveName(admin, conn, chatId, igsid);
  return { chatId };
}

/** Never throws: the message is saved, and the next one in this chat marks what this one could not. */
async function markAnswers(admin: SupabaseClient, organizationId: string, chatId: string) {
  const mark = async () => unwrap("mark a campaign's answer", await admin.rpc("instagram_mark_answers", { p_org: organizationId, p_chat: chatId }));
  try {
    // Twice, because many people write only once.
    await mark().catch(mark);
  } catch (error) {
    logError("instagram.answer_not_marked", { organizationId, chatId, message: error instanceof Error ? error.message : "unknown" });
  }
}

/** Opens the 24-hour window and asks for a reply. The reply run decides whether AI may answer. */
export async function recordCustomerMessage(admin: SupabaseClient, conn: Connection, event: CustomerEvent): Promise<{ chatId: string }> {
  const content =
    event.kind === "postback"
      ? { text: event.title || null, media: event.title ? null : "other" }
      : { text: event.text, media: event.mention ? "story_mention" : event.media };
  const chat = await record(admin, conn, event.igsid, { sender: "customer", status: "received", at: event.at, mid: event.mid, ...content });
  if (event.kind === "message" && event.mentionUrl) await saveMentionUrl(admin, conn, event.mid, event.mentionUrl);
  return chat;
}

/** Apart from the message, which is saved once: a crash in between is repaired when the event is taken again. */
async function saveMentionUrl(admin: SupabaseClient, conn: Connection, mid: string, url: string) {
  unwrap(
    "save the link of a mention",
    await admin
      .from("instagram_messages")
      .update({ mention_url: url })
      .eq("organization_id", conn.organizationId)
      .eq("ig_message_id", mid)
      // Not when it was unsent meanwhile.
      .eq("media", "story_mention")
  );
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

// ---------------------------------------------------------------- campaign messages

/**
 * Saves a campaign's DM in the person's chat, and the result of its send, in one step. The worker that sent it and the
 * echo both call this, in any order. `at` is when it was sent. Returns the chat, or null when the send is gone.
 */
export async function finishCampaignSend(
  admin: SupabaseClient,
  organizationId: string,
  sendId: string,
  dm: { status: "sent" | "unknown"; person: string; text: string; at: Date; mid?: string; username?: string }
): Promise<string | null> {
  return unwrap(
    "finish a campaign send",
    await admin.rpc("instagram_finish_campaign_send", {
      p_org: organizationId,
      p_send: sendId,
      p_status: dm.status,
      p_person: dm.person,
      p_text: dm.text,
      p_at: dm.at.toISOString(),
      p_mid: dm.mid ?? null,
      p_username: dm.username || null,
    })
  );
}

const CLICK_LINK = /\/ig\/([A-Za-z0-9_-]{16})(?![A-Za-z0-9_-])/g;

/**
 * True when this echo is a campaign's DM: the link in it belongs to one send only. It proves that the DM arrived, also when
 * Instagram's answer never came. Works without a chat, because the first DM to a person comes before one. A send that is
 * finished has its message, so the same words then come from a seller who copied them.
 */
export async function adoptCampaignEcho(admin: SupabaseClient, conn: Connection, event: EventOf<"echo">): Promise<boolean> {
  const codes = [...(event.text ?? "").matchAll(CLICK_LINK)].map(([, code]) => code);
  if (!event.text || !codes.length) return false;
  const clicks = unwrap<Array<{ campaign_send_id: string | null }>>(
    "find the links of an echo",
    await admin.from("instagram_clicks").select("campaign_send_id").eq("organization_id", conn.organizationId).in("code", codes)
  );
  const sendIds = clicks.flatMap(({ campaign_send_id: id }) => id ?? []);
  if (!sendIds.length) return false;
  const [send] = unwrap<Array<{ id: string }>>(
    "find the campaign send of an echo",
    await admin
      .from("instagram_campaign_sends")
      .select("id")
      .eq("organization_id", conn.organizationId)
      .eq("connection_id", conn.id)
      .in("id", sendIds)
      .in("state", ["sending", "unknown"])
      .gt("created_at", new Date(event.at.getTime() - SEND_MS).toISOString())
  );
  if (!send) return false;
  await finishCampaignSend(admin, conn.organizationId, send.id, { status: "sent", person: event.igsid, text: event.text, at: event.at, mid: event.mid });
  return true;
}

/** True while this account sends a campaign's DM. Its person may have no chat yet, so `isSending` cannot see it. */
export async function isCampaignSending(admin: SupabaseClient, conn: Connection): Promise<boolean> {
  const rows = unwrap<unknown[]>(
    "find campaign sends",
    await admin
      .from("instagram_campaign_sends")
      .select("id")
      .eq("organization_id", conn.organizationId)
      .eq("connection_id", conn.id)
      .eq("state", "sending")
      .gt("created_at", new Date(Date.now() - SEND_MS).toISOString())
      .limit(1)
  );
  return rows.length > 0;
}

/** A link sent within this time of a campaign's DM belongs to that campaign. */
const CAMPAIGN_MS = 7 * DAY_MS;

export type CampaignSend = { id: string; campaignId: string; mediaId: string; productIds: string[] };

/** The chat's newest campaign DM of the last 7 days that arrived, or may have, with the products it named. */
export async function currentCampaignSend(admin: SupabaseClient, organizationId: string, chatId: string, now: Date): Promise<CampaignSend | null> {
  const [send] = unwrap<Array<{ id: string; campaign_id: string; media_id: string }>>(
    "find the current campaign send",
    await admin
      .from("instagram_campaign_sends")
      .select("id, campaign_id, media_id")
      .eq("organization_id", organizationId)
      .eq("chat_id", chatId)
      .in("state", ["sent", "unknown"])
      .gt("created_at", new Date(now.getTime() - CAMPAIGN_MS).toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
  );
  if (!send) return null;
  const clicks = unwrap<Array<{ product_id: string | null }>>(
    "read the products of a campaign send",
    await admin
      .from("instagram_clicks")
      .select("product_id")
      .eq("organization_id", organizationId)
      .eq("campaign_send_id", send.id)
      // The links the AI sent later have a chat. Those of the DM were made before there was one.
      .is("chat_id", null)
      .order("created_at", { ascending: true })
  );
  return { id: send.id, campaignId: send.campaign_id, mediaId: send.media_id, productIds: [...new Set(clicks.flatMap(({ product_id: id }) => id ?? []))] };
}

// ---------------------------------------------------------------- replies that are due

type Row = { id: string; direction: "inbound" | "outbound"; text: string | null; media: string | null; send_status: string; answers: string[] | null };

/**
 * Clears `reply_due_at` when no message it was set for still waits: each was unsent, has an answer, or is `handledId`.
 * A mention alone is not a question, so it does not wait.
 */
export async function stopWaiting(admin: SupabaseClient, organizationId: string, chatId: string, handledId?: string): Promise<void> {
  const chat = unwrap<{ reply_due_at: string | null; reply_since: string | null } | null>(
    "read a chat",
    await admin
      .from("instagram_chats")
      .select("reply_due_at, reply_since")
      .eq("organization_id", organizationId)
      .eq("id", chatId)
      .maybeSingle()
  );
  if (!chat?.reply_due_at || !chat.reply_since) return;
  const rows = unwrap<Row[]>(
    "find waiting messages",
    await admin
      .from("instagram_messages")
      .select("id, direction, text, media, send_status, answers")
      .eq("organization_id", organizationId)
      .eq("chat_id", chatId)
      .gte("created_at", chat.reply_since)
  );
  const answered = new Set([handledId, ...rows.flatMap((row) => (row.send_status === "failed" ? [] : (row.answers ?? [])))]);
  const waits = (row: Row) => row.direction === "inbound" && !answered.has(row.id) && (row.text !== null || (row.media !== null && row.media !== "story_mention"));
  if (rows.some(waits)) return;
  unwrap(
    "cancel a reply",
    await admin
      .from("instagram_chats")
      .update({ reply_due_at: null })
      .eq("organization_id", organizationId)
      .eq("id", chatId)
      // A message that arrived since the read above has set a new time, which stays.
      .eq("reply_due_at", chat.reply_due_at)
      // A reply run that lets go of the chat moves this back to an older question, which still waits.
      .eq("reply_since", chat.reply_since)
  );
}

/** Has the reply run look at a message from `since`, unless a run has it already. It decides itself whether to answer. */
export async function askForReply(admin: SupabaseClient, organizationId: string, chatId: string, since: string): Promise<void> {
  unwrap(
    "ask for a reply",
    await admin.rpc("instagram_ask_reply", { p_org: organizationId, p_chat: chatId, p_since: since, p_at: new Date().toISOString() })
  );
}

// ---------------------------------------------------------------- unsent messages

/** Removes what an unsent message said. The empty row stays, so the message is not saved again. */
export async function removeMessage(admin: SupabaseClient, conn: Connection, mid: string): Promise<void> {
  const row = unwrap<{ chat_id: string } | null>(
    "remove a message",
    await admin
      .from("instagram_messages")
      .update({ text: null, media: null, cards: null, mention_url: null })
      .eq("organization_id", conn.organizationId)
      .eq("ig_message_id", mid)
      .select("chat_id")
      .maybeSingle()
  );
  if (row) await stopWaiting(admin, conn.organizationId, row.chat_id);
}

type NewSend = { organizationId: string; chatId: string; sender: Sender; text: string | null; cards: Card[] | null; sentBy?: string | null };

/** Like `beginSend`, but null when a message with this key, or another answer to one of `answers`, was sent, or may have been. Then do not send. */
export function beginSendOnce(admin: SupabaseClient, input: NewSend & { sendKey: string; answers?: string[]; chargeable?: boolean }): Promise<string | null> {
  return saveMessage(admin, input.organizationId, { ...input, status: "sending", at: new Date() });
}

/** Call before every send. A seller's message pauses AI at once, even if the send then fails. Throws if the chat is not this workspace's. */
export async function beginSend(admin: SupabaseClient, input: NewSend): Promise<string> {
  const id = await saveMessage(admin, input.organizationId, { ...input, status: "sending", at: new Date() });
  if (!id) throw new Error("Instagram: the message was not saved.");
  return id;
}

/** Changes only a message that is still being sent, so an answer that comes late or twice does nothing. */
export async function finishSend(
  admin: SupabaseClient,
  organizationId: string,
  messageId: string,
  result: { igMessageId: string } | { failed: InstagramError }
): Promise<void> {
  const change =
    "failed" in result
      ? { send_status: result.failed.kind === "unknown" ? "unknown" : "failed" }
      : { send_status: "sent", ig_message_id: result.igMessageId };
  unwrap(
    "finish a send",
    await admin
      .from("instagram_messages")
      .update(change)
      .eq("organization_id", organizationId)
      .eq("id", messageId)
      .eq("send_status", "sending")
  );
}

export async function setAiState(admin: SupabaseClient, organizationId: string, chatId: string, state: AiState): Promise<void> {
  unwrap(
    "change who answers",
    await admin
      .from("instagram_chats")
      .update({ ai_state: state, ai_state_at: new Date().toISOString() })
      .eq("organization_id", organizationId)
      .eq("id", chatId)
  );
}

/** Takes a row of instagram_chats. Use this and not `ai_state`: a pause ends by itself and the row does not change. */
export function effectiveAiState(
  chat: { ai_state: AiState; ai_state_at: string | Date | null; last_seller_at: string | Date | null },
  now: Date
): AiState {
  if (chat.ai_state !== "paused") return chat.ai_state;
  // Also counted from the pause itself: the seller may press Pause days after their last message.
  const since = Math.max(...[chat.ai_state_at, chat.last_seller_at].map((time) => (time ? new Date(time).getTime() : 0)));
  return now.getTime() - since >= DAY_MS ? "on" : "paused";
}
