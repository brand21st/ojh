import { onboardingFlagOn } from "@/modules/onboarding/flag";
import { sidekickEnabled } from "@/modules/sidekick/flag";

/** Server-side feature flags the admin shell needs, sent with GET /api/admin/overview. */
export type AdminFeatures = { sidekick: boolean; onboarding: boolean };

export function adminFeatures(): AdminFeatures {
  return { sidekick: sidekickEnabled(), onboarding: onboardingFlagOn() };
}
