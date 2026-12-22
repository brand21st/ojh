/**
 * Mirrors onboarding events to PostHog via its public capture API. Self-contained on purpose
 * (no posthog-node dependency): onboarding_events in Postgres is the source of truth, and this
 * is a best-effort copy. Same token/host env vars as the rest of the app; off outside
 * production and when no token is set. Never throws.
 */
const DEFAULT_HOST = "https://us.i.posthog.com";
const TIMEOUT_MS = 3000;

export async function captureOnboardingAnalytics(input: {
  distinctId: string;
  event: string;
  properties: Record<string, unknown>;
}): Promise<void> {
  const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();
  if (!token || process.env.NODE_ENV !== "production") return;
  const host = (process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim() || DEFAULT_HOST).replace(/\/+$/, "");
  try {
    await fetch(`${host}/capture/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: token,
        event: input.event,
        distinct_id: input.distinctId,
        properties: input.properties,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // Best effort: analytics must never break onboarding.
  }
}
