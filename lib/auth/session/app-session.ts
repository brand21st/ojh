import { cookies } from "next/headers";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { isSupabaseAuthCookieName } from "@/lib/supabase/auth-cookies";
import { createServerSupabase } from "@/lib/supabase/server";

/**
 * The WhatsApp code login writes its new session into this response's cookies. The mobile app has no
 * cookie jar, so hand it the session in the body and take the cookies back out: one holder per session,
 * or the two would fight over the rotating refresh token.
 */
export async function takeAppSession() {
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getSession();
  if (!data.session) {
    throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not sign in. Please try again.");
  }
  const store = await cookies();
  for (const { name } of store.getAll()) {
    if (isSupabaseAuthCookieName(name)) store.delete(name);
  }
  return { refreshToken: data.session.refresh_token };
}
