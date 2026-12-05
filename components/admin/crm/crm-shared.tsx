"use client";

import Link from "next/link";
import { useState } from "react";
import { usePathname } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Check, Mail, MessageCircle, Phone, StickyNote, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/hooks/use-api";
import { formatDate, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  CRM_FOLLOWUP_KINDS,
  CRM_FOLLOWUP_REASONS,
  CRM_PRIORITIES,
  CRM_REASON_LABEL,
  primaryLifecycle,
  trialStatus,
  type CrmFollowupReason,
  type CrmLifecycle,
} from "@/modules/crm/schema";

export type CrmTeamMember = { userId: string; email: string; name: string | null };

export type CrmFollowup = {
  id: string;
  organization_id: string | null;
  lead_user_id: string | null;
  team: "sales" | "support";
  kind: (typeof CRM_FOLLOWUP_KINDS)[number];
  reason: CrmFollowupReason;
  title: string;
  details: string | null;
  priority: "low" | "normal" | "high";
  status: "open" | "done" | "cancelled";
  due_at: string;
  assigned_to: string | null;
  outcome: string | null;
  auto_key: string | null;
  completed_at: string | null;
  created_at: string;
  organizations?: { name?: string; slug?: string } | { name?: string; slug?: string }[] | null;
  lead?: { name: string | null; email: string | null } | null;
};

export type CrmActivity = {
  id: string;
  kind: string;
  body: string;
  created_by: string | null;
  created_at: string;
  organization_id?: string | null;
  lead_user_id?: string | null;
  organizations?: { name?: string } | { name?: string }[] | null;
};

export const selectClass =
  "h-9 rounded-[var(--radius-input)] border border-border bg-card px-2.5 text-sm text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-brand/30";

export const STAGE_LABEL: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  onboarding: "Onboarding",
  activated: "Activated",
  paying: "Paying",
  at_risk: "At risk",
  churned: "Churned",
  lost: "Lost",
};

export function useCrmTeam() {
  return useQuery({
    queryKey: ["admin", "crm", "team"],
    queryFn: () => api<{ team: CrmTeamMember[] }>("/api/admin/crm/team"),
    staleTime: 5 * 60_000,
  });
}

export function teamName(team: CrmTeamMember[] | undefined, userId: string | null | undefined) {
  if (!userId) return "Unassigned";
  const member = team?.find((row) => row.userId === userId);
  return member?.name || member?.email || "Team member";
}

export function orgName(followup: CrmFollowup) {
  const org = Array.isArray(followup.organizations) ? followup.organizations[0] : followup.organizations;
  return org?.name ?? followup.lead?.name ?? followup.lead?.email ?? "Signup";
}

/** Sales pages live at /sales (sales team) and /admin/sales (Super Admin). Links stay in the area you are in. */
export function useSalesBase() {
  const pathname = usePathname() ?? "";
  return pathname === "/sales" || pathname.startsWith("/sales/") ? "/sales" : "/admin/sales";
}

/** Where the full signups/workspaces list lives for the current area. */
export function useSignupsHref() {
  return useSalesBase() === "/sales" ? "/sales/signups" : "/admin/accounts";
}

export function targetHref(
  row: { organization_id?: string | null; lead_user_id?: string | null },
  base = "/admin/sales"
) {
  if (row.organization_id) return `${base}/accounts/${row.organization_id}`;
  if (row.lead_user_id) return `${base}/leads/${row.lead_user_id}`;
  return base;
}

const KIND_ICON = { call: Phone, whatsapp: MessageCircle, email: Mail, meeting: Users, task: StickyNote } as const;

export function KindIcon({ kind, className }: { kind: string; className?: string }) {
  const Icon = KIND_ICON[kind as keyof typeof KIND_ICON] ?? StickyNote;
  return <Icon className={cn("size-4", className)} />;
}

export function PriorityBadge({ priority }: { priority: string }) {
  if (priority === "high") return <Badge variant="error">High</Badge>;
  if (priority === "low") return <Badge variant="outline">Low</Badge>;
  return null;
}

export function DueLabel({ dueAt, status }: { dueAt: string; status: string }) {
  const due = new Date(dueAt).getTime();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const overdue = status === "open" && due < startOfToday.getTime();
  const today = status === "open" && !overdue && due < startOfToday.getTime() + 86_400_000;
  return (
    <span
      className={cn("text-xs tabular-nums", overdue ? "font-medium text-red-600" : today ? "font-medium text-amber-700" : "text-muted")}
      title={formatDate(dueAt, true)}
    >
      {overdue ? `Overdue · ${formatRelative(dueAt)}` : today ? "Today" : formatDate(dueAt)}
    </span>
  );
}

const SNOOZE_OPTIONS = [
  { days: 1, label: "Tomorrow" },
  { days: 3, label: "In 3 days" },
  { days: 7, label: "Next week" },
] as const;

/** Snoozed calls land at 11:00 local time, not at the exact minute someone clicked. */
function snoozeUntil(days: number) {
  const date = new Date(Date.now() + days * 86_400_000);
  date.setHours(11, 0, 0, 0);
  return date.toISOString();
}

function invalidateCrm(queryClient: ReturnType<typeof useQueryClient>) {
  return queryClient.invalidateQueries({ queryKey: ["admin", "crm"] });
}

export function FollowupList({
  items,
  team,
  showTarget = true,
}: {
  items: CrmFollowup[];
  team: CrmTeamMember[] | undefined;
  showTarget?: boolean;
}) {
  const queryClient = useQueryClient();
  const base = useSalesBase();
  const [closing, setClosing] = useState<{ followup: CrmFollowup; status: "done" | "cancelled" } | null>(null);
  const [outcome, setOutcome] = useState("");
  const update = useMutation({
    mutationFn: (input: { id: string; body: Record<string, unknown> }) =>
      api(`/api/admin/crm/followups/${input.id}`, { method: "PATCH", body: JSON.stringify(input.body) }),
    onSuccess: () => invalidateCrm(queryClient),
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not update the follow-up."),
  });

  if (!items.length)
    return (
      <div className="flex flex-col items-center gap-1.5 px-3 py-10 text-center">
        <Check className="size-5 text-emerald-600" aria-hidden />
        <p className="text-sm font-medium text-ink">Nothing here</p>
        <p className="text-xs text-muted">No follow-ups match this view.</p>
      </div>
    );

  return (
    <>
      <ul className="divide-y divide-border">
        {items.map((followup) => (
          <li key={followup.id} className="flex flex-col gap-2 px-3 py-3 transition-colors hover:bg-surface-soft/60 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <span className="mt-0.5 rounded-md bg-surface-soft p-1.5 text-muted">
                <KindIcon kind={followup.kind} />
              </span>
              <div className="min-w-0">
                <p className={cn("truncate text-sm font-medium text-ink", followup.status !== "open" && "line-through opacity-70")}>
                  {followup.title}
                </p>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  {showTarget ? (
                    <Link href={targetHref(followup, base)} className="font-medium text-brand hover:underline">
                      {orgName(followup)}
                    </Link>
                  ) : null}
                  <span>{CRM_REASON_LABEL[followup.reason] ?? followup.reason}</span>
                  <span className="capitalize">· {followup.team}</span>
                  <span>· {teamName(team, followup.assigned_to)}</span>
                  {followup.auto_key ? <span>· auto</span> : null}
                </div>
                {followup.details ? <p className="mt-1 line-clamp-2 text-xs text-foreground/80">{followup.details}</p> : null}
                {followup.outcome ? <p className="mt-1 text-xs text-emerald-700">Outcome: {followup.outcome}</p> : null}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 pl-9 sm:pl-0">
              <PriorityBadge priority={followup.priority} />
              <DueLabel dueAt={followup.due_at} status={followup.status} />
              {followup.status === "open" ? (
                <>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="icon-xs" variant="ghost" title="Snooze" aria-label="Snooze follow-up">
                        <CalendarClock className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuLabel className="text-xs text-muted">Snooze until</DropdownMenuLabel>
                      {SNOOZE_OPTIONS.map((option) => (
                        <DropdownMenuItem
                          key={option.days}
                          onSelect={() =>
                            update.mutate(
                              { id: followup.id, body: { dueAt: snoozeUntil(option.days) } },
                              { onSuccess: () => toast.success(`Snoozed to ${option.label.toLowerCase()}.`) }
                            )
                          }
                        >
                          {option.label}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button
                    size="xs"
                    variant="secondary"
                    title="Mark done"
                    onClick={() => {
                      setOutcome("");
                      setClosing({ followup, status: "done" });
                    }}
                  >
                    <Check className="size-4" />
                    Done
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    title="Cancel follow-up"
                    aria-label="Cancel follow-up"
                    onClick={() => {
                      setOutcome("");
                      setClosing({ followup, status: "cancelled" });
                    }}
                  >
                    <X className="size-4" />
                  </Button>
                </>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => update.mutate({ id: followup.id, body: { status: "open" } })}
                >
                  Reopen
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <Dialog open={Boolean(closing)} onOpenChange={(open) => !open && setClosing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{closing?.status === "done" ? "Mark follow-up done" : "Cancel follow-up"}</DialogTitle>
            <DialogDescription>{closing?.followup.title}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="crm-outcome">{closing?.status === "done" ? "What happened?" : "Why cancel?"}</Label>
            <Textarea
              id="crm-outcome"
              rows={3}
              value={outcome}
              maxLength={2000}
              onChange={(event) => setOutcome(event.target.value)}
              placeholder={closing?.status === "done" ? "Spoke to owner, will book first parcels tomorrow…" : "Optional"}
            />
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setClosing(null)}>
              Back
            </Button>
            <Button
              disabled={update.isPending}
              onClick={() => {
                if (!closing) return;
                update.mutate(
                  { id: closing.followup.id, body: { status: closing.status, outcome: outcome.trim() || null } },
                  { onSuccess: () => setClosing(null) }
                );
              }}
            >
              {closing?.status === "done" ? "Mark done" : "Cancel follow-up"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function defaultDue() {
  const date = new Date(Date.now() + 86_400_000);
  date.setHours(11, 0, 0, 0);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function NewFollowupDialog({
  open,
  onOpenChange,
  target,
  team,
  defaultAssignee,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: { organizationId?: string | null; leadUserId?: string | null; name: string };
  team: CrmTeamMember[] | undefined;
  defaultAssignee?: string | null;
}) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    title: "",
    details: "",
    kind: "call",
    team: "sales",
    reason: "manual",
    priority: "normal",
    due: defaultDue(),
    assignedTo: defaultAssignee ?? "",
  });
  const create = useMutation({
    mutationFn: () =>
      api("/api/admin/crm/followups", {
        method: "POST",
        body: JSON.stringify({
          organizationId: target.organizationId ?? null,
          leadUserId: target.leadUserId ?? null,
          title: form.title,
          details: form.details.trim() || null,
          kind: form.kind,
          team: form.team,
          reason: form.reason,
          priority: form.priority,
          dueAt: new Date(form.due).toISOString(),
          assignedTo: form.assignedTo || null,
        }),
      }),
    onSuccess: async () => {
      toast.success("Follow-up added.");
      await invalidateCrm(queryClient);
      onOpenChange(false);
      setForm((prev) => ({ ...prev, title: "", details: "", due: defaultDue() }));
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not add the follow-up."),
  });
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm((prev) => ({ ...prev, [key]: event.target.value }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New follow-up</DialogTitle>
          <DialogDescription>{target.name}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (form.title.trim().length < 2) return toast.error("Add a short title.");
            create.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="crm-title">What needs doing?</Label>
            <Input id="crm-title" value={form.title} onChange={set("title")} maxLength={160} placeholder="Call to help connect Shopify" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1.5 text-sm">
              <span className="font-medium">Type</span>
              <select className={cn(selectClass, "w-full")} value={form.kind} onChange={set("kind")}>
                {CRM_FOLLOWUP_KINDS.map((kind) => (
                  <option key={kind} value={kind} className="capitalize">
                    {kind === "whatsapp" ? "WhatsApp" : kind[0].toUpperCase() + kind.slice(1)}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1.5 text-sm">
              <span className="font-medium">Team</span>
              <select className={cn(selectClass, "w-full")} value={form.team} onChange={set("team")}>
                <option value="sales">Sales</option>
                <option value="support">Support</option>
              </select>
            </label>
            <label className="space-y-1.5 text-sm">
              <span className="font-medium">Reason</span>
              <select className={cn(selectClass, "w-full")} value={form.reason} onChange={set("reason")}>
                {CRM_FOLLOWUP_REASONS.map((reason) => (
                  <option key={reason} value={reason}>
                    {CRM_REASON_LABEL[reason]}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1.5 text-sm">
              <span className="font-medium">Priority</span>
              <select className={cn(selectClass, "w-full")} value={form.priority} onChange={set("priority")}>
                {CRM_PRIORITIES.map((priority) => (
                  <option key={priority} value={priority}>
                    {priority[0].toUpperCase() + priority.slice(1)}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1.5 text-sm">
              <span className="font-medium">Due</span>
              <Input type="datetime-local" className="h-9" value={form.due} onChange={set("due")} />
            </label>
            <label className="space-y-1.5 text-sm">
              <span className="font-medium">Assign to</span>
              <select className={cn(selectClass, "w-full")} value={form.assignedTo} onChange={set("assignedTo")}>
                <option value="">Me</option>
                {team?.map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.name || member.email}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="crm-details">Notes</Label>
            <Textarea id="crm-details" rows={3} value={form.details} onChange={set("details")} maxLength={4000} />
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              <CalendarClock className="size-4" />
              Add follow-up
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const ACTIVITY_LABEL: Record<string, string> = {
  note: "Note",
  call: "Call",
  whatsapp: "WhatsApp",
  email: "Email",
  meeting: "Meeting",
  followup_done: "Follow-up done",
  followup_cancelled: "Follow-up cancelled",
  stage_change: "Stage",
  owner_change: "Owner",
};

export function ActivityComposer({ target }: { target: { organizationId?: string | null; leadUserId?: string | null } }) {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState("note");
  const [body, setBody] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api("/api/admin/crm/activities", {
        method: "POST",
        body: JSON.stringify({ organizationId: target.organizationId ?? null, leadUserId: target.leadUserId ?? null, kind, body }),
      }),
    onSuccess: async () => {
      setBody("");
      await invalidateCrm(queryClient);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not save."),
  });
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (body.trim()) save.mutate();
      }}
    >
      <Textarea
        rows={3}
        value={body}
        maxLength={4000}
        onChange={(event) => setBody(event.target.value)}
        placeholder="Log a call, WhatsApp chat or note…"
        aria-label="Activity"
      />
      <div className="flex items-center justify-between gap-2">
        <select className={selectClass} value={kind} onChange={(event) => setKind(event.target.value)} aria-label="Activity type">
          <option value="note">Note</option>
          <option value="call">Call</option>
          <option value="whatsapp">WhatsApp</option>
          <option value="email">Email</option>
          <option value="meeting">Meeting</option>
        </select>
        <Button type="submit" size="sm" disabled={save.isPending || !body.trim()}>
          Save
        </Button>
      </div>
    </form>
  );
}

export function ActivityTimeline({
  items,
  team,
  showTarget = false,
}: {
  items: CrmActivity[];
  team: CrmTeamMember[] | undefined;
  showTarget?: boolean;
}) {
  const base = useSalesBase();
  if (!items.length) return <p className="py-4 text-center text-sm text-muted">No activity yet.</p>;
  return (
    <ol className="space-y-3">
      {items.map((item) => {
        const org = Array.isArray(item.organizations) ? item.organizations[0] : item.organizations;
        return (
          <li key={item.id} className="flex gap-2.5">
            <span className="mt-0.5 rounded-md bg-surface-soft p-1.5 text-muted">
              <KindIcon kind={item.kind} className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                <span className="font-medium text-foreground">{ACTIVITY_LABEL[item.kind] ?? item.kind}</span>
                {showTarget && (item.organization_id || item.lead_user_id) ? (
                  <Link href={targetHref(item, base)} className="text-brand hover:underline">
                    {org?.name ?? "Signup"}
                  </Link>
                ) : null}
                <span>{teamName(team, item.created_by)}</span>
                <span title={formatDate(item.created_at, true)}>{formatRelative(item.created_at)}</span>
              </div>
              <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-foreground">{item.body}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export type CrmAccountRow = {
  organization_id: string;
  name: string;
  slug: string;
  account_status: string;
  created_at: string;
  owner_user_id: string | null;
  owner_name: string | null;
  owner_email: string | null;
  owner_whatsapp: string | null;
  owner_city: string | null;
  last_active_at: string | null;
  shipments_14d: number;
  shipments_30d: number;
  last_shipment_at: string | null;
  subscription_status: string | null;
  plan_name: string | null;
  billing_cycle: string | null;
  amount_paise: number;
  trial_end: string | null;
  current_period_end: string | null;
  owner_admin_id: string | null;
  pipeline_stage: string;
  priority: string;
  tags: string[];
  last_contacted_at: string | null;
  next_followup_at: string | null;
  open_followups: number;
  is_new: boolean;
  is_active: boolean;
  is_paid: boolean;
  is_trial_ending: boolean;
  is_at_risk: boolean;
  is_payment_failed: boolean;
  is_churned: boolean;
  ever_paid: boolean;
  is_trial_expired: boolean;
  owner_india_post_contractual: boolean | null;
  current_period_start: string | null;
  expired_at?: string | null;
  /** False = the stage shown is automatic (derived from the lifecycle), not set by the team. */
  stage_is_manual?: boolean;
  is_on_trial?: boolean;
  has_booked?: boolean;
};

const LIFECYCLE_BADGE: Record<CrmLifecycle["tone"], "success" | "warning" | "error" | "outline" | "default"> = {
  success: "success",
  warning: "warning",
  error: "error",
  info: "default",
  neutral: "outline",
};

/** One primary lifecycle badge, plus "New" only for a fresh account whose plan is still live. */
export function SegmentFlags({ row }: { row: CrmAccountRow }) {
  const lifecycle = primaryLifecycle(row);
  const ended = row.is_trial_expired || row.is_churned;
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Badge variant={LIFECYCLE_BADGE[lifecycle.tone]}>{lifecycle.label}</Badge>
      {lifecycle.isNew ? <Badge variant="brand">New</Badge> : null}
      {!row.is_active && !ended ? <span className="text-[11px] text-muted">Inactive</span> : null}
    </span>
  );
}

/** Plan cell trial line: "Trial ends 9 Dec" while running, "Trial ended 3 Dec" (amber) once over. */
export function TrialLine({ row }: { row: CrmAccountRow }) {
  const trial = trialStatus(row);
  if (!trial) return null;
  return trial.state === "ended" ? (
    <p className="font-medium text-amber-700">Trial ended {formatDate(trial.at)}</p>
  ) : (
    <p className="text-muted">Trial ends {formatDate(trial.at)}</p>
  );
}

/** Stage with a hint whether the team set it or it follows the lifecycle automatically. */
export function StageLabel({ row }: { row: Pick<CrmAccountRow, "pipeline_stage" | "stage_is_manual"> }) {
  const label = STAGE_LABEL[row.pipeline_stage] ?? row.pipeline_stage;
  if (row.stage_is_manual === false) {
    return (
      <span className="inline-flex items-center gap-1 text-muted" title="Automatic: follows the plan and usage until someone sets a stage">
        {label}
        <span className="rounded bg-surface-soft px-1 text-[10px] uppercase tracking-wide">auto</span>
      </span>
    );
  }
  return <span className="font-medium text-foreground">{label}</span>;
}

export type CrmOnboardingBrief = {
  organizationId: string;
  progress: number;
  activated: boolean;
  status: "activated" | "blocked" | "needs_assistance" | "stalled" | "in_progress";
  currentStep: string | null;
  completed: number;
  total: number;
  coreCompleted: number;
  coreTotal: number;
  lastStepChangeAt: string | null;
};

export const ONBOARDING_STATUS: Record<CrmOnboardingBrief["status"], { label: string; dot: string; text: string }> = {
  activated: { label: "Activated", dot: "bg-emerald-500", text: "text-emerald-700" },
  in_progress: { label: "In progress", dot: "bg-sky-500", text: "text-sky-700" },
  stalled: { label: "Stalled 72h+", dot: "bg-amber-500", text: "text-amber-700" },
  needs_assistance: { label: "Asked for help", dot: "bg-red-500", text: "text-red-700" },
  blocked: { label: "Blocked", dot: "bg-red-500", text: "text-red-700" },
};

export const STEP_SHORT_LABEL: Record<string, string> = {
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

export function ProgressBar({ value, className }: { value: number; className?: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div
      className={cn("h-1.5 w-full overflow-hidden rounded-full bg-surface-soft", className)}
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className={cn("h-full rounded-full", pct >= 100 ? "bg-emerald-500" : "bg-brand")} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Compact setup cell for the accounts table. */
export function SetupCell({ brief }: { brief: CrmOnboardingBrief | undefined }) {
  if (!brief) return <span className="text-xs text-muted">—</span>;
  const status = ONBOARDING_STATUS[brief.status];
  return (
    <div className="min-w-[140px] space-y-1 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className={cn("inline-flex items-center gap-1.5 font-medium", status.text)}>
          <span className={cn("size-1.5 rounded-full", status.dot)} aria-hidden />
          {status.label}
        </span>
        <span className="tabular-nums text-muted">
          {brief.coreCompleted}/{brief.coreTotal}
        </span>
      </div>
      <ProgressBar value={brief.progress} />
      {!brief.activated && brief.currentStep ? (
        <p className="truncate text-muted">Next: {STEP_SHORT_LABEL[brief.currentStep] ?? brief.currentStep}</p>
      ) : null}
    </div>
  );
}
