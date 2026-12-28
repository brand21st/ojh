import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import { isConfirmedIndiaPostLoginAuthFailure } from "@/modules/india-post/login-auth";

export const INDIA_POST_LOGIN_NOTIFICATION = "india_post.login_refused";

type LoginConnection = {
  id?: unknown;
  organization_id?: unknown;
  last_refreshed_at?: unknown;
  last_error?: unknown;
};

/**
 * Saves a refused login on the connection so the India Post page can ask the seller to log in again.
 * Timeouts, outages and rate limits are not saved: the seller's login may still be fine.
 * `status` stays as it is because booking, tracking and rates stop when it is not CONNECTED.
 * The first refusal after a working login also adds one bell alert; repeats do not.
 * Never throws, so the caller always reports the login error itself.
 */
export async function recordIndiaPostLoginFailure(
  supabase: SupabaseClient,
  connection: LoginConnection | null | undefined,
  error: unknown
) {
  if (!connection?.id || !isConfirmedIndiaPostLoginAuthFailure(error)) return;
  const message = (error as Error).message;
  if (connection.last_error === message) return;
  try {
    const save = () => {
      let query = supabase
        .from("india_post_connections")
        .update({ last_error: message })
        .eq("id", String(connection.id))
        .neq("status", "NOT_CONNECTED");
      if (connection.organization_id) query = query.eq("organization_id", String(connection.organization_id));
      // Skip the write when another login succeeded while this one was being refused.
      if (connection.last_refreshed_at) query = query.eq("last_refreshed_at", String(connection.last_refreshed_at));
      else if (connection.last_refreshed_at === null) query = query.is("last_refreshed_at", null);
      return query;
    };
    // Only one of several jobs failing together can change "no error" to "refused", so only one adds the alert.
    const first = await save().is("last_error", null).select("organization_id");
    if (first.error) throw first.error;
    const organizationId = (first.data as Array<{ organization_id?: string }> | null)?.[0]?.organization_id;
    if (!organizationId) {
      const { error: saveError } = await save();
      if (saveError) throw saveError;
      return;
    }
    const { error: alertError } = await supabase.from("notifications").insert({
      organization_id: organizationId,
      type: INDIA_POST_LOGIN_NOTIFICATION,
      title: "Please log in to India Post again",
      body: "India Post did not accept your login. Log in again to keep booking parcels.",
      entity_type: "india_post_connection",
      entity_id: String(connection.id),
    });
    if (alertError) logError("india_post.auth.alert_not_saved", { connectionId: String(connection.id), reason: alertError.message });
  } catch (saveError) {
    logError("india_post.auth.failure_not_saved", {
      connectionId: String(connection.id),
      reason: saveError instanceof Error ? saveError.message : String((saveError as { message?: string })?.message ?? saveError),
    });
  }
}
