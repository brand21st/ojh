import { cache } from "react";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { readAppAccessToken } from "@/lib/supabase/app-token";
import { supabaseAuthCookieOptions } from "@/lib/supabase/auth-cookies";
import { supabaseFetch } from "@/lib/supabase/fetch-timeout";

async function createServerSupabaseUncached() {
  if (!env.supabaseUrl || !env.supabaseAnonKey) {
    throw new Error("Supabase public credentials are not configured.");
  }

  // Mobile app: runs as the signed-in user, like the cookie client, so RLS is unchanged.
  const appToken = await readAppAccessToken();
  if (appToken) {
    return createClient(env.supabaseUrl, env.supabaseAnonKey, {
      global: { fetch: supabaseFetch, headers: { Authorization: `Bearer ${appToken}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }

  const cookieStore = await cookies();
  const cookieOptions = supabaseAuthCookieOptions({ secure: true });

  return createServerClient(env.supabaseUrl, env.supabaseAnonKey, {
    cookieOptions,
    global: { fetch: supabaseFetch },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Called from a Server Component — session refresh happens in proxy.
        }
      },
    },
  });
}

// One SSR client per incoming request. Do not reuse across users or requests.
export const createServerSupabase = cache(createServerSupabaseUncached);
