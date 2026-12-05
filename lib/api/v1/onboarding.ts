import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { rateLimit } from "@/lib/security/rate-limit";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { CLIENT_ONBOARDING_EVENTS, recordOnboardingEvent, sanitizeEventProps } from "@/modules/onboarding/events";
import { onboardingEnabledFor } from "@/modules/onboarding/flag";
import {
  getOnboardingState,
  parsePreferencesBody,
  parseStepOverrideBody,
  parseWelcomeBody,
  saveWelcome,
  setStepOverride,
  updatePreferences,
} from "@/modules/onboarding/service";
import { loadSupportSummary } from "@/modules/onboarding/support-summary";
import { isStepKey } from "@/modules/onboarding/steps";
import { isTutorialLanguage, listStepTutorials } from "@/modules/tutorials/localization";

const EVENT_LIMIT = 30;

function notFound(): never {
  throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Not found.");
}

async function jsonBody(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Request body must be JSON.");
  }
}

/**
 * Onboarding routes. 404 unless ONBOARDING_V2 is on for this org. Permissions are enforced in
 * dispatch (v1-permissions: reads → orders.read, changes → settings.manage). All onboarding_*
 * rows are written with the service role and always scoped to ctx.organizationId.
 */
export async function handleOnboardingRoutes(
  request: NextRequest,
  supabase: SupabaseClient,
  ctx: TenantContext,
  method: string,
  slugs: string[]
) {
  if (slugs[0] !== "onboarding") return null;
  if (!onboardingEnabledFor(ctx.organizationId)) notFound();
  if (!hasAdminClient()) {
    throw new AppError(ERROR_CODES.INTEGRATION_NOT_CONNECTED, "Onboarding requires the service role.");
  }
  const admin = createAdminClient();
  const org = ctx.organizationId;
  const canManage = ctx.permissions.includes("settings.manage");
  const [, section, id] = slugs;

  if (method === "GET" && slugs.length === 1) return getOnboardingState(admin, org, { canManage });
  if (method === "GET" && section === "support-summary" && slugs.length === 2) return loadSupportSummary(admin, ctx);
  if (method === "GET" && section === "tutorials" && slugs.length === 2) {
    const params = request.nextUrl.searchParams;
    const lang = params.get("lang");
    const step = params.get("step");
    // Member client: RLS hides drafts and inactive categories.
    const tutorials = await listStepTutorials(
      supabase,
      isTutorialLanguage(lang) ? lang : "en",
      isStepKey(step) ? step : undefined
    );
    return { tutorials };
  }

  if (method === "POST" && section === "welcome" && slugs.length === 2) {
    await saveWelcome(admin, org, parseWelcomeBody(await jsonBody(request)));
    return getOnboardingState(admin, org, { canManage });
  }

  if (method === "PATCH" && section === "steps" && slugs.length === 3) {
    await setStepOverride(admin, org, ctx.userId, parseStepOverrideBody(id ?? "", await jsonBody(request)), "user");
    return getOnboardingState(admin, org, { canManage });
  }

  if (method === "PATCH" && section === "preferences" && slugs.length === 2) {
    await updatePreferences(admin, org, parsePreferencesBody(await jsonBody(request)));
    return getOnboardingState(admin, org, { canManage });
  }

  if (method === "POST" && section === "events" && slugs.length === 2) {
    if (!rateLimit(`onboarding-events:${ctx.userId}`, EVENT_LIMIT, 60_000).ok) {
      throw new AppError(ERROR_CODES.RATE_LIMITED, "Too many events.");
    }
    const body = (await jsonBody(request)) as { event?: unknown; props?: Record<string, unknown> };
    const event = CLIENT_ONBOARDING_EVENTS.find((name) => name === body?.event);
    if (!event) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Unknown onboarding event.");
    const props = sanitizeEventProps(body.props);
    const scope = String(props.step_key ?? props.tour_id ?? props.tutorial_id ?? "");
    const day = new Date().toISOString().slice(0, 10);
    // One per org, event, subject and day: repeat plays are noise, not new information.
    const dedupeKey = `${org}:${event}:${scope}:${day}`;
    return recordOnboardingEvent(admin, org, event, dedupeKey, props);
  }

  notFound();
}
