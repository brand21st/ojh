import { unstable_cache } from "next/cache";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { supabaseFetch } from "@/lib/supabase/fetch-timeout";
import { listActivePlans, type mapPlan } from "@/modules/billing/subscriptions";

type PublicPlan = ReturnType<typeof mapPlan>;

/** Seconds a price edit can take to reach the public pages. */
export const PUBLIC_PLANS_REVALIDATE_SECONDS = 300;

/** Throws on an error or an empty list, so neither is ever stored in the cache. */
export async function fetchPublicPlans(): Promise<PublicPlan[]> {
  if (!env.supabaseUrl || !env.supabaseAnonKey) {
    throw new Error("Supabase public credentials are not configured.");
  }
  // No cookies: plans are the same for every visitor, so the result can be shared.
  const supabase = createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: supabaseFetch },
  });
  const plans = await listActivePlans(supabase);
  if (!plans.length) throw new Error("No active plans returned.");
  return plans;
}

const cachedPublicPlans = unstable_cache(fetchPublicPlans, ["public-plans"], {
  revalidate: PUBLIC_PLANS_REVALIDATE_SECONDS,
});

/** Active plans for the marketing pages. Returns [] when billing cannot be read. */
export async function getPublicPlans(): Promise<PublicPlan[]> {
  try {
    return await cachedPublicPlans();
  } catch (error) {
    console.error("[public-plans] could not load plans", error);
    return [];
  }
}
