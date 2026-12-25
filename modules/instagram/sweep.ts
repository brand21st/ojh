import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import { AI_CREDIT_REASON_INSTAGRAM } from "@/modules/ai-credits/constants";
import { releaseAiCreditReservation } from "@/modules/ai-credits/service";
import { finishSend } from "@/modules/instagram/chats";
import { InstagramError } from "@/modules/instagram/client";
import { renewDueTokens } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { isInstagramEnabled } from "@/modules/instagram/flags";
import { finishDeletions } from "@/modules/instagram/privacy";
import { claimEvents, processClaimedEvent } from "@/modules/instagram/process";
import { runDueReply } from "@/modules/instagram/reply";
import type { SendStatus } from "@/modules/instagram/types";
import { clearEndedPauses, settleReply } from "@/modules/instagram/usage";

const MAX_EVENTS = 50;
/** Claimed a few at a time: a claimed event that is not reached has used up one of its 5 attempts. */
const EVENTS_AT_ONCE = 10;
const MAX_REPLIES = 10;
const REPLIES_AT_ONCE = 5;
const HOUR = 60 * 60;
const FIVE_MINUTES = 5 * 60;
/** As in instagram_reserve_reply. No run lives this long. */
const STALE_MS = 10 * 60_000;
const PAGE = 50;
/** Longer than settling one reply takes. After a crash the next run in the chat takes over then. */
const HOLD_MS = 150_000;
const FIRST_ID = "00000000-0000-0000-0000-000000000000";
const EVENTS_A_TIME = 1000;
const CHATS_A_TIME = 100;

/**
 * Milliseconds from the start: the last moments to begin events, replies and the other parts, and the end.
 * A slow AI can need longer than the whole job, so a reply gets 30 seconds and may then go on by itself. If the
 * server stops, its lock ends and the next run takes the chat up again.
 */
const LIMITS = { eventsMs: 15_000, repliesMs: 20_000, tidyMs: 35_000, totalMs: 50_000 };

export type SweepResult = { events: number; replies: number; renewed: number; deleted: number };
type HasTime = () => boolean;

/** One failing step never stops the others. */
async function step(name: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    logError("instagram.sweep_step_failed", { step: name, message: error instanceof Error ? error.message : "unknown" });
  }
}

/** True for one run in each period, across all servers. */
async function claimJob(admin: SupabaseClient, name: string, everySeconds: number): Promise<boolean> {
  return unwrap("claim a job", await admin.rpc("instagram_claim_job", { p_name: name, p_every_seconds: everySeconds }));
}

/** Returns the chats in which a customer wrote. */
async function handleEvents(admin: SupabaseClient, result: SweepResult, hasTime: HasTime): Promise<string[]> {
  const chatIds: string[] = [];
  while (result.events < MAX_EVENTS && hasTime()) {
    const events = await claimEvents(admin, { limit: Math.min(EVENTS_AT_ONCE, MAX_EVENTS - result.events) });
    const chats = await Promise.all(events.map((event) => processClaimedEvent(admin, event)));
    result.events += events.length;
    chatIds.push(...chats.filter((id) => id !== null));
    if (events.length < EVENTS_AT_ONCE) break;
  }
  return chatIds;
}

async function answerChats(admin: SupabaseClient, result: SweepResult, fromEvents: string[], hasTime: HasTime) {
  if (!hasTime()) return;
  const missed = unwrap<Array<{ chat_id: string }>>("find missed replies", await admin.rpc("instagram_waiting_chats", { p_limit: MAX_REPLIES }));
  // The longest waiting first. Chats over the limit stay due for the next run.
  const queue = [...new Set([...missed.map((row) => row.chat_id), ...fromEvents])].slice(0, MAX_REPLIES);
  await Promise.all(
    Array.from({ length: REPLIES_AT_ONCE }, async () => {
      for (let chatId = queue.shift(); chatId && hasTime(); chatId = queue.shift()) {
        const reply = await runDueReply(admin, chatId);
        if (reply === "sent" || reply === "handed_over") result.replies += 1;
      }
    })
  );
}

type OpenReply = { organization_id: string; chat_id: string | null; key: string; created_at: string };

/** The same notice as in reply.ts, once per chat. The run that would give it may never come: the 24 hours can be over. */
async function tellUnclear(admin: SupabaseClient, organizationId: string, chatId: string) {
  const type = "instagram.check_chat";
  const told = unwrap<unknown[]>(
    "find the notice",
    await admin.from("notifications").select("id").eq("organization_id", organizationId).eq("type", type).eq("entity_id", chatId).limit(1)
  );
  if (told.length) return;
  unwrap(
    "tell the seller",
    await admin.from("notifications").insert({
      organization_id: organizationId,
      type,
      title: "Check a chat on Instagram",
      body: "Check this chat: we could not confirm the AI's reply.",
      entity_type: "instagram_chat",
      entity_id: chatId,
    })
  );
}

/** Whether this reply must be charged. The same rule as in reply.ts: sent for certain, and written by AI. */
async function wasSent(admin: SupabaseClient, { organization_id: organizationId, chat_id: chatId, key }: OpenReply): Promise<boolean> {
  const message = unwrap<{ id: string; send_status: SendStatus; chargeable: boolean } | null>(
    "find a send",
    await admin
      .from("instagram_messages")
      .select("id, send_status, chargeable")
      .eq("organization_id", organizationId)
      .eq("send_key", key)
      .in("send_status", ["sending", "sent", "unknown"])
      .maybeSingle()
  );
  // Before the rest, so that a crash in here cannot lose it.
  if (chatId && (message?.send_status === "sending" || message?.send_status === "unknown")) await tellUnclear(admin, organizationId, chatId);
  if (message?.send_status === "sending") {
    await finishSend(admin, organizationId, message.id, { failed: new InstagramError("The send broke off.", "unknown") });
  }
  return message?.send_status === "sent" && message.chargeable;
}

async function settleOpenReply(admin: SupabaseClient, reply: OpenReply) {
  const sent = await wasSent(admin, reply);
  await settleReply(admin, { organizationId: reply.organization_id, key: reply.key, sent, reservedAt: reply.created_at });
}

/**
 * Settles while it holds the chat, with the same lock as a reply run: a run may use this reservation again, and
 * its sent reply must not be given back. A chat that is held or due is left to its run, which finishes the reply
 * itself and tells the seller when its message may not have arrived.
 */
async function settleHeld(admin: SupabaseClient, reply: OpenReply, chatId: string) {
  const lock = new Date(Date.now() + HOLD_MS).toISOString();
  const chat = (values: { reply_lock_until: string | null }) =>
    admin.from("instagram_chats").update(values).eq("organization_id", reply.organization_id).eq("id", chatId);
  const held = unwrap<unknown[]>(
    "hold a chat",
    await chat({ reply_lock_until: lock }).is("reply_lock_until", null).is("reply_due_at", null).select("id")
  );
  if (!held.length) return;
  try {
    await settleOpenReply(admin, reply);
  } finally {
    unwrap("let go of a chat", await chat({ reply_lock_until: null }).eq("reply_lock_until", lock));
  }
}

/** Closes replies whose run died after reserving: charged if the message went out, otherwise given back. */
async function settleOpenReplies(admin: SupabaseClient, hasTime: HasTime) {
  const before = new Date(Date.now() - STALE_MS).toISOString();
  let after = "";
  for (let full = true; full && hasTime(); ) {
    const open = unwrap<OpenReply[]>(
      "find open replies",
      await admin
        .from("instagram_reply_usage")
        .select("organization_id, chat_id, key, created_at")
        .eq("state", "reserved")
        .lt("created_at", before)
        // Pages on, so rows that keep failing do not hide the ones behind them.
        .gt("key", after)
        .order("key")
        .limit(PAGE)
    );
    for (const reply of open) {
      if (!hasTime()) return;
      await step("settle", () => (reply.chat_id ? settleHeld(admin, reply, reply.chat_id) : settleOpenReply(admin, reply)));
      after = reply.key;
    }
    full = open.length === PAGE;
  }
}

/** Goes on where the last run ran out of time, so the last workspaces have their turn too. */
async function clearPauses(admin: SupabaseClient, hasTime: HasTime) {
  const job = () => admin.from("instagram_jobs");
  const last = unwrap<{ position: string | null } | null>("read a job", await job().select("position").eq("name", "pauses").maybeSingle());
  const position = await clearEndedPauses(admin, hasTime, last?.position);
  unwrap("save a job", await job().update({ position }).eq("name", "pauses"));
}

async function releaseStrayCredits(admin: SupabaseClient, hasTime: HasTime) {
  let after = FIRST_ID;
  for (let full = true; full && hasTime(); ) {
    const stray = unwrap<Array<{ id: string; organization_id: string; credit_key: string }>>(
      "find stray credits",
      await admin.rpc("instagram_stray_credits", { p_limit: PAGE, p_after: after })
    );
    for (const { id, organization_id: organizationId, credit_key: key } of stray) {
      if (!hasTime()) return;
      await step("stray credit", async () => {
        const released = await releaseAiCreditReservation(admin, organizationId, key, { strictWallet: true });
        if (!released?.ok) logError("instagram.credit_not_released", { organizationId, reason: AI_CREDIT_REASON_INSTAGRAM });
      });
      after = id;
    }
    full = stray.length === PAGE;
  }
}

async function deleteOldData(admin: SupabaseClient, result: SweepResult, hasTime: HasTime) {
  for (const [name, limit] of [["instagram_delete_old_events", EVENTS_A_TIME], ["instagram_delete_chats", CHATS_A_TIME]] as const) {
    await step(name, async () => {
      for (let batch: number = limit; batch === limit && hasTime(); result.deleted += batch) {
        batch = unwrap<number>("delete old data", await admin.rpc(name, { p_limit: limit }));
      }
    });
  }
  await step("deletion requests", async () => {
    result.deleted += await finishDeletions(admin, hasTime);
  });
}

/**
 * The every-minute job. Catches events and replies that the webhook missed, closes what dead runs left open,
 * and renews tokens and deletes old data once an hour. Safe to run twice at once. Never throws.
 */
export async function runInstagramSweep(admin: SupabaseClient, limits: Partial<typeof LIMITS> = {}): Promise<SweepResult> {
  const startedAt = Date.now();
  const { eventsMs, repliesMs, tidyMs, totalMs } = { ...LIMITS, ...limits };
  const before = (ms: number) => () => Date.now() - startedAt < ms;
  const canTidy = before(tidyMs);
  const result: SweepResult = { events: 0, replies: 0, renewed: 0, deleted: 0 };

  /** Looks at the clock first, so a part without time left is not counted as done for this hour. */
  const every = (seconds: number, name: string, work: () => Promise<unknown>) =>
    step(name, async () => {
      if (canTidy() && (await claimJob(admin, name, seconds))) await work();
    });
  // What sellers and customers were promised holds while Instagram is switched off too.
  const cleanUp = () => every(HOUR, "clean-up", () => deleteOldData(admin, result, canTidy));

  const answer = async () => {
    let chatIds: string[] = [];
    await step("events", async () => {
      chatIds = await handleEvents(admin, result, before(eventsMs));
    });
    await step("replies", () => answerChats(admin, result, chatIds, before(repliesMs)));
  };
  const tidy = async () => {
    await step("open replies", () => settleOpenReplies(admin, canTidy));
    await every(FIVE_MINUTES, "pauses", () => clearPauses(admin, canTidy));
    await every(HOUR, "stray credits", () => releaseStrayCredits(admin, canTidy));
    await Promise.all([
      cleanUp(),
      every(HOUR, "renewal", async () => {
        result.renewed = await renewDueTokens(admin, canTidy);
      }),
    ]);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, totalMs);
  });
  await Promise.race([isInstagramEnabled() ? Promise.all([answer(), tidy()]) : cleanUp(), timeUp]);
  clearTimeout(timer);
  return { ...result };
}
