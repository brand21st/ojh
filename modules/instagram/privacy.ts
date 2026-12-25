import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logError, logInfo } from "@/lib/logger";
import { decryptSecret } from "@/lib/security/crypto";
import { parseJson, unsubscribe } from "@/modules/instagram/client";
import { unwrap } from "@/modules/instagram/db";

const LIVE = ["CONNECTED", "RECONNECT_NEEDED"];
/** Meta waits for the answer. What is left after this is deleted by the minute job. */
const ANSWER_MS = 8_000;
const CHATS_A_TIME = 100;
const SENDS_A_TIME = 1000;
const ACCOUNTS_A_TIME = 20;
const UNSUBSCRIBE_MS = 3_000;
/** A real request is well under 1 KB. */
const MAX_BODY_BYTES = 10 * 1024;

const STOPPED = {
  status: "DISCONNECTED",
  ai_on: false,
  comments_on: false,
  stories_on: false,
  encrypted_token: null,
  token_expires_at: null,
  token_issued_at: null,
};

export type SignedRequest = { userId: string; issuedAt: Date };

/** Null unless Meta signed it with our app secret. The value is `signature.payload`, both base64url. */
export function parseSignedRequest(value: string, secret: string): SignedRequest | null {
  const [signature, payload, extra] = value.split(".");
  // Anyone can sign with an empty secret.
  if (!secret || !signature || !payload || extra !== undefined) return null;
  const given = Buffer.from(signature, "base64url");
  const expected = createHmac("sha256", secret).update(payload).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const data = parseJson(Buffer.from(payload, "base64url").toString("utf8"));
  if (data?.algorithm !== "HMAC-SHA256" || typeof data.user_id !== "string" || !data.user_id) return null;
  const issuedAt = new Date(typeof data.issued_at === "number" && data.issued_at > 0 ? data.issued_at * 1000 : NaN);
  return { userId: data.user_id, issuedAt: Number.isNaN(issuedAt.getTime()) ? new Date() : issuedAt };
}

/** Null when it is too long. Anyone can call these addresses, so no more than that is ever read. */
async function readSmallBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return null;
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader?.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** What Meta says in the body of its request, or null. */
export async function readSignedRequest(request: Request, secret: string): Promise<SignedRequest | null> {
  const body = await readSmallBody(request);
  const value = body && new URLSearchParams(body).get("signed_request");
  return value ? parseSignedRequest(value, secret) : null;
}

type Account = { id: string; organization_id: string; ig_user_id: string; encrypted_token: string | null };

/** A later login is not what the request is about: Meta repeats requests, and the owner may have connected again. Meta gives whole seconds. */
const loginBefore = ({ issuedAt }: SignedRequest) => new Date(issuedAt.getTime() + 1000).toISOString();

/** Meta usually stops the events by itself. This never throws and never holds anything up. */
async function stopEvents({ id, ig_user_id, encrypted_token }: Account) {
  if (!encrypted_token) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Instagram did not answer in time.")), UNSUBSCRIBE_MS);
  });
  try {
    await Promise.race([unsubscribe(decryptSecret(encrypted_token), ig_user_id), timeUp]);
  } catch (error) {
    logInfo("instagram.unsubscribe_failed", { connectionId: id, message: error instanceof Error ? error.message : "unknown" });
  } finally {
    clearTimeout(timer);
  }
}

/** The owner removed PostBus in Instagram. Automation stops; chats stay until they are 180 days old. */
export async function deauthorizeAccount(admin: SupabaseClient, request: SignedRequest): Promise<void> {
  // Across workspaces, because Meta names only the account.
  const rows = unwrap<Array<Account & { login_at: string | null }>>(
    "find an account",
    await admin
      .from("instagram_connections")
      .select("id, organization_id, ig_user_id, encrypted_token, login_at")
      .eq("app_scoped_id", request.userId)
      .in("status", LIVE)
  );
  const live = rows.filter((row) => !row.login_at || new Date(row.login_at) < new Date(loginBefore(request)));
  if (!live.length) logInfo("instagram.deauthorize_unmatched", {});
  await Promise.all(live.map(stopEvents));
  for (const { id, organization_id, login_at } of live) {
    const update = admin
      .from("instagram_connections")
      .update({ ...STOPPED, updated_at: new Date().toISOString() })
      .eq("organization_id", organization_id)
      .eq("id", id);
    // Only a new login changes login_at, and that one stays.
    unwrap("stop an account", await (login_at ? update.eq("login_at", login_at) : update.is("login_at", null)));
    logInfo("instagram.deauthorized", { organizationId: organization_id, connectionId: id });
  }
}

/**
 * Deletes everything about an account and returns the confirmation code. The connections are marked first, so
 * whatever breaks off or takes too long is finished by the hourly part of the minute job. Orders, counted replies
 * and sent links stay.
 */
export async function deleteAccountData(admin: SupabaseClient, request: SignedRequest): Promise<string> {
  const stopAt = Date.now() + ANSWER_MS;
  const [started] = unwrap<Array<{ request_code: string; found_accounts: number }>>(
    "start a deletion",
    await admin.rpc("instagram_start_deletion", {
      p_app_scoped_id: request.userId,
      p_before: loginBefore(request),
      p_code: randomBytes(10).toString("hex"),
    })
  );
  const code = started.request_code;
  logInfo(started.found_accounts ? "instagram.deletion_started" : "instagram.deletion_unmatched", { code, accounts: started.found_accounts });
  try {
    await finishDeletions(admin, () => Date.now() < stopAt, code);
  } catch (error) {
    logError("instagram.deletion_unfinished", { code, message: error instanceof Error ? error.message : "unknown" });
  }
  return code;
}

type Marked = Account & { deletion_code: string };

/**
 * Takes away the token and the account's names, so nothing can be sent or received any more. False when
 * the owner has connected again since: that clears the mark, and nothing else does.
 */
async function forget(admin: SupabaseClient, account: Marked): Promise<boolean> {
  const { id, organization_id: organizationId, deletion_code: code } = account;
  if (account.ig_user_id.startsWith("deleted:")) return true;
  await stopEvents(account);
  const rows = unwrap<unknown[]>(
    "forget an account",
    await admin
      .from("instagram_connections")
      .update({
        ...STOPPED,
        // A new login of the same account gets its own row, which this deletion does not touch. app_scoped_id stays
        // until the row goes: a repeat of Meta's request finds this deletion by it.
        ig_user_id: `deleted:${id}`,
        username: null,
        shop_facts: "",
        connected_by: null,
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", organizationId)
      .eq("id", id)
      .eq("deletion_code", code)
      .select("id")
  );
  // Also when another run has finished this deletion meanwhile. The status page tells the two apart.
  if (!rows.length) logInfo("instagram.deletion_kept", { organizationId, connectionId: id, code });
  return rows.length > 0;
}

/** Deletes in batches while `hasTime`. The connection goes last, so work that broke off is found again. */
export async function finishDeletions(admin: SupabaseClient, hasTime: () => boolean, code?: string): Promise<number> {
  let deleted = 0;
  let after = "00000000-0000-0000-0000-000000000000";
  for (let full = true; full && hasTime(); ) {
    const waiting = admin.from("instagram_connections").select("id, organization_id, ig_user_id, encrypted_token, deletion_code");
    const accounts = unwrap<Marked[]>(
      "find deletions",
      // Pages on, so accounts that keep failing do not hide the ones behind them.
      await (code ? waiting.eq("deletion_code", code) : waiting.gt("deletion_code", "")).gt("id", after).order("id").limit(ACCOUNTS_A_TIME)
    );
    for (const account of accounts) {
      if (!hasTime()) return deleted;
      try {
        deleted += await finishDeletion(admin, account, hasTime);
      } catch (error) {
        logError("instagram.deletion_unfinished", { connectionId: account.id, message: error instanceof Error ? error.message : "unknown" });
      }
      after = account.id;
    }
    full = accounts.length === ACCOUNTS_A_TIME;
  }
  return deleted;
}

async function finishDeletion(admin: SupabaseClient, account: Marked, hasTime: () => boolean): Promise<number> {
  if (!(await forget(admin, account))) return 0;
  const { id, organization_id: organizationId } = account;
  let deleted = 0;
  for (let batch = CHATS_A_TIME; batch === CHATS_A_TIME; deleted += batch) {
    if (!hasTime()) return deleted;
    batch = unwrap<number>("delete chats", await admin.rpc("instagram_delete_chats", { p_limit: CHATS_A_TIME, p_connection: id }));
  }
  for (let batch = 1; batch > 0; deleted += batch) {
    if (!hasTime()) return deleted;
    batch = unwrap<number>("delete campaign sends", await admin.rpc("instagram_delete_campaign_sends", { p_org: organizationId, p_connection: id, p_limit: SENDS_A_TIME }));
  }
  unwrap("delete an account", await admin.rpc("instagram_delete_account", { p_org: organizationId, p_connection: id }));
  return deleted;
}

export type DeletionState = "done" | "running" | "kept" | "not_found" | "unknown_code";

/** For the public status page. Says nothing about whose data it was. */
export async function deletionState(admin: SupabaseClient, code: string): Promise<DeletionState> {
  if (!/^[0-9a-f]{20}$/.test(code)) return "unknown_code";
  const request = unwrap<{ accounts: number; deleted: number } | null>(
    "read a deletion request",
    await admin.from("instagram_deletions").select("accounts, deleted").eq("code", code).maybeSingle()
  );
  if (!request) return "unknown_code";
  if (!request.accounts) return "not_found";
  const left = unwrap<unknown[]>("read a deletion", await admin.from("instagram_connections").select("id").eq("deletion_code", code).limit(1));
  if (left.length) return "running";
  return request.deleted < request.accounts ? "kept" : "done";
}
