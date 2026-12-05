"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Headset, RefreshCw } from "lucide-react";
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
import { formatNumber } from "@/lib/format";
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

const SEGMENT_TILES: Array<{ id: CrmSegment; tone?: string; hint: string }> = [
  { id: "new", hint: "Joined in 14 days, plan still live" },
  { id: "on_trial", tone: "text-sky-700", hint: "Free trial running now" },
  { id: "active", hint: "Shipped in 14 days or seen in 7" },
  { id: "paid", hint: "Active paid subscription" },
  { id: "trial_ending", tone: "text-amber-700", hint: "Trial ends within 3 days" },
  { id: "at_risk", tone: "text-red-600", hint: "Paid, no shipments in 14 days" },
  { id: "payment_failed", tone: "text-red-600", hint: "Past due or failed payment" },
  { id: "churned", tone: "text-red-600", hint: "Paid before, no live plan now" },
  { id: "trial_expired", hint: "Trial ran out, never paid" },
];

const VIEWS = [
  { id: "due", label: "Due now" },
  { id: "overdue", label: "Overdue" },
  { id: "today", label: "Today" },
  { id: "upcoming", label: "Next 7 days" },
  { id: "done", label: "Done" },
] as const;

export default function SalesSupportPage() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<(typeof VIEWS)[number]["id"]>("due");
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
              className="inline-flex h-8 items-center rounded-[var(--radius-input)] bg-brand px-3 text-sm font-medium text-white shadow-sm hover:bg-brand-dark"
            >
              Open accounts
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

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {SEGMENT_TILES.map((tile) => (
          <Link
            key={tile.id}
            href={`${base}/accounts?segment=${tile.id}`}
            className="rounded-xl border border-border bg-card p-3.5 shadow-sm transition-colors hover:border-brand/40"
          >
            <p className="text-xs font-medium text-muted">{CRM_SEGMENT_LABEL[tile.id]}</p>
            {data ? (
              <p className={cn("mt-1 text-2xl font-semibold tabular-nums text-ink", tile.tone)}>
                {formatNumber(data.segments[tile.id] ?? 0)}
              </p>
            ) : (
              <Skeleton className="mt-2 h-7 w-16" />
            )}
            <p className="mt-0.5 text-[11px] text-muted">{tile.hint}</p>
          </Link>
        ))}
      </div>

      <OnboardingSummaryCard base={base} />

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle className="text-base">Follow-ups</CardTitle>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {data ? (
                <span className="mr-1 text-muted">
                  <b className="text-red-600">{data.followups.overdue}</b> overdue · <b>{data.followups.today}</b> today ·{" "}
                  <b>{data.followups.unassigned}</b> unassigned
                </span>
              ) : null}
            </div>
          </CardHeader>
          <div className="flex flex-wrap items-center gap-2 border-y border-border px-3 py-2">
            <div className="flex flex-wrap gap-1">
              {VIEWS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setView(item.id);
                    setPage(1);
                  }}
                  className={cn(
                    "rounded-full px-2.5 py-1 text-xs font-medium",
                    view === item.id ? "bg-ink text-white dark:bg-white dark:text-ink" : "text-muted hover:bg-surface-soft"
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <div className="ml-auto flex gap-1.5">
              <select
                aria-label="Assignee"
                className="h-8 rounded-md border border-border bg-card px-2 text-xs"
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
                className="h-8 rounded-md border border-border bg-card px-2 text-xs"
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
          </div>
          {followups.isLoading ? (
            <div className="space-y-2 p-3">
              {[0, 1, 2].map((key) => (
                <Skeleton key={key} className="h-12 w-full" />
              ))}
            </div>
          ) : (
            <FollowupList items={fu?.items ?? []} team={teamQuery.data?.team} />
          )}
          {fu && fu.total > fu.pageSize ? (
            <div className="flex items-center justify-between border-t border-border px-3 py-2 text-xs text-muted">
              <span>
                Page {fu.page} of {pageCount} · {formatNumber(fu.total)} follow-ups
              </span>
              <div className="flex gap-1.5">
                <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  Previous
                </Button>
                <Button size="sm" variant="secondary" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
                  Next
                </Button>
              </div>
            </div>
          ) : null}
        </Card>

        <div className="space-y-6">
          {isSuper ? <SalesStaffCard /> : null}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Pipeline</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5">
              {CRM_STAGES.map((stage) => (
                <Link
                  key={stage}
                  href={`${base}/accounts?stage=${stage}`}
                  className="flex items-center justify-between rounded-md px-2 py-1 text-sm hover:bg-surface-soft"
                >
                  <span>{STAGE_LABEL[stage]}</span>
                  <span className="tabular-nums text-muted">{data ? formatNumber(data.stages[stage] ?? 0) : "–"}</span>
                </Link>
              ))}
              <p className="text-[11px] text-muted">Stages follow plan and usage automatically until someone sets one.</p>
              {data ? (
                <p className="border-t border-border pt-2 text-xs text-muted">
                  Last 7 days: <b className="text-foreground">{data.signups7d}</b> new workspaces,{" "}
                  <Link href={`${signupsHref}?tab=abandoned`} className="text-brand hover:underline">
                    {data.abandoned7d} unconfirmed signups
                  </Link>
                </p>
              ) : null}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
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
