/**
 * Smart onboarding rollout switch. Both must hold:
 *   ONBOARDING_V2_ENABLED=true
 *   ONBOARDING_V2_ORG_ALLOWLIST contains the org id (comma-separated), or * / all.
 * Read on every call so ops can flip it without a rebuild of this module.
 */
export function onboardingFlagOn(): boolean {
  return (process.env.ONBOARDING_V2_ENABLED ?? "").trim().toLowerCase() === "true";
}

function allowlist(): string[] {
  return (process.env.ONBOARDING_V2_ORG_ALLOWLIST ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

export function onboardingEnabledFor(orgId: string | null | undefined): boolean {
  if (!orgId || !onboardingFlagOn()) return false;
  const list = allowlist();
  if (list.includes("*") || list.includes("all")) return true;
  return list.includes(orgId.trim().toLowerCase());
}

/** Which orgs the admin dashboard and follow-up sweep cover: every org, or the listed ids. */
export function onboardingScope(): "all" | string[] {
  if (!onboardingFlagOn()) return [];
  const list = allowlist();
  if (list.includes("*") || list.includes("all")) return "all";
  return list;
}
