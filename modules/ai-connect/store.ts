import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hmacSha256, randomToken, safeEqual } from "@/lib/security/crypto";
import type { AiClient, AiClientKey } from "@/modules/ai-connect/clients";

/**
 * Seller connections and their keys. Keys are opaque random text; only a keyed hash is stored, and
 * every request looks the key up, so ending a connection takes effect on the next call.
 * Callers pass the service-role client: both tables are closed to signed-in users.
 */

export const AI_SCOPE = "postbus.read";

const CODE_TTL_MS = 5 * 60_000;
const ACCESS_TTL_MS = 60 * 60_000;
const REFRESH_TTL_MS = 60 * 86_400_000;
/** An app that lost our reply retries with the old refresh key; that must not sign the seller out. */
const REFRESH_RETRY_MS = 60_000;
const KEEP_EXPIRED_MS = 86_400_000;
const TOUCH_EVERY_MS = 5 * 60_000;

const PREFIX = { code: "pbai_ac_", access: "pbai_at_", refresh: "pbai_rt_" } as const;
type SecretKind = keyof typeof PREFIX;

export type AiTokenPair = { accessToken: string; refreshToken: string; expiresIn: 3600 };
export type AiConnection = { id: string; organizationId: string; userId: string; clientKey: AiClientKey };

/** The code or refresh key is not usable. Always reported to the app as OAuth `invalid_grant`. */
export class AiGrantError extends Error {}

type ConnectionRow = {
  id: string;
  organization_id: string;
  user_id: string;
  client_key: AiClientKey;
  activated_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
};
type SecretRow = {
  id: string;
  connection_id: string;
  redirect_uri: string | null;
  code_challenge: string | null;
  expires_at: string;
  used_at: string | null;
};

const CONNECTION_COLUMNS = "id, organization_id, user_id, client_key, activated_at, last_used_at, revoked_at";
const SECRET_COLUMNS = "id, connection_id, redirect_uri, code_challenge, expires_at, used_at";

const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
/** Written so an unreadable date counts as expired. */
const isPast = (value: string) => !(Date.parse(value) > Date.now());

/** A database fault is thrown as itself: an outage must never look like an invalid key. */
function unwrap<T>(result: { data: unknown; error: { message: string } | null }): T {
  if (result.error) throw new Error(`AI connection storage failed: ${result.error.message}`);
  return result.data as T;
}

function hashOf(kind: SecretKind, secret: string | null) {
  if (!secret || !secret.startsWith(PREFIX[kind]) || !/^[a-f0-9]{64}$/.test(secret.slice(PREFIX[kind].length))) return null;
  return hmacSha256(secret);
}

async function insertSecret(
  db: SupabaseClient,
  connectionId: string,
  kind: SecretKind,
  ttlMs: number,
  extra: { redirect_uri?: string; code_challenge?: string } = {}
) {
  const secret = `${PREFIX[kind]}${randomToken(32)}`;
  unwrap(
    await db.from("ai_connection_secrets").insert({
      connection_id: connectionId,
      kind,
      secret_hash: hmacSha256(secret),
      expires_at: iso(ttlMs),
      ...extra,
    })
  );
  return secret;
}

async function findSecret(db: SupabaseClient, kind: SecretKind, hash: string) {
  return unwrap<SecretRow | null>(
    await db.from("ai_connection_secrets").select(SECRET_COLUMNS).eq("secret_hash", hash).eq("kind", kind).maybeSingle()
  );
}

/** One conditional update is the lock: only one caller can ever move used_at from null. */
async function claimSecret(db: SupabaseClient, id: string) {
  const row = unwrap<{ id: string } | null>(
    await db.from("ai_connection_secrets").update({ used_at: iso() }).eq("id", id).is("used_at", null).select("id").maybeSingle()
  );
  return Boolean(row);
}

async function findConnection(db: SupabaseClient, id: string) {
  return unwrap<ConnectionRow | null>(
    await db.from("ai_connections").select(CONNECTION_COLUMNS).eq("id", id).maybeSingle()
  );
}

async function revokeById(db: SupabaseClient, connectionId: string) {
  unwrap(await db.from("ai_connections").update({ revoked_at: iso() }).eq("id", connectionId).is("revoked_at", null));
}

async function issuePair(db: SupabaseClient, connectionId: string): Promise<AiTokenPair> {
  const accessToken = await insertSecret(db, connectionId, "access", ACCESS_TTL_MS);
  const refreshToken = await insertSecret(db, connectionId, "refresh", REFRESH_TTL_MS);
  // Best effort: failing here would throw away two good keys. The next refresh tidies up instead.
  await db.from("ai_connection_secrets").delete().eq("connection_id", connectionId).lt("expires_at", iso(-KEEP_EXPIRED_MS));
  return { accessToken, refreshToken, expiresIn: 3600 };
}

export async function startConnection(
  db: SupabaseClient,
  input: { organizationId: string; userId: string; client: AiClient; codeChallenge: string }
) {
  const row = unwrap<{ id: string }>(
    await db
      .from("ai_connections")
      .insert({ organization_id: input.organizationId, user_id: input.userId, client_key: input.client.key })
      .select("id")
      .single()
  );
  const code = await insertSecret(db, row.id, "code", CODE_TTL_MS, {
    redirect_uri: input.client.redirectUri,
    code_challenge: input.codeChallenge,
  });
  return { connectionId: row.id, code };
}

export async function exchangeCode(
  db: SupabaseClient,
  input: { code: string; client: AiClient; redirectUri: string; codeVerifier: string }
): Promise<AiTokenPair> {
  const hash = hashOf("code", input.code);
  const secret = hash ? await findSecret(db, "code", hash) : null;
  if (!secret) throw new AiGrantError("Unknown code.");
  if (!(await claimSecret(db, secret.id))) {
    // A second use means the code leaked somewhere, so whatever it produced stops too.
    await revokeById(db, secret.connection_id);
    throw new AiGrantError("Code already used.");
  }
  const connection = await findConnection(db, secret.connection_id);
  const challenge = createHash("sha256").update(input.codeVerifier).digest("base64url");
  if (
    !connection ||
    connection.revoked_at ||
    isPast(secret.expires_at) ||
    connection.client_key !== input.client.key ||
    secret.redirect_uri !== input.redirectUri ||
    !safeEqual(challenge, secret.code_challenge ?? "")
  ) {
    throw new AiGrantError("Code not valid for this request.");
  }
  const pair = await issuePair(db, connection.id);
  unwrap(await db.from("ai_connections").update({ activated_at: iso() }).eq("id", connection.id));
  return pair;
}

export async function refreshTokens(
  db: SupabaseClient,
  input: { refreshToken: string; client: AiClient }
): Promise<AiTokenPair> {
  const hash = hashOf("refresh", input.refreshToken);
  const secret = hash ? await findSecret(db, "refresh", hash) : null;
  const connection = secret ? await findConnection(db, secret.connection_id) : null;
  if (
    !secret ||
    !connection ||
    connection.revoked_at ||
    isPast(secret.expires_at) ||
    connection.client_key !== input.client.key
  ) {
    throw new AiGrantError("Refresh key not valid.");
  }
  if (secret.used_at && !(Date.now() - Date.parse(secret.used_at) <= REFRESH_RETRY_MS)) {
    await revokeById(db, connection.id);
    throw new AiGrantError("Refresh key already replaced.");
  }
  // The old key is spent only once the new pair is saved, so a fault in between leaves it usable.
  // Losing the claim to a simultaneous refresh is the same as a retry a moment later.
  const pair = await issuePair(db, connection.id);
  await claimSecret(db, secret.id);
  return pair;
}

export async function authenticateAccessToken(db: SupabaseClient, token: string | null): Promise<AiConnection | null> {
  const hash = hashOf("access", token);
  if (!hash) return null;
  const secret = await findSecret(db, "access", hash);
  if (!secret || isPast(secret.expires_at)) return null;
  const connection = await findConnection(db, secret.connection_id);
  if (!connection || connection.revoked_at) return null;
  if (!connection.last_used_at || Date.now() - Date.parse(connection.last_used_at) > TOUCH_EVERY_MS) {
    // Best effort: a missed "last used" time must not fail the seller's question.
    await db.from("ai_connections").update({ last_used_at: iso() }).eq("id", connection.id);
  }
  return {
    id: connection.id,
    organizationId: connection.organization_id,
    userId: connection.user_id,
    clientKey: connection.client_key,
  };
}

/** False when there is no such live connection in this workspace. */
export async function revokeConnection(
  db: SupabaseClient,
  organizationId: string,
  connectionId: string,
  revokedBy: string | null
) {
  const row = unwrap<{ id: string } | null>(
    await db
      .from("ai_connections")
      .update({ revoked_at: iso(), revoked_by: revokedBy })
      .eq("id", connectionId)
      .eq("organization_id", organizationId)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle()
  );
  return Boolean(row);
}
