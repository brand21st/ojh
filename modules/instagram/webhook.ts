import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logInfo } from "@/lib/logger";
import { safeEqual } from "@/lib/security/crypto";
import { unwrap } from "@/modules/instagram/db";
import { isInstagramOpenForOrg } from "@/modules/instagram/flags";

export type IgEvent = {
  /** Unique across all accounts, so a repeated event is saved once. */
  key: string;
  igUserId: string;
  /** When the message was sent. For a comment, when Meta sent the event. */
  at: Date;
} & (
  | {
      kind: "message";
      igsid: string;
      mid: string;
      text: string | null;
      media: "photo" | "voice" | "other" | null;
      story: { id: string } | null;
      mention: boolean;
      /** Where Instagram shows the story that mentions the shop. Never opened, logged or given to the AI. */
      mentionUrl: string | null;
    }
  | { kind: "echo"; igsid: string; mid: string; text: string | null }
  | { kind: "deleted"; igsid: string; mid: string }
  | { kind: "postback"; igsid: string; mid: string; title: string }
  | {
      kind: "comment";
      commentId: string;
      mediaId: string;
      /** For a comment on a boosted copy: the post it was made from. Meta does not promise it for our login type. */
      originalMediaId: string | null;
      from: { id: string; username: string };
      text: string;
      parentId: string | null;
    }
);

/** `raw` must be the exact body Meta sent. */
export function verifySignature(raw: string, header: string | null, secret: string): boolean {
  // Anyone can sign with an empty secret.
  if (!header || !secret) return false;
  return safeEqual(header, `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`);
}

export const eventKey = (igUserId: string, kind: IgEvent["kind"], id: string) => `${igUserId}:${kind}:${id}`;

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const asList = (value: unknown): Json[] => (Array.isArray(value) ? value.map(asObject) : []);
const asId = (value: unknown) => (typeof value === "string" && value ? value : null);
/** Without the two things Postgres refuses to store: a zero character and half of an emoji. */
const asText = (value: unknown) =>
  typeof value === "string" && value ? Buffer.from(value.replaceAll("\0", ""), "utf8").toString("utf8") || null : null;

/** Null unless it is a full https address. */
function asLink(value: unknown) {
  const text = asText(value);
  return text && URL.canParse(text) && new URL(text).protocol === "https:" ? text : null;
}

/** Meta uses seconds in some places and milliseconds in others. A future time would keep the 24-hour window open too long. */
function asDate(value: unknown, fallback?: unknown): Date {
  const number = [value, fallback].find((item): item is number => typeof item === "number" && item > 0);
  if (!number) return new Date();
  return new Date(Math.min(number < 1e11 ? number * 1000 : number, Date.now()));
}

const MEDIA: Record<string, "photo" | "voice"> = { image: "photo", audio: "voice" };

function readMessaging(igUserId: string, item: Json, entryTime: unknown): IgEvent | null {
  const sender = asId(asObject(item.sender).id);
  const recipient = asId(asObject(item.recipient).id);
  const message = asObject(item.message);
  const postback = asObject(item.postback);
  const mid = asId(message.mid) ?? asId(postback.mid);
  const outgoing = message.is_echo === true || sender === igUserId;
  const igsid = outgoing ? recipient : sender;
  // A handoff notice from Meta's own assistant has no message id.
  if (!mid || !igsid || igsid === igUserId || message.is_self === true) return null;
  const base = <K extends IgEvent["kind"]>(kind: K) => ({
    kind,
    key: eventKey(igUserId, kind, mid),
    igUserId,
    at: asDate(item.timestamp, entryTime),
    igsid,
    mid,
  });

  if (item.postback) return outgoing ? null : { ...base("postback"), title: asText(postback.title) ?? "" };
  if (message.is_deleted === true) return base("deleted");
  const text = asText(message.text);
  if (outgoing) return { ...base("echo"), text };

  const attachments = asList(message.attachments);
  const types = attachments.map((attachment) => String(attachment.type));
  const mention = types.includes("story_mention");
  const storyId = asId(asObject(asObject(message.reply_to).story).id);
  return {
    ...base("message"),
    text,
    media: mention || (text && !types.length) ? null : (MEDIA[types[0]] ?? "other"),
    story: storyId ? { id: storyId } : null,
    mention,
    mentionUrl: mention ? asLink(asObject(attachments[types.indexOf("story_mention")].payload).url) : null,
  };
}

function readComment(igUserId: string, change: Json, entryTime: unknown): IgEvent | null {
  if (change.field !== "comments") return null;
  const value = asObject(change.value);
  const from = asObject(value.from);
  // Meta documents both names.
  const commentId = asId(value.id) ?? asId(value.comment_id);
  const media = asObject(value.media);
  const mediaId = asId(media.id);
  const fromId = asId(from.id);
  if (!commentId || !mediaId || !fromId || fromId === igUserId) return null;
  return {
    kind: "comment",
    key: eventKey(igUserId, "comment", commentId),
    igUserId,
    at: asDate(entryTime),
    commentId,
    mediaId,
    originalMediaId: asId(media.original_media_id),
    from: { id: fromId, username: asText(from.username) ?? "" },
    text: asText(value.text) ?? "",
    parentId: asId(value.parent_id),
  };
}

/** Takes the result of `parseJson`, which keeps long ids intact. Skips tests to self, comments by the account itself, and every kind we do not use. */
export function parseEvents(body: unknown): IgEvent[] {
  const root = asObject(body);
  if (root.object !== "instagram") return [];
  return asList(root.entry)
    .flatMap((entry) => {
      const igUserId = asId(entry.id);
      if (!igUserId) return [];
      return [
        ...asList(entry.messaging).map((item) => readMessaging(igUserId, item, entry.time)),
        // Meta documents comments both inside `changes` and directly on the entry.
        ...[...asList(entry.changes), entry].map((change) => readComment(igUserId, change, entry.time)),
      ];
    })
    .filter((event) => event !== null);
}

type Account = { id: string; organization_id: string; ig_user_id: string; username: string | null };

/** Returns the ids of new rows. Events for accounts nobody has connected are dropped. Call once per request: it logs the counts. */
export async function saveEvents(admin: SupabaseClient, events: IgEvent[]): Promise<string[]> {
  const rows = await eventRows(admin, events);
  const saved = rows.length
    ? unwrap<Array<{ id: string }>>(
        "save events",
        await admin.from("instagram_events").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true }).select("id")
      )
    : [];
  // Events in none of the last two counts were repeats.
  logInfo("instagram.webhook_received", { received: events.length, saved: saved.length, dropped: events.length - rows.length });
  return saved.map((row) => row.id);
}

async function eventRows(admin: SupabaseClient, events: IgEvent[]) {
  if (!events.length) return [];
  // Across workspaces on purpose: the account is what tells us the workspace. Only one can have it live.
  const accounts = unwrap<Account[]>(
    "find the account",
    await admin
      .from("instagram_connections")
      .select("id, organization_id, ig_user_id, username")
      .in("ig_user_id", [...new Set(events.map((event) => event.igUserId))])
      .in("status", ["CONNECTED", "RECONNECT_NEEDED"])
  );
  const byIgUser = new Map(
    accounts.filter((account) => isInstagramOpenForOrg(account.organization_id)).map((account) => [account.ig_user_id, account])
  );
  return events.flatMap((event) => {
    const account = byIgUser.get(event.igUserId);
    if (!account) return [];
    // The account's own comment may carry an id other than the account's.
    if (event.kind === "comment" && event.from.username.toLowerCase() === account.username?.toLowerCase()) return [];
    return [{
      dedupe_key: event.key,
      organization_id: account.organization_id,
      connection_id: account.id,
      kind: event.kind,
      payload: { ...event, at: event.at.toISOString() },
    }];
  });
}
