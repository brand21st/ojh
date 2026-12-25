import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import { AI_CREDIT_REASON_INSTAGRAM } from "@/modules/ai-credits/constants";
import { finalizeAiCreditReservation, releaseAiCreditReservation, reserveAiCredits } from "@/modules/ai-credits/service";
import { getOrganizationEntitlements } from "@/modules/billing/entitlements";
import { unwrap } from "@/modules/instagram/db";
import { replyCost } from "@/modules/instagram/reply-cost";
import { WalletLookupError, walletAiPrice, walletBillsAi, walletCanPayAi } from "@/modules/wallet/ai-billing";

const DAY_CAP = 1000;
const CHAT_CAP = 30;
/** India has no daylight saving. */
const INDIA_MS = 5.5 * 60 * 60 * 1000;
/** As in instagram_reserve_reply: an older reservation was abandoned and no longer counts. */
const STALE_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const LIVE = ["CONNECTED", "RECONNECT_NEEDED"];

export type RefuseReason = "credits" | "daily_cap" | "chat_cap" | "plan" | "duplicate";
export type Reservation = { ok: true; kind: "free" | "credit" } | { ok: false; reason: RefuseReason };
type PauseReason = "credits" | "daily_cap" | "plan";
type Connection = { id: string; pause_reason: PauseReason | null; free_notice_month: string | null };

const PAUSED = "Instagram replies are paused";
const PAUSE_TEXT: Record<PauseReason, string> = {
  credits:
    "This month's free AI replies and your AI balance are both used up, so PostBus has stopped answering on Instagram. Add AI credits or recharge your wallet, and new messages are answered again.",
  daily_cap: `PostBus has sent ${DAY_CAP.toLocaleString("en-IN")} AI replies on Instagram today, which is the daily limit. New messages are answered again from tomorrow.`,
  plan: "This workspace has no active PostBus plan, so PostBus has stopped answering on Instagram. Choose a plan, and new messages are answered again.",
};

const NO_FREE_CREDITS_TEXT =
  "Your AI balance is used up, so PostBus has stopped answering on Instagram. Add AI credits or recharge your wallet, and new messages are answered again.";

const indiaMonth = (time: number) => new Date(time + INDIA_MS).toISOString().slice(0, 7);

/** A credit key works once, also after it was given back. The time makes each try of a reply its own key. */
const creditKey = (key: string, reservedAt: string) => `instagram:${key}:${new Date(reservedAt).getTime()}`;

async function loadConnection(admin: SupabaseClient, organizationId: string): Promise<Connection | null> {
  return unwrap(
    "read the pause",
    await admin
      .from("instagram_connections")
      .select("id, pause_reason, free_notice_month")
      .eq("organization_id", organizationId)
      .in("status", LIVE)
      .maybeSingle()
  );
}

/** Saves only if `column` still has the value in `conn`. Of several calls at once, one gets true. */
async function change(
  admin: SupabaseClient,
  organizationId: string,
  conn: Connection,
  column: "pause_reason" | "free_notice_month",
  values: Partial<Connection>
): Promise<boolean> {
  const update = admin
    .from("instagram_connections")
    .update({ ...values, updated_at: new Date().toISOString() })
    .eq("organization_id", organizationId)
    .eq("id", conn.id);
  const before = conn[column];
  const rows = unwrap<unknown[]>(
    "save the pause",
    await (before === null ? update.is(column, null) : update.eq(column, before)).select("id")
  );
  return rows.length > 0;
}

async function tellOwner(admin: SupabaseClient, organizationId: string, conn: Connection, type: string, title: string, body: string) {
  const saved = await admin.from("notifications").insert({
    organization_id: organizationId,
    type,
    title,
    body,
    entity_type: "instagram_connection",
    entity_id: conn.id,
  });
  unwrap("tell the owner", saved);
}

/** Free replies a month: the workspace's own amount, otherwise the one for everyone. */
async function freeTotal(admin: SupabaseClient, organizationId: string): Promise<number> {
  const amount = () => admin.from("instagram_free_replies").select("monthly_replies");
  const [own, everyone] = await Promise.all([
    amount().eq("organization_id", organizationId).maybeSingle(),
    amount().is("organization_id", null).maybeSingle(),
  ]);
  for (const result of [own, everyone]) unwrap("read the free amount", result);
  return Number((own.data ?? everyone.data)?.monthly_replies ?? 0);
}

/** The owner was told this in the last 24 hours, and no reply could be reserved since. */
async function alreadyTold(admin: SupabaseClient, organizationId: string, reason: PauseReason): Promise<boolean> {
  const texts = reason === "credits" ? [PAUSE_TEXT.credits, NO_FREE_CREDITS_TEXT] : [PAUSE_TEXT[reason]];
  const notices = unwrap<Array<{ body: string; created_at: string }>>(
    "read the notices",
    await admin
      .from("notifications")
      .select("body, created_at")
      .eq("organization_id", organizationId)
      .eq("type", "instagram.paused")
      .gt("created_at", new Date(Date.now() - DAY_MS).toISOString())
      .order("created_at", { ascending: false })
  );
  const last = notices.find(({ body }) => texts.includes(body));
  if (!last) return false;
  const replies = unwrap<unknown[]>(
    "find a later reply",
    await admin
      .from("instagram_reply_usage")
      .select("key")
      .eq("organization_id", organizationId)
      .in("state", ["reserved", "sent"])
      .gt("created_at", last.created_at)
      .limit(1)
  );
  return replies.length === 0;
}

async function pause(admin: SupabaseClient, organizationId: string, conn: Connection, reason: PauseReason, month: string) {
  if (conn.pause_reason === reason) return;
  const values: Partial<Connection> = { pause_reason: reason };
  // This notice also says that the free replies are used up.
  if (reason === "credits") values.free_notice_month = month;
  const text = reason === "credits" && (await freeTotal(admin, organizationId)) === 0 ? NO_FREE_CREDITS_TEXT : PAUSE_TEXT[reason];
  if (!(await change(admin, organizationId, conn, "pause_reason", values))) return;
  if (await alreadyTold(admin, organizationId, reason)) return;
  await tellOwner(admin, organizationId, conn, "instagram.paused", PAUSED, text);
}

/** What pays for a reply after the free ones, and its price in the wallet. Null is what could not be read. */
export async function replyBilling(organizationId: string): Promise<{ billing: "wallet" | "credits" | null; replyPrice: string | null }> {
  let billing: "wallet" | "credits" | null = null;
  try {
    billing = (await walletBillsAi(organizationId, { strict: true })) ? "wallet" : "credits";
    return { billing, replyPrice: billing === "wallet" ? await walletAiPrice(organizationId, "instagram_reply") : null };
  } catch (error) {
    if (error instanceof WalletLookupError) return { billing, replyPrice: null };
    throw error;
  }
}

async function creditsTakeOver(admin: SupabaseClient, organizationId: string, conn: Connection, month: string) {
  if (conn.free_notice_month === month || (await freeTotal(admin, organizationId)) === 0) return;
  const { billing, replyPrice } = await replyBilling(organizationId);
  if (!(await change(admin, organizationId, conn, "free_notice_month", { free_notice_month: month }))) return;
  await tellOwner(
    admin,
    organizationId,
    conn,
    "instagram.free_replies_used",
    "Free Instagram replies are used up",
    `This month's free AI replies on Instagram are used up. From now on, each reply ${replyCost(billing, replyPrice)}. Free replies start again on the 1st.`
  );
}

/** Saves the pause that follows from an answer, and tells the owner. */
async function afterAnswer(admin: SupabaseClient, organizationId: string, conn: Connection | null, answer: Reservation, month: string) {
  if (!conn) return;
  try {
    if (!answer.ok && answer.reason !== "chat_cap") {
      if (answer.reason !== "duplicate") await pause(admin, organizationId, conn, answer.reason, month);
      return;
    }
    // A full chat shows that the plan and the day are fine. It says nothing about credits.
    const over = answer.ok ? conn.pause_reason !== null : conn.pause_reason === "plan" || conn.pause_reason === "daily_cap";
    if (over) await change(admin, organizationId, conn, "pause_reason", { pause_reason: null });
    if (answer.ok && answer.kind === "credit") await creditsTakeOver(admin, organizationId, conn, month);
  } catch (error) {
    // The answer stands: failing here would leave a credit reserved for a reply nobody sends.
    logError("instagram.reply_notice_failed", { organizationId, message: error instanceof Error ? error.message : "unknown" });
  }
}

async function reserveCredit(admin: SupabaseClient, organizationId: string, key: string, reservedAt: string): Promise<boolean> {
  // No model: a price for one model would win over the flat price of a reply.
  const { reserved, status } = await reserveAiCredits(admin, organizationId, {
    qty: 1,
    reason: AI_CREDIT_REASON_INSTAGRAM,
    feature: "instagram_reply",
    idempotencyKey: creditKey(key, reservedAt),
    strictWallet: true,
  });
  if (!reserved && status !== "INSUFFICIENT") throw new Error(`Instagram: could not reserve a credit (${status}).`);
  return reserved;
}

/** Only the reservation made at `reservedAt`: the key may have been reserved again since. */
async function closeRow(admin: SupabaseClient, organizationId: string, key: string, reservedAt: string, state: "sent" | "released") {
  unwrap(
    "settle a reply",
    await admin
      .from("instagram_reply_usage")
      .update({ state })
      .eq("organization_id", organizationId)
      .eq("key", key)
      .eq("state", "reserved")
      .eq("created_at", reservedAt)
  );
}

async function reserve(admin: SupabaseClient, input: { organizationId: string; chatId: string; key: string }, at: string): Promise<Reservation> {
  const { organizationId, chatId, key } = input;
  const answer = unwrap<string>(
    "reserve a reply",
    await admin.rpc("instagram_reserve_reply", {
      p_org: organizationId,
      p_chat: chatId,
      p_key: key,
      p_day_cap: DAY_CAP,
      p_chat_cap: CHAT_CAP,
      p_now: at,
    })
  );
  if (answer === "FREE") return { ok: true, kind: "free" };
  if (answer !== "CREDIT") return { ok: false, reason: answer.toLowerCase() as RefuseReason };
  try {
    if (await reserveCredit(admin, organizationId, key, at)) return { ok: true, kind: "credit" };
  } catch (error) {
    // The credit may be reserved although the answer was lost, except when it was never asked for.
    if (error instanceof WalletLookupError) await closeRow(admin, organizationId, key, at, "released");
    else await settleReply(admin, { organizationId, key, sent: false });
    throw error;
  }
  await closeRow(admin, organizationId, key, at, "released");
  return { ok: false, reason: "credits" };
}

/**
 * Call before every AI reply, also while the workspace is paused: that is how a pause ends.
 * After { ok: true }, always call settleReply with the same key.
 */
export async function reserveReply(
  admin: SupabaseClient,
  input: { organizationId: string; chatId: string; key: string }
): Promise<Reservation> {
  const { organizationId } = input;
  const conn = await loadConnection(admin, organizationId);
  const plan = await getOrganizationEntitlements(admin, organizationId, { strict: true });
  const now = Date.now();
  const answer: Reservation = plan.coverageEnded ? { ok: false, reason: "plan" } : await reserve(admin, input, new Date(now).toISOString());
  await afterAnswer(admin, organizationId, conn, answer, indiaMonth(now));
  return answer;
}

/** Charges the credit or gives it back. Returns whether the reply counts as sent. */
async function settleCredit(admin: SupabaseClient, organizationId: string, key: string, sent: boolean): Promise<boolean> {
  const strict = { strictWallet: true };
  const result: Record<string, unknown> | null = sent
    ? await finalizeAiCreditReservation(admin, organizationId, key, undefined, strict)
    : await releaseAiCreditReservation(admin, organizationId, key, strict);
  // On a repeated call the wallet gives the first result as recordStatus.
  const status = result?.recordStatus ?? result?.status ?? "ERROR";
  if (status === "ERROR" || (sent && status === "MISSING")) throw new Error(`Instagram: could not settle a credit (${status}).`);
  const charged = status === "POSTED" || status === "CHARGED";
  // FREE: the wallet price was set to zero.
  if (sent && !charged && status !== "FREE") logError("instagram.reply_not_charged", { organizationId, key, status });
  return sent || charged;
}

/**
 * Call with sent: false when the send failed or its result is unknown. Safe to call again: the credit is
 * settled first and the row last, so a row that is still 'reserved' is the only sign of unfinished work.
 * Throws when that work could not be finished. `reservedAt` limits it to that reservation: a newer run may
 * have reserved the same key again.
 */
export async function settleReply(
  admin: SupabaseClient,
  input: { organizationId: string; key: string; sent: boolean; reservedAt?: string }
): Promise<void> {
  const { organizationId, key } = input;
  const row = unwrap<{ kind: string; state: string; created_at: string } | null>(
    "read a reservation",
    await admin
      .from("instagram_reply_usage")
      .select("kind, state, created_at")
      .eq("organization_id", organizationId)
      .eq("key", key)
      .maybeSingle()
  );
  if (row && input.reservedAt && new Date(row.created_at).getTime() !== new Date(input.reservedAt).getTime()) return;
  if (row?.state === "released" && input.sent) logError("instagram.reply_not_charged", { organizationId, key, status: "ROW_RELEASED" });
  if (row?.state !== "reserved") return;
  const sent = row.kind === "credit" ? await settleCredit(admin, organizationId, creditKey(key, row.created_at), input.sent) : input.sent;
  await closeRow(admin, organizationId, key, row.created_at, sent ? "sent" : "released");
}

export async function freeRepliesLeft(admin: SupabaseClient, organizationId: string): Promise<{ left: number; total: number }> {
  const now = Date.now();
  const used = () =>
    admin
      .from("instagram_reply_usage")
      .select("key", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .eq("month", indiaMonth(now))
      .eq("kind", "free");
  const [total, sent, waiting] = await Promise.all([
    freeTotal(admin, organizationId),
    used().eq("state", "sent"),
    used().eq("state", "reserved").gt("created_at", new Date(now - STALE_MS).toISOString()),
  ]);
  for (const result of [sent, waiting]) unwrap("count free replies", result);
  return { left: Math.max(0, total - (sent.count ?? 0) - (waiting.count ?? 0)), total };
}

/** Whether a reply would be answered again. Throws when that cannot be read, so the pause stays. */
export async function causeIsGone(admin: SupabaseClient, organizationId: string, reason: PauseReason): Promise<boolean> {
  if ((await getOrganizationEntitlements(admin, organizationId, { strict: true })).coverageEnded) return false;
  if (reason === "plan") return true;
  if (reason === "daily_cap") {
    const today = new Date(Date.now() + INDIA_MS).toISOString().slice(0, 10);
    const ofToday = () =>
      admin
        .from("instagram_reply_usage")
        .select("key", { count: "exact", head: true })
        .eq("organization_id", organizationId)
        .eq("month", today.slice(0, 7))
        .eq("day", today);
    // As in instagram_reserve_reply.
    const [sent, waiting] = await Promise.all([
      ofToday().eq("state", "sent"),
      ofToday().eq("state", "reserved").gt("created_at", new Date(Date.now() - STALE_MS).toISOString()),
    ]);
    for (const result of [sent, waiting]) unwrap("count today's replies", result);
    return (sent.count ?? 0) + (waiting.count ?? 0) < DAY_CAP;
  }
  if ((await freeRepliesLeft(admin, organizationId)).left > 0) return true;
  if (await walletBillsAi(organizationId, { strict: true })) return walletCanPayAi(organizationId, "instagram_reply");
  const balance = unwrap<{ ai_credits_balance: number } | null>(
    "read the credits",
    await admin.from("organizations").select("ai_credits_balance").eq("id", organizationId).maybeSingle()
  );
  return Number(balance?.ai_credits_balance ?? 0) > 0;
}

/**
 * Without a new message a pause would stay on the page after a top-up, a new plan, or a new day or month.
 * Returns where it ran out of time, to go on from there with `from`, or null when it reached the end.
 */
export async function clearEndedPauses(admin: SupabaseClient, hasTime: () => boolean, from?: string | null): Promise<string | null> {
  const PAGE = 100;
  let after = from ?? "00000000-0000-0000-0000-000000000000";
  while (hasTime()) {
    const paused = unwrap<Array<Connection & { organization_id: string; pause_reason: PauseReason }>>(
      "find pauses",
      await admin
        .from("instagram_connections")
        .select("id, organization_id, pause_reason, free_notice_month")
        .in("pause_reason", Object.keys(PAUSE_TEXT))
        .in("status", LIVE)
        .gt("id", after)
        .order("id")
        .limit(PAGE)
    );
    for (const conn of paused) {
      if (!hasTime()) return after;
      const organizationId = conn.organization_id;
      try {
        if (await causeIsGone(admin, organizationId, conn.pause_reason)) await change(admin, organizationId, conn, "pause_reason", { pause_reason: null });
      } catch (error) {
        logError("instagram.pause_check_failed", { organizationId, message: error instanceof Error ? error.message : "unknown" });
      }
      after = conn.id;
    }
    if (paused.length < PAGE) return null;
  }
  return after;
}
