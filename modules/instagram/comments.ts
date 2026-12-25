import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { publicAppOrigin } from "@/lib/auth/urls";
import { logError, logInfo } from "@/lib/logger";
import { insertOnce } from "@/lib/supabase/insert-once";
import { getOrganizationEntitlements } from "@/modules/billing/entitlements";
import { pickCampaign, readCampaigns, type Campaign } from "@/modules/instagram/campaigns";
import { findChat, finishCampaignSend } from "@/modules/instagram/chats";
import { InstagramError, replyToComment, sendText } from "@/modules/instagram/client";
import { loadConnection, loadToken, type Connection } from "@/modules/instagram/connection";
import { unwrap } from "@/modules/instagram/db";
import { productsForPost } from "@/modules/instagram/post-products";
import { buyableProducts, createClick } from "@/modules/instagram/products";
import { endSlowDown, isSwitchedOn, reactTo } from "@/modules/instagram/reply";
import { fitBytes } from "@/modules/instagram/safety";
import type { IgEvent } from "@/modules/instagram/webhook";

type CommentEvent = Extract<IgEvent, { kind: "comment" }>;
/** "until": take the event again then. Waiting uses up no attempt. */
type Handled = "done" | { until: Date };

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Meta takes a private reply to a comment for 7 days. */
const MAX_AGE_MS = 7 * DAY_MS;
const PERSON_HOURS = 24;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "unknown");
/** The later end of the waits that Instagram asked for, for comments and for the whole account. Null when there is none. */
function waitEnd(conn: Connection | null): Date | null {
  const end = Math.max(...[conn?.commentsAfter, conn?.sendAfter].map((time) => (time ? Date.parse(time) : 0)));
  return end > Date.now() ? new Date(end) : null;
}

// ---------------------------------------------------------------- the message

const MAX_BYTES = 1000;
/** A name keeps this much, about 10 Malayalam letters, before the seller's message is shortened. */
const MIN_NAME_BYTES = 40;
const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const cut = (text: string, max: number) => (bytes(text) <= max ? text : `${fitBytes(text, max - bytes("…")).trimEnd()}…`);

/** At most 1000 bytes. Names are shortened first, then the message. Prices and links are always whole. */
export function campaignText(input: { message: string; products: Array<{ name: string; price: string; url: string }> }): string {
  const products = input.products.map((product) => ({ ...product, name: product.name.replace(/\s+/g, " ").trim() }));
  const write = (message: string, names: string[]) =>
    [message, ...products.map(({ price, url }, index) => `${names[index]} - ${price}\n${url}`)].join("\n\n");
  const room = MAX_BYTES - bytes(write("", products.map(() => "")));
  let left = Math.max(room - bytes(input.message), MIN_NAME_BYTES * products.length);
  const names = products.map(({ name }, index) => {
    const short = cut(name, Math.floor(left / (products.length - index)));
    left -= bytes(short);
    return short;
  });
  return write(cut(input.message, room - bytes(names.join(""))), names);
}

// ---------------------------------------------------------------- one comment

/** For a comment that gets nothing and leaves no row. Never says who wrote what. */
function skip(conn: Connection, reason: "too_old" | "plan" | "no_access" | "switched_off" | "already_messaged", campaign?: Campaign): Handled {
  logInfo("instagram.comment_not_answered", { organizationId: conn.organizationId, campaignId: campaign?.id, reason });
  return "done";
}

/** A send this comment has already. One still `sending` belongs to a worker that died, perhaps after its DM went out. */
async function wasTakenOn(admin: SupabaseClient, conn: Connection, commentId: string): Promise<boolean> {
  const sends = () => admin.from("instagram_campaign_sends");
  const send = unwrap<{ id: string; state: string; person_id: string | null } | null>(
    "find a campaign send",
    await sends().select("id, state, person_id").eq("organization_id", conn.organizationId).eq("comment_id", commentId).maybeSingle()
  );
  if (send?.state === "sending") {
    unwrap(
      "close a campaign send",
      await sends()
        .update({ state: "unknown", chat_id: send.person_id && (await findChat(admin, conn, send.person_id)) })
        .eq("organization_id", conn.organizationId)
        .eq("id", send.id)
        .eq("state", "sending")
    );
    logError("instagram.campaign_dm_unclear", { organizationId: conn.organizationId, sendId: send.id });
  }
  return send !== null;
}

/** For a comment that ends before anyone is claimed. */
async function saveResult(
  admin: SupabaseClient,
  conn: Connection,
  { campaign, event, mediaId, state }: { campaign: Campaign; event: CommentEvent; mediaId: string; state: "no_products" | "failed" }
) {
  const { data, error } = await insertOnce(
    admin,
    "instagram_campaign_sends",
    {
      organization_id: conn.organizationId,
      connection_id: conn.id,
      campaign_id: campaign.id,
      media_id: mediaId,
      comment_id: event.commentId,
      person_id: event.from.id,
      state,
    },
    "organization_id,comment_id"
  );
  if (error && error.code !== "23505") unwrap("save the result of a comment", { data, error });
}

/**
 * Lets go of a send whose DM surely did not go out, so the person can be answered. With `failed` it stays in the numbers.
 * Tried twice: a send that is not let go of looks like one that may have arrived.
 */
async function letGo(admin: SupabaseClient, conn: Connection, sendId: string, failed = false) {
  const release = async () =>
    unwrap("let go of a campaign send", await admin.rpc("instagram_release_campaign_send", { p_org: conn.organizationId, p_send: sendId, p_failed: failed }));
  try {
    await release();
  } catch {
    await release();
  }
}

/** Claims the person and post, and writes the DM. Null when there is nothing to send. An error leaves no claim behind. */
async function prepare(
  admin: SupabaseClient,
  conn: Connection,
  input: { campaign: Campaign; event: CommentEvent; mediaId: string; products: Array<{ id: string; name: string; price: string }> }
): Promise<{ sendId: string; text: string } | null> {
  const { organizationId } = conn;
  const { campaign, event, products } = input;
  // Made here and not by the database: when its answer is lost, we still know what to let go of.
  const sendId = randomUUID();
  try {
    const claimed = unwrap<string | null>(
      "claim a campaign send",
      await admin.rpc("instagram_claim_campaign_send", {
        p_org: organizationId,
        p_connection: conn.id,
        p_campaign: campaign.id,
        p_send: sendId,
        p_media: input.mediaId,
        p_comment: event.commentId,
        p_person: event.from.id,
        p_hours: PERSON_HOURS,
      })
    );
    if (!claimed) return null;
    const lines: Array<{ name: string; price: string; url: string }> = [];
    for (const { id, name, price } of products) {
      const code = await createClick(admin, { organizationId, chatId: null, productId: id, campaignSendId: sendId });
      lines.push({ name, price, url: `${publicAppOrigin()}/ig/${code}` });
    }
    return { sendId, text: campaignText({ message: campaign.message, products: lines }) };
  } catch (error) {
    await letGo(admin, conn, sendId);
    throw error;
  }
}

/** The next of the campaign's replies. It is extra: whatever happens here, the DM was sent. */
async function replyInPublic(admin: SupabaseClient, conn: Connection, token: string, campaign: Campaign, commentId: string) {
  if (!campaign.publicReplies.length) return;
  const { organizationId } = conn;
  try {
    const { count, error } = await admin
      .from("instagram_campaign_sends")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .eq("campaign_id", campaign.id)
      .eq("state", "sent");
    unwrap("count the campaign's sends", { data: count, error });
    await replyToComment(token, commentId, campaign.publicReplies[Math.max(0, (count ?? 1) - 1) % campaign.publicReplies.length]);
  } catch (error) {
    const known = error instanceof InstagramError ? error : null;
    logError("instagram.public_reply_failed", { organizationId, campaignId: campaign.id, kind: known?.kind ?? "internal", code: known?.code });
    if (known) await reactTo(admin, conn, token, known, "comments");
  }
}

/** Never throws an InstagramError. "unknown" also covers whatever else can break while Instagram has the request. */
async function sendDm(conn: Connection, token: string, commentId: string, text: string) {
  try {
    return await sendText(token, conn.igUserId, { commentId }, text);
  } catch (error) {
    return error instanceof InstagramError ? error : new InstagramError("The send broke off.", "unknown");
  }
}

async function afterRefusal(admin: SupabaseClient, conn: Connection, token: string, error: InstagramError): Promise<Handled> {
  await reactTo(admin, conn, token, error, "comments");
  if (error.kind !== "rate_limit") return "done";
  return { until: waitEnd(await loadConnection(admin, conn.organizationId)) ?? new Date(Date.now() + MINUTE_MS) };
}

/**
 * Answers one comment from the campaign that fits it: one DM with products, then an optional public reply. Safe to call
 * again for the same comment. The claim and the send row are saved before the DM, so whatever breaks, a second DM never
 * goes out, and a comment that was taken on keeps a row that says how it ended.
 * All calls together end well inside the 2 minutes for which an event is held: at most 20 s for the post, 20 s for the AI,
 * 10 s for the DM and 10 s for the public reply. `arrivedAt` is when the event reached us.
 */
export async function handleComment(admin: SupabaseClient, conn: Connection, event: CommentEvent, arrivedAt: Date): Promise<Handled> {
  const { organizationId } = conn;
  // First, so that a send left open is closed even when the campaign has stopped since.
  if (await wasTakenOn(admin, conn, event.commentId)) return "done";
  // An answer to somebody else's comment.
  if (event.parentId) return "done";
  const lastMoment = event.at.getTime() + MAX_AGE_MS;
  if (arrivedAt.getTime() > lastMoment) return skip(conn, "too_old");
  if (!isSwitchedOn(conn, conn.id, "commentsOn")) return "done";
  const mediaId = event.originalMediaId ?? event.mediaId;
  const campaigns = (await readCampaigns(admin, organizationId)).filter(({ connectionId }) => connectionId === conn.id);
  const campaign = pickCampaign(campaigns, { mediaId, text: event.text, at: event.at });
  if (!campaign) return "done";
  // Only the plan: a pause for credits or for the AI's daily limit is about AI replies, and these DMs are free.
  if ((await getOrganizationEntitlements(admin, organizationId, { strict: true })).coverageEnded) return skip(conn, "plan", campaign);
  if (Date.now() > lastMoment) {
    // It waited too long.
    await saveResult(admin, conn, { campaign, event, mediaId, state: "failed" });
    return "done";
  }
  const until = waitEnd(conn);
  if (until) return { until };
  const token = await loadToken(admin, conn.id);
  if (!token) return skip(conn, "no_access", campaign);

  let productIds: string[];
  if (campaign.products.mode === "pick") productIds = campaign.products.ids;
  else {
    try {
      const picked = await productsForPost(admin, conn, token, mediaId);
      if (!Array.isArray(picked)) return picked;
      productIds = picked;
    } catch (error) {
      if (!(error instanceof InstagramError)) throw error;
      const next = await afterRefusal(admin, conn, token, error);
      if (next !== "done") return next;
      throw error;
    }
  }
  const products = await buyableProducts(admin, organizationId, productIds);
  if (!products.length) {
    await saveResult(admin, conn, { campaign, event, mediaId, state: "no_products" });
    return "done";
  }

  // The AI may have taken a while, and other comments may have met Instagram's limit.
  const now = await loadConnection(admin, organizationId);
  if (!isSwitchedOn(now, conn.id, "commentsOn")) return skip(conn, "switched_off", campaign);
  const waitUntil = waitEnd(now);
  if (waitUntil) return { until: waitUntil };

  const dm = await prepare(admin, conn, { campaign, event, mediaId, products });
  if (!dm) return skip(conn, "already_messaged", campaign);
  const { sendId, text } = dm;
  const at = new Date();
  const result = await sendDm(conn, token, event.commentId, text);
  if (!(result instanceof InstagramError)) {
    const person = result.recipientId ?? event.from.id;
    // When this fails, the next try finds the row still `sending`, and the echo shows that the DM arrived.
    await finishCampaignSend(admin, organizationId, sendId, { status: "sent", person, text, at, mid: result.messageId, username: event.from.username });
    try {
      await endSlowDown(admin, conn, "comments");
      await replyInPublic(admin, conn, token, campaign, event.commentId);
    } catch (error) {
      logError("instagram.after_campaign_dm_failed", { organizationId, sendId, message: messageOf(error) });
    }
    return "done";
  }

  logError("instagram.campaign_dm_failed", { organizationId, campaignId: campaign.id, sendId, kind: result.kind, code: result.code });
  if (result.kind === "unknown") {
    await finishCampaignSend(admin, organizationId, sendId, { status: "unknown", person: event.from.id, text, at, username: event.from.username });
    return "done";
  }
  const again = result.kind === "rate_limit" || result.kind === "temporary";
  let stuck: unknown = null;
  try {
    await letGo(admin, conn, sendId, !again);
  } catch (error) {
    stuck = error;
  }
  // Also when letting go failed: the account must slow down, or connect again, in any case.
  const next = await afterRefusal(admin, conn, token, result);
  if (stuck) throw stuck;
  if (result.kind === "temporary") throw result;
  return next;
}
