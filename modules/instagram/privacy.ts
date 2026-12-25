import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logError, logInfo } from "@/lib/logger";
import { parseJson } from "@/modules/instagram/client";
import { unwrap } from "@/modules/instagram/db";

const LIVE = ["CONNECTED", "RECONNECT_NEEDED"];
/** Meta waits for the answer. What is left after this is deleted by the minute job. */
const ANSWER_MS = 8_000;
const CHATS_A_TIME = 100;

const STOPPED = {
  status: "DISCONNECTED",
  ai_on: false,
  comments_on: false,
  stories_on: false,
  encrypted_token: null,
  token_expires_at: null,
  token_issued_at: null,
};

/** Null unless Meta signed it with our app secret. The value is `signature.payload`, both base64url. */
export function parseSignedRequest(value: string, secret: string): { userId: string } | null {
  const [signature, payload, extra] = value.split(".");
  // Anyone can sign with an empty secret.
  if (!secret || !signature || !payload || extra !== undefined) return null;
  const given = Buffer.from(signature, "base64url");
  const expected = createHmac("sha256", secret).update(payload).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const data = parseJson(Buffer.from(payload, "base64url").toString("utf8"));
  if (data?.algorithm !== "HMAC-SHA256" || typeof data.user_id !== "string" || !data.user_id) return null;
  return { userId: data.user_id };
}

/** The id in the body of a request from Meta, or null. */
export async function readSignedUserId(request: Request, secret: string): Promise<string | null> {
  const value = new URLSearchParams(await request.text()).get("signed_request");
  return value ? (parseSignedRequest(value, secret)?.userId ?? null) : null;
}

type Account = { id: string; organization_id: string };

/** The owner removed PostBus in Instagram. Automation stops; chats stay until they are 180 days old. */
export async function deauthorizeAccount(admin: SupabaseClient, appScopedId: string): Promise<void> {
  // Across workspaces, because Meta names only the account.
  const stopped = unwrap<Account[]>(
    "stop an account",
    await admin
      .from("instagram_connections")
      .update({ ...STOPPED, updated_at: new Date().toISOString() })
      .eq("app_scoped_id", appScopedId)
      .in("status", LIVE)
      .select("id, organization_id")
  );
  if (!stopped.length) logInfo("instagram.deauthorize_unmatched", {});
  for (const { id, organization_id } of stopped) logInfo("instagram.deauthorized", { organizationId: organization_id, connectionId: id });
}

/**
 * Deletes everything about an account and returns the confirmation code. First each connection loses the
 * token and all that names the account, so nothing can be sent or received any more. The rest is deleted
 * now or, when that breaks off or takes too long, by the minute job. Orders, counted replies and sent links stay.
 */
export async function deleteAccountData(admin: SupabaseClient, appScopedId: string): Promise<string> {
  const code = randomBytes(10).toString("hex");
  // Across workspaces, because Meta names only the account. Old connections count too.
  const accounts = unwrap<Account[]>(
    "find an account",
    await admin.from("instagram_connections").select("id, organization_id").eq("app_scoped_id", appScopedId)
  );
  unwrap("save a deletion request", await admin.from("instagram_deletions").insert({ code, found: accounts.length > 0 }));
  if (!accounts.length) logInfo("instagram.deletion_unmatched", { code });
  for (const { id, organization_id } of accounts) {
    unwrap(
      "forget an account",
      await admin
        .from("instagram_connections")
        .update({
          ...STOPPED,
          // A new login of the same account gets its own row, which this deletion does not touch.
          ig_user_id: `deleted:${id}`,
          app_scoped_id: null,
          username: null,
          shop_facts: "",
          connected_by: null,
          deletion_code: code,
          updated_at: new Date().toISOString(),
        })
        .eq("organization_id", organization_id)
        .eq("id", id)
    );
    logInfo("instagram.deletion_started", { organizationId: organization_id, connectionId: id, code });
  }
  if (accounts.length) {
    const stopAt = Date.now() + ANSWER_MS;
    try {
      await finishDeletions(admin, () => Date.now() < stopAt, code);
    } catch (error) {
      logError("instagram.deletion_unfinished", { code, message: error instanceof Error ? error.message : "unknown" });
    }
  }
  return code;
}

/** Deletes in batches while `hasTime`. The connection goes last, so work that broke off is found again. */
export async function finishDeletions(admin: SupabaseClient, hasTime: () => boolean, code?: string): Promise<number> {
  const waiting = admin.from("instagram_connections").select("id, organization_id");
  const accounts = unwrap<Account[]>("find deletions", await (code ? waiting.eq("deletion_code", code) : waiting.gt("deletion_code", "")).limit(20));
  let deleted = 0;
  for (const account of accounts) {
    try {
      deleted += await finishDeletion(admin, account, hasTime);
    } catch (error) {
      logError("instagram.deletion_unfinished", { connectionId: account.id, message: error instanceof Error ? error.message : "unknown" });
    }
  }
  return deleted;
}

async function finishDeletion(admin: SupabaseClient, { id, organization_id: organizationId }: Account, hasTime: () => boolean): Promise<number> {
  let deleted = 0;
  for (let batch = CHATS_A_TIME; batch === CHATS_A_TIME; deleted += batch) {
    if (!hasTime()) return deleted;
    batch = unwrap<number>("delete chats", await admin.rpc("instagram_delete_chats", { p_limit: CHATS_A_TIME, p_connection: id }));
  }
  const ofWorkspace = (table: string) => admin.from(table).delete().eq("organization_id", organizationId);
  // These notices name the account.
  unwrap("delete notices", await ofWorkspace("notifications").eq("entity_type", "instagram_connection").eq("entity_id", id));
  unwrap("delete sent rules", await ofWorkspace("instagram_rule_sends"));
  // Rules belong to the workspace. When it has connected an account since, they are that account's.
  const live = unwrap("find a live account", await admin.from("instagram_connections").select("id").eq("organization_id", organizationId).in("status", LIVE).maybeSingle());
  if (!live) unwrap("delete rules", await ofWorkspace("instagram_rules"));
  unwrap("delete an account", await ofWorkspace("instagram_connections").eq("id", id));
  return deleted;
}

export type DeletionState = "done" | "running" | "not_found" | "unknown_code";

/** For the public status page. Says nothing about whose data it was. */
export async function deletionState(admin: SupabaseClient, code: string): Promise<DeletionState> {
  if (!/^[0-9a-f]{20}$/.test(code)) return "unknown_code";
  const request = unwrap<{ found: boolean } | null>(
    "read a deletion request",
    await admin.from("instagram_deletions").select("found").eq("code", code).maybeSingle()
  );
  if (!request) return "unknown_code";
  if (!request.found) return "not_found";
  const left = unwrap<unknown[]>("read a deletion", await admin.from("instagram_connections").select("id").eq("deletion_code", code).limit(1));
  return left.length ? "running" : "done";
}
