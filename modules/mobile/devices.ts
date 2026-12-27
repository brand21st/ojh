import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { RegisterDeviceInput } from "@/modules/mobile/schema";

type Actor = Pick<TenantContext, "userId" | "organizationId">;

/**
 * Service role only: the table holds push tokens, and a phone that changes hands must move from the
 * old user to the new one. Callers pass the signed-in user's own ctx.
 */
export async function registerDevice(
  admin: SupabaseClient,
  ctx: Actor,
  input: RegisterDeviceInput,
  sessionId: string | null
) {
  if (input.pushToken) {
    // Reinstalling keeps the token but makes a new device id.
    const { error } = await admin
      .from("mobile_devices")
      .delete()
      .eq("push_token", input.pushToken)
      .neq("device_id", input.deviceId);
    if (error) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not turn on order alerts. Try again.");
  }
  const { error } = await admin.from("mobile_devices").upsert(
    {
      device_id: input.deviceId,
      user_id: ctx.userId,
      // The database removes the phone when this sign-in ends.
      session_id: sessionId,
      organization_id: ctx.organizationId,
      platform: input.platform,
      push_token: input.pushToken ?? null,
      sound: input.sound,
      vibrate: input.vibrate,
      quiet_from: input.quietFrom ?? null,
      quiet_to: input.quietTo ?? null,
      app_version: input.appVersion ?? null,
      last_seen_at: new Date().toISOString(),
    },
    { onConflict: "device_id" }
  );
  if (error) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not turn on order alerts. Try again.");
  return { registered: true as const, pushReady: Boolean(input.pushToken) };
}

/** On sign-out. Only the signed-in user's own phone can be removed. */
export async function removeDevice(admin: SupabaseClient, ctx: Pick<Actor, "userId">, deviceId: string) {
  const { error } = await admin
    .from("mobile_devices")
    .delete()
    .eq("device_id", deviceId)
    .eq("user_id", ctx.userId);
  if (error) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not turn off order alerts. Try again.");
  return { removed: true as const };
}
