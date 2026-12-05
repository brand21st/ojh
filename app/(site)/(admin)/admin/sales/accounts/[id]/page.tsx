"use client";

import Link from "next/link";
import { useState } from "react";
import { useParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarPlus, ExternalLink, MessageCircle, Phone } from "lucide-react";
import { toast } from "sonner";
import {
  ActivityComposer,
  ActivityTimeline,
  FollowupList,
  NewFollowupDialog,
  STAGE_LABEL,
  SegmentFlags,
  StageLabel,
  selectClass,
  useCrmTeam,
  useSalesBase,
  type CrmAccountRow,
  type CrmActivity,
  type CrmFollowup,
} from "@/components/admin/crm/crm-shared";
import { PageHeader } from "@/components/dashboard/page-header";
import { TrialReopenCard, type TrialReopen } from "@/components/admin/crm/trial-reopen-card";
import { AccountOnboardingCard } from "@/components/admin/crm/onboarding-card";
import { useIsSuperAdmin } from "@/components/admin/admin-session";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/hooks/use-api";
import { indiaPostContractualLabel } from "@/lib/auth/register-schema";
import { formatDate, formatNumber, formatPaise, formatRelative } from "@/lib/format";
import { CRM_PRIORITIES, CRM_STAGES, trialStatus } from "@/modules/crm/schema";

type AccountDetail = {
  account: CrmAccountRow & { summary: string | null };
  trialReopen?: TrialReopen;
  followups: CrmFollowup[];
  activities: CrmActivity[];
  members: Array<{
    user_id: string;
    role: string;
    profiles: { full_name?: string | null; email?: string | null; whatsapp_number?: string | null; last_active_at?: string | null } | null;
  }>;
};

function whatsappLink(number: string | null | undefined) {
  const digits = (number ?? "").replace(/\D/g, "");
  if (!digits) return null;
  return `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}`;
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-sm font-medium text-ink">{value}</dd>
    </div>
  );
}

export default function SalesAccountDetailPage() {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const team = useCrmTeam();
  const base = useSalesBase();
  const isSuper = useIsSuperAdmin();
  const [newOpen, setNewOpen] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState<string | null>(null);
  const [tagDraft, setTagDraft] = useState("");

  const detail = useQuery({
    queryKey: ["admin", "crm", "account", id],
    queryFn: () => api<AccountDetail>(`/api/admin/crm/accounts/${id}`),
  });
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api<AccountDetail>(`/api/admin/crm/accounts/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin", "crm"] });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not save."),
  });

  if (detail.isLoading) return <Skeleton className="h-96 w-full" />;
  if (detail.error || !detail.data) {
    return (
      <p className="text-sm text-red-700">{detail.error instanceof Error ? detail.error.message : "Account not found."}</p>
    );
  }
  const { account, followups, activities, members, trialReopen = null } = detail.data;
  const wa = whatsappLink(account.owner_whatsapp);
  const openFollowups = followups.filter((row) => row.status === "open");
  const closedFollowups = followups.filter((row) => row.status !== "open");
  const summary = summaryDraft ?? account.summary ?? "";
  const trial = trialStatus(account);
  const dateFact = trial
    ? { label: trial.state === "ended" ? "Trial ended" : "Trial ends", value: formatDate(trial.at) }
    : account.is_churned
      ? { label: "Plan ended", value: formatDate(account.expired_at ?? null) || "—" }
      : { label: "Renews", value: formatDate(account.current_period_end) || "—" };

  return (
    <div className="space-y-6">
      <PageHeader
        title={account.name}
        description={`${account.owner_name ?? account.owner_email ?? "No owner"} · joined ${formatDate(account.created_at)}`}
        actions={
          <>
            <Link href={`${base}/accounts`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
              <ArrowLeft className="size-4" />
              Accounts
            </Link>
            {account.owner_whatsapp ? (
              <a href={`tel:${account.owner_whatsapp}`} className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2.5 text-sm hover:bg-surface-soft">
                <Phone className="size-4" />
                Call
              </a>
            ) : null}
            {wa ? (
              <a href={wa} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2.5 text-sm hover:bg-surface-soft">
                <MessageCircle className="size-4" />
                WhatsApp
              </a>
            ) : null}
            {isSuper ? (
              <Link href={`/admin/accounts/${account.organization_id}`} className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2.5 text-sm hover:bg-surface-soft">
                <ExternalLink className="size-4" />
                Admin account
              </Link>
            ) : null}
            <Button size="sm" onClick={() => setNewOpen(true)}>
              <CalendarPlus className="size-4" />
              Follow-up
            </Button>
          </>
        }
      />

      <SegmentFlags row={account} />

      <TrialReopenCard
        organizationId={account.organization_id}
        merchantName={account.name}
        eligible={account.is_trial_expired}
        trialReopen={trialReopen}
        team={team.data?.team}
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardContent className="grid grid-cols-2 gap-4 pt-5 sm:grid-cols-4">
              <Fact label="Plan" value={account.plan_name ?? "—"} />
              <Fact
                label="Subscription"
                value={`${account.subscription_status ?? "None"}${account.amount_paise ? ` · ${formatPaise(account.amount_paise)}` : ""}`}
              />
              <Fact label={dateFact.label} value={dateFact.value} />
              <Fact label="India Post contractual" value={indiaPostContractualLabel(account.owner_india_post_contractual)} />
              <Fact label="Workspace status" value={account.account_status} />
              <Fact label="Shipments 14d / 30d" value={`${formatNumber(account.shipments_14d)} / ${formatNumber(account.shipments_30d)}`} />
              <Fact label="Last shipment" value={account.last_shipment_at ? formatRelative(account.last_shipment_at) : "None in 30 days"} />
              <Fact label="Last seen" value={account.last_active_at ? formatRelative(account.last_active_at) : "Never"} />
              <Fact label="Last contacted" value={account.last_contacted_at ? formatRelative(account.last_contacted_at) : "Never"} />
            </CardContent>
          </Card>

          <AccountOnboardingCard organizationId={account.organization_id} />

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">Open follow-ups ({openFollowups.length})</CardTitle>
            </CardHeader>
            <FollowupList items={openFollowups} team={team.data?.team} showTarget={false} />
            {closedFollowups.length ? (
              <details className="border-t border-border">
                <summary className="cursor-pointer px-3 py-2 text-xs text-muted">Closed ({closedFollowups.length})</summary>
                <FollowupList items={closedFollowups} team={team.data?.team} showTarget={false} />
              </details>
            ) : null}
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Activity</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              <ActivityComposer target={{ organizationId: account.organization_id }} />
              <ActivityTimeline items={activities} team={team.data?.team} />
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Pipeline</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <label className="block space-y-1">
                <span className="flex items-center justify-between text-xs text-muted">
                  Stage
                  <StageLabel row={account} />
                </span>
                <select
                  className={`${selectClass} w-full`}
                  value={account.stage_is_manual === false ? "" : account.pipeline_stage}
                  onChange={(event) => save.mutate({ pipelineStage: event.target.value || null })}
                >
                  <option value="">
                    {account.stage_is_manual === false
                      ? `Automatic: ${STAGE_LABEL[account.pipeline_stage] ?? account.pipeline_stage}`
                      : "Automatic (from plan and usage)"}
                  </option>
                  {CRM_STAGES.map((stage) => (
                    <option key={stage} value={stage}>
                      {STAGE_LABEL[stage]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-muted">Account owner</span>
                <select
                  className={`${selectClass} w-full`}
                  value={account.owner_admin_id ?? ""}
                  onChange={(event) => save.mutate({ ownerAdminId: event.target.value || null })}
                >
                  <option value="">Unassigned</option>
                  {team.data?.team.map((member) => (
                    <option key={member.userId} value={member.userId}>
                      {member.name || member.email}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-muted">Priority</span>
                <select
                  className={`${selectClass} w-full`}
                  value={account.priority}
                  onChange={(event) => save.mutate({ priority: event.target.value })}
                >
                  {CRM_PRIORITIES.map((priority) => (
                    <option key={priority} value={priority}>
                      {priority[0].toUpperCase() + priority.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="space-y-1">
                <span className="text-xs text-muted">Tags</span>
                <div className="flex flex-wrap gap-1">
                  {account.tags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      title="Remove tag"
                      className="rounded-full bg-surface-soft px-2 py-0.5 text-xs hover:line-through"
                      onClick={() => save.mutate({ tags: account.tags.filter((item) => item !== tag) })}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
                <form
                  className="flex gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const tag = tagDraft.trim().slice(0, 32);
                    if (!tag) return;
                    save.mutate({ tags: [...account.tags, tag] }, { onSuccess: () => setTagDraft("") });
                  }}
                >
                  <Input value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} placeholder="Add tag" className="h-8 text-xs" />
                  <Button size="sm" variant="secondary" type="submit">
                    Add
                  </Button>
                </form>
              </div>
              <div className="space-y-1">
                <span className="text-xs text-muted">Account summary</span>
                <Textarea
                  rows={4}
                  value={summary}
                  maxLength={2000}
                  onChange={(event) => setSummaryDraft(event.target.value)}
                  placeholder="Who they are, what they sell, what they need from us"
                />
                {summaryDraft !== null && summaryDraft !== (account.summary ?? "") ? (
                  <Button
                    size="sm"
                    onClick={() => save.mutate({ summary: summaryDraft.trim() || null }, { onSuccess: () => setSummaryDraft(null) })}
                  >
                    Save summary
                  </Button>
                ) : null}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">People</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {members.map((member) => (
                <div key={member.user_id} className="text-sm">
                  <p className="font-medium">
                    {member.profiles?.full_name ?? member.profiles?.email ?? "Member"}{" "}
                    <span className="text-xs font-normal text-muted">{member.role}</span>
                  </p>
                  <p className="text-xs text-muted">
                    {[member.profiles?.email, member.profiles?.whatsapp_number].filter(Boolean).join(" · ")}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>

      <NewFollowupDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        target={{ organizationId: account.organization_id, name: account.name }}
        team={team.data?.team}
        defaultAssignee={account.owner_admin_id}
      />
    </div>
  );
}
