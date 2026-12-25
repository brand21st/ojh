import { randomBytes } from "node:crypto";
import { createTransport } from "nodemailer";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES, type ErrorCode } from "@/lib/api/errors";
import { publicAppOrigin } from "@/lib/auth/urls";
import { logError, logInfo } from "@/lib/logger";
import { decryptSecret, encryptSecret, hmacSha256, safeEqual } from "@/lib/security/crypto";
import {
  InstagramError,
  authorizeUrl,
  exchangeCode,
  getAccount,
  refreshToken,
  subscribe,
  unsubscribe,
} from "@/modules/instagram/client";
import { inviteDeliveryAddress, teamSmtpConfig } from "@/modules/team/invite-email";

export const INSTAGRAM_PAGE = "/dashboard/integrations/instagram";
export const INSTAGRAM_STATE_COOKIE = "pb_instagram_oauth_state";

const DAY_MS = 24 * 60 * 60 * 1000;
const RENEW_BEFORE_MS = 10 * DAY_MS;
/** A rejected renewal is tried again until this close to the end. The seller then has time to connect again. */
const GIVE_UP_BEFORE_MS = 2 * DAY_MS;
/** Renewed side by side, so a slow Meta costs one timeout and not twenty. */
const RENEW_BATCH = 20;
const MAIL_TIMEOUT_MS = 10_000;
const LIVE = ["CONNECTED", "RECONNECT_NEEDED"];
/** Meta's names for a business and a creator account. */
const PROFESSIONAL = new Set(["BUSINESS", "MEDIA_CREATOR"]);

export type Connection = {
  id: string;
  organizationId: string;
  igUserId: string;
  username: string | null;
  status: "CONNECTED" | "RECONNECT_NEEDED" | "DISCONNECTED";
  aiOn: boolean;
  commentsOn: boolean;
  storiesOn: boolean;
  tone: "friendly" | "professional" | "short";
  shopFacts: string;
  couponIds: string[];
  pauseReason: "credits" | "daily_cap" | "plan" | null;
  sendAfter: string | null;
  /** Like sendAfter, for answers to comments only. */
  commentsAfter: string | null;
  /** The seller lets us read Instagram's own numbers. */
  insightsAllowed: boolean;
};

/** Why a login did not end in a connection. Shown to the page as `?instagram=<reason>`. */
export type ConnectFailure = "expired" | "login_failed" | "permissions" | "personal" | "taken" | "other_account";

/** Never includes the token, so a Connection is safe to pass around. */
const COLUMNS =
  "id, organization_id, ig_user_id, username, status, ai_on, comments_on, stories_on, tone, shop_facts, coupon_ids, pause_reason, send_after, comments_after, insights_allowed";

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null };

function unwrap<T>({ data, error }: Result): T {
  if (error) throw new Error(`Instagram connection query failed: ${error.message}`);
  return data as T;
}

function toConnection(row: Row): Connection {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    igUserId: String(row.ig_user_id),
    username: row.username as string | null,
    status: row.status as Connection["status"],
    aiOn: row.ai_on === true,
    commentsOn: row.comments_on === true,
    storiesOn: row.stories_on === true,
    tone: row.tone as Connection["tone"],
    shopFacts: String(row.shop_facts ?? ""),
    couponIds: row.coupon_ids as string[],
    pauseReason: row.pause_reason as Connection["pauseReason"],
    sendAfter: row.send_after as string | null,
    commentsAfter: row.comments_after as string | null,
    insightsAllowed: row.insights_allowed === true,
  };
}

const SWITCHES_OFF = { ai_on: false, comments_on: false, stories_on: false };

const now = () => new Date().toISOString();

function refuse(reason: ConnectFailure, message: string, code: ErrorCode = ERROR_CODES.VALIDATION_ERROR) {
  return new AppError(code, message, { reason });
}

async function liveRow(admin: SupabaseClient, organizationId: string) {
  return unwrap<Row | null>(
    await admin.from("instagram_connections").select(COLUMNS).eq("organization_id", organizationId).in("status", LIVE).maybeSingle()
  );
}

/** The live connection, otherwise the newest old one. */
export async function loadConnection(admin: SupabaseClient, organizationId: string): Promise<Connection | null> {
  const row =
    (await liveRow(admin, organizationId)) ??
    unwrap<Row | null>(
      await admin
        .from("instagram_connections")
        .select(COLUMNS)
        .eq("organization_id", organizationId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle()
    );
  return row && toConnection(row);
}

/** Null unless the account is connected. */
export async function loadToken(admin: SupabaseClient, connectionId: string): Promise<string | null> {
  const row = unwrap<{ encrypted_token: string | null } | null>(
    await admin.from("instagram_connections").select("encrypted_token").eq("id", connectionId).eq("status", "CONNECTED").maybeSingle()
  );
  return row?.encrypted_token ? decryptSecret(row.encrypted_token) : null;
}

/** Ties a login to one workspace and one person without showing their ids to Instagram. */
const stateSignature = (nonce: string, ctx: TenantContext) =>
  hmacSha256(`instagram-login.${nonce}.${ctx.organizationId}.${ctx.userId}`);

export function startConnect(ctx: TenantContext): { url: string; state: string } {
  const nonce = randomBytes(16).toString("hex");
  const state = `${nonce}.${stateSignature(nonce, ctx)}`;
  return { url: authorizeUrl(state), state };
}

export function stateCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: publicAppOrigin().startsWith("https://"),
    path: "/",
    maxAge: 10 * 60,
  };
}

function stateIsValid(ctx: TenantContext, state: string | null, cookieState: string | undefined) {
  if (!state || !cookieState || !safeEqual(state, cookieState)) return false;
  const [nonce, signature] = state.split(".");
  return Boolean(nonce && signature) && safeEqual(signature, stateSignature(nonce, ctx));
}

type Login = { token: string; expiresIn: number; appScopedId: string; igUserId: string; username: string; insightsAllowed: boolean };

/** The code works once, so any failure from here on means a new login, never another try with it. */
async function readLogin(code: string): Promise<Login> {
  const { permissions, ...grant } = await exchangeCode(code);
  const missing = ([["basic", "profile"], ["manage_messages", "messages"], ["manage_comments", "comments"]] as const)
    .filter(([scope]) => !permissions.includes(`instagram_business_${scope}`))
    .map(([, name]) => name);
  if (missing.length) {
    throw refuse("permissions", `PostBus also needs access to your ${missing.join(" and ")}. Connect again and leave every permission on.`);
  }
  const account = await getAccount(grant.token);
  if (!PROFESSIONAL.has(account.accountType)) {
    throw refuse("personal", "This is a personal Instagram account. Switch it to a professional account in the Instagram app, then connect again.");
  }
  return {
    ...grant,
    igUserId: account.igUserId,
    username: account.username,
    // Optional: without it only Instagram's own post numbers are missing.
    insightsAllowed: permissions.includes("instagram_business_manage_insights"),
  };
}

/** The old row to use again, or null for a new one. Refuses when either side is already connected elsewhere. */
async function reusableRowId(admin: SupabaseClient, organizationId: string, igUserId: string) {
  // The one query across workspaces: an account may be connected to only one of them.
  const holder = unwrap<{ organization_id: string } | null>(
    await admin.from("instagram_connections").select("organization_id").eq("ig_user_id", igUserId).in("status", LIVE).maybeSingle()
  );
  if (holder && holder.organization_id !== organizationId) {
    throw refuse(
      "taken",
      "This Instagram account is already connected to another PostBus workspace. Disconnect it there first.",
      ERROR_CODES.CONFLICT
    );
  }
  const current = await liveRow(admin, organizationId);
  if (current && current.ig_user_id !== igUserId) {
    throw refuse(
      "other_account",
      `This workspace is already connected to @${current.username}. Disconnect it first, then connect the new account.`,
      ERROR_CODES.CONFLICT
    );
  }
  const old = unwrap<{ id: string } | null>(
    await admin
      .from("instagram_connections")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("ig_user_id", igUserId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
  );
  return old?.id ?? null;
}

const tokenColumns = (token: string, expiresIn: number) => ({
  encrypted_token: encryptSecret(token),
  token_expires_at: new Date(Date.now() + expiresIn * 1000).toISOString(),
  token_issued_at: now(),
  updated_at: now(),
});

async function saveLogin(admin: SupabaseClient, ctx: TenantContext, login: Login): Promise<Connection> {
  const values = {
    ...tokenColumns(login.token, login.expiresIn),
    app_scoped_id: login.appScopedId,
    username: login.username,
    status: "CONNECTED",
    insights_allowed: login.insightsAllowed,
    connected_by: ctx.userId,
    login_at: now(),
    // An earlier request to delete the data does not end this login.
    deletion_code: null,
  };
  // Another request can connect between the check and the save. Checking again then gives the right answer.
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = await reusableRowId(admin, ctx.organizationId, login.igUserId);
    const table = admin.from("instagram_connections");
    const saved: Result = id
      ? await table.update(values).eq("organization_id", ctx.organizationId).eq("id", id).eq("ig_user_id", login.igUserId).select(COLUMNS).maybeSingle()
      : await table.insert({ ...values, organization_id: ctx.organizationId, ig_user_id: login.igUserId }).select(COLUMNS).single();
    // No row: a deletion emptied it since.
    if (!saved.error && !saved.data) continue;
    if (saved.error?.code !== "23505") return toConnection(unwrap<Row>(saved));
  }
  throw refuse("login_failed", "Instagram could not be connected. Start the login again.", ERROR_CODES.CONFLICT);
}

/** Never turns a switch on. Nothing is saved until every step at Instagram has worked. */
export async function finishConnect(
  admin: SupabaseClient,
  input: { ctx: TenantContext; state: string | null; cookieState: string | undefined; code: string }
): Promise<Connection> {
  const { ctx } = input;
  if (!stateIsValid(ctx, input.state, input.cookieState)) {
    throw refuse("expired", "This Instagram login has expired. Start it again.");
  }
  try {
    const login = await readLogin(input.code);
    // Checked before turning on events, because that call would act on another workspace's account.
    await reusableRowId(admin, ctx.organizationId, login.igUserId);
    await subscribe(login.token, login.igUserId);
    return await saveLogin(admin, ctx, login);
  } catch (error) {
    if (!(error instanceof InstagramError)) throw error;
    logError("instagram.connect_failed", { organizationId: ctx.organizationId, kind: error.kind, message: error.message });
    throw refuse("login_failed", "Instagram did not finish the login. Start it again.", ERROR_CODES.PROVIDER_ERROR);
  }
}

export async function disconnect(admin: SupabaseClient, organizationId: string): Promise<void> {
  // Switches go off first, so automation stops while Instagram is still being asked. The row stays live until
  // then: if another workspace could already take the account, turning events off would silence that workspace.
  const row = unwrap<{ id: string; ig_user_id: string; encrypted_token: string | null } | null>(
    await admin
      .from("instagram_connections")
      .update({ ...SWITCHES_OFF, updated_at: now() })
      .eq("organization_id", organizationId)
      .in("status", LIVE)
      .select("id, ig_user_id, encrypted_token")
      .maybeSingle()
  );
  if (!row) return;
  try {
    if (row.encrypted_token) await unsubscribe(decryptSecret(row.encrypted_token), row.ig_user_id);
  } catch (error) {
    logInfo("instagram.unsubscribe_failed", { connectionId: row.id, message: error instanceof Error ? error.message : "unknown" });
  }
  unwrap(
    await admin
      .from("instagram_connections")
      .update({
        // Again, because a teammate may have turned one on while Instagram was being asked.
        ...SWITCHES_OFF,
        status: "DISCONNECTED",
        encrypted_token: null,
        token_expires_at: null,
        token_issued_at: null,
        updated_at: now(),
      })
      .eq("organization_id", organizationId)
      .eq("id", row.id)
  );
}

async function emailOwners(admin: SupabaseClient, organizationId: string, subject: string, body: string) {
  const smtp = teamSmtpConfig();
  if (!smtp.host || !smtp.fromEmail) return logInfo("instagram.owner_email.skipped", { organizationId, reason: "NO_SMTP" });
  const members = unwrap<Array<{ user_id: string }>>(
    await admin
      .from("organization_members")
      .select("user_id")
      .eq("organization_id", organizationId)
      .eq("role", "OWNER")
      .eq("status", "ACTIVE")
  );
  const profiles = unwrap<Array<{ email: string | null }>>(
    await admin.from("profiles").select("email").in("id", members.map((member) => member.user_id))
  );
  const to = new Set<string>();
  for (const { email } of profiles) {
    const delivery = email ? inviteDeliveryAddress(email) : null;
    if (delivery?.send) to.add(delivery.to);
  }
  if (!to.size) return logInfo("instagram.owner_email.skipped", { organizationId, reason: "NO_RECIPIENT" });
  await createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
    connectionTimeout: MAIL_TIMEOUT_MS,
    greetingTimeout: MAIL_TIMEOUT_MS,
    socketTimeout: MAIL_TIMEOUT_MS,
  }).sendMail({
    from: { name: smtp.fromName, address: smtp.fromEmail },
    to: [...to],
    subject,
    text: `${body}\n\nConnect again: ${publicAppOrigin()}${INSTAGRAM_PAGE}\n`,
  });
}

/**
 * Stops automation and tells the owner. Only the call that changes the status sends the email, so the owner
 * gets one even when several find the problem at once. `issuedAt` limits it to the token that failed, so a
 * login that finished in the meantime is left alone.
 */
export async function markReconnectNeeded(admin: SupabaseClient, connectionId: string, issuedAt?: string): Promise<void> {
  let change = admin
    .from("instagram_connections")
    .update({ status: "RECONNECT_NEEDED", updated_at: now() })
    .eq("id", connectionId)
    .eq("status", "CONNECTED");
  if (issuedAt) change = change.eq("token_issued_at", issuedAt);
  const row = unwrap<{ organization_id: string; username: string | null } | null>(
    await change.select("organization_id, username").maybeSingle()
  );
  if (!row) return;

  const organizationId = row.organization_id;
  const title = "Connect Instagram again";
  const body = `PostBus lost access to @${row.username ?? "your account"} on Instagram, so automatic replies have stopped. Connect the account again to turn them back on.`;
  // The status is already saved. A failed notice is logged and not repeated.
  const failed = (step: string, message: string) => logError("instagram.reconnect_notice_failed", { connectionId, step, message });
  const { error } = await admin.from("notifications").insert({
    organization_id: organizationId,
    type: "instagram.reconnect_needed",
    title,
    body,
    entity_type: "instagram_connection",
    entity_id: connectionId,
  });
  if (error) failed("notification", error.message);
  try {
    await emailOwners(admin, organizationId, title, body);
  } catch (cause) {
    failed("email", cause instanceof Error ? cause.message : "send failed");
  }
}

type DueRow = { id: string; organization_id: string; encrypted_token: string; token_expires_at: string; token_issued_at: string };

async function renewToken(admin: SupabaseClient, row: DueRow): Promise<boolean> {
  const timeLeft = new Date(row.token_expires_at).getTime() - Date.now();
  try {
    if (timeLeft <= 0) {
      await markReconnectNeeded(admin, row.id, row.token_issued_at);
      return false;
    }
    const fresh = await refreshToken(decryptSecret(row.encrypted_token));
    // Saved only over the token it came from: a new login or a disconnect in the meantime wins.
    const saved = unwrap<Array<{ id: string }>>(
      await admin
        .from("instagram_connections")
        .update(tokenColumns(fresh.token, fresh.expiresIn))
        .eq("organization_id", row.organization_id)
        .eq("id", row.id)
        .eq("status", "CONNECTED")
        .eq("token_issued_at", row.token_issued_at)
        .select("id")
    );
    return saved.length > 0;
  } catch (error) {
    const kind = error instanceof InstagramError ? error.kind : null;
    logError("instagram.renew_failed", { connectionId: row.id, kind, message: error instanceof Error ? error.message : "unknown" });
    if (kind === "auth" || (kind === "rejected" && timeLeft < GIVE_UP_BEFORE_MS)) await markReconnectNeeded(admin, row.id, row.token_issued_at);
    return false;
  }
}

/**
 * Renews tokens in their last 10 days. A failure that leaves the token in place is tried again on the next run.
 * Goes on past the tokens that failed while `hasTime`, so many rejected ones never hold back a healthy one.
 */
export async function renewDueTokens(admin: SupabaseClient, hasTime: () => boolean = () => true): Promise<number> {
  const before = new Date(Date.now() + RENEW_BEFORE_MS).toISOString();
  let renewed = 0;
  let after: string | null = null;
  for (;;) {
    let due = admin
      .from("instagram_connections")
      .select("id, organization_id, encrypted_token, token_expires_at, token_issued_at")
      .eq("status", "CONNECTED")
      .lt("token_expires_at", before)
      .lt("token_issued_at", new Date(Date.now() - DAY_MS).toISOString());
    if (after) due = due.gt("token_expires_at", after);
    const rows: DueRow[] = unwrap<DueRow[]>(await due.order("token_expires_at").limit(RENEW_BATCH));
    const results = await Promise.all(rows.map((row) => renewToken(admin, row)));
    renewed += results.filter(Boolean).length;
    if (rows.length < RENEW_BATCH || !hasTime()) return renewed;
    after = rows[rows.length - 1].token_expires_at;
  }
}
