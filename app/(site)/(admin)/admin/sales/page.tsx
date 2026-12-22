"use client";

import Link from "next/link";
import { useState, type ComponentType } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlarmClock,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Headset,
  Hourglass,
  PackageX,
  RefreshCw,
  type LucideProps,
} from "lucide-react";
import { toast } from "sonner";
import {
  ActivityTimeline,
  FollowupList,
  STAGE_LABEL,
  useCrmTeam,
  useSalesBase,
  useSignupsHref,
  type CrmActivity,
  type CrmFollowup,
} from "@/components/admin/crm/crm-shared";
import { PageHeader } from "@/components/dashboard/page-header";
import { SalesStaffCard } from "@/components/admin/crm/staff-card";
import { OnboardingSummaryCard } from "@/components/admin/crm/onboarding-card";
import { useIsSuperAdmin } from "@/components/admin/admin-session";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/hooks/use-api";
import { formatNumber, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CRM_SEGMENT_LABEL, CRM_STAGES, type CrmSegment } from "@/modules/crm/schema";

type Overview = {
  segments: Record<CrmSegment, number>;
  stages: Record<string, number>;
  signups7d: number;
  abandoned7d: number;
  followups: { overdue: number; today: number; upcoming: number; mine: number; unassigned: number };
  recentActivity: CrmActivity[];
};

type FollowupPage = { total: number; page: number; pageSize: number; items: CrmFollowup[] };

type View = "due" | "overdue" | "today" | "upcoming" | "done";

/** What the team has to act on today. Zero reads "All clear" so a quiet day looks quiet. */
const ACTION_TILES: Array<{
  id: "followups" | Extract<CrmSegment, "trial_ending" | "payment_failed" | "at_risk">;
  label: string;
  action: string;
  icon: ComponentType<LucideProps>;
  tone: "red" | "amber";
}> = [
  { id: "followups", label: "Follow-ups due", action: "Overdue and due today", icon: AlarmClock, tone: "red" },
  { id: "trial_ending", label: "Trials ending", action: "Convert before the trial ends (3 days)", icon: Hourglass, tone: "amber" },
  { id: "payment_failed", label: "Payment failed", action: "Help them fix the card or UPI", icon: CreditCard, tone: "red" },
  { id: "at_risk", label: "Paid but idle", action: "Paying, no shipments in 14 days", icon: PackageX, tone: "amber" },
];

const TONE = {
  red: { bar: "bg-red-500", icon: "bg-red-50 text-red-600 dark:bg-red-500/10", value: "text-red-600" },
  amber: { bar: "bg-amber-500", icon: "bg-amber-50 text-amber-700 dark:bg-amber-500/10", value: "text-amber-700" },
} as const;

const GROWTH: Array<{ id: CrmSegment; hint: string }> = [
  { id: "new", hint: "Joined in 14 days" },
  { id: "on_trial", hint: "Trial running" },
  { id: "active", hint: "Shipping or seen lately" },
  { id: "paid", hint: "Paid subscription" },
];

const LOST: Array<{ id: CrmSegment; hint: string }> = [
  { id: "trial_expired", hint: "Never paid" },
  { id: "churned", hint: "Paid before" },
];

const STAGE_BAR: Record<string, string> = {
  new: "bg-sky-500",
  contacted: "bg-sky-400",
  onboarding: "bg-indigo-500",
  activated: "bg-emerald-500",
  paying: "bg-emerald-600",
  at_risk: "bg-amber-500",
  churned: "bg-red-500",
  lost: "bg-zinc-400",
};

export default function SalesSupportPage() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>("due");
  const [assigneeChoice, setAssigneeChoice] = useState<"me" | "all" | "unassigned" | null>(null);
  const [team, setTeam] = useState<"" | "sales" | "support">("");
  const [page, setPage] = useState(1);
  const teamQuery = useCrmTeam();
  const isSuper = useIsSuperAdmin();
  const base = useSalesBase();
  const signupsHref = useSignupsHref();

  const overview = useQuery({
    queryKey: ["admin", "crm", "overview"],
    queryFn: () => api<Overview>("/api/admin/crm/overview"),
    refetchInterval: 60_000,
  });
  // "Mine" is empty for someone with nothing assigned yet: show the whole queue until they pick a filter.
  const assignee = assigneeChoice ?? (overview.data?.followups.mine === 0 ? "all" : "me");
  const followups = useQuery({
    queryKey: ["admin", "crm", "followups", view, assignee, team, page],
    queryFn: () => {
      const params = new URLSearchParams({ view, page: String(page) });
      if (assignee !== "all") params.set("assignee", assignee);
      if (team) params.set("team", team);
      return api<FollowupPage>(`/api/admin/crm/followups?${params.toString()}`);
    },
    refetchInterval: 60_000,
  });
  const autoRun = useMutation({
    mutationFn: () => api<{ candidates: number; created: number; closed?: number }>("/api/admin/crm/auto-run", { method: "POST" }),
    onSuccess: async (result) => {
      const parts = [
        result.created ? `Created ${result.created} follow-ups` : null,
        result.closed ? `closed ${result.closed} that no longer apply` : null,
      ].filter(Boolean);
      toast.success(parts.length ? `${parts.join(", ")}.` : "Follow-ups are up to date.");
      await queryClient.invalidateQueries({ queryKey: ["admin", "crm"] });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not run the rules."),
  });

  const data = overview.data;
  const fu = followups.data;
  const pageCount = fu ? Math.max(1, Math.ceil(fu.total / fu.pageSize)) : 1;
  const counts = data?.followups;
  const viewCount: Record<View, number | null> = {
    due: counts ? counts.overdue + counts.today : null,
    overdue: counts?.overdue ?? null,
    today: counts?.today ?? null,
    upcoming: counts?.upcoming ?? null,
    done: null,
  };
  const views: Array<{ id: View; label: string }> = [
    { id: "due", label: "Due now" },
    { id: "overdue", label: "Overdue" },
    { id: "today", label: "Today" },
    { id: "upcoming", label: "Next 7 days" },
    { id: "done", label: "Done" },
  ];
  const stageTotal = data ? Math.max(1, CRM_STAGES.reduce((sum, stage) => sum + (data.stages[stage] ?? 0), 0)) : 1;

  function showView(next: View) {
    setView(next);
    setPage(1);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Sales & Support"
        description="Every merchant from signup to paid, with the follow-ups your team owes them."
        icon={<Headset className="size-6 text-brand" />}
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => autoRun.mutate()} disabled={autoRun.isPending}>
              <RefreshCw className={cn("size-4", autoRun.isPending && "animate-spin")} />
              Run follow-up rules
            </Button>
            <Link
              href={`${base}/accounts`}
              className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-btn)] bg-brand px-3.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-brand-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
            >
              All accounts
              <ArrowRight className="size-3.5" />
            </Link>
          </>
        }
      />

      {overview.error ? (
        <Card>
          <CardContent className="py-6 text-sm text-red-700">
            {overview.error instanceof Error ? overview.error.message : "Could not load Sales & Support."}
          </CardContent>
        </Card>
      ) : null}

      <section aria-labelledby="sales-today">
        <div className="mb-2 flex items-baseline justify-between gap-3">
          <h2 id="sales-today" className="text-sm font-semibold text-ink">
            Needs action today
          </h2>
          {overview.dataUpdatedAt ? (
            <span className="text-[11px] text-muted">Updated {formatRelative(new Date(overview.dataUpdatedAt).toISOString())}</span>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {ACTION_TILES.map((tile) => {
            const value = !data ? null : tile.id === "followups" ? data.followups.overdue + data.followups.today : (data.segments[tile.id] ?? 0);
            const clear = value === 0;
            const tone = TONE[tile.tone];
            const Icon = clear ? CheckCircle2 : tile.icon;
            const content = (
              <>
                <span className={cn("absolute inset-y-0 left-0 w-1", clear || value === null ? "bg-transparent" : tone.bar)} aria-hidden />
                <span
                  className={cn(
                    "flex size-9 shrink-0 items-center justify-center rounded-lg",
                    clear ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10" : tone.icon
                  )}
                  aria-hidden
                >
                  <Icon className="size-[18px]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-medium text-muted">{tile.label}</span>
                  {value === null ? (
                    <Skeleton className="mt-1 h-7 w-14" />
                  ) : (
                    <span className={cn("block text-2xl font-semibold leading-8 tabular-nums", clear ? "text-ink" : tone.value)}>
                      {formatNumber(value)}
                    </span>
                  )}
                  <span className="block truncate text-[11px] text-muted">
                    {clear ? "All clear" : tile.id === "followups" && data ? `${data.followups.overdue} overdue · ${data.followups.today} today` : tile.action}
                  </span>
                </span>
                <ArrowRight className="size-4 shrink-0 self-center text-muted opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
              </>
            );
            const className =
              "group relative flex items-start gap-3 overflow-hidden rounded-xl border border-border bg-card p-3.5 text-left shadow-sm transition-colors hover:border-brand/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
            return tile.id === "followups" ? (
              <button
                key={tile.id}
                type="button"
                className={className}
                onClick={() => {
                  showView("due");
                  document.getElementById("sales-followups")?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
              >
                {content}
              </button>
            ) : (
              <Link key={tile.id} href={`${base}/accounts?segment=${tile.id}`} className={className}>
                {content}
              </Link>
            );
          })}
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card id="sales-followups" className="scroll-mt-20 overflow-hidden">
            <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle className="text-base">Follow-ups</CardTitle>
                {counts ? (
                  <p className="mt-0.5 text-xs text-muted">
                    {counts.unassigned ? (
                      <button
                        type="button"
                        className="font-medium text-brand hover:underline"
                        onClick={() => {
                          setAssigneeChoice("unassigned");
                          setPage(1);
                        }}
                      >
                        {formatNumber(counts.unassigned)} unassigned
                      </button>
                    ) : (
                      "Everything is assigned"
                    )}
                    {counts.mine ? ` · ${formatNumber(counts.mine)} assigned to you` : null}
                  </p>
                ) : null}
              </div>
              <div className="flex gap-1.5">
                <select
                  aria-label="Assignee"
                  className="h-8 rounded-md border border-border bg-card px-2 text-xs focus:outline-none focus:ring-2 focus:ring-brand/30"
                  value={assignee}
                  onChange={(event) => {
                    setAssigneeChoice(event.target.value as typeof assignee);
                    setPage(1);
                  }}
                >
                  <option value="me">Mine</option>
                  <option value="all">Everyone</option>
                  <option value="unassigned">Unassigned</option>
                </select>
                <select
                  aria-label="Team"
                  className="h-8 rounded-md border border-border bg-card px-2 text-xs focus:outline-none focus:ring-2 focus:ring-brand/30"
                  value={team}
                  onChange={(event) => {
                    setTeam(event.target.value as typeof team);
                    setPage(1);
                  }}
                >
                  <option value="">Sales + Support</option>
                  <option value="sales">Sales</option>
                  <option value="support">Support</option>
                </select>
              </div>
            </CardHeader>
            <div className="flex gap-1 overflow-x-auto border-y border-border px-3 py-2" role="tablist" aria-label="Follow-up view">
              {views.map((item) => {
                const count = viewCount[item.id];
                const active = view === item.id;
                const urgent = (item.id === "overdue" || item.id === "due") && (counts?.overdue ?? 0) > 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => showView(item.id)}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                      active ? "bg-ink text-white dark:bg-white dark:text-ink" : "text-muted hover:bg-surface-soft hover:text-foreground"
                    )}
                  >
                    {item.label}
                    {count ? (
                      <span
                        className={cn(
                          "min-w-5 rounded-full px-1.5 py-px text-center text-[10px] font-semibold tabular-nums",
                          active
                            ? "bg-white/20 text-white dark:bg-ink/10 dark:text-ink"
                            : urgent
                              ? "bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-400"
                              : "bg-surface-soft text-muted"
                        )}
                      >
                        {formatNumber(count)}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            {followups.isLoading ? (
              <div className="space-y-2 p-3">
                {[0, 1, 2, 3].map((key) => (
                  <Skeleton key={key} className="h-14 w-full" />
                ))}
              </div>
            ) : followups.error ? (
              <p className="px-3 py-6 text-center text-sm text-red-700">
                {followups.error instanceof Error ? followups.error.message : "Could not load follow-ups."}
              </p>
            ) : (
              <FollowupList items={fu?.items ?? []} team={teamQuery.data?.team} />
            )}
            {fu && fu.total > fu.pageSize ? (
              <div className="flex items-center justify-between border-t border-border px-3 py-2 text-xs text-muted">
                <span>
                  Page {fu.page} of {pageCount} · {formatNumber(fu.total)} follow-ups
                </span>
                <div className="flex gap-1.5">
                  <Button size="xs" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    Previous
                  </Button>
                  <Button size="xs" variant="secondary" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
                    Next
                  </Button>
                </div>
              </div>
            ) : null}
          </Card>

          <OnboardingSummaryCard base={base} />
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Merchants</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <SegmentGroup title="Growing" items={GROWTH} data={data} base={base} />
              <SegmentGroup title="Lost" items={LOST} data={data} base={base} muted />
              {data ? (
                <p className="border-t border-border pt-2.5 text-xs text-muted">
                  Last 7 days: <b className="text-foreground">{formatNumber(data.signups7d)}</b> new workspaces ·{" "}
                  <Link href={`${signupsHref}?tab=abandoned`} className="font-medium text-brand hover:underline">
                    {formatNumber(data.abandoned7d)} unconfirmed signups
                  </Link>
                </p>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Pipeline</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {data ? (
                <div className="flex h-2.5 overflow-hidden rounded-full bg-surface-soft" aria-hidden>
                  {CRM_STAGES.map((stage) =>
                    data.stages[stage] ? (
                      <span
                        key={stage}
                        className={cn("h-full", STAGE_BAR[stage])}
                        style={{ width: `${((data.stages[stage] ?? 0) / stageTotal) * 100}%` }}
                      />
                    ) : null
                  )}
                </div>
              ) : (
                <Skeleton className="h-2.5 w-full" />
              )}
              <ul className="space-y-0.5">
                {CRM_STAGES.map((stage) => {
                  const count = data?.stages[stage] ?? 0;
                  return (
                    <li key={stage}>
                      <Link
                        href={`${base}/accounts?stage=${stage}`}
                        className={cn(
                          "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-surface-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                          data && !count && "text-muted"
                        )}
                      >
                        <span className={cn("size-2 shrink-0 rounded-full", STAGE_BAR[stage])} aria-hidden />
                        <span className="flex-1">{STAGE_LABEL[stage]}</span>
                        <span className="tabular-nums text-muted">
                          {data ? (
                            <>
                              {formatNumber(count)}
                              <span className="ml-1.5 inline-block w-9 text-right text-[11px]">{Math.round((count / stageTotal) * 100)}%</span>
                            </>
                          ) : (
                            "–"
                          )}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
              <p className="text-[11px] text-muted">Stages follow plan and usage automatically until someone sets one.</p>
            </CardContent>
          </Card>

          {isSuper ? <SalesStaffCard /> : null}

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Recent activity</CardTitle>
            </CardHeader>
            <CardContent>
              <ActivityTimeline items={data?.recentActivity ?? []} team={teamQuery.data?.team} showTarget />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function SegmentGroup({
  title,
  items,
  data,
  base,
  muted = false,
}: {
  title: string;
  items: Array<{ id: CrmSegment; hint: string }>;
  data: Overview | undefined;
  base: string;
  muted?: boolean;
}) {
  return (
    <div>
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">{title}</p>
      <div className="grid grid-cols-2 gap-2">
        {items.map((item) => (
          <Link
            key={item.id}
            href={`${base}/accounts?segment=${item.id}`}
            className="rounded-lg border border-border px-2.5 py-2 transition-colors hover:border-brand/40 hover:bg-surface-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <span className="block text-xs text-muted">{CRM_SEGMENT_LABEL[item.id]}</span>
            {data ? (
              <span className={cn("block text-lg font-semibold leading-7 tabular-nums", muted ? "text-muted" : "text-ink")}>
                {formatNumber(data.segments[item.id] ?? 0)}
              </span>
            ) : (
              <Skeleton className="my-1 h-5 w-10" />
            )}
            <span className="block truncate text-[11px] text-muted">{item.hint}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
