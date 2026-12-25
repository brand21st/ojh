import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { publicAppOrigin } from "@/lib/auth/urls";

/** The only file that calls Meta. It never retries: callers decide from the error's kind. */
const GRAPH = "https://graph.instagram.com";
const API = `${GRAPH}/v27.0`;
const SCOPES =
  "instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments,instagram_business_manage_insights";
const EVENTS = "messages,message_echoes,messaging_postbacks,comments";
const TIMEOUT_MS = 10_000;
const MAX_TEXT_BYTES = 1000;
const MAX_CARD_CHARS = 80;
const MAX_CARDS = 5;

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
    readonly code: number | null = null
  ) {
    super(message);
    this.name = "InstagramError";
  }
}

export type Recipient = { igsid: string } | { commentId: string };
export type Card = { title: string; subtitle: string; imageUrl: string | null; url: string };

type Json = Record<string, unknown>;
type Failure = { status: number; code: number | null; subcode: number | null; transient: boolean };

const RATE_LIMIT_CODES = new Set([4, 17, 32, 341, 368, 613, 80002, 80006]);
/** Meta's words for these under code 10: "This message is sent outside of allowed window." */
const WINDOW_SUBCODES = new Set([2534022, 2018278, 2018065]);
/** Under code 200: the owner turned off access to Instagram messages. */
const ACCESS_WITHDRAWN_SUBCODE = 2534041;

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
    const json: unknown = JSON.parse(raw.replace(/"(id|user_id|comment_id|parent_id)"\s*:\s*(\d+)/g, '"$1":"$2"'));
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
  throw new InstagramError(`Instagram refused: ${action} (${codes}).`, errorKind(failure, sending), failure.code);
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

async function send(token: string, igUserId: string, to: Recipient, message: Json): Promise<{ messageId: string }> {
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
  return { messageId };
}

/**
 * Text over 1000 bytes is refused before any call, not cut: a blind cut could end inside a price
 * or a link. Callers shorten it first. Malayalam and Hindi letters take 3 bytes each.
 */
export async function sendText(token: string, igUserId: string, to: Recipient, text: string): Promise<{ messageId: string }> {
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
  return send(token, igUserId, { igsid }, {
    attachment: { type: "template", payload: { template_type: "generic", elements } },
  });
}
