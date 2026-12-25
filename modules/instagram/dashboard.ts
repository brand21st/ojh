import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { getAiCreditsRemaining } from "@/modules/ai-credits/service";
import { getOrganizationEntitlements } from "@/modules/billing/entitlements";
import { effectiveAiState, setAiState } from "@/modules/instagram/chats";
import type { Card } from "@/modules/instagram/client";
import { loadConnection, type Connection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { buildCards } from "@/modules/instagram/products";
import { CARDS_LINE, HANDOVER_LINE, sendToCustomer, writeReply } from "@/modules/instagram/reply";
import type { AiState, SendStatus, Sender } from "@/modules/instagram/types";
import { DAY_CAP, freeRepliesLeft } from "@/modules/instagram/usage";

/** What the Instagram page reads and does. Every query names the workspace. */
const LIST_SIZE = 30;
/** Older messages are still in the Instagram app. */
const THREAD_SIZE = 200;
const MAX_TEXT_BYTES = 1000;
const TRIES_A_DAY = 20;
/** Longer than any send takes. After this the answer from Instagram is lost. */
const SEND_MS = 2 * 60_000;
const DAY_SECONDS = 24 * 60 * 60;
const INDIA_MS = 5.5 * 60 * 60_000;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const time = (value: string | null) => (value ? new Date(value).getTime() : 0);
const indiaDay = () => new Date(Date.now() + INDIA_MS).toISOString().slice(0, 10);
const notFound = () => new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "This chat was not found.");

// ---------------------------------------------------------------- chats

export const CHAT_FILTERS = ["all", "needs_you", "waiting"] as const;
export type ChatFilter = (typeof CHAT_FILTERS)[number];

export type ChatSummary = {
  id: string;
  name: string | null;
  username: string | null;
  aiState: AiState;
  windowOpen: boolean;
  lastMessageAt: string | null;
};
export type ChatListItem = ChatSummary & {
  /** The customer wrote last. */
  waiting: boolean;
  preview: { sender: Sender; text: string | null; media: string | null } | null;
};
export type ChatList = { items: ChatListItem[]; next: string | null };
export type ChatMessageView = {
  id: string;
  sender: Sender;
  text: string | null;
  media: string | null;
  cards: Array<Pick<Card, "title" | "subtitle" | "imageUrl">> | null;
  status: SendStatus;
  createdAt: string;
};
export type ChatDetail = ChatSummary & {
  /** False when the chat belongs to an account that was connected before. */
  current: boolean;
  messages: ChatMessageView[];
  hasOlder: boolean;
};

type ChatRow = {
  id: string;
  connection_id: string;
  username: string | null;
  name: string | null;
  ai_state: AiState;
  ai_state_at: string | null;
  last_seller_at: string | null;
  last_message_at: string | null;
  window_ends_at: string | null;
};
type ListRow = ChatRow & { preview_sender: Sender | null; preview_text: string | null; preview_media: string | null; waiting: boolean };

const summary = (row: ChatRow): ChatSummary => ({
  id: row.id,
  name: row.name,
  username: row.username,
  aiState: effectiveAiState(row, new Date()),
  windowOpen: time(row.window_ends_at) > Date.now(),
  lastMessageAt: row.last_message_at,
});

function readCursor(before: string | null) {
  if (!before) return { at: null, id: null };
  const [at, id] = before.split("~");
  if (!UUID.test(id ?? "") || Number.isNaN(Date.parse(at))) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Load the chats again.");
  return { at, id };
}

export async function listChats(admin: SupabaseClient, organizationId: string, input: { filter: ChatFilter; before: string | null }): Promise<ChatList> {
  const { at, id } = readCursor(input.before);
  const conn = await loadConnection(admin, organizationId);
  if (!conn) return { items: [], next: null };
  const rows = unwrap<ListRow[]>(
    "list the chats",
    await admin.rpc("instagram_list_chats", {
      p_org: organizationId,
      p_connection: conn.id,
      p_filter: input.filter,
      p_before: at,
      p_before_id: id,
      p_limit: LIST_SIZE + 1,
    })
  );
  const shown = rows.slice(0, LIST_SIZE);
  const last = shown.at(-1);
  return {
    items: shown.map((row) => ({
      ...summary(row),
      waiting: row.waiting,
      preview: row.preview_sender && { sender: row.preview_sender, text: row.preview_text, media: row.preview_media },
    })),
    // The time stays text: a Date would drop the microseconds and skip chats.
    next: rows.length > LIST_SIZE && last ? `${last.last_message_at}~${last.id}` : null,
  };
}

async function readChat(admin: SupabaseClient, organizationId: string, chatId: string): Promise<ChatRow> {
  if (!UUID.test(chatId)) throw notFound();
  const row = unwrap<ChatRow | null>(
    "read a chat",
    await admin
      .from("instagram_chats")
      .select("id, connection_id, username, name, ai_state, ai_state_at, last_seller_at, last_message_at, window_ends_at")
      .eq("organization_id", organizationId)
      .eq("id", chatId)
      .maybeSingle()
  );
  if (!row) throw notFound();
  return row;
}

type MessageRow = { id: string; sender: Sender; text: string | null; media: string | null; cards: Card[] | null; send_status: SendStatus; created_at: string };

export async function readThread(admin: SupabaseClient, organizationId: string, chatId: string): Promise<ChatDetail> {
  const chat = await readChat(admin, organizationId, chatId);
  const [conn, result] = await Promise.all([
    loadConnection(admin, organizationId),
    admin
      .from("instagram_messages")
      .select("id, sender, text, media, cards, send_status, created_at")
      .eq("organization_id", organizationId)
      .eq("chat_id", chatId)
      .order("created_at", { ascending: false })
      .limit(THREAD_SIZE + 1),
  ]);
  const rows = unwrap<MessageRow[]>("read the messages", result);
  return {
    ...summary(chat),
    current: conn?.id === chat.connection_id,
    messages: rows
      .slice(0, THREAD_SIZE)
      .reverse()
      .map((row) => ({
        id: row.id,
        sender: row.sender,
        text: row.text,
        media: row.media,
        // Without the link: a tap here would count as a customer's.
        cards: row.cards?.map(({ title, subtitle, imageUrl }) => ({ title, subtitle, imageUrl })) ?? null,
        status: row.send_status === "sending" && Date.now() - time(row.created_at) > SEND_MS ? "unknown" : row.send_status,
        createdAt: row.created_at,
      })),
    hasOlder: rows.length > THREAD_SIZE,
  };
}

const refuse = (message: string) => new AppError(ERROR_CODES.CONFLICT, message);

/**
 * Sends what the seller typed. The same `requestId` in a chat is sent once at most, also after a lost answer.
 * "sending" means that another request is sending it now, "unknown" that nobody can say whether it arrived.
 */
export async function sendSellerReply(
  admin: SupabaseClient,
  input: { organizationId: string; userId: string; chatId: string; text: string; requestId: string }
): Promise<{ status: SendStatus }> {
  const { organizationId, chatId, text } = input;
  if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "This message is too long for Instagram. Make it shorter, or send it in two parts.");
  }
  const chat = await readChat(admin, organizationId, chatId);
  const sendKey = `seller:${chatId}:${input.requestId}`;
  const earlier = async () =>
    unwrap<{ send_status: SendStatus } | null>(
      "find a send",
      await admin
        .from("instagram_messages")
        .select("send_status")
        .eq("organization_id", organizationId)
        .eq("send_key", sendKey)
        .in("send_status", ["sending", "sent", "unknown"])
        .maybeSingle()
    )?.send_status;
  const before = await earlier();
  if (before) return { status: before };

  const conn = await loadConnection(admin, organizationId);
  if (conn?.status !== "CONNECTED") throw refuse("Instagram must be reconnected before anyone can reply here.");
  if (conn.id !== chat.connection_id) throw refuse("This chat belongs to an Instagram account that is no longer connected.");
  if (time(chat.window_ends_at) <= Date.now()) {
    throw refuse("Instagram lets PostBus reply for 24 hours after the customer's last message. Reply in the Instagram app instead.");
  }
  if (time(conn.sendAfter) > Date.now()) {
    throw new AppError(ERROR_CODES.RATE_LIMITED, "Instagram asked us to slow down. This message was not sent. Try again in 5 minutes.");
  }
  const status = await sendToCustomer(admin, { conn, chatId, sender: "seller", sentBy: input.userId, text, cards: [], sendKey });
  // "unknown" is also the answer when the same request is being sent at this moment.
  return { status: status === "unknown" ? ((await earlier()) ?? status) : status };
}

/** Pausing does not weaken "Needs you": a pause ends by itself, that state does not. */
export async function changeAiState(admin: SupabaseClient, organizationId: string, chatId: string, state: "on" | "paused"): Promise<{ aiState: AiState }> {
  await readChat(admin, organizationId, chatId);
  if (state === "on") {
    await setAiState(admin, organizationId, chatId, state);
    return { aiState: state };
  }
  // One conditional change: the AI may hand the chat over at this very moment.
  const paused = unwrap<Array<{ id: string }>>(
    "pause the AI",
    await admin
      .from("instagram_chats")
      .update({ ai_state: "paused", ai_state_at: new Date().toISOString() })
      .eq("organization_id", organizationId)
      .eq("id", chatId)
      .in("ai_state", ["on", "paused"])
      .select("id")
  );
  return { aiState: paused.length ? "paused" : "needs_you" };
}

// ---------------------------------------------------------------- pause

async function stillTrue(admin: SupabaseClient, organizationId: string, reason: "credits" | "daily_cap"): Promise<boolean> {
  if (reason === "credits") {
    if ((await freeRepliesLeft(admin, organizationId)).left > 0) return false;
    return (await getAiCreditsRemaining(admin, organizationId)) < 1;
  }
  const sent = await admin
    .from("instagram_reply_usage")
    .select("key", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .eq("day", indiaDay())
    .eq("state", "sent");
  unwrap("count today's replies", sent);
  return (sent.count ?? 0) >= DAY_CAP;
}

/** Why AI replies stand still now. The saved reason changes only with the next message or the minute job, so it is checked here. */
export async function currentPause(admin: SupabaseClient, conn: Connection): Promise<Connection["pauseReason"]> {
  const { organizationId, pauseReason } = conn;
  try {
    if ((await getOrganizationEntitlements(admin, organizationId, { strict: true })).coverageEnded) return "plan";
    if (!pauseReason || pauseReason === "plan") return null;
    return (await stillTrue(admin, organizationId, pauseReason)) ? pauseReason : null;
  } catch (error) {
    logError("instagram.pause_not_checked", { organizationId, message: error instanceof Error ? error.message : "unknown" });
    return pauseReason;
  }
}

// ---------------------------------------------------------------- Try it

/** Not sharedRateLimit: when the database fails, that one counts per server, and each try costs PostBus an AI call. */
async function takeTry(admin: SupabaseClient, organizationId: string) {
  const { data, error } = await admin.rpc("hit_rate_limit", {
    p_key: `instagram_try:${organizationId}:${indiaDay()}`,
    p_limit: TRIES_A_DAY,
    p_window_seconds: DAY_SECONDS,
  });
  const row = (Array.isArray(data) ? data[0] : data) as { allowed: boolean } | null;
  if (error || !row) throw new Error(`Instagram: the Try it limit could not be checked (${error?.code ?? "no row"}).`);
  if (!row.allowed) throw new AppError(ERROR_CODES.RATE_LIMITED, `You have used today's ${TRIES_A_DAY} tries. Try again tomorrow.`);
}

export type TryResult = { text: string; cards: Card[]; handover: string | null };

/** The answer a new customer would get. Nothing is sent, saved or charged. */
export async function tryReply(admin: SupabaseClient, conn: Connection, question: string): Promise<TryResult> {
  const { organizationId } = conn;
  if ((await getOrganizationEntitlements(admin, organizationId, { strict: true })).coverageEnded) {
    throw refuse("Your PostBus plan has ended. Choose a plan to try the AI.");
  }
  await takeTry(admin, organizationId);
  const written = await writeReply(admin, { conn, history: [{ sender: "customer", text: question }], context: {}, disclose: true });
  const cards = written.cardIds.length ? await buildCards(admin, { organizationId, chatId: null, productIds: written.cardIds }) : [];
  // As in a real chat: the line that announces cards is not sent without them.
  if (!cards.length && written.text.endsWith(CARDS_LINE)) {
    return { text: `${written.text.slice(0, -CARDS_LINE.length)}${HANDOVER_LINE}`, cards, handover: "unsure" };
  }
  return { text: written.text, cards, handover: written.handover };
}
