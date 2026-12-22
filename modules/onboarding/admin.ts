import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { toCsv, UTF8_BOM } from "@/lib/csv";
import { onboardingScope } from "@/modules/onboarding/flag";
import {
  loadOnboarding,
  resetWelcome,
  setFollowupsPaused,
  setStepOverride,
  toOnboardingState,
} from "@/modules/onboarding/service";
import { OVERRIDE_STATUSES, STEP_KEYS, isStepKey, type EvaluatedStep, type StepKey } from "@/modules/onboarding/steps";

export type AdminOnboardingRow = {
  organizationId: string;
  name: string;
  createdAt: string;
  progress: number;
  activated: boolean;
  activatedAt: string | null;
  currentStep: StepKey | null;
  steps: EvaluatedStep[];
  welcomeCompleted: boolean;
  lastStepChangeAt: string | null;
  followupsPaused: boolean;
};

export const WORKSPACE_STATUSES = ["activated", "blocked", "needs_assistance", "stalled", "in_progress"] as const;
export type WorkspaceStatus = (typeof WORKSPACE_STATUSES)[number];

const STALLED_MS = 72 * 3_600_000;

export function workspaceStatus(row: AdminOnboardingRow, now: Date): WorkspaceStatus {
  if (row.activated) return "activated";
  if (row.steps.some((s) => s.status === "blocked")) return "blocked";
  if (row.steps.some((s) => s.status === "needs_assistance")) return "needs_assistance";
  const since = Date.parse(row.lastStepChangeAt ?? row.createdAt);
  if (Number.isFinite(since) && now.getTime() - since >= STALLED_MS) return "stalled";
  return "in_progress";
}

function median(values: number[]) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function onboardingMetrics(rows: AdminOnboardingRow[], now: Date) {
  const statuses = rows.map((r) => workspaceStatus(r, now));
  const hours = rows
    .filter((r) => r.activatedAt)
    .map((r) => (Date.parse(r.activatedAt!) - Date.parse(r.createdAt)) / 3_600_000)
    .filter((h) => Number.isFinite(h) && h >= 0);
  const activated = statuses.filter((s) => s === "activated").length;
  const m = median(hours);
  return {
    workspaces: rows.length,
    welcomeCompleted: rows.filter((r) => r.welcomeCompleted).length,
    activated,
    activationRate: rows.length ? Math.round((activated / rows.length) * 100) : 0,
    medianHoursToActivation: m === null ? null : Math.round(m),
    needsAssistance: statuses.filter((s) => s === "needs_assistance").length,
    blocked: statuses.filter((s) => s === "blocked").length,
    stalled: statuses.filter((s) => s === "stalled").length,
  };
}

export type FunnelStage = { stage: "signed_up" | "welcome_completed" | StepKey; count: number };

export function onboardingFunnel(input: {
  signedUp: number;
  welcomeCompleted: number;
  stepCounts: Partial<Record<StepKey, number>>;
}): FunnelStage[] {
  return [
    { stage: "signed_up", count: input.signedUp },
    { stage: "welcome_completed", count: input.welcomeCompleted },
    ...STEP_KEYS.map((key) => ({ stage: key, count: input.stepCounts[key] ?? 0 })),
  ];
}

export type WorkspaceFilters = {
  status?: WorkspaceStatus;
  step?: StepKey;
  q?: string;
  createdFrom?: string;
  createdTo?: string;
};

export function filterWorkspaces(rows: AdminOnboardingRow[], filters: WorkspaceFilters, now: Date) {
  const q = filters.q?.trim().toLowerCase();
  const from = filters.createdFrom ? Date.parse(filters.createdFrom) : null;
  const to = filters.createdTo ? Date.parse(filters.createdTo) : null;
  return rows.filter((row) => {
    if (filters.status && workspaceStatus(row, now) !== filters.status) return false;
    // "Stuck on step": the first step that is not completed or skipped.
    if (filters.step && row.currentStep !== filters.step) return false;
    if (q && !row.name.toLowerCase().includes(q) && !row.organizationId.startsWith(q)) return false;
    const created = Date.parse(row.createdAt);
    if (from !== null && Number.isFinite(from) && created < from) return false;
    if (to !== null && Number.isFinite(to) && created > to) return false;
    return true;
  });
}

export function workspacesCsv(rows: AdminOnboardingRow[], now: Date) {
  const header = [
    "organization_id",
    "name",
    "created_at",
    "status",
    "progress",
    "activated_at",
    "current_step",
    "blocked",
    "needs_assistance",
  ];
  const body = rows.map((r) => [
    r.organizationId,
    r.name,
    r.createdAt,
    workspaceStatus(r, now),
    r.progress,
    r.activatedAt ?? "",
    r.currentStep ?? "",
    r.steps
      .filter((s) => s.status === "blocked")
      .map((s) => `${s.key}:${s.reason ?? "blocked"}`)
      .join(" "),
    r.steps
      .filter((s) => s.status === "needs_assistance")
      .map((s) => s.key)
      .join(" "),
  ]);
  return UTF8_BOM + toCsv([header, ...body]);
}

export const ADMIN_ACTIONS = [
  "set_step",
  "clear_step",
  "reset_welcome",
  "pause_followups",
  "resume_followups",
  "send_followup",
] as const;

const actionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("set_step"),
      stepKey: z.enum(STEP_KEYS),
      status: z.enum(OVERRIDE_STATUSES),
      note: z.string().trim().max(500).nullable().optional(),
    })
    .strict(),
  z.object({ action: z.literal("clear_step"), stepKey: z.enum(STEP_KEYS) }).strict(),
  z.object({ action: z.literal("reset_welcome") }).strict(),
  z.object({ action: z.literal("pause_followups") }).strict(),
  z.object({ action: z.literal("resume_followups") }).strict(),
  z.object({ action: z.literal("send_followup"), ruleKey: z.string().min(1).max(64) }).strict(),
]);

export type AdminAction = z.infer<typeof actionSchema>;

export function parseAdminAction(body: unknown): AdminAction {
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid onboarding action.", parsed.error.flatten());
  if (parsed.data.action === "set_step") return { ...parsed.data, note: parsed.data.note ?? null };
  return parsed.data;
}

export async function writeOnboardingAudit(
  admin: SupabaseClient,
  input: { organizationId: string; actorId: string; action: AdminAction; ip: string | null; result?: Record<string, unknown> }
) {
  await admin.from("audit_logs").insert({
    organization_id: input.organizationId,
    actor_id: input.actorId,
    action: `onboarding.admin.${input.action.action}`,
    entity_type: "onboarding",
    entity_id: input.organizationId,
    after: { ...input.action, ...(input.result ? { result: input.result } : {}) },
    ip: input.ip,
  });
}

// ---------- Loading ----------

const SCAN_LIMIT = 300;

export type OrgRow = { id: string; name: string; created_at: string };

/** "flag" follows the ONBOARDING_V2 rollout; "all" covers every workspace (Sales & Support view). */
export type OnboardingScanScope = "flag" | "all";

async function scopedOrgs(admin: SupabaseClient, filters: WorkspaceFilters, scan: OnboardingScanScope = "flag"): Promise<OrgRow[]> {
  const scope = scan === "all" ? "all" : onboardingScope();
  if (Array.isArray(scope) && scope.length === 0) return [];
  let query = admin.from("organizations").select("id, name, created_at").order("created_at", { ascending: false }).limit(SCAN_LIMIT);
  if (Array.isArray(scope)) query = query.in("id", scope);
  if (filters.createdFrom) query = query.gte("created_at", filters.createdFrom);
  if (filters.createdTo) query = query.lte("created_at", filters.createdTo);
  const { data, error } = await query;
  if (error) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not load workspaces.");
  return (data ?? []) as OrgRow[];
}

export async function buildRow(admin: SupabaseClient, org: OrgRow): Promise<AdminOnboardingRow> {
  // Read-only: viewing the dashboard must not stamp activation or emit analytics for anyone.
  const loaded = await loadOnboarding(admin, org.id);
  const activatedAt = loaded.row?.activated_at ?? null;
  const state = toOnboardingState(loaded, false);
  return {
    organizationId: org.id,
    name: org.name,
    createdAt: org.created_at,
    progress: state.progress,
    activated: state.activated,
    activatedAt,
    currentStep: state.currentStep,
    steps: state.steps,
    welcomeCompleted: Boolean(loaded.row?.welcome_completed_at),
    lastStepChangeAt: loaded.row?.last_step_change_at ?? null,
    followupsPaused: Boolean(loaded.row?.followups_paused_at),
  };
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Evaluates up to the 300 most recent in-scope workspaces live (facts from real data), so the
 * dashboard reflects current setup state, then filters and paginates in memory.
 */
export async function loadAdminOnboarding(
  admin: SupabaseClient,
  filters: WorkspaceFilters,
  page: number,
  pageSize: number,
  now = new Date(),
  scan: OnboardingScanScope = "flag",
  concurrency = 8
) {
  const orgs = await scopedOrgs(admin, filters, scan);
  const all = await mapLimit(orgs, concurrency, (org) => buildRow(admin, org));
  const stepCounts: Partial<Record<StepKey, number>> = {};
  for (const row of all) {
    for (const step of row.steps) {
      if (step.status === "completed") stepCounts[step.key] = (stepCounts[step.key] ?? 0) + 1;
    }
  }
  const filtered = filterWorkspaces(all, filters, now);
  const start = (Math.max(page, 1) - 1) * pageSize;
  return {
    metrics: onboardingMetrics(all, now),
    funnel: onboardingFunnel({
      signedUp: all.length,
      welcomeCompleted: all.filter((r) => r.welcomeCompleted).length,
      stepCounts,
    }),
    scanned: all.length,
    truncated: orgs.length >= SCAN_LIMIT,
    items: filtered.slice(start, start + pageSize).map((row) => ({ ...row, status: workspaceStatus(row, now) })),
    total: filtered.length,
    page: Math.max(page, 1),
    pageSize,
    all: filtered,
  };
}

export async function applyAdminAction(admin: SupabaseClient, organizationId: string, actorId: string, action: AdminAction) {
  switch (action.action) {
    case "set_step":
      await setStepOverride(admin, organizationId, actorId, { key: action.stepKey, status: action.status, note: action.note ?? null }, "admin");
      return {};
    case "clear_step":
      if (!isStepKey(action.stepKey)) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Unknown step.");
      await setStepOverride(admin, organizationId, actorId, { key: action.stepKey, status: null, note: null }, "admin");
      return {};
    case "reset_welcome":
      await resetWelcome(admin, organizationId);
      return {};
    case "pause_followups":
      await setFollowupsPaused(admin, organizationId, true);
      return {};
    case "resume_followups":
      await setFollowupsPaused(admin, organizationId, false);
      return {};
    case "send_followup": {
      const { sendFollowupNow } = await import("@/modules/onboarding/followups");
      return sendFollowupNow(admin, organizationId, action.ruleKey);
    }
  }
}
