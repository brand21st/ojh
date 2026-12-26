import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { publicAppOrigin } from "@/lib/auth/urls";

/**
 * The only file that calls Meta. It never retries: callers decide from the error's kind.
 * Reading posts and their numbers may ask again for less, when Meta refuses a field or a metric.
 */
const GRAPH = "https://graph.instagram.com";
const API = `${GRAPH}/v27.0`;
const SCOPES =
  "instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments,instagram_business_manage_insights";
const EVENTS = "messages,message_echoes,messaging_postbacks,comments";
const TIMEOUT_MS = 10_000;
const MAX_TEXT_BYTES = 1000;
const MAX_CARD_CHARS = 80;
const MAX_CARDS = 5;
const POSTS_PER_PAGE = 24;

/**
 * auth: the seller must connect again. rate_limit: wait. window: the 24-hour window is closed.
 * temporary: safe to try later; never used for a message. rejected: will never work as sent.
 * unknown: a message that may or may not have reached the customer. Never send it again.
 */
export type InstagramErrorKind = "auth" | "rate_limit" | "window" | "temporary" | "rejected" | "unknown";

/** The message holds only our own words and Meta's code numbers, so it is safe to log. */
export class InstagramError extends Error {
  constructor(
    message: string,
    readonly kind: InstagramErrorKind,
    readonly code: number | null = null,
    readonly subcode: number | null = null
  ) {
    super(message);
    this.name = "InstagramError";
  }
}

export type Recipient = { igsid: string } | { commentId: string };
export type Card = { title: string; subtitle: string; imageUrl: string | null; url: string };
export type Post = {
  id: string;
  permalink: string | null;
  thumbnailUrl: string | null;
  caption: string | null;
  /** Set when Meta refused to give captions, so a null caption says nothing. */
  captionRefused?: true;
  isReel: boolean;
  postedAt: string | null;
};
/** Null: Meta did not give the number. It is never 0 for that reason. */
export type PostNumbers = Record<"views" | "reach" | "likes" | "comments" | "saves" | "shares", number | null>;

type Json = Record<string, unknown>;
type Failure = { status: number; code: number | null; subcode: number | null; transient: boolean };

const RATE_LIMIT_CODES = new Set([4, 17, 32, 341, 368, 613, 80002, 80006]);
/** Meta's words for these under code 10: "This message is sent outside of allowed window." */
const WINDOW_SUBCODES = new Set([2534022, 2018278, 2018065]);
/** Under code 200: the owner turned off access to Instagram messages. */
const ACCESS_WITHDRAWN_SUBCODE = 2534041;
/** Under code 100: "Object with ID does not exist, cannot be loaded due to missing permissions". */
const MISSING_SUBCODE = 33;

/** Missing capability, bad input, no permission, person unavailable, sending switched off. */
const isRefusal = (code: number) => code === 3 || code === 100 || (code >= 200 && code <= 299) || code === 551 || code === 2022;

function errorKind({ status, code, subcode, transient }: Failure, sending: boolean): InstagramErrorKind {
  if (code === 190 || code === 102) return "auth";
  if (code === 200 && subcode === ACCESS_WITHDRAWN_SUBCODE) return "auth";
  if (code !== null && RATE_LIMIT_CODES.has(code)) return "rate_limit";
  if (code === 10) {
    if (subcode !== null) return sending && WINDOW_SUBCODES.has(subcode) ? "window" : "rejected";
    return sending ? "window" : "auth";
  }
  // Any other failed send counts as refused only when Meta's code says so. The rest, including
  // code 1 (documented for messages that were delivered) and code 2, may have gone out.
  if (sending) return code !== null && isRefusal(code) ? "rejected" : "unknown";
  if (code === 1 || code === 2 || code === -1 || code === -2) return "temporary";
  if (code === null && status === 401) return "auth";
  if (code === null && status === 429) return "rate_limit";
  if (status >= 500 || status === 408 || (code === null && status < 300)) return "temporary";
  return transient ? "temporary" : "rejected";
}

const asNumber = (value: unknown) => (typeof value === "number" ? value : null);
const asText = (value: unknown) => (typeof value === "string" && value ? value : null);

/** Null unless `raw` is a JSON object. Meta may send ids as numbers too long for JavaScript, which would change their last digits. */
export function parseJson(raw: string): Json | null {
  try {
    const json: unknown = JSON.parse(raw.replace(/"(id|user_id|recipient_id|comment_id|parent_id|original_media_id)"\s*:\s*(\d+)/g, '"$1":"$2"'));
    return json && typeof json === "object" ? (json as Json) : null;
  } catch {
    return null;
  }
}

type Call = { url: string; action: string; method?: string; token?: string; json?: unknown; form?: URLSearchParams; sending?: boolean };

async function request({ url, action, method = "GET", token, json, form, sending = false }: Call): Promise<Json> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json) headers["Content-Type"] = "application/json";
  let status: number;
  let raw: string;
  try {
    const response = await fetch(url, {
      method,
      headers,
      body: json ? JSON.stringify(json) : form,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = response.status;
    raw = await response.text();
  } catch {
    // The original error is dropped: it can carry the address, and with it a token.
    throw new InstagramError(`Instagram did not answer: ${action}.`, sending ? "unknown" : "temporary");
  }
  const body = parseJson(raw);
  if (status >= 200 && status < 300 && body && !body.error) return body;
  // The login address puts the code at the top level; every other address uses `error`.
  const error = (body?.error && typeof body.error === "object" ? body.error : body ?? {}) as Json;
  const failure = {
    status,
    code: asNumber(error.code),
    subcode: asNumber(error.error_subcode),
    transient: error.is_transient === true,
  };
  const codes = `HTTP ${status}, code ${failure.code ?? "none"}, subcode ${failure.subcode ?? "none"}`;
  throw new InstagramError(`Instagram refused: ${action} (${codes}).`, errorKind(failure, sending), failure.code, failure.subcode);
}

/** Some answers arrive as `{ data: [value] }`, some as the value itself. */
function firstRow(body: Json): Json {
  const row: unknown = Array.isArray(body.data) ? body.data[0] : body;
  return row && typeof row === "object" ? (row as Json) : {};
}

function unreadable(action: string, kind: "temporary" | "unknown" = "temporary") {
  return new InstagramError(`Instagram gave an unreadable answer: ${action}.`, kind);
}

function appCredentials() {
  const id = process.env.INSTAGRAM_APP_ID?.trim();
  const secret = process.env.INSTAGRAM_APP_SECRET?.trim();
  if (!id || !secret) throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Instagram is not configured.");
  return { id, secret };
}

/** Must match an address in the Meta app settings exactly, and be the same in both login steps. */
const redirectUri = () => `${publicAppOrigin()}/api/instagram/callback`;

export function authorizeUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: appCredentials().id,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPES,
    state,
  });
  return `https://www.instagram.com/oauth/authorize?${params}`;
}

/** Meta takes the token only in the address here, unlike every other call. */
async function longToken(path: string, params: Record<string, string>, action: string) {
  const body = await request({ url: `${GRAPH}/${path}?${new URLSearchParams(params)}`, action });
  const token = asText(body.access_token);
  const expiresIn = asNumber(body.expires_in);
  if (!token || !expiresIn || expiresIn <= 0) throw unreadable(action);
  return { token, expiresIn };
}

/** Trades the one-time login code for a 1-hour token, then that for a 60-day token. */
export async function exchangeCode(
  code: string
): Promise<{ token: string; expiresIn: number; appScopedId: string; permissions: string[] }> {
  const { id, secret } = appCredentials();
  const action = "finish login";
  const short = firstRow(
    await request({
      url: "https://api.instagram.com/oauth/access_token",
      action,
      method: "POST",
      form: new URLSearchParams({
        client_id: id,
        client_secret: secret,
        grant_type: "authorization_code",
        redirect_uri: redirectUri(),
        code: code.replace(/#_$/, ""),
      }),
    })
  );
  const shortToken = asText(short.access_token);
  const appScopedId = asText(short.user_id);
  if (!shortToken || !appScopedId) throw unreadable(action);
  const granted = Array.isArray(short.permissions) ? short.permissions.map(String) : (asText(short.permissions) ?? "").split(",");
  const long = await longToken(
    "access_token",
    { grant_type: "ig_exchange_token", client_secret: secret, access_token: shortToken },
    action
  );
  return { ...long, appScopedId, permissions: granted.map((name) => name.trim()).filter(Boolean) };
}

export function refreshToken(token: string): Promise<{ token: string; expiresIn: number }> {
  return longToken("refresh_access_token", { grant_type: "ig_refresh_token", access_token: token }, "renew access");
}

/** `igUserId` is the id webhooks use. `accountType` is upper case: BUSINESS or MEDIA_CREATOR. */
export async function getAccount(token: string): Promise<{ igUserId: string; username: string; accountType: string }> {
  const action = "read account";
  const row = firstRow(await request({ url: `${API}/me?fields=user_id,username,account_type`, action, token }));
  const igUserId = asText(row.user_id);
  const username = asText(row.username);
  if (!igUserId || !username) throw unreadable(action);
  return { igUserId, username, accountType: (asText(row.account_type) ?? "").toUpperCase() };
}

/** Refused for someone who only commented: Meta shares a profile after the person messages the shop. */
export async function getCustomer(token: string, igsid: string): Promise<{ username: string | null; name: string | null }> {
  const url = `${API}/${encodeURIComponent(igsid)}?fields=username,name`;
  const row = firstRow(await request({ url, action: "read customer", token }));
  return { username: asText(row.username), name: asText(row.name) };
}

async function changeSubscription(token: string, igUserId: string, method: "POST" | "DELETE") {
  const action = method === "POST" ? "turn on events" : "turn off events";
  const query = method === "POST" ? `?subscribed_fields=${EVENTS}` : "";
  const url = `${API}/${encodeURIComponent(igUserId)}/subscribed_apps${query}`;
  const body = await request({ url, action, method, token });
  if (body.success !== true) throw unreadable(action);
}

export const subscribe = (token: string, igUserId: string): Promise<void> => changeSubscription(token, igUserId, "POST");
export const unsubscribe = (token: string, igUserId: string): Promise<void> => changeSubscription(token, igUserId, "DELETE");

/** Meta can also give code 100 for a moment ("temporary"). That says nothing about the post. */
const isBadRequest = (error: unknown): error is InstagramError => error instanceof InstagramError && error.kind === "rejected" && error.code === 100;
const isMissing = (error: unknown) => isBadRequest(error) && error.subcode === MISSING_SUBCODE;
/** Code 100 is "invalid parameter": here, a field or metric this login or this kind of post does not have. */
const isRefusedField = (error: unknown) => isBadRequest(error) && !isMissing(error);

function toPost(row: Json, captionRefused: boolean): Post | null {
  const id = asText(row.id);
  if (!id) return null;
  const permalink = asText(row.permalink);
  const posted = new Date(asText(row.timestamp) ?? NaN);
  return {
    id,
    permalink,
    // For a video, media_url is the video file, not a picture.
    thumbnailUrl: asText(row.thumbnail_url) ?? (row.media_type === "VIDEO" ? null : asText(row.media_url)),
    caption: asText(row.caption),
    ...(captionRefused ? { captionRefused } : {}),
    isReel: permalink?.includes("/reel/") ?? false,
    postedAt: Number.isNaN(posted.getTime()) ? null : posted.toISOString(),
  };
}

/** Meta lists `caption` for another login type, so a refusal of it must not hide the posts. */
async function readPosts(token: string, path: string, action: string, params: Record<string, string> = {}) {
  const fields = "id,permalink,media_type,media_url,thumbnail_url,timestamp";
  const read = (names: string) => request({ url: `${API}/${path}?${new URLSearchParams({ fields: names, ...params })}`, action, token });
  try {
    return { body: await read(`${fields},caption`), captionRefused: false };
  } catch (error) {
    if (!isRefusedField(error)) throw error;
    return { body: await read(fields), captionRefused: true };
  }
}

/** Meta gives a cursor on the last page too; only `next` says that more follows. */
function nextPage(body: Json): string | null {
  const paging = body.paging as { next?: unknown; cursors?: { after?: unknown } } | undefined;
  return paging?.next ? asText(paging.cursors?.after) : null;
}

/** Newest first, 24 a page, without stories. Pass `next` as `after` for the following page. */
export async function listPosts(token: string, igUserId: string, after?: string): Promise<{ posts: Post[]; next: string | null }> {
  const action = "list posts";
  const { body, captionRefused } = await readPosts(token, `${encodeURIComponent(igUserId)}/media`, action, {
    limit: String(POSTS_PER_PAGE),
    ...(after ? { after } : {}),
  });
  if (!Array.isArray(body.data)) throw unreadable(action);
  const posts = body.data
    .map((row: unknown) => (row && typeof row === "object" ? toPost(row as Json, captionRefused) : null))
    .filter((post): post is Post => post !== null && !post.permalink?.includes("/stories/"));
  return { posts, next: nextPage(body) };
}

/** Enough for the 100 stories that an account can post in a day, at 25 a page. */
const STORY_PAGES = 5;

/** The stories that are live now. Meta leaves out live videos and stories that the account shared again. */
export async function listStories(token: string, igUserId: string): Promise<Post[]> {
  const action = "list stories";
  // By id: a page can overlap with the one before, or be the same one again.
  const stories = new Map<string, Post>();
  const cursors = new Set<string>();
  let after: string | null = null;
  for (let page = 0; page < STORY_PAGES; page++) {
    const { body, captionRefused }: Awaited<ReturnType<typeof readPosts>> = await readPosts(token, `${encodeURIComponent(igUserId)}/stories`, action, after ? { after } : {});
    if (!Array.isArray(body.data)) throw unreadable(action);
    for (const row of body.data as unknown[]) {
      const story = row && typeof row === "object" ? toPost(row as Json, captionRefused) : null;
      if (story && !stories.has(story.id)) stories.set(story.id, story);
    }
    after = nextPage(body);
    if (!after || cursors.has(after)) break;
    cursors.add(after);
  }
  return [...stories.values()];
}

/** Null only when Meta says the post does not exist or cannot be seen. Any other failure throws. */
export async function getPost(token: string, mediaId: string): Promise<Post | null> {
  const action = "read post";
  let answer: Awaited<ReturnType<typeof readPosts>>;
  try {
    answer = await readPosts(token, encodeURIComponent(mediaId), action);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const post = toPost(firstRow(answer.body), answer.captionRefused);
  if (!post) throw unreadable(action);
  return post;
}

const asCount = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : null);

async function readMetrics(token: string, mediaId: string, metrics: string): Promise<Map<unknown, number | null>> {
  const url = `${API}/${encodeURIComponent(mediaId)}/insights?metric=${metrics}`;
  const body = await request({ url, action: "read post numbers", token });
  const rows = (Array.isArray(body.data) ? body.data : []) as ({ name?: unknown; values?: { value?: unknown }[] } | null)[];
  return new Map(rows.map((row) => [row?.name, asCount(row?.values?.[0]?.value)]));
}

/**
 * Needs the insights permission; without it Meta's refusal reads as `auth`, so check the permission first.
 * If Meta refuses the whole request over one metric, each is asked for alone and only the refused ones stay null.
 */
export async function getPostNumbers(token: string, mediaId: string): Promise<PostNumbers> {
  const metrics = ["views", "reach", "likes", "comments", "saved", "shares"];
  let found: Map<unknown, number | null>;
  try {
    found = await readMetrics(token, mediaId, metrics.join());
  } catch (error) {
    if (!isRefusedField(error)) throw error;
    found = new Map();
    for (const metric of metrics) {
      try {
        for (const [name, value] of await readMetrics(token, mediaId, metric)) found.set(name, value);
      } catch (refusal) {
        if (!isRefusedField(refusal)) throw refusal;
      }
    }
  }
  const number = (name: string) => found.get(name) ?? null;
  return {
    views: number("views"),
    reach: number("reach"),
    likes: number("likes"),
    comments: number("comments"),
    saves: number("saved"),
    shares: number("shares"),
  };
}

/** A public reply under the comment. It is a send: never repeat one that ends as `unknown`. */
export async function replyToComment(token: string, commentId: string, text: string): Promise<void> {
  if (!text.trim()) throw new InstagramError("The reply is empty.", "rejected");
  const action = "reply to comment";
  const url = `${API}/${encodeURIComponent(commentId)}/replies`;
  const body = await request({ url, action, method: "POST", token, json: { message: text }, sending: true });
  if (!asText(body.id)) throw unreadable(action, "unknown");
}

type Sent = { messageId: string; recipientId: string | null };

async function send(token: string, igUserId: string, to: Recipient, message: Json): Promise<Sent> {
  const action = "send message";
  const body = await request({
    url: `${API}/${encodeURIComponent(igUserId)}/messages`,
    action,
    method: "POST",
    token,
    json: { recipient: "igsid" in to ? { id: to.igsid } : { comment_id: to.commentId }, message },
    sending: true,
  });
  const messageId = asText(body.message_id);
  if (!messageId) throw unreadable(action, "unknown");
  return { messageId, recipientId: asText(body.recipient_id) };
}

/**
 * Text over 1000 bytes is refused before any call, not cut: a blind cut could end inside a price
 * or a link. Callers shorten it first. Malayalam and Hindi letters take 3 bytes each.
 * `recipientId` is the person's id, which a private reply to a comment does not know beforehand.
 */
export async function sendText(token: string, igUserId: string, to: Recipient, text: string): Promise<Sent> {
  if (!text.trim()) throw new InstagramError("The message is empty.", "rejected");
  if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) {
    throw new InstagramError(`The message is over ${MAX_TEXT_BYTES} bytes.`, "rejected");
  }
  return send(token, igUserId, to, { text });
}

/** Cuts between whole letters, so an Indian letter with its vowel signs, or an emoji, stays in one piece. */
export function shorten(value: string) {
  if (value.length <= MAX_CARD_CHARS) return value;
  let kept = "";
  for (const { segment } of new Intl.Segmenter().segment(value)) {
    if (kept.length + segment.length > MAX_CARD_CHARS - 1) break;
    kept += segment;
  }
  return `${kept.trimEnd()}…`;
}

/** Titles and subtitles over 80 characters are shortened with "…". Prices belong at the start. */
export async function sendCards(token: string, igUserId: string, igsid: string, cards: Card[]): Promise<{ messageId: string }> {
  if (!cards.length || cards.length > MAX_CARDS) {
    throw new InstagramError(`A card message needs 1 to ${MAX_CARDS} cards.`, "rejected");
  }
  const elements = cards.map((card) => ({
    title: shorten(card.title),
    ...(card.subtitle ? { subtitle: shorten(card.subtitle) } : {}),
    ...(card.imageUrl ? { image_url: card.imageUrl } : {}),
    buttons: [{ type: "web_url", title: "Buy now", url: card.url }],
  }));
  const { messageId } = await send(token, igUserId, { igsid }, {
    attachment: { type: "template", payload: { template_type: "generic", elements } },
  });
  return { messageId };
}
