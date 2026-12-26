import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import { logError, logInfo } from "@/lib/logger";
import { getOrganizationEntitlements } from "@/modules/billing/entitlements";
import { askForReply, effectiveAiState, finishSend, stopWaiting } from "@/modules/instagram/chats";
import { InstagramError, type Card } from "@/modules/instagram/client";
import { loadConnection, type Connection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { buildCards } from "@/modules/instagram/products";
import { CARDS_LINE, findSend, isSwitchedOn, sendToCustomer, tellUnclear } from "@/modules/instagram/reply";
import { storyMentionRuleSchema, storyReplyRuleSchema } from "@/modules/instagram/rules";
import { fitBytes } from "@/modules/instagram/safety";
import { loadOffers } from "@/modules/instagram/tools";
import type { AiState, SendStatus, Sender } from "@/modules/instagram/types";
import type { IgEvent } from "@/modules/instagram/webhook";

export const THANK_YOU = "Thank you!";
const MENTION_HOURS = 24;
/** One for all mentions of a person, whichever story it was. */
const MENTION_TARGET = "any";
const MAX_BYTES = 1000;

type StoryEvent = Extract<IgEvent, { kind: "message" }>;
/** "until": take the event again then. Waiting uses up no attempt. */
type Handled = "handled" | "use_ai" | { until: Date };
type Message = { id: string; text: string | null; media: string | null; created_at: string };
type Work = { admin: SupabaseClient; conn: Connection; chatId: string; event: StoryEvent; message: Message };
type Send = { id: string; sender: Sender; send_key: string | null; send_status: SendStatus; answers: string[] | null };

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

/**
 * The newest rule of this kind that is on and fits. A story rule has its story in its config, so it is looked for here.
 * Stories end after a day, so one that old rules push out of the answer is not live any more.
 */
async function findRule<S extends z.ZodType>(admin: SupabaseClient, organizationId: string, kind: "story_reply" | "story_mention", schema: S, fits: (rule: z.output<S>) => boolean) {
  const rows = unwrap<Array<{ id: string; config: unknown }>>(
    "read the story rules",
    await admin
      .from("instagram_rules")
      .select("id, config")
      .eq("organization_id", organizationId)
      .eq("kind", kind)
      .eq("enabled", true)
      .order("created_at", { ascending: false })
  );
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

/** As it stands now. "answered" also stands for a message that was unsent. The plan is checked apart. */
async function look(work: Work): Promise<{ conn: Connection } | "answered" | "quiet"> {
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
  if (answer || !(saved?.text || saved?.media)) return "answered";
  if (!isSwitchedOn(now, conn.id, "storiesOn") || !chat || effectiveAiState(chat, new Date()) !== "on" || time(chat.window_ends_at) <= Date.now()) return "quiet";
  // The seller answered, and then turned AI back on.
  return time(chat.last_seller_at) > time(message.created_at) ? "quiet" : { conn: now };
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

/** For a thank-you that surely did not go out. Tried twice, or the person gets none for a day. */
async function letGo({ admin, conn, event }: Work) {
  const release = async () =>
    unwrap(
      "let go of a mention",
      await admin
        .from("instagram_rule_sends")
        .delete()
        .eq("organization_id", conn.organizationId)
        .eq("kind", "story_mention")
        .eq("person_id", event.igsid)
        .eq("target_id", MENTION_TARGET)
    );
  await release().catch(release);
}

/** Looks again first: what the seller did meanwhile counts. "failed": Instagram refused it for good. */
async function send(work: Work, message: { text: string; cards: Card[]; sendKey: string }): Promise<Handled | "failed"> {
  const { admin, conn, chatId, event } = work;
  const { organizationId } = conn;
  const now = await look(work);
  if (now === "answered") return "handled";
  if (now === "quiet") return "use_ai";
  const until = waitEnd(now.conn);
  if (until) return { until };
  if (event.mention && !(await claimMention(work))) return "handled";
  let status: SendStatus;
  try {
    status = await sendToCustomer(admin, { conn: now.conn, chatId, sender: "rule", ...message, answers: [work.message.id] });
  } catch (error) {
    // Nothing was sent.
    if (event.mention) await letGo(work);
    throw error;
  }
  logInfo("instagram.story_answered", { organizationId, chatId, kind: event.mention ? "mention" : "reply", status, cards: message.cards.length });
  if (status === "unknown") await tellUnclear(admin, organizationId, chatId, "an automatic message");
  if (status !== "failed") return "handled";
  if (event.mention) await letGo(work);
  const later = waitEnd(await loadConnection(admin, organizationId));
  return later ? { until: later } : "failed";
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
  if (open.length) await tellUnclear(admin, organizationId, chatId, "an automatic message");
  for (const { id } of open) await finishSend(admin, organizationId, id, { failed: new InstagramError("The send broke off.", "unknown") });
}

// ---------------------------------------------------------------- the two rules

async function answerMention(work: Work): Promise<Handled> {
  const { admin, conn, message } = work;
  const rule = await findRule(admin, conn.organizationId, "story_mention", storyMentionRuleSchema, () => true);
  if (!rule) return "handled";
  const [offer] = rule.couponId ? await loadOffers(admin, conn.organizationId, [rule.couponId]) : [];
  const coupon = offer ? `\n${offer.text}` : "";
  const text = `${fitBytes(rule.message, MAX_BYTES - Buffer.byteLength(coupon))}${coupon}`;
  const result = await send(work, { text, cards: [], sendKey: `mention:${message.id}` });
  return result === "failed" ? "handled" : result;
}

async function answerReply(work: Work, storyId: string): Promise<Handled> {
  const { admin, conn, chatId, message } = work;
  const { organizationId } = conn;
  const onlyEmoji = message.text !== null && isOnlyEmoji(message.text);
  const refused = onlyEmoji ? "handled" : "use_ai";
  const key = (what: string) => `story:${chatId}:${storyId}:${what}`;

  const rule = await findRule(admin, organizationId, "story_reply", storyReplyRuleSchema, (saved) => saved.storyId === storyId);
  if (rule && !(await findSend(admin, organizationId, key("products")))) {
    // Before the cards: each set of them saves new links.
    const until = waitEnd(conn);
    if (until) return { until };
    const cards = await buildCards(admin, { organizationId, chatId, productIds: rule.productIds });
    if (cards.length) {
      const result = await send(work, { text: CARDS_LINE, cards, sendKey: key("products") });
      return result === "failed" ? refused : result;
    }
  }
  if (!onlyEmoji) return "use_ai";
  if (await findSend(admin, organizationId, key("thanks"))) return "handled";
  const result = await send(work, { text: THANK_YOU, cards: [], sendKey: key("thanks") });
  return result === "failed" ? refused : result;
}

async function decide(work: Work): Promise<Handled> {
  const { admin, conn, event } = work;
  const now = await look(work);
  if (now === "answered") {
    const answer = await findAnswer(work);
    if (answer) await closeBrokenSend(work, answer);
    return "handled";
  }
  // Only the plan: a pause for credits or for the AI's daily limit is about AI replies, and these messages are free.
  if (now === "quiet" || (await getOrganizationEntitlements(admin, conn.organizationId, { strict: true })).coverageEnded) return "use_ai";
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
  // Unsent. That has cancelled its reply already.
  if (!message?.text && !message?.media) return "handled";
  const result = await decide({ admin, conn, chatId, event, message });
  if (result !== "use_ai") await stopWaiting(admin, organizationId, chatId, message.id);
  // An earlier try that waited has cancelled the reply.
  else if (!event.mention) await askForReply(admin, organizationId, chatId, message.created_at);
  return result;
}
