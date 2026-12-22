import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import {
  buildRow,
  loadAdminOnboarding,
  mapLimit,
  workspaceStatus,
  type AdminOnboardingRow,
  type OrgRow,
  type WorkspaceStatus,
} from "@/modules/onboarding/admin";
import { CORE_STEPS, STEP_KEYS, type StepKey } from "@/modules/onboarding/steps";

/**
 * Setup (onboarding) progress for the Sales & Support CRM. Covers every merchant, whether or not the
 * merchant-facing ONBOARDING_V2 flag is on for them: steps are computed read-only from real data.
 */

export const SALES_STEP_LABEL: Record<StepKey, string> = {
  business_profile: "Business profile",
  india_post_credentials: "India Post login",
  contract_ids: "Contract IDs",
  awb_series: "AWB series",
  sender_address: "Sender address",
  shopify: "Shopify",
  first_booking: "First booking",
  first_label: "First label",
  team_invite: "Team invite",
};

export const CRM_ONBOARDING_BATCH_MAX = 25;
export const CRM_ONBOARDING_SUMMARY_DAYS = 30;

export type CrmOnboardingBrief = {
  organizationId: string;
  progress: number;
  activated: boolean;
  status: WorkspaceStatus;
  currentStep: StepKey | null;
  completed: number;
  total: number;
  coreCompleted: number;
  coreTotal: number;
  lastStepChangeAt: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ids query param → unique lowercase uuids, at most 25. Anything else is a validation error. */
export function parseOnboardingIds(raw: string | null): string[] {
  const ids = [...new Set((raw ?? "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean))];
  if (ids.length === 0) return [];
  if (ids.length > CRM_ONBOARDING_BATCH_MAX) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, `Ask for at most ${CRM_ONBOARDING_BATCH_MAX} accounts at a time.`);
  }
  if (ids.some((id) => !UUID.test(id))) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid account id.");
  return ids;
}

const done = (status: string) => status === "completed" || status === "skipped";

export function briefFor(row: AdminOnboardingRow, now: Date): CrmOnboardingBrief {
  const core = row.steps.filter((step) => CORE_STEPS.includes(step.key));
  return {
    organizationId: row.organizationId,
    progress: row.progress,
    activated: row.activated,
    status: workspaceStatus(row, now),
    currentStep: row.currentStep,
    completed: row.steps.filter((step) => done(step.status)).length,
    total: row.steps.length,
    coreCompleted: core.filter((step) => step.status === "completed").length,
    coreTotal: core.length,
    lastStepChangeAt: row.lastStepChangeAt,
  };
}

/** Workspaces that need a nudge: blocked, asked for help, or no progress for 72h. Longest-stuck first. */
export function needsNudge(rows: AdminOnboardingRow[], now: Date, limit = 10) {
  const stuck: WorkspaceStatus[] = ["blocked", "needs_assistance", "stalled"];
  return rows
    .map((row) => ({ row, status: workspaceStatus(row, now) }))
    .filter((entry) => stuck.includes(entry.status))
    .map(({ row, status }) => {
      const since = row.lastStepChangeAt ?? row.createdAt;
      return {
        organizationId: row.organizationId,
        name: row.name,
        createdAt: row.createdAt,
        status,
        currentStep: row.currentStep,
        progress: row.progress,
        stuckSince: since,
      };
    })
    .sort((a, b) => Date.parse(a.stuckSince) - Date.parse(b.stuckSince))
    .slice(0, limit);
}

async function orgsByIds(supabase: SupabaseClient, ids: string[]): Promise<OrgRow[]> {
  if (ids.length === 0) return [];
  const { data, error } = await supabase.from("organizations").select("id, name, created_at").in("id", ids);
  if (error) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not load workspaces.");
  return (data ?? []) as OrgRow[];
}

export async function loadCrmOnboardingBatch(supabase: SupabaseClient, rawIds: string | null, now = new Date()) {
  const ids = parseOnboardingIds(rawIds);
  const orgs = await orgsByIds(supabase, ids);
  const rows = await mapLimit(orgs, 8, (org) => buildRow(supabase, org));
  return { items: rows.map((row) => briefFor(row, now)) };
}

export async function loadCrmOnboardingAccount(supabase: SupabaseClient, organizationId: string, now = new Date()) {
  const [org] = await orgsByIds(supabase, [organizationId]);
  if (!org) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Account not found.");
  const row = await buildRow(supabase, org);
  const { data: extra } = await supabase
    .from("organization_onboarding")
    .select("welcome_answers, welcome_completed_at")
    .eq("organization_id", organizationId)
    .maybeSingle();
  return {
    onboarding: {
      ...briefFor(row, now),
      activatedAt: row.activatedAt,
      steps: row.steps,
      welcomeAnswers: (extra?.welcome_answers as Record<string, string> | null | undefined) ?? null,
      welcomeCompletedAt: (extra?.welcome_completed_at as string | null | undefined) ?? null,
    },
  };
}

// The summary scans every recent workspace (about a dozen count queries each, ~10s cold for ~100 signups).
// Stale-while-revalidate: fresh for 2 minutes; after that the last result is served at once and rebuilt in
// the background (up to 30 minutes old). Concurrent callers share one scan. The cron warms it every 15 minutes.
type Summary = Awaited<ReturnType<typeof buildSummary>>;
let summaryCache: { at: number; value: Summary } | null = null;
let summaryInFlight: Promise<Summary> | null = null;
const SUMMARY_FRESH_MS = 2 * 60_000;
const SUMMARY_STALE_MS = 30 * 60_000;
const SUMMARY_CONCURRENCY = 12;

async function buildSummary(supabase: SupabaseClient, now: Date) {
  const createdFrom = new Date(now.getTime() - CRM_ONBOARDING_SUMMARY_DAYS * 86_400_000).toISOString();
  const result = await loadAdminOnboarding(supabase, { createdFrom }, 1, 1, now, "all", SUMMARY_CONCURRENCY);
  const rows = result.all;
  const reached = (key: StepKey) => rows.filter((row) => row.steps.some((step) => step.key === key && step.status === "completed")).length;
  const funnel = [
    { key: "signed_up", label: "Signed up", count: rows.length },
    { key: "welcome_completed", label: "Welcome done", count: result.metrics.welcomeCompleted },
    ...CORE_STEPS.map((key) => ({ key, label: SALES_STEP_LABEL[key], count: reached(key) })),
    { key: "activated", label: "Activated", count: result.metrics.activated },
  ];
  const stuckOn = Object.fromEntries(
    STEP_KEYS.map((key) => [key, rows.filter((row) => !row.activated && row.currentStep === key).length])
  ) as Record<StepKey, number>;
  return {
    days: CRM_ONBOARDING_SUMMARY_DAYS,
    metrics: result.metrics,
    funnel,
    stuckOn,
    needsNudge: needsNudge(rows, now),
    truncated: result.truncated,
    generatedAt: now.toISOString(),
  };
}

function rebuildSummary(supabase: SupabaseClient, now: Date): Promise<Summary> {
  if (!summaryInFlight) {
    summaryInFlight = buildSummary(supabase, now)
      .then((value) => {
        summaryCache = { at: now.getTime(), value };
        return value;
      })
      .finally(() => {
        summaryInFlight = null;
      });
  }
  return summaryInFlight;
}

export async function loadCrmOnboardingSummary(supabase: SupabaseClient, now = new Date(), options: { refresh?: boolean } = {}) {
  const age = summaryCache ? now.getTime() - summaryCache.at : Infinity;
  if (!options.refresh && summaryCache && age < SUMMARY_FRESH_MS) return summaryCache.value;
  if (!options.refresh && summaryCache && age < SUMMARY_STALE_MS) {
    // Serve the last result now; refresh behind it. A failed refresh keeps the old value.
    void rebuildSummary(supabase, now).catch(() => undefined);
    return summaryCache.value;
  }
  return rebuildSummary(supabase, now);
}

/** Test hook. */
export function resetCrmOnboardingSummaryCache() {
  summaryCache = null;
  summaryInFlight = null;
}
