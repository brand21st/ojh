import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { captureOnboardingAnalytics } from "@/modules/onboarding/analytics";
import { logError } from "@/lib/logger";
import { recordOnboardingEvent } from "@/modules/onboarding/events";
import { loadOnboardingFacts } from "@/modules/onboarding/facts";
import {
  currentStep,
  evaluateSteps,
  isActivated,
  isStepKey,
  ONBOARDING_LANGUAGES,
  OVERRIDE_STATUSES,
  progressPercent,
  shouldShowWelcome,
  WELCOME_OPTIONS,
  type EvaluatedStep,
  type OnboardingFacts,
  type OnboardingLanguage,
  type OverrideStatus,
  type StepKey,
  type StepOverride,
  type WelcomeAnswers,
} from "@/modules/onboarding/steps";

export type OnboardingRow = {
  organization_id: string;
  welcome_answers: WelcomeAnswers | null;
  welcome_completed_at: string | null;
  welcome_dismissed_at: string | null;
  preferred_language: OnboardingLanguage;
  demo_mode: boolean;
  whatsapp_opt_out_at: string | null;
  followups_paused_at: string | null;
  activated_at: string | null;
  last_step_change_at: string | null;
  /** When a step first became blocked; null while nothing is blocked. */
  blocked_since?: string | null;
  created_at?: string;
};

export type OnboardingState = {
  enabled: true;
  canManage: boolean;
  steps: EvaluatedStep[];
  currentStep: StepKey | null;
  progress: number;
  activated: boolean;
  activatedAt: string | null;
  showWelcome: boolean;
  welcomeAnswers: WelcomeAnswers | null;
  welcomeCompletedAt: string | null;
  preferredLanguage: OnboardingLanguage;
  demoMode: boolean;
  whatsappOptOut: boolean;
};

const ONBOARDING_COLUMNS =
  "organization_id, welcome_answers, welcome_completed_at, welcome_dismissed_at, preferred_language, demo_mode, whatsapp_opt_out_at, followups_paused_at, activated_at, last_step_change_at, blocked_since, created_at";

function validation(message: string, details?: unknown): never {
  throw new AppError(ERROR_CODES.VALIDATION_ERROR, message, details);
}

// ---------- Body parsing (pure) ----------

const welcomeAnswersSchema = z
  .object({
    hasIndiaPostContract: z.enum(WELCOME_OPTIONS.hasIndiaPostContract),
    hasApiCredentials: z.enum(WELCOME_OPTIONS.hasApiCredentials),
    businessType: z.enum(WELCOME_OPTIONS.businessType),
    monthlyVolume: z.enum(WELCOME_OPTIONS.monthlyVolume),
    salesChannel: z.enum(WELCOME_OPTIONS.salesChannel),
    preferredLanguage: z.enum(ONBOARDING_LANGUAGES),
  })
  .strict();

export function parseWelcomeBody(body: unknown): { dismissed: true } | { answers: WelcomeAnswers } {
  if (body && typeof body === "object" && (body as { dismissed?: unknown }).dismissed === true) {
    return { dismissed: true };
  }
  const parsed = welcomeAnswersSchema.safeParse(body);
  if (!parsed.success) validation("Answer every welcome question.", parsed.error.flatten());
  return { answers: parsed.data };
}

const overrideSchema = z
  .object({
    status: z.enum(OVERRIDE_STATUSES).nullable(),
    note: z.string().max(500).nullable().optional(),
  })
  .strict();

export function parseStepOverrideBody(
  key: string,
  body: unknown
): { key: StepKey; status: OverrideStatus | null; note: string | null } {
  if (!isStepKey(key)) validation("Unknown onboarding step.");
  const parsed = overrideSchema.safeParse(body);
  if (!parsed.success) {
    validation("A step can only be marked skipped or needs assistance. Completion comes from your data.");
  }
  const note = parsed.data.note?.trim() || null;
  return { key, status: parsed.data.status, note };
}

const preferencesSchema = z
  .object({
    demoMode: z.boolean().optional(),
    whatsappOptOut: z.boolean().optional(),
    preferredLanguage: z.enum(ONBOARDING_LANGUAGES).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "Nothing to update.");

export type OnboardingPreferences = z.infer<typeof preferencesSchema>;

export function parsePreferencesBody(body: unknown): OnboardingPreferences {
  const parsed = preferencesSchema.safeParse(body);
  if (!parsed.success) validation("Invalid onboarding preferences.");
  return parsed.data;
}

// ---------- Data access ----------

export async function loadOnboardingRow(admin: SupabaseClient, organizationId: string): Promise<OnboardingRow | null> {
  const { data, error } = await admin
    .from("organization_onboarding")
    .select(ONBOARDING_COLUMNS)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not load onboarding.");
  return (data as OnboardingRow | null) ?? null;
}

export async function loadOverrides(
  admin: SupabaseClient,
  organizationId: string
): Promise<Partial<Record<StepKey, StepOverride>>> {
  const { data } = await admin
    .from("organization_onboarding_steps")
    .select("step_key, status, source, note")
    .eq("organization_id", organizationId);
  const out: Partial<Record<StepKey, StepOverride>> = {};
  for (const row of (data ?? []) as Array<{ step_key: string; status: OverrideStatus; source: "user" | "admin"; note: string | null }>) {
    if (isStepKey(row.step_key)) out[row.step_key] = { status: row.status, source: row.source, note: row.note };
  }
  return out;
}

async function upsertRow(admin: SupabaseClient, organizationId: string, patch: Partial<OnboardingRow>) {
  const { error } = await admin
    .from("organization_onboarding")
    .upsert({ organization_id: organizationId, ...patch }, { onConflict: "organization_id" });
  if (error) {
    logError("onboarding.upsert_failed", { organizationId, message: error.message });
    throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not save onboarding.");
  }
}

/**
 * Emits onboarding_step_completed once per org and step (dedupe in onboarding_events).
 * Returns how many were new so the caller can stamp last_step_change_at.
 */
async function recordCompletions(
  admin: SupabaseClient,
  organizationId: string,
  steps: EvaluatedStep[],
  options: { capture: boolean }
) {
  const rows = steps
    .filter((step) => step.status === "completed")
    .map((step) => ({
      organization_id: organizationId,
      event: "onboarding_step_completed",
      dedupe_key: `${organizationId}:onboarding_step_completed:${step.key}`,
      properties: { step_key: step.key, source: step.source },
    }));
  if (rows.length === 0) return 0;
  try {
    const { data, error } = await admin
      .from("onboarding_events")
      .upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true })
      .select("event, properties");
    if (error || !data) return 0;
    if (options.capture) {
      for (const row of data as Array<{ event: string; properties: Record<string, unknown> }>) {
        void captureOnboardingAnalytics({
          distinctId: `org:${organizationId}`,
          event: row.event,
          properties: { ...row.properties, organization_id: organizationId },
        });
      }
    }
    return data.length;
  } catch {
    return 0;
  }
}

export type LoadedOnboarding = {
  row: OnboardingRow | null;
  facts: OnboardingFacts;
  steps: EvaluatedStep[];
};

export async function loadOnboarding(admin: SupabaseClient, organizationId: string): Promise<LoadedOnboarding> {
  const row = await loadOnboardingRow(admin, organizationId);
  const [facts, overrides] = await Promise.all([
    loadOnboardingFacts(admin, organizationId, row?.welcome_answers ?? null),
    loadOverrides(admin, organizationId),
  ]);
  return { row, facts, steps: evaluateSteps(facts, overrides) };
}

export function toOnboardingState(loaded: LoadedOnboarding, canManage: boolean): OnboardingState {
  const { row, steps } = loaded;
  const activated = isActivated(steps);
  return {
    enabled: true,
    canManage,
    steps,
    currentStep: currentStep(steps)?.key ?? null,
    progress: progressPercent(steps),
    activated,
    activatedAt: row?.activated_at ?? null,
    showWelcome:
      canManage &&
      shouldShowWelcome({
        enabled: true,
        welcomeCompletedAt: row?.welcome_completed_at ?? null,
        welcomeDismissedAt: row?.welcome_dismissed_at ?? null,
        steps,
      }),
    welcomeAnswers: row?.welcome_answers ?? null,
    welcomeCompletedAt: row?.welcome_completed_at ?? null,
    preferredLanguage: row?.preferred_language ?? "en",
    demoMode: Boolean(row?.demo_mode),
    whatsappOptOut: Boolean(row?.whatsapp_opt_out_at),
  };
}

type SyncRow = Pick<OnboardingRow, "activated_at" | "last_step_change_at"> & { blocked_since?: string | null };

/**
 * Pure part of syncOnboardingProgress. A workspace seen for the first time while already activated
 * (configured before rollout) is a backfill: activated_at comes from its first booking and no
 * analytics are sent, so funnels and time-to-activate are not skewed by existing customers.
 */
export function planProgressSync(input: {
  row: SyncRow | null;
  steps: EvaluatedStep[];
  now: string;
  firstBookedAt: string | null;
}): { patch: Partial<OnboardingRow>; activatedAt: string | null; blockedSince: string | null; backfill: boolean } {
  const { row, steps, now } = input;
  const patch: Partial<OnboardingRow> = {};
  const neverObserved = !row || (!row.last_step_change_at && !row.activated_at);
  let activatedAt = row?.activated_at ?? null;
  let backfill = false;
  if (isActivated(steps) && !activatedAt) {
    backfill = neverObserved;
    activatedAt = backfill ? (input.firstBookedAt ?? now) : now;
    patch.activated_at = activatedAt;
  }
  const anyBlocked = steps.some((step) => step.status === "blocked");
  let blockedSince = row?.blocked_since ?? null;
  if (anyBlocked && !blockedSince) {
    blockedSince = now;
    patch.blocked_since = now;
  } else if (!anyBlocked && blockedSince) {
    blockedSince = null;
    patch.blocked_since = null;
  }
  return { patch, activatedAt, blockedSince, backfill };
}

async function firstBookedAt(admin: SupabaseClient, organizationId: string) {
  const { data } = await admin
    .from("shipments")
    .select("booked_at")
    .eq("organization_id", organizationId)
    .not("booked_at", "is", null)
    .order("booked_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  return ((data as { booked_at?: string | null } | null)?.booked_at as string | null) ?? null;
}

/**
 * Records step-completion events, the first activation and the blocked clock for already-evaluated
 * steps. Idempotent (dedupe keys). Never throws. Called only for the merchant's own reads and the
 * follow-up sweep, never from the admin dashboard.
 */
export async function syncOnboardingProgress(
  admin: SupabaseClient,
  organizationId: string,
  loaded: LoadedOnboarding
): Promise<{ activatedAt: string | null; blockedSince: string | null }> {
  const now = new Date().toISOString();
  const needsBookedAt = isActivated(loaded.steps) && !loaded.row?.activated_at;
  let booked: string | null = null;
  if (needsBookedAt) {
    try {
      booked = await firstBookedAt(admin, organizationId);
    } catch {
      booked = null;
    }
  }
  const plan = planProgressSync({ row: loaded.row, steps: loaded.steps, now, firstBookedAt: booked });
  const newCompletions = await recordCompletions(admin, organizationId, loaded.steps, { capture: !plan.backfill });
  const patch = { ...plan.patch };
  if (newCompletions > 0 && !plan.backfill) patch.last_step_change_at = now;
  if (plan.backfill) patch.last_step_change_at = plan.activatedAt;
  if (patch.activated_at) {
    await recordOnboardingEvent(
      admin,
      organizationId,
      "onboarding_activated",
      `${organizationId}:onboarding_activated`,
      { progress: progressPercent(loaded.steps), backfill: plan.backfill },
      { capture: !plan.backfill }
    );
  }
  if (Object.keys(patch).length > 0) {
    try {
      await upsertRow(admin, organizationId, patch);
    } catch {
      // A failed stamp must not fail the read.
    }
  }
  return { activatedAt: plan.activatedAt, blockedSince: plan.blockedSince };
}

/** GET /onboarding. Also stamps first activation and step-completion events (idempotent). */
export async function getOnboardingState(
  admin: SupabaseClient,
  organizationId: string,
  options: { canManage: boolean }
): Promise<OnboardingState> {
  const loaded = await loadOnboarding(admin, organizationId);
  const state = toOnboardingState(loaded, options.canManage);
  state.activatedAt = (await syncOnboardingProgress(admin, organizationId, loaded)).activatedAt;
  return state;
}

export async function resetWelcome(admin: SupabaseClient, organizationId: string) {
  await upsertRow(admin, organizationId, {
    welcome_answers: null,
    welcome_completed_at: null,
    welcome_dismissed_at: null,
  });
}

export async function setFollowupsPaused(admin: SupabaseClient, organizationId: string, paused: boolean) {
  await upsertRow(admin, organizationId, { followups_paused_at: paused ? new Date().toISOString() : null });
}

export async function saveWelcome(
  admin: SupabaseClient,
  organizationId: string,
  body: ReturnType<typeof parseWelcomeBody>
) {
  const now = new Date().toISOString();
  if ("dismissed" in body) {
    await upsertRow(admin, organizationId, { welcome_dismissed_at: now });
    await recordOnboardingEvent(admin, organizationId, "onboarding_welcome_dismissed", `${organizationId}:onboarding_welcome_dismissed`);
    return;
  }
  const { answers } = body;
  await upsertRow(admin, organizationId, {
    welcome_answers: answers,
    welcome_completed_at: now,
    preferred_language: answers.preferredLanguage,
    last_step_change_at: now,
  });
  await recordOnboardingEvent(admin, organizationId, "onboarding_welcome_completed", `${organizationId}:onboarding_welcome_completed`, {
    business_type: answers.businessType,
    monthly_volume: answers.monthlyVolume,
    sales_channel: answers.salesChannel,
    language: answers.preferredLanguage,
  });
}

export async function setStepOverride(
  admin: SupabaseClient,
  organizationId: string,
  actorId: string,
  input: ReturnType<typeof parseStepOverrideBody>,
  source: "user" | "admin"
) {
  if (input.status === null) {
    await admin.from("organization_onboarding_steps").delete().eq("organization_id", organizationId).eq("step_key", input.key);
  } else {
    const { error } = await admin.from("organization_onboarding_steps").upsert(
      {
        organization_id: organizationId,
        step_key: input.key,
        status: input.status,
        source,
        note: input.note,
        updated_by: actorId,
      },
      { onConflict: "organization_id,step_key" }
    );
    if (error) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not save the step.");
  }
  await upsertRow(admin, organizationId, { last_step_change_at: new Date().toISOString() });
  if (input.status === "skipped") {
    await recordOnboardingEvent(admin, organizationId, "onboarding_step_skipped", `${organizationId}:onboarding_step_skipped:${input.key}`, {
      step_key: input.key,
      source,
    });
  }
  if (input.status === "needs_assistance") {
    await recordOnboardingEvent(
      admin,
      organizationId,
      "onboarding_help_requested",
      `${organizationId}:onboarding_help_requested:${input.key}:${new Date().toISOString().slice(0, 10)}`,
      { step_key: input.key, source }
    );
  }
}

export async function updatePreferences(admin: SupabaseClient, organizationId: string, prefs: OnboardingPreferences) {
  const patch: Partial<OnboardingRow> = {};
  if (prefs.demoMode !== undefined) patch.demo_mode = prefs.demoMode;
  if (prefs.preferredLanguage) patch.preferred_language = prefs.preferredLanguage;
  if (prefs.whatsappOptOut !== undefined) patch.whatsapp_opt_out_at = prefs.whatsappOptOut ? new Date().toISOString() : null;
  await upsertRow(admin, organizationId, patch);
}
