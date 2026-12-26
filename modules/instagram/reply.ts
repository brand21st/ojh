import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logError, logInfo } from "@/lib/logger";
import { OpenRouterError, openRouterFetch, runAgentLoop, type ChatFetch } from "@/modules/agent-core/loop";
import { resilientChat } from "@/modules/agent-core/resilient-chat";
import { beginSend, beginSendOnce, currentCampaignSend, effectiveAiState, finishSend, type CampaignSend } from "@/modules/instagram/chats";
import { InstagramError, sendCards, sendText, type Card } from "@/modules/instagram/client";
import { loadConnection, loadToken, markReconnectNeeded, type Connection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { isInstagramOpenForOrg } from "@/modules/instagram/flags";
import { buildCards, storeReady } from "@/modules/instagram/products";
import { chatMessages, disclosureLine, replySystemPrompt, type HistoryMessage, type ReplyContext } from "@/modules/instagram/prompt";
import { AllowedFacts, checkReply, fitBytes, maskPersonal } from "@/modules/instagram/safety";
import {
  REPLY_TOOLS,
  campaignContext,
  checkCodesAndLinks,
  freeDeliveryOffer,
  learn,
  learnFreeDelivery,
  loadDelivery,
  loadOffers,
  type HANDOVER_REASONS,
  type ReplyCtx,
} from "@/modules/instagram/tools";
import type { AiState, SendStatus, Sender } from "@/modules/instagram/types";
import { reserveReply, settleReply } from "@/modules/instagram/usage";
import { getPlatformOpenRouterConfig } from "@/modules/openrouter/platform-config";
import { sidekickModels } from "@/modules/sidekick/models";

export const HANDOVER_LINE = "I'll ask the shop to reply here.";
export const CARDS_LINE = "Here are the details from our store:";
export const PHOTO_LINE = "I can't open photos or voice notes yet. Please type the product name and I'll find it for you.";

const AI_BUDGET_MS = 45_000;
const TOOL_ROUNDS = 3;
const HISTORY = 20;
/** More than one answer ever needs, so an old message is seen to be waiting even in a busy chat. */
const READ_MESSAGES = 60;
/** Longer than a whole run: thinking, two sends and the queries around them. */
const LOCK_SECONDS = 150;
const MAX_WAIT_MS = 6_000;
/** New messages during an answer start another one. The minute job goes on after this many. */
const MAX_PASSES = 5;
/** After this many answers thrown away in a row, the next one is sent although the customer wrote on. */
const MAX_DISCARDS = 2;
/** AI runs in one chat in 24 hours, sent or not. */
const MAX_AI_RUNS = 60;
/** After each slow-down in a row the account waits longer. */
const SLOW_DOWN_MINUTES = [5, 10, 20, 40, 60];
const RETRY_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const QUIET_MS = 7 * DAY_MS;
/** Chats of one webhook request that are answered side by side. */
const AT_ONCE = 5;

const instagramFetch = openRouterFetch("PostBus Instagram");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const time = (value: string | null) => (value ? new Date(value).getTime() : 0);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "unknown");

// ---------------------------------------------------------------- writing

type HandoverReason = (typeof HANDOVER_REASONS)[number] | "ai_unavailable" | "store_closed" | "unsure" | "chat_cap" | "ai_runs" | "not_sent";

export type Written = {
  text: string;
  cardIds: string[];
  handover: string | null;
  tokensIn: number;
  tokensOut: number;
  /** Empty when no AI wrote this. Such an answer is not charged. */
  model: string;
};

/** Bold and heading marks show as they are in Instagram. */
const plain = (text: string) => text.replace(/\*\*|__|^#{1,4} /gm, "").trim();

/**
 * Writes an answer and sends nothing. `history` is oldest first and ends with the messages to answer.
 * The text is final: it starts with the disclosure line when `disclose` is set, and has passed the price check.
 * `campaign` is the DM this chat came from, if any.
 */
export async function writeReply(
  admin: SupabaseClient,
  input: { conn: Connection; history: HistoryMessage[]; context: ReplyContext; campaign?: CampaignSend | null; chat?: ChatFetch; disclose?: boolean }
): Promise<Written> {
  const { conn, history } = input;
  const { organizationId } = conn;
  const store = await storeReady(admin, organizationId);
  const opening = input.disclose ? `${disclosureLine(store.ok ? store.storeName : shopName(conn))}\n` : "";
  let used = { tokensIn: 0, tokensOut: 0, model: "" };
  const handOver = (handover: HandoverReason): Written => ({ text: `${opening}${HANDOVER_LINE}`, cardIds: [], handover, ...used });
  // Every product link would open "not found".
  if (!store.ok) return handOver("store_closed");
  const config = await getPlatformOpenRouterConfig();
  if (!config.enabled || !config.apiKey) return handOver("ai_unavailable");

  const [offers, delivery] = await Promise.all([loadOffers(admin, organizationId, conn.couponIds), loadDelivery(admin, organizationId)]);
  const ctx: ReplyCtx = { admin, organizationId, workspace: store.workspace, offers, facts: new AllowedFacts(), known: [], asked: [], cardIds: [], handover: null };
  const freeDelivery = freeDeliveryOffer(delivery);
  learn(ctx, store.storeName, conn.shopFacts, ...offers.map(({ text }) => text));
  learnFreeDelivery(ctx, freeDelivery, delivery);
  for (const { sender, text } of history) {
    if (sender !== "customer" || !text) continue;
    ctx.facts.addCustomerText(maskPersonal(text));
    ctx.asked!.push(text);
  }
  const about = input.campaign ? await campaignContext(ctx, conn.id, input.campaign) : {};

  const deadlineAt = Date.now() + AI_BUDGET_MS;
  const models = sidekickModels();
  let answer: string;
  try {
    const result = await runAgentLoop<ReplyCtx>({
      messages: [
        {
          role: "system",
          content: replySystemPrompt({
            storeName: store.storeName,
            tone: conn.tone,
            shopFacts: conn.shopFacts,
            offers: [...offers.map(({ text }) => text), ...(freeDelivery ? [freeDelivery] : [])],
            campaign: Object.keys(about).length ? { products: "products" in about } : null,
          }),
        },
        ...chatMessages(history, { ...input.context, ...about }),
      ],
      tools: REPLY_TOOLS,
      ctx,
      model: models[0],
      apiKey: config.apiKey,
      chat: resilientChat({
        chat: input.chat ?? instagramFetch,
        models,
        deadlineAt,
        onFailure: (failure) => logError("instagram.ai_call_failed", { organizationId, ...failure }),
      }),
      maxRounds: TOOL_ROUNDS,
      temperature: 0.3,
      deadlineAt,
      retryEmpty: true,
    });
    answer = plain(result.answer);
    used = { tokensIn: result.tokensIn, tokensOut: result.tokensOut, model: result.model };
  } catch (error) {
    logError("instagram.ai_failed", { organizationId, kind: error instanceof OpenRouterError ? error.kind : "no_answer" });
    return handOver((ctx.handover?.reason as HandoverReason | undefined) ?? "ai_unavailable");
  }
  if (ctx.handover) return handOver(ctx.handover.reason as HandoverReason);

  const text = fitBytes(`${opening}${answer}`);
  const amounts = checkReply(text, ctx.facts);
  const refused = amounts.ok ? checkCodesAndLinks(text, ctx) : amounts;
  if (answer && refused.ok) return { text, cardIds: ctx.cardIds, handover: null, ...used };
  logInfo("instagram.reply_guarded", { organizationId, found: refused.ok ? "empty" : refused.found });
  return ctx.cardIds.length ? { text: `${opening}${CARDS_LINE}`, cardIds: ctx.cardIds, handover: null, ...used } : handOver("unsure");
}

const shopName = (conn: Connection) => (conn.username ? `@${conn.username}` : "this shop");

/** The disclosure line for an answer without AI. */
async function openingLine(admin: SupabaseClient, conn: Connection) {
  const store = await storeReady(admin, conn.organizationId);
  return `${disclosureLine(store.ok ? store.storeName : shopName(conn))}\n`;
}

// ---------------------------------------------------------------- sending

type Outgoing = { organizationId: string; chatId: string; sender: Sender; sentBy?: string | null; text: string | null; cards: Card[] | null; sendKey?: string; answers?: string[]; chargeable?: boolean };

/** The message sent with this key, unless Instagram refused it. */
export async function findSend(admin: SupabaseClient, organizationId: string, sendKey: string) {
  return unwrap<{ send_status: SendStatus; chargeable: boolean } | null>(
    "find a send",
    await admin
      .from("instagram_messages")
      .select("send_status, chargeable")
      .eq("organization_id", organizationId)
      .eq("send_key", sendKey)
      .in("send_status", ["sending", "sent", "unknown"])
      .maybeSingle()
  );
}

/** What a rate limit slows down, and where its wait and the slow-downs in a row are saved. A busy post must not stop the chats. */
const LANES = {
  chats: { after: "send_after", count: "slow_downs" },
  comments: { after: "comments_after", count: "comment_slow_downs" },
} as const;
type Lane = keyof typeof LANES;

/** Several chats can be refused at the same moment. That is one slow-down, so it counts once. */
async function slowDown(admin: SupabaseClient, conn: Connection, lane: Lane) {
  const { after, count } = LANES[lane];
  const row = unwrap<Record<string, string | number | null>>(
    "read the slow-downs",
    await admin.from("instagram_connections").select(`${after}, ${count}`).eq("organization_id", conn.organizationId).eq("id", conn.id).single()
  );
  if (time(row[after] as string | null) > Date.now()) return;
  const before = Number(row[count]);
  const minutes = SLOW_DOWN_MINUTES[Math.min(before, SLOW_DOWN_MINUTES.length - 1)];
  unwrap(
    "slow down",
    await admin
      .from("instagram_connections")
      .update({ [after]: new Date(Date.now() + minutes * 60_000).toISOString(), [count]: before + 1 })
      .eq("organization_id", conn.organizationId)
      .eq("id", conn.id)
      .eq(count, before)
  );
}

/** A send went through after the wait, so the next slow-down starts at 5 minutes again. */
export async function endSlowDown(admin: SupabaseClient, conn: Connection, lane: Lane = "chats") {
  const { after, count } = LANES[lane];
  unwrap(
    "end the slow-downs",
    await admin
      .from("instagram_connections")
      .update({ [count]: 0 })
      .eq("organization_id", conn.organizationId)
      .eq("id", conn.id)
      .gt(count, 0)
      .lt(after, new Date().toISOString())
  );
}

/** What a refusal means for the whole account. */
export async function reactTo(admin: SupabaseClient, conn: Connection, token: string, error: InstagramError, lane: Lane = "chats") {
  if (error.kind === "rate_limit") await slowDown(admin, conn, lane);
  // A login that finished in the meantime brought another token, which still works.
  if (error.kind === "auth" && (await loadToken(admin, conn.id)) === token) await markReconnectNeeded(admin, conn.id);
}

/** Throws only before Instagram is asked, so an error means that nothing was sent. */
async function deliver(admin: SupabaseClient, conn: Connection, token: string, to: string, message: Outgoing): Promise<SendStatus> {
  const { organizationId, sendKey } = message;
  const id = sendKey ? await beginSendOnce(admin, { ...message, sendKey }) : await beginSend(admin, message);
  if (!id) {
    const before = await findSend(admin, organizationId, sendKey!);
    // Nothing went out under this key: another answer to one of these messages was first. The caller looks again later.
    if (!before && message.answers) throw new Error("Instagram: a message has an answer already.");
    return before?.send_status === "sent" ? "sent" : "unknown";
  }
  let result: { igMessageId: string } | { failed: InstagramError };
  try {
    const { messageId } = message.cards
      ? await sendCards(token, conn.igUserId, to, message.cards)
      : await sendText(token, conn.igUserId, { igsid: to }, message.text ?? "");
    result = { igMessageId: messageId };
  } catch (error) {
    result = { failed: error instanceof InstagramError ? error : new InstagramError("The send broke off.", "unknown") };
  }
  try {
    await finishSend(admin, organizationId, id, result);
    if ("failed" in result) {
      logError("instagram.send_failed", { organizationId, connectionId: conn.id, kind: result.failed.kind, code: result.failed.code });
      await reactTo(admin, conn, token, result.failed);
    } else await endSlowDown(admin, conn);
  } catch (error) {
    logError("instagram.send_not_saved", { organizationId, messageId: id, message: messageOf(error) });
  }
  if (!("failed" in result)) return "sent";
  return result.failed.kind === "unknown" ? "unknown" : "failed";
}

/**
 * The only way a direct message leaves. Text first, then cards as a second message. The answer is about the
 * text: once it is sent, cards that fail change nothing. "failed" means Instagram surely did not deliver it.
 * With a `sendKey` the same message goes out once at most, also when two runs or a crash repeat the call.
 * Slows the account down after a rate limit, and marks "Reconnect needed" when access is gone.
 * `answers` and `chargeable` are saved with the text, so that a run after a crash knows them.
 */
export async function sendToCustomer(
  admin: SupabaseClient,
  input: { conn: Connection; chatId: string; sender: Sender; text: string; cards: Card[]; sentBy?: string | null; sendKey?: string; answers?: string[]; chargeable?: boolean }
): Promise<SendStatus> {
  const { conn, chatId, sender, sentBy, sendKey, text, cards } = input;
  const { organizationId } = conn;
  const read = async () =>
    unwrap<{ customer_igsid: string; window_ends_at: string | null; ai_state: AiState; last_seller_at: string | null } | null>(
      "read a chat",
      await admin
        .from("instagram_chats")
        .select("customer_igsid, window_ends_at, ai_state, last_seller_at")
        .eq("organization_id", organizationId)
        .eq("connection_id", conn.id)
        .eq("id", chatId)
        .maybeSingle()
    );
  const chat = await read();
  if (!chat) throw new Error("Instagram: the chat is not in this workspace.");
  const token = await loadToken(admin, conn.id);
  if (!token || time(chat.window_ends_at) <= Date.now()) return "failed";
  const base = { organizationId, chatId, sender, sentBy };
  const status = await deliver(admin, conn, token, chat.customer_igsid, { ...base, text, cards: null, sendKey, answers: input.answers, chargeable: input.chargeable });
  if (status !== "sent" || !cards.length) return status;
  try {
    // The text can take 10 seconds. The seller's own text changes both, so a seller's cards need only the window.
    const now = await read();
    const taken = sender !== "seller" && (now?.ai_state !== chat.ai_state || time(now.last_seller_at) !== time(chat.last_seller_at));
    if (!now || taken || time(now.window_ends_at) <= Date.now()) return status;
    await deliver(admin, conn, token, chat.customer_igsid, { ...base, text: null, cards, sendKey: sendKey && `${sendKey}:cards` });
  } catch (error) {
    logError("instagram.cards_not_sent", { organizationId, chatId, message: messageOf(error) });
  }
  return status;
}

// ---------------------------------------------------------------- the reply run

export type ReplyResult = "sent" | "handed_over" | "skipped" | "not_due" | "failed";

type Chat = {
  id: string;
  organization_id: string;
  connection_id: string;
  username: string | null;
  ai_state: AiState;
  ai_state_at: string | null;
  window_ends_at: string | null;
  last_seller_at: string | null;
  reply_due_at: string | null;
  reply_since: string | null;
  reply_lock_until: string | null;
  disclosed_at: string | null;
  reply_discards: number;
  context: ReplyContext | null;
};
const CHAT_COLUMNS =
  "id, organization_id, connection_id, username, ai_state, ai_state_at, window_ends_at, last_seller_at, reply_due_at, reply_since, reply_lock_until, disclosed_at, reply_discards, context";

type Message = HistoryMessage & { id: string; direction: "inbound" | "outbound"; send_status: SendStatus; answers: string[] | null; created_at: string };

/** A chat this run holds. `lock` tells this run from a later one. `since` is the oldest message it has to answer. */
type Held = { chat: Chat; lock: string; since: string; crashed: boolean };

/** The first read of a run has only the chat's id. Every read after it names the workspace too. */
async function readChat(admin: SupabaseClient, chatId: string, organizationId?: string): Promise<Chat | null> {
  let query = admin.from("instagram_chats").select(CHAT_COLUMNS).eq("id", chatId);
  if (organizationId) query = query.eq("organization_id", organizationId);
  return unwrap("read a chat", await query.maybeSingle());
}

/** Oldest first. Times are kept as text: a Date would drop the microseconds. */
async function readMessages(admin: SupabaseClient, chat: Chat): Promise<Message[]> {
  const rows = unwrap<Message[]>(
    "read the messages",
    await admin
      .from("instagram_messages")
      .select("id, direction, sender, text, media, cards, send_status, answers, created_at")
      .eq("organization_id", chat.organization_id)
      .eq("chat_id", chat.id)
      .order("created_at", { ascending: false })
      .limit(READ_MESSAGES)
  );
  return rows.reverse();
}

/** The customer messages that these answer, or may have answered. */
const coveredBy = (messages: Message[]) => new Set(messages.flatMap(({ send_status: status, answers }) => (status === "failed" ? [] : (answers ?? []))));
/** An unsent message has nothing left. */
const hasContent = (message: HistoryMessage) => Boolean(message.text || message.media || message.cards?.length);
const earlier = (a: string, b: string) => (time(b) < time(a) ? b : a);

/** Waits for the customer to finish typing, then takes the chat. Null when there is nothing to do or another run has it. */
async function claim(admin: SupabaseClient, chatId: string): Promise<Held | null> {
  const stopAt = Date.now() + MAX_WAIT_MS;
  for (;;) {
    const chat = await readChat(admin, chatId);
    if (!chat?.reply_since) return null;
    const { organization_id: organizationId, reply_due_at: due, reply_lock_until: lock } = chat;
    if (time(lock) > Date.now()) return null;
    if (!due) {
      if (!lock) return null;
      // The run that held it died. Its messages still wait, unless its answer went out: that is checked later.
      unwrap(
        "take up a reply again",
        await admin
          .from("instagram_chats")
          .update({ reply_due_at: new Date(Date.now() - RETRY_MS).toISOString() })
          .eq("organization_id", organizationId)
          .eq("id", chatId)
          .is("reply_due_at", null)
          .eq("reply_lock_until", lock)
      );
      continue;
    }
    const wait = time(due) - Date.now();
    if (wait > 0) {
      if (Date.now() + wait > stopAt) return null;
      await sleep(wait);
      continue;
    }
    if (unwrap<boolean>("take a chat", await admin.rpc("instagram_claim_reply", { p_chat: chatId, p_lock_seconds: LOCK_SECONDS }))) {
      const now = await readChat(admin, chatId, organizationId);
      if (!now?.reply_lock_until) return null;
      // A message that came in since the first read has moved reply_since past the ones before it.
      return { chat: now, lock: now.reply_lock_until, since: earlier(chat.reply_since, now.reply_since ?? chat.reply_since), crashed: lock !== null };
    }
    // Another run was first, or the database's clock is slightly behind ours.
    if (Date.now() + 250 > stopAt) return null;
    await sleep(250);
  }
}

/** Only while this run still holds the chat. */
async function release(admin: SupabaseClient, { chat, lock }: Held) {
  unwrap(
    "let go of a chat",
    await admin
      .from("instagram_chats")
      .update({ reply_lock_until: null })
      .eq("organization_id", chat.organization_id)
      .eq("id", chat.id)
      .eq("reply_lock_until", lock)
  );
}

/** Lets go, and has the same messages answered at `at`, or sooner when a new one came in. */
async function askAgain(admin: SupabaseClient, held: Held, at: number, discards = held.chat.reply_discards) {
  const { chat, lock, since } = held;
  const change = (values: Partial<Chat>) =>
    admin.from("instagram_chats").update(values).eq("organization_id", chat.organization_id).eq("id", chat.id).eq("reply_lock_until", lock);
  unwrap("ask for a reply again", await change({ reply_due_at: new Date(at).toISOString(), reply_since: since }).is("reply_due_at", null));
  if (discards !== chat.reply_discards) unwrap("count a discarded answer", await change({ reply_discards: discards }));
  // A new message has set its own time. The older ones must be answered with it.
  unwrap("keep older messages waiting", await change({ reply_since: since }).gt("reply_since", since));
  await release(admin, held);
}

/** The same for a repeated run over the same messages, unsent ones included. New for any other set. */
function replyKey(chatId: string, waiting: Message[]) {
  const ids = waiting.map(({ id }) => id).sort().join();
  return `${chatId}:${createHash("sha256").update(ids).digest("hex").slice(0, 32)}`;
}

/** A send whose result nobody knows is never repeated, so only the seller can look. At most one notice a day per chat. Never throws. */
export async function tellUnclear(admin: SupabaseClient, organizationId: string, chatId: string, what = "the AI's reply"): Promise<void> {
  const type = "instagram.check_chat";
  try {
    const told = unwrap<unknown[]>(
      "find the notice",
      await admin
        .from("notifications")
        .select("id")
        .eq("organization_id", organizationId)
        .eq("type", type)
        .eq("entity_id", chatId)
        .gt("created_at", new Date(Date.now() - DAY_MS).toISOString())
        .limit(1)
    );
    if (told.length) return;
    unwrap(
      "tell the seller",
      await admin.from("notifications").insert({
        organization_id: organizationId,
        type,
        title: "Check a chat on Instagram",
        body: `Check this chat: we could not confirm ${what}.`,
        entity_type: "instagram_chat",
        entity_id: chatId,
      })
    );
  } catch (error) {
    logError("instagram.unclear_notice_failed", { organizationId, chatId, message: messageOf(error) });
  }
}

/**
 * Finishes what an earlier run of this chat left open: charges it if its answer went out, else gives the reply
 * back. This run holds the chat, so an open reservation or an unfinished AI send belongs to a run that died.
 * Returns the keys that could not be settled now. One of them must not stop the chat.
 */
async function finishEarlierRun(admin: SupabaseClient, { chat }: Held): Promise<Set<string>> {
  const organizationId = chat.organization_id;
  const broken = unwrap<Array<{ id: string }>>(
    "find broken sends",
    await admin
      .from("instagram_messages")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("chat_id", chat.id)
      .eq("sender", "ai")
      .eq("send_status", "sending")
  );
  // First, so that a crash in here cannot lose it.
  if (broken.length) await tellUnclear(admin, organizationId, chat.id);
  for (const { id } of broken) await finishSend(admin, organizationId, id, { failed: new InstagramError("The send broke off.", "unknown") });
  const open = unwrap<Array<{ key: string }>>(
    "find open replies",
    await admin.from("instagram_reply_usage").select("key").eq("organization_id", organizationId).eq("chat_id", chat.id).eq("state", "reserved")
  );
  const stuck = new Set<string>();
  for (const { key } of open) {
    const message = await findSend(admin, organizationId, key);
    if (message?.send_status === "unknown") await tellUnclear(admin, organizationId, chat.id);
    if (!(await settle(admin, { organizationId, key, sent: message?.send_status === "sent" && message.chargeable }))) stuck.add(key);
  }
  return stuck;
}

/** Whether this account may send automatic messages of this kind. The plan is checked apart, and for AI replies also what pays for them. */
export function isSwitchedOn(conn: Connection | null, connectionId: string, kind: "aiOn" | "commentsOn" | "storiesOn"): conn is Connection {
  return conn?.id === connectionId && conn.status === "CONNECTED" && conn[kind] && isInstagramOpenForOrg(conn.organizationId);
}

/** Why no automatic message may go out now, or null. */
function blocked(conn: Connection | null, chat: Chat, asked: Message[]): "stop" | null {
  const now = new Date();
  if (!isSwitchedOn(conn, chat.connection_id, "aiOn") || effectiveAiState(chat, now) !== "on" || time(chat.window_ends_at) <= now.getTime()) return "stop";
  // The seller answered, and then turned AI back on.
  return time(chat.last_seller_at) > time(asked[asked.length - 1].created_at) ? "stop" : null;
}

/** Everything that may have changed while the AI was thinking. */
async function checkAgain(admin: SupabaseClient, held: Held, before: Message[], asked: Message[]): Promise<"send" | "stop" | "again" | "wait" | "lost"> {
  const { id, organization_id: organizationId } = held.chat;
  const [chat, conn, now] = await Promise.all([readChat(admin, id, organizationId), loadConnection(admin, organizationId), readMessages(admin, held.chat)]);
  if (!chat || chat.reply_lock_until !== held.lock) return "lost";
  if (blocked(conn, chat, asked)) return "stop";
  if (time(conn!.sendAfter) > Date.now()) return "wait";
  const covered = coveredBy(now);
  // A story rule answered one of them meanwhile. The next pass answers the rest, if there is any.
  if (asked.some(({ id: askedId }) => covered.has(askedId))) return "again";
  const known = new Map(before.map((message) => [message.id, message]));
  const changed = now.some((message) => {
    const old = known.get(message.id);
    return message.direction === "inbound" && (old ? hasContent(old) !== hasContent(message) : !covered.has(message.id));
  });
  if (!chat.reply_due_at && !changed) return "send";
  // Someone who writes without a pause would get no answer, and each try costs an AI call. The next pass answers the rest.
  const left = now.some((message) => hasContent(message) && asked.some(({ id: askedId }) => askedId === message.id));
  return chat.reply_discards >= MAX_DISCARDS && left ? "send" : "again";
}

const NOTICE: Record<HandoverReason, string> = {
  person: "wants to talk to a person.",
  complaint: "has a complaint.",
  refund: "asks about a refund.",
  existing_problem: "has a problem with an order.",
  missing_data: "asked something that your shop's details do not answer.",
  ai_unavailable: "is waiting. The AI could not answer just now.",
  store_closed: "is waiting. The AI cannot answer while your Mini Store is closed or empty.",
  unsure: "is waiting. The AI's answer did not match your prices or offers, so it was not sent.",
  chat_cap: "has had 30 AI replies in a day, so the AI stopped.",
  ai_runs: "needs a reply from you. The AI reached its limit for this chat today.",
  not_sent: "is waiting. Instagram refused the AI's reply.",
};

/** Before the handover line goes out: a crash in between then leaves the seller informed. False when someone changed the chat first. */
async function needsYou(admin: SupabaseClient, chat: Chat, reason: HandoverReason): Promise<boolean> {
  const rows = unwrap<unknown[]>(
    "hand over a chat",
    await admin
      .from("instagram_chats")
      .update({ ai_state: "needs_you", ai_state_at: new Date().toISOString() })
      .eq("organization_id", chat.organization_id)
      .eq("id", chat.id)
      .eq("ai_state", chat.ai_state)
      .select("id")
  );
  if (!rows.length) return false;
  const { error } = await admin.from("notifications").insert({
    organization_id: chat.organization_id,
    type: "instagram.needs_you",
    title: "A customer needs you on Instagram",
    body: `${chat.username ? `@${chat.username}` : "A customer"} ${NOTICE[reason]}`,
    entity_type: "instagram_chat",
    entity_id: chat.id,
  });
  if (error) logError("instagram.handover_notice_failed", { organizationId: chat.organization_id, chatId: chat.id, code: error.code });
  return true;
}

/** Said again after a seller replied, or after 7 days without any message. */
function mustDisclose({ disclosed_at: disclosed, last_seller_at: seller }: Chat, messages: Message[], asked: Message[]) {
  if (!disclosed || time(seller) > time(disclosed)) return true;
  const before = messages.filter((message) => time(message.created_at) < time(asked[0].created_at)).at(-1);
  return time(asked[0].created_at) - time(before?.created_at ?? disclosed) > QUIET_MS;
}

/** Never throws: after a send an error would look as if nothing had been sent, and before one it would block the chat. The minute job settles what stays open. */
async function settle(admin: SupabaseClient, input: { organizationId: string; key: string; sent: boolean }): Promise<boolean> {
  try {
    await settleReply(admin, input);
    return true;
  } catch (error) {
    logError("instagram.settle_failed", { organizationId: input.organizationId, message: messageOf(error) });
    return false;
  }
}

async function answer(admin: SupabaseClient, held: Held, chatFetch?: ChatFetch): Promise<ReplyResult> {
  const { chat } = held;
  const { id: chatId, organization_id: organizationId } = chat;
  const done = async (result: ReplyResult) => {
    await release(admin, held);
    return result;
  };

  const stuck = await finishEarlierRun(admin, held);
  const messages = await readMessages(admin, chat);
  const covered = coveredBy(messages);
  if (held.crashed) {
    // A newer message may have moved reply_since while the dead run still had older ones to answer.
    // A story rule answers one message only, so what came before that one still waits.
    const byOthers = coveredBy(messages.filter(({ sender }) => sender !== "rule"));
    const isRuleCards = ({ sender, cards }: Message) => sender === "rule" && Boolean(cards);
    const last = messages.findLastIndex(
      (message) => byOthers.has(message.id) || (message.direction === "outbound" && message.send_status !== "failed" && !message.answers && !isRuleCards(message))
    );
    const first = messages.slice(last + 1).find((message) => message.direction === "inbound" && !covered.has(message.id));
    if (first) held.since = earlier(held.since, first.created_at);
  }
  // An older message that arrives late moves reply_since back. What was answered since then stays answered.
  const waiting = messages.filter((message) => message.direction === "inbound" && time(message.created_at) >= time(held.since) && !covered.has(message.id));
  // A story mention alone is not a question.
  const asked = waiting.filter(hasContent);
  if (!asked.some(({ text, media }) => text || media !== "story_mention")) return done("skipped");

  const conn = await loadConnection(admin, organizationId);
  if (!conn || blocked(conn, chat, asked)) return done("skipped");
  if (time(conn.sendAfter) > Date.now()) {
    await askAgain(admin, held, time(conn.sendAfter));
    return "not_due";
  }
  const key = replyKey(chatId, waiting);
  if (await findSend(admin, organizationId, key)) return done("skipped");

  const noText = asked.every(({ text }) => !text);
  const lastSent = messages.findLast((message) => message.direction === "outbound" && message.send_status !== "failed");
  // Asked already today. Saying it again after every photo would be spam.
  if (noText && lastSent?.text?.endsWith(PHOTO_LINE) && Date.now() - time(lastSent.created_at) < DAY_MS) return done("skipped");

  const reservation = await reserveReply(admin, { organizationId, chatId, key });
  const full = !reservation.ok && reservation.reason === "chat_cap";
  // Our own reservation for these messages, which could not be given back. It still holds.
  const reserved = reservation.ok || (reservation.reason === "duplicate" && stuck.has(key));
  if (!reserved && !full) return done("skipped");
  const giveBack = async () => {
    if (reserved) await settle(admin, { organizationId, key, sent: false });
  };

  const startedAt = Date.now();
  const disclose = mustDisclose(chat, messages, asked);
  let written: Written;
  let cards: Card[] = [];
  try {
    const tired = !full && !noText && !unwrap<boolean>("count an AI run", await admin.rpc("instagram_count_ai_run", { p_org: organizationId, p_chat: chatId, p_max: MAX_AI_RUNS }));
    if (full || noText || tired) {
      const opening = disclose ? await openingLine(admin, conn) : "";
      const handover = full ? "chat_cap" : tired ? "ai_runs" : null;
      written = { text: `${opening}${handover ? HANDOVER_LINE : PHOTO_LINE}`, cardIds: [], handover, tokensIn: 0, tokensOut: 0, model: "" };
    } else {
      const background = messages.filter((message) => !waiting.includes(message) && hasContent(message) && message.send_status !== "failed");
      const history = [...background, ...asked].slice(-HISTORY);
      const campaign = await currentCampaignSend(admin, organizationId, chatId, new Date());
      written = await writeReply(admin, { conn, history, context: chat.context ?? {}, campaign, chat: chatFetch, disclose });
      // Built before the last check, so that nothing slow comes between the check and the send.
      if (written.cardIds.length) cards = await buildCards(admin, { organizationId, chatId, productIds: written.cardIds, campaignSendId: campaign?.id });
      if (!cards.length && written.text.endsWith(CARDS_LINE)) {
        written = { ...written, text: `${written.text.slice(0, -CARDS_LINE.length)}${HANDOVER_LINE}`, handover: "unsure" };
      }
    }

    const now = await checkAgain(admin, held, messages, asked);
    // Another run holds the chat now, and with it this reservation.
    if (now === "lost") return "skipped";
    if (now !== "send") {
      await giveBack();
      if (now === "stop") return done("skipped");
      await askAgain(admin, held, now === "wait" ? time((await loadConnection(admin, organizationId))?.sendAfter ?? null) : Date.now(), chat.reply_discards + (now === "again" ? 1 : 0));
      return "not_due";
    }
    if (written.handover && !(await needsYou(admin, chat, written.handover as HandoverReason))) {
      await giveBack();
      return done("skipped");
    }
  } catch (error) {
    // Nothing was sent.
    await giveBack();
    throw error;
  }

  const chargeable = reserved && written.model !== "";
  let status: SendStatus;
  try {
    status = await sendToCustomer(admin, { conn, chatId, sender: "ai", text: written.text, cards, sendKey: key, answers: waiting.map(({ id }) => id), chargeable });
  } catch (error) {
    await giveBack();
    throw error;
  }
  const { tokensIn, tokensOut, model, handover } = written;
  // Before settling: after a crash in between, the open reservation leads the next run back here. After a hand-over the seller knows already.
  if (status === "unknown" && !handover) await tellUnclear(admin, organizationId, chat.id);
  if (reserved) await settle(admin, { organizationId, key, sent: status === "sent" && chargeable });
  // Not named tokens: the logger hides every field with that word in its name.
  logInfo("instagram.reply_done", { organizationId, chatId, status, handover, cards: cards.length, model, aiIn: tokensIn, aiOut: tokensOut, ms: Date.now() - startedAt });
  try {
    return await afterSend(admin, { held, conn, status, disclosed: disclose, handover });
  } catch (error) {
    // The lock ends by itself, and the send key stops a second answer.
    logError("instagram.after_send_failed", { organizationId, chatId, message: messageOf(error) });
    return status === "sent" ? (handover ? "handed_over" : "sent") : "failed";
  }
}

async function afterSend(
  admin: SupabaseClient,
  { held, conn, status, disclosed, handover }: { held: Held; conn: Connection; status: SendStatus; disclosed: boolean; handover: string | null }
): Promise<ReplyResult> {
  const { chat } = held;
  if (status === "sent" && (disclosed || chat.reply_discards)) {
    unwrap(
      "save the disclosure",
      await admin
        .from("instagram_chats")
        .update({ reply_discards: 0, ...(disclosed ? { disclosed_at: new Date().toISOString() } : {}) })
        .eq("organization_id", chat.organization_id)
        .eq("id", chat.id)
    );
  }
  if (status === "failed" && !handover) {
    const now = await loadConnection(admin, chat.organization_id);
    if (now?.id === conn.id && time(now.sendAfter) > Date.now()) {
      await askAgain(admin, held, time(now.sendAfter));
      return "failed";
    }
    // Refused for good. With "Reconnect needed" or a closed window the seller sees why without a mark on every chat.
    if (now?.id === conn.id && now.status === "CONNECTED" && time(chat.window_ends_at) > Date.now()) await needsYou(admin, chat, "not_sent");
  }
  await release(admin, held);
  if (handover) return "handed_over";
  return status === "sent" ? "sent" : "failed";
}

/**
 * Answers the messages waiting in one chat, once. Safe to call at any time and from several places: it does
 * nothing unless a reply is due and no other run has the chat. Never throws. An error before the send gives
 * the reply back and tries again later, each time after a longer wait.
 */
export async function runDueReply(admin: SupabaseClient, chatId: string, chatFetch?: ChatFetch): Promise<ReplyResult> {
  let result: ReplyResult = "not_due";
  try {
    for (let pass = 0; pass < MAX_PASSES; pass += 1) {
      const held = await claim(admin, chatId);
      if (!held) return result;
      try {
        result = await answer(admin, held, chatFetch);
      } catch (error) {
        logError("instagram.reply_failed", { organizationId: held.chat.organization_id, chatId, message: messageOf(error) });
        await askAgain(admin, held, Date.now() + Math.max(RETRY_MS, Date.now() - time(held.since)));
        return "failed";
      }
    }
    return result;
  } catch (error) {
    // The chat stays locked until the lock ends. The minute job then takes it up.
    logError("instagram.reply_failed", { chatId, message: messageOf(error) });
    return "failed";
  }
}

/** One run per chat, a few at a time. */
export async function runDueReplies(admin: SupabaseClient, chatIds: Iterable<string>): Promise<void> {
  const queue = [...new Set(chatIds)];
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
      for (let chatId = queue.shift(); chatId; chatId = queue.shift()) await runDueReply(admin, chatId);
    })
  );
}
