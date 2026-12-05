import type { SupabaseClient } from "@supabase/supabase-js";
import { captureOnboardingAnalytics } from "@/modules/onboarding/analytics";
import { logError } from "@/lib/logger";

export const ONBOARDING_EVENTS = [
  "onboarding_welcome_viewed",
  "onboarding_welcome_completed",
  "onboarding_welcome_dismissed",
  "onboarding_step_completed",
  "onboarding_step_skipped",
  "onboarding_help_requested",
  "onboarding_tutorial_played",
  "onboarding_tour_started",
  "onboarding_tour_completed",
  "onboarding_demo_started",
  "onboarding_activated",
] as const;

export type OnboardingEvent = (typeof ONBOARDING_EVENTS)[number];

/** Events a browser may send. Server-derived ones (completed, activated, …) are not on this list. */
export const CLIENT_ONBOARDING_EVENTS: readonly OnboardingEvent[] = [
  "onboarding_welcome_viewed",
  "onboarding_help_requested",
  "onboarding_tutorial_played",
  "onboarding_tour_started",
  "onboarding_tour_completed",
  "onboarding_demo_started",
];

const ALLOWED_PROPS = new Set([
  "step_key",
  "status",
  "language",
  "tour_id",
  "tutorial_id",
  "source",
  "business_type",
  "monthly_volume",
  "sales_channel",
  "progress",
  "backfill",
]);

const EMAIL_LIKE = /@/;
const PHONE_LIKE = /\+?\d[\d\s-]{7,}\d/;

export function isOnboardingEvent(value: unknown): value is OnboardingEvent {
  return typeof value === "string" && (ONBOARDING_EVENTS as readonly string[]).includes(value);
}

/** No PII: allowlisted keys, scalar values, short strings that do not look like an email or phone. */
export function sanitizeEventProps(props: Record<string, unknown> | null | undefined) {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(props ?? {})) {
    if (!ALLOWED_PROPS.has(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "boolean") out[key] = value;
    else if (typeof value === "string") {
      if (value.length === 0 || value.length > 64) continue;
      if (EMAIL_LIKE.test(value) || PHONE_LIKE.test(value)) continue;
      out[key] = value;
    }
  }
  return out;
}

/**
 * Idempotent: the first insert for a dedupe key wins, and only that one reaches PostHog.
 * Never throws; analytics must not break onboarding.
 */
export async function recordOnboardingEvent(
  admin: SupabaseClient,
  organizationId: string,
  event: OnboardingEvent,
  dedupeKey: string,
  props: Record<string, unknown> = {},
  options: { capture?: boolean } = {}
): Promise<{ recorded: boolean }> {
  if (!isOnboardingEvent(event) || !organizationId || !dedupeKey) return { recorded: false };
  const properties = sanitizeEventProps(props);
  try {
    const { data, error } = await admin
      .from("onboarding_events")
      .upsert(
        { organization_id: organizationId, event, dedupe_key: dedupeKey.slice(0, 200), properties },
        { onConflict: "dedupe_key", ignoreDuplicates: true }
      )
      .select("id");
    if (error || !data || data.length === 0) return { recorded: false };
  } catch (error) {
    logError("onboarding.event_failed", { event, message: error instanceof Error ? error.message : "insert" });
    return { recorded: false };
  }
  if (options.capture === false) return { recorded: true };
  // Best effort and not awaited: PostHog must never slow down or fail onboarding.
  void captureOnboardingAnalytics({
    distinctId: `org:${organizationId}`,
    event,
    properties: { ...properties, organization_id: organizationId },
  });
  return { recorded: true };
}
