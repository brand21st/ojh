import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import { logError, logInfo } from "@/lib/logger";
import { getOrganizationEntitlements } from "@/modules/billing/entitlements";
import { askForReply, effectiveAiState, finishSend, stopWaiting } from "@/modules/instagram/chats";
import { InstagramError, type Card } from "@/modules/instagram/client";
import { loadConnection, type Connection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { buildCards } from "@/modules/instagram/products";
import { CARDS_LINE, findSend, isSwitchedOn, sendToCustomer, tellToCheck, tellUnclear } from "@/modules/instagram/reply";
import { LINK_HOURS, MAX_DM_BYTES, mentionText, storyMentionRuleSchema, storyReplyRuleSchema } from "@/modules/instagram/rules";
import { fitBytes } from "@/modules/instagram/safety";
import { loadOffers } from "@/modules/instagram/tools";
import type { AiState, SendStatus, Sender } from "@/modules/instagram/types";
import type { IgEvent } from "@/modules/instagram/webhook";

export const THANK_YOU = "Thank you!";
const MENTION_HOURS = 24;
/** One for all mentions of a person, whichever story it was. */
const MENTION_TARGET = "any";
/** Whom a notice is for, where a claim names a person. */
const SELLER = "seller";
/** Longer than any send takes. */
const SEND_MS = 2 * 60_000;

type StoryEvent = Extract<IgEvent, { kind: "message" }>;
/** "until": take the event again then. Waiting uses up no attempt. */
type Handled = "handled" | "use_ai" | { until: Date };
/** "answered": by a send that was there already, perhaps an AI answer that still fails. */
type Decision = Handled | "answered";
type Message = { id: string; text: string | null; media: string | null; created_at: string };
type Work = { admin: SupabaseClient; conn: Connection; chatId: string; event: StoryEvent; message: Message };
type Send = { id: string; sender: Sender; send_key: string | null; send_status: SendStatus; answers: string[] | null };

const UNCLEAR = "Check this chat: we could not confirm an automatic message.";
const NO_CARDS = "Check this chat: the product cards could not be sent. Other people who replied to this story may have missed them too.";
/** Whether a message was sent by a rule in this file. */
export const isStoryKey = (sendKey: string | null) => /^(?:story|mention):/.test(sendKey ?? "");
const storyKey = ({ chatId }: Work, storyId: string, what: "products" | "thanks") => `story:${chatId}:${storyId}:${what}`;

const time = (value: string | null) => (value ? Date.parse(value) : 0);

// ---------------------------------------------------------------- emoji

/** A flag, a keycap, or a picture with its style mark, skin tone or tag letters, alone or joined into a family. */
const EMOJI =
  /^(?:\s|\p{Regional_Indicator}{2}|[0-9#*]\ufe0f?\u20e3|\p{Extended_Pictographic}[\ufe0e\ufe0f]?\p{Emoji_Modifier}?[\u{e0020}-\u{e007f}]*(?:\u200d\p{Extended_Pictographic}\ufe0f?\p{Emoji_Modifier}?)*)+$/u;

export const isOnlyEmoji = (text: string) => EMOJI.test(text) && text.trim() !== "";

// ---------------------------------------------------------------- what is saved

async function readMessage(admin: SupabaseClient, organizationId: string, mid: string): Promise<Message | null> {
  return unwrap(
    "find a message",
    await admin.from("instagram_messages").select("id, text, media, created_at").eq("organization_id", organizationId).eq("ig_message_id", mid).maybeSingle()
  );
}

/** What has answered this message, or may have. */
async function findAnswer({ admin, conn, chatId, message }: Work): Promise<Send | null> {
  const sends = unwrap<Send[]>(
    "find answers",
    await admin
      .from("instagram_messages")
      .select("id, sender, send_key, send_status, answers")
      .eq("organization_id", conn.organizationId)
      .eq("chat_id", chatId)
      .eq("direction", "outbound")
      .in("send_status", ["sending", "sent", "unknown"])
      .gte("created_at", message.created_at)
      .order("created_at", { ascending: true })
  );
  return sends.find(({ answers }) => answers?.includes(message.id)) ?? null;
}

/** The rule of this kind that is on and fits. A story rule has its story in its config, so it is looked for here. */
async function findRule<S extends z.ZodType>(admin: SupabaseClient, organizationId: string, kind: "story_reply" | "story_mention", schema: S, fits: (rule: z.output<S>) => boolean) {
  let query = admin.from("instagram_rules").select("id, config").eq("organization_id", organizationId).eq("kind", kind).eq("enabled", true);
  if (kind === "story_reply") query = query.gte("created_at", new Date(Date.now() - LINK_HOURS * 60 * 60_000).toISOString());
  const rows = unwrap<Array<{ id: string; config: unknown }>>("read the story rules", await query.order("created_at", { ascending: false }));
  for (const { id, config } of rows) {
    const rule = schema.safeParse(config);
    if (!rule.success) logError("instagram.rule_not_usable", { organizationId, ruleId: id, kind });
    else if (fits(rule.data)) return rule.data;
  }
  return null;
}

// ---------------------------------------------------------------- may it go out

/** The end of the wait that Instagram asked for. Null when there is none. */
function waitEnd(conn: Connection | null): Date | null {
  return conn?.sendAfter && time(conn.sendAfter) > Date.now() ? new Date(conn.sendAfter) : null;
}

/** As it stands now. `conn` is null when no automatic message may go out. The plan is checked apart. */
async function look(work: Work): Promise<{ conn: Connection | null; answer: Send | null; unsent: boolean }> {
  const { admin, conn, chatId, event, message } = work;
  const { organizationId } = conn;
  const [now, chat, saved, answer] = await Promise.all([
    loadConnection(admin, organizationId),
    admin
      .from("instagram_chats")
      .select("ai_state, ai_state_at, window_ends_at, last_seller_at")
      .eq("organization_id", organizationId)
      .eq("id", chatId)
      .maybeSingle()
      .then((result) => unwrap<{ ai_state: AiState; ai_state_at: string | null; window_ends_at: string | null; last_seller_at: string | null } | null>("read a chat", result)),
    readMessage(admin, organizationId, event.mid),
    findAnswer(work),
  ]);
  const allowed =
    isSwitchedOn(now, conn.id, "storiesOn") &&
    chat &&
    effectiveAiState(chat, new Date()) === "on" &&
    time(chat.window_ends_at) > Date.now() &&
    // The seller answered, and then turned AI back on.
    time(chat.last_seller_at) <= time(message.created_at);
  return { conn: allowed ? now : null, answer, unsent: !saved?.text && !saved?.media };
}

// ---------------------------------------------------------------- sending

async function claimMention({ admin, conn, event }: Work): Promise<boolean> {
  return unwrap(
    "claim a mention",
    await admin.rpc("instagram_claim_rule_send", {
      p_org: conn.organizationId,
      p_connection: conn.id,
      p_kind: "story_mention",
      p_person: event.igsid,
      p_target: MENTION_TARGET,
      p_hours: MENTION_HOURS,
    })
  );
}

/** For what surely did not go out. Tried twice, or there is none for a day. */
async function letGo({ admin, conn }: Work, kind: "story_mention" | "story_notice", person: string, target: string) {
  const release = async () =>
    unwrap(
      "let go of a claim",
      await admin
        .from("instagram_rule_sends")
        .delete()
        .eq("organization_id", conn.organizationId)
        .eq("kind", kind)
        .eq("person_id", person)
        .eq("target_id", target)
    );
  await release().catch(release);
}
const letGoMention = (work: Work) => letGo(work, "story_mention", work.event.igsid, MENTION_TARGET);

/** Looks again first: what the seller did meanwhile counts. "failed": Instagram refused it for good, or this was sent for another message. */
async function send(work: Work, message: { text: string; cards: Card[]; sendKey: string }): Promise<Decision | "failed"> {
  const { admin, conn, chatId, event } = work;
  const { organizationId } = conn;
  const now = await look(work);
  if (now.answer || now.unsent) return "answered";
  if (!now.conn) return "use_ai";
  const until = waitEnd(now.conn);
  if (until) return { until };
  if (event.mention && !(await claimMention(work))) return "handled";
  let status: SendStatus;
  try {
    status = await sendToCustomer(admin, { conn: now.conn, chatId, sender: "rule", ...message, answers: [work.message.id] });
  } catch (error) {
    // Nothing was sent.
    if (event.mention) await letGoMention(work);
    throw error;
  }
  logInfo("instagram.story_answered", { organizationId, chatId, kind: event.mention ? "mention" : "reply", status, cards: message.cards.length });
  if (status !== "failed") {
    // Two replies to one story at the same moment: the result is the other one's.
    if (!(await findAnswer(work))) return "failed";
    if (status === "unknown") await tellUnclear(admin, organizationId, chatId, UNCLEAR);
    return status === "sent" && message.cards.length && event.story ? checkCards(work, event.story.id) : "handled";
  }
  if (event.mention) await letGoMention(work);
  const later = waitEnd(await loadConnection(admin, organizationId));
  return later ? { until: later } : "failed";
}

/**
 * Often every customer of a story misses the cards for the same reason, so once a day for each story, whatever else was
 * told about this chat. The thread of each chat shows the failed ones. When it cannot be saved, the next customer's does.
 */
async function tellNoCards(work: Work, storyId: string) {
  const { admin, conn, chatId } = work;
  const { organizationId } = conn;
  const first = unwrap<boolean>(
    "claim a notice",
    await admin.rpc("instagram_claim_rule_send", {
      p_org: conn.organizationId,
      p_connection: conn.id,
      p_kind: "story_notice",
      p_person: SELLER,
      p_target: storyId,
      p_hours: 24,
    })
  );
  if (!first) return;
  const tell = () => tellToCheck(admin, organizationId, chatId, NO_CARDS);
  try {
    await tell().catch(tell);
  } catch {
    logError("instagram.no_cards_notice_failed", { organizationId, chatId });
    await letGo(work, "story_notice", SELLER, storyId);
  }
}

/**
 * How the cards after a sent text ended. Without a saved send they surely did not go out: they wait for Instagram's limit,
 * or the seller hears of it. The AI does not take over, because the text has answered the message already.
 */
async function checkCards(work: Work, storyId: string): Promise<Handled> {
  const { admin, conn, chatId } = work;
  const { organizationId } = conn;
  const cards = await findSend(admin, organizationId, `${storyKey(work, storyId, "products")}:cards`);
  if (cards?.send_status === "unknown") await tellUnclear(admin, organizationId, chatId, UNCLEAR);
  // Another reply to this story is sending them. If that fails, this one still has to.
  if (cards?.send_status === "sending") return { until: new Date(Date.now() + SEND_MS) };
  if (cards) return "handled";
  const now = await look(work);
  if (!now.conn || now.unsent) return "handled";
  const until = waitEnd(now.conn);
  if (until) return { until };
  await tellNoCards(work, storyId);
  return "handled";
}

/** After a wait or a crash between text and cards. The text has its key, so it does not go out again. */
async function sendMissingCards(work: Work, conn: Connection, storyId: string): Promise<Handled> {
  const { admin, chatId, message } = work;
  const { organizationId } = conn;
  const until = waitEnd(conn);
  if (until) return { until };
  const sendKey = storyKey(work, storyId, "products");
  const rule = await findRule(admin, organizationId, "story_reply", storyReplyRuleSchema, (saved) => saved.storyId === storyId);
  const cards = rule ? await buildCards(admin, { organizationId, chatId, productIds: rule.productIds }) : [];
  const now = await look(work);
  if (cards.length && now.conn && !now.unsent) await sendToCustomer(admin, { conn, chatId, sender: "rule", text: CARDS_LINE, cards, sendKey, answers: [message.id] });
  return checkCards(work, storyId);
}

/** The worker that sent this died, perhaps after it went out. It holds the event no more, so nobody finishes it. */
async function closeBrokenSend({ admin, conn, chatId }: Work, { sender, send_key: key }: Send) {
  if (sender !== "rule" || !key) return;
  const { organizationId } = conn;
  const open = unwrap<Array<{ id: string }>>(
    "find broken sends",
    await admin.from("instagram_messages").select("id").eq("organization_id", organizationId).in("send_key", [key, `${key}:cards`]).eq("send_status", "sending")
  );
  // First, so that a crash in here cannot lose it.
  if (open.length) await tellUnclear(admin, organizationId, chatId, UNCLEAR);
  for (const { id } of open) await finishSend(admin, organizationId, id, { failed: new InstagramError("The send broke off.", "unknown") });
}

// ---------------------------------------------------------------- the two rules

async function answerMention(work: Work): Promise<Decision> {
  const { admin, conn, message } = work;
  const rule = await findRule(admin, conn.organizationId, "story_mention", storyMentionRuleSchema, () => true);
  if (!rule) return "handled";
  const [offer] = rule.couponId ? await loadOffers(admin, conn.organizationId, [rule.couponId]) : [];
  const coupon = offer?.text ?? null;
  const text = mentionText(fitBytes(rule.message, MAX_DM_BYTES - Buffer.byteLength(mentionText("", coupon))), coupon);
  const result = await send(work, { text, cards: [], sendKey: `mention:${message.id}` });
  return result === "failed" ? "handled" : result;
}

/** So a reply run that is under way does not start again for an emoji that stays without an answer. */
async function addToThanks({ admin, conn, message }: Work, key: string) {
  const thanks = () => admin.from("instagram_messages");
  const row = unwrap<{ id: string; answers: string[] | null } | null>(
    "find the thank-you",
    await thanks().select("id, answers").eq("organization_id", conn.organizationId).eq("send_key", key).in("send_status", ["sending", "sent", "unknown"]).maybeSingle()
  );
  if (!row || row.answers?.includes(message.id)) return;
  unwrap("add to the thank-you", await thanks().update({ answers: [...(row.answers ?? []), message.id] }).eq("organization_id", conn.organizationId).eq("id", row.id));
}

async function answerReply(work: Work, storyId: string): Promise<Decision> {
  const { admin, conn, chatId, message } = work;
  const { organizationId } = conn;
  const onlyEmoji = message.text !== null && isOnlyEmoji(message.text);
  const refused = onlyEmoji ? "handled" : "use_ai";
  const products = storyKey(work, storyId, "products");
  const thanks = storyKey(work, storyId, "thanks");

  const rule = await findRule(admin, organizationId, "story_reply", storyReplyRuleSchema, (saved) => saved.storyId === storyId);
  if (rule && !(await findSend(admin, organizationId, products))) {
    // Before the cards: each set of them saves new links.
    const until = waitEnd(conn);
    if (until) return { until };
    const cards = await buildCards(admin, { organizationId, chatId, productIds: rule.productIds });
    if (cards.length) {
      const result = await send(work, { text: CARDS_LINE, cards, sendKey: products });
      return result === "failed" ? refused : result;
    }
  }
  if (!onlyEmoji) return "use_ai";
  if (await findSend(admin, organizationId, thanks)) {
    await addToThanks(work, thanks);
    return "handled";
  }
  const result = await send(work, { text: THANK_YOU, cards: [], sendKey: thanks });
  return result === "failed" ? refused : result;
}

async function decide(work: Work): Promise<Decision> {
  const { admin, conn, event } = work;
  const now = await look(work);
  const { answer } = now;
  if (answer) await closeBrokenSend(work, answer);
  if (now.unsent) return "answered";
  // Only the plan: a pause for credits or for the AI's daily limit is about AI replies, and these messages are free.
  const allowed = now.conn && !(await getOrganizationEntitlements(admin, conn.organizationId, { strict: true })).coverageEnded;
  if (answer) {
    const storyId = event.story?.id;
    const textOnly = storyId && answer.send_status === "sent" && answer.send_key === storyKey(work, storyId, "products") && !(await findSend(admin, conn.organizationId, `${answer.send_key}:cards`));
    return textOnly && allowed && now.conn ? sendMissingCards(work, now.conn, storyId) : "answered";
  }
  if (!allowed || !now.conn) return "use_ai";
  const current = { ...work, conn: now.conn };
  if (event.mention) return answerMention(current);
  return event.story ? answerReply(current, event.story.id) : "use_ai";
}

/**
 * Answers a reply to a story, or a mention in one, from the seller's rules. Call it after the message is saved. Safe to
 * call again for the same event. "use_ai" leaves the message to the reply run, which decides by itself whether to answer.
 * Otherwise that run does not answer it: a sent message names the one it answers, and the reply that was due is
 * cancelled when nothing else waits for it. All calls together end well inside the 2 minutes for which an event is held.
 */
export async function handleStoryMessage(admin: SupabaseClient, conn: Connection, event: StoryEvent, chatId: string): Promise<Handled> {
  const { organizationId } = conn;
  const message = await readMessage(admin, organizationId, event.mid);
  if (!message) return "handled";
  const result = await decide({ admin, conn, chatId, event, message });
  if (result === "use_ai") {
    // An earlier try that waited has cancelled the reply.
    if (!event.mention) await askForReply(admin, organizationId, chatId, message.created_at);
    return result;
  }
  // An AI answer can still fail. Its message then waits again, so it is not named here as handled.
  await stopWaiting(admin, organizationId, chatId, result === "answered" ? undefined : message.id);
  return result === "answered" ? "handled" : result;
}
