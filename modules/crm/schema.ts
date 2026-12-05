import { z } from "zod";

/** Lifecycle segments shown as tabs. Each maps to a boolean column on admin_crm_accounts. */
export const CRM_SEGMENTS = [
  "all",
  "new",
  "on_trial",
  "active",
  "paid",
  "trial_ending",
  "at_risk",
  "payment_failed",
  "churned",
  "trial_expired",
] as const;
export type CrmSegment = (typeof CRM_SEGMENTS)[number];

export const CRM_SEGMENT_COLUMN: Record<Exclude<CrmSegment, "all">, string> = {
  new: "is_new",
  on_trial: "is_on_trial",
  active: "is_active",
  paid: "is_paid",
  trial_ending: "is_trial_ending",
  at_risk: "is_at_risk",
  payment_failed: "is_payment_failed",
  churned: "is_churned",
  trial_expired: "is_trial_expired",
};

export const CRM_SEGMENT_LABEL: Record<CrmSegment, string> = {
  all: "All accounts",
  new: "New signups",
  on_trial: "On trial",
  active: "Active",
  paid: "Paid",
  trial_ending: "Trial ending",
  at_risk: "At risk",
  payment_failed: "Payment failed",
  churned: "Churned",
  trial_expired: "Expired trials",
};

export const CRM_STAGES = ["new", "contacted", "onboarding", "activated", "paying", "at_risk", "churned", "lost"] as const;
export type CrmStage = (typeof CRM_STAGES)[number];

export const CRM_PRIORITIES = ["low", "normal", "high"] as const;
export const CRM_TEAMS = ["sales", "support"] as const;
export const CRM_FOLLOWUP_KINDS = ["call", "whatsapp", "email", "meeting", "task"] as const;
export const CRM_FOLLOWUP_REASONS = [
  "new_signup",
  "abandoned_signup",
  "onboarding",
  "trial_ending",
  "payment_failed",
  "inactive_paid",
  "renewal",
  "support_issue",
  "upsell",
  "manual",
] as const;
export type CrmFollowupReason = (typeof CRM_FOLLOWUP_REASONS)[number];
export const CRM_FOLLOWUP_STATUSES = ["open", "done", "cancelled"] as const;
export const CRM_ACTIVITY_KINDS = ["note", "call", "whatsapp", "email", "meeting"] as const;

export const CRM_REASON_LABEL: Record<CrmFollowupReason, string> = {
  new_signup: "New signup",
  abandoned_signup: "Abandoned signup",
  onboarding: "Onboarding",
  trial_ending: "Trial ending",
  payment_failed: "Payment failed",
  inactive_paid: "Paid but inactive",
  renewal: "Renewal",
  support_issue: "Support issue",
  upsell: "Upsell",
  manual: "Manual",
};

export const CRM_PAGE_SIZE = 25;
export const CRM_ACCOUNT_SORTS = ["expired"] as const;
export type CrmAccountSort = (typeof CRM_ACCOUNT_SORTS)[number];

export function parseCrmAccountQuery(search: { get(name: string): string | null }) {
  const rawSegment = search.get("segment") ?? "all";
  const segment = (CRM_SEGMENTS as readonly string[]).includes(rawSegment) ? (rawSegment as CrmSegment) : "all";
  const rawStage = search.get("stage") ?? "";
  const stage = (CRM_STAGES as readonly string[]).includes(rawStage) ? (rawStage as CrmStage) : null;
  const rawPage = Number(search.get("page") ?? 1);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const q = (search.get("q") ?? "").replace(/[%*,()"\\]/g, " ").trim().slice(0, 80);
  const owner = search.get("owner") ?? "";
  const rawSort = search.get("sort") ?? "";
  const sort = (CRM_ACCOUNT_SORTS as readonly string[]).includes(rawSort) ? (rawSort as CrmAccountSort) : "";
  const rawDir = (search.get("dir") ?? "").toLowerCase();
  const dir = rawDir === "asc" || rawDir === "desc" ? rawDir : sort === "expired" ? "desc" : "";
  return {
    segment,
    stage,
    page,
    q,
    owner: owner === "me" || owner === "unassigned" ? owner : z.string().uuid().safeParse(owner).success ? owner : "",
    sort,
    dir,
  };
}

/** Follow-up queue views: overdue, due today, upcoming (7 days), done. */
export const CRM_FOLLOWUP_VIEWS = ["due", "overdue", "today", "upcoming", "done"] as const;
export type CrmFollowupView = (typeof CRM_FOLLOWUP_VIEWS)[number];

export function followupWindow(view: CrmFollowupView, now = new Date()) {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const endOfToday = new Date(startOfToday.getTime() + 86_400_000);
  const weekAhead = new Date(endOfToday.getTime() + 7 * 86_400_000);
  switch (view) {
    case "overdue":
      return { status: "open" as const, before: startOfToday.toISOString(), after: null };
    case "today":
      return { status: "open" as const, before: endOfToday.toISOString(), after: startOfToday.toISOString() };
    case "upcoming":
      return { status: "open" as const, before: weekAhead.toISOString(), after: endOfToday.toISOString() };
    case "done":
      return { status: "done" as const, before: null, after: null };
    default:
      return { status: "open" as const, before: endOfToday.toISOString(), after: null };
  }
}

const optionalUuid = z.string().uuid().nullable().optional();

export const createFollowupSchema = z
  .object({
    organizationId: optionalUuid,
    leadUserId: optionalUuid,
    team: z.enum(CRM_TEAMS).default("sales"),
    kind: z.enum(CRM_FOLLOWUP_KINDS).default("call"),
    reason: z.enum(CRM_FOLLOWUP_REASONS).default("manual"),
    title: z.string().trim().min(2).max(160),
    details: z.string().trim().max(4000).nullable().optional(),
    priority: z.enum(CRM_PRIORITIES).default("normal"),
    dueAt: z.string().datetime({ offset: true }),
    assignedTo: optionalUuid,
  })
  .refine((value) => Boolean(value.organizationId || value.leadUserId), {
    message: "Pick an account or signup for this follow-up.",
    path: ["organizationId"],
  });

export const updateFollowupSchema = z
  .object({
    title: z.string().trim().min(2).max(160).optional(),
    details: z.string().trim().max(4000).nullable().optional(),
    kind: z.enum(CRM_FOLLOWUP_KINDS).optional(),
    team: z.enum(CRM_TEAMS).optional(),
    priority: z.enum(CRM_PRIORITIES).optional(),
    dueAt: z.string().datetime({ offset: true }).optional(),
    assignedTo: optionalUuid,
    status: z.enum(CRM_FOLLOWUP_STATUSES).optional(),
    outcome: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "Nothing to update." });

export const updateAccountSchema = z
  .object({
    // null = automatic stage, derived from the lifecycle in admin_crm_accounts.
    pipelineStage: z.enum(CRM_STAGES).nullable().optional(),
    priority: z.enum(CRM_PRIORITIES).optional(),
    ownerAdminId: optionalUuid,
    tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
    summary: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "Nothing to update." });

export const createActivitySchema = z
  .object({
    organizationId: optionalUuid,
    leadUserId: optionalUuid,
    kind: z.enum(CRM_ACTIVITY_KINDS).default("note"),
    body: z.string().trim().min(1).max(4000),
  })
  .refine((value) => Boolean(value.organizationId || value.leadUserId), {
    message: "Pick an account or signup for this note.",
    path: ["organizationId"],
  });

/** Sales trial reopen: exactly 3 or 7 days (see crm_reopen_trial). */
export const reopenTrialSchema = z.object({
  days: z.union([z.literal(3), z.literal(7)]),
});

export const addStaffSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
});

/** Lifecycle fields of an admin_crm_accounts row, enough to describe where the merchant stands. */
export type CrmLifecycleSource = {
  is_new: boolean;
  is_on_trial?: boolean | null;
  is_paid: boolean;
  is_trial_ending: boolean;
  is_at_risk: boolean;
  is_payment_failed: boolean;
  is_churned: boolean;
  is_trial_expired: boolean;
  subscription_status: string | null;
  trial_end: string | null;
  expired_at?: string | null;
};

export type CrmLifecycleKey =
  | "payment_failed"
  | "at_risk"
  | "paid"
  | "trial_ending"
  | "on_trial"
  | "trial_expired"
  | "churned"
  | "paused"
  | "no_plan";

export type CrmLifecycle = {
  key: CrmLifecycleKey;
  label: string;
  tone: "success" | "warning" | "error" | "info" | "neutral";
  /** Joined in the last 14 days and still on a live plan. Shown as an extra marker, never on an ended account. */
  isNew: boolean;
};

const LIFECYCLE: Record<CrmLifecycleKey, Omit<CrmLifecycle, "key" | "isNew">> = {
  payment_failed: { label: "Payment failed", tone: "error" },
  at_risk: { label: "Paid · at risk", tone: "warning" },
  paid: { label: "Paid", tone: "success" },
  trial_ending: { label: "Trial ending", tone: "warning" },
  on_trial: { label: "On trial", tone: "info" },
  trial_expired: { label: "Trial expired", tone: "neutral" },
  churned: { label: "Churned", tone: "error" },
  paused: { label: "Paused", tone: "neutral" },
  no_plan: { label: "No plan", tone: "neutral" },
};

/** One primary status per account, most urgent first, so a row never reads "New" and "Trial expired" at once. */
export function primaryLifecycle(row: CrmLifecycleSource): CrmLifecycle {
  const ended = row.is_trial_expired || row.is_churned;
  const key: CrmLifecycleKey = row.is_payment_failed
    ? "payment_failed"
    : row.is_at_risk
      ? "at_risk"
      : row.is_paid
        ? "paid"
        : row.is_trial_ending
          ? "trial_ending"
          : row.is_on_trial || (row.subscription_status === "TRIAL" && !ended)
            ? "on_trial"
            : row.is_trial_expired
              ? "trial_expired"
              : row.is_churned
                ? "churned"
                : row.subscription_status === "PAUSED"
                  ? "paused"
                  : "no_plan";
  return { key, ...LIFECYCLE[key], isNew: row.is_new && !ended };
}

/**
 * What the Plan cell says about the trial: still running (ends on a date) or already over.
 * A TRIAL row whose end date passed is reported as ended, never as "Trial ends <past date>".
 */
export function trialStatus(row: CrmLifecycleSource, now = new Date()): { state: "running" | "ended"; at: string } | null {
  if (row.is_trial_expired && row.expired_at) return { state: "ended", at: row.expired_at };
  if (row.subscription_status !== "TRIAL" || !row.trial_end) return null;
  const end = Date.parse(row.trial_end);
  if (!Number.isFinite(end)) return null;
  return { state: end <= now.getTime() ? "ended" : "running", at: row.trial_end };
}

/** Account flags that decide whether an open automatic follow-up still makes sense. */
export type CrmStaleCheck = { is_paid: boolean; is_trial_expired: boolean; is_churned: boolean };

/**
 * An open automatic welcome call or trial-ending call is stale once the trial is over (expired or churned),
 * and a trial-ending call is stale once the merchant pays. Manual follow-ups are never touched.
 */
export function isStaleAutoFollowup(reason: string, account: CrmStaleCheck | undefined): boolean {
  if (!account) return false;
  const ended = account.is_trial_expired || account.is_churned;
  if (reason === "new_signup") return ended;
  if (reason === "trial_ending") return ended || account.is_paid;
  return false;
}

export const STALE_AUTO_FOLLOWUP_OUTCOME = "Closed automatically: the trial ended or the merchant paid.";

/** Snapshot of an account used to decide which automatic follow-ups it needs. */
export type CrmAutoSource = {
  organization_id: string;
  name: string;
  created_at: string;
  subscription_id: string | null;
  subscription_status: string | null;
  trial_end: string | null;
  current_period_end: string | null;
  is_new: boolean;
  is_paid: boolean;
  is_trial_ending: boolean;
  is_at_risk: boolean;
  is_payment_failed: boolean;
  owner_admin_id: string | null;
};

export type CrmAutoFollowup = {
  organization_id: string;
  auto_key: string;
  reason: CrmFollowupReason;
  team: "sales" | "support";
  kind: "call" | "whatsapp";
  title: string;
  priority: "normal" | "high";
  due_at: string;
  assigned_to: string | null;
};

function isoWeek(date: Date) {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((target.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/**
 * Rules for automatic follow-ups. Each rule has a stable auto_key so the cron can run every
 * few minutes and still create at most one follow-up per account per event.
 */
export function autoFollowupsFor(row: CrmAutoSource, now = new Date()): CrmAutoFollowup[] {
  const out: CrmAutoFollowup[] = [];
  const base = { organization_id: row.organization_id, assigned_to: row.owner_admin_id };
  const nowIso = now.toISOString();

  // Belt and braces: never a welcome call for a trial that already ended, even if is_new is stale.
  const trialOver =
    row.subscription_status === "EXPIRED" ||
    row.subscription_status === "CANCELLED" ||
    (row.subscription_status === "TRIAL" && Boolean(row.trial_end) && Date.parse(row.trial_end!) <= now.getTime());
  if (row.is_new && !row.is_paid && !trialOver) {
    out.push({
      ...base,
      auto_key: `new_signup:${row.organization_id}`,
      reason: "new_signup",
      team: "sales",
      kind: "call",
      title: `Welcome call: ${row.name}`,
      priority: "normal",
      due_at: nowIso,
    });
  }
  if (row.is_trial_ending && row.subscription_id) {
    out.push({
      ...base,
      auto_key: `trial_ending:${row.subscription_id}:${row.trial_end ?? ""}`,
      reason: "trial_ending",
      team: "sales",
      kind: "call",
      title: `Trial ends soon: ${row.name}`,
      priority: "high",
      due_at: nowIso,
    });
  }
  if (row.is_payment_failed && row.subscription_id) {
    out.push({
      ...base,
      auto_key: `payment_failed:${row.subscription_id}:${row.current_period_end ?? ""}`,
      reason: "payment_failed",
      team: "support",
      kind: "whatsapp",
      title: `Payment failed: ${row.name}`,
      priority: "high",
      due_at: nowIso,
    });
  }
  if (row.is_at_risk) {
    out.push({
      ...base,
      auto_key: `inactive_paid:${row.organization_id}:${isoWeek(now)}`,
      reason: "inactive_paid",
      team: "support",
      kind: "call",
      title: `Paid but no shipments in 14 days: ${row.name}`,
      priority: "high",
      due_at: nowIso,
    });
  }
  return out;
}
