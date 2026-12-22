"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Rocket } from "lucide-react";
import { toast } from "sonner";
import { DataTable, type DataTableColumn } from "@/components/dashboard/data-table";
import { PageHeader } from "@/components/dashboard/page-header";
import { STATUS_LABELS, STEP_META } from "@/components/onboarding/step-meta";
import { OnboardingStepBadge } from "@/components/onboarding/step-row";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatDate } from "@/lib/format";
import { ApiError, api, toSearchParams } from "@/lib/hooks/use-api";
import type { AdminOnboardingRow, WorkspaceStatus } from "@/modules/onboarding/admin";
import { STEP_KEYS, type StepKey } from "@/modules/onboarding/steps";

type Row = AdminOnboardingRow & { status: WorkspaceStatus } & Record<string, unknown>;
type Overview = {
  metrics: {
    workspaces: number;
    welcomeCompleted: number;
    activated: number;
    activationRate: number;
    medianHoursToActivation: number | null;
    needsAssistance: number;
    blocked: number;
    stalled: number;
  };
  funnel: Array<{ stage: string; count: number }>;
  scanned: number;
  truncated: boolean;
  items: Row[];
  total: number;
  page: number;
  pageSize: number;
};
type Templates = { rules: Array<{ key: string; label: string }>; templates: Record<string, { name: string; language: string } | undefined> };

const STATUS_FILTERS: Array<{ value: WorkspaceStatus | "all"; label: string }> = [
  { value: "all", label: "All statuses" },
  { value: "in_progress", label: "In progress" },
  { value: "stalled", label: "Stalled (72h)" },
  { value: "needs_assistance", label: "Needs assistance" },
  { value: "blocked", label: "Blocked" },
  { value: "activated", label: "Activated" },
];

const STATUS_VARIANT: Record<WorkspaceStatus, "success" | "warning" | "error" | "brand" | "default"> = {
  activated: "success",
  in_progress: "default",
  stalled: "warning",
  needs_assistance: "brand",
  blocked: "error",
};

function stageLabel(stage: string) {
  if (stage === "signed_up") return "Workspaces";
  if (stage === "welcome_completed") return "Welcome answered";
  return STEP_META[stage as StepKey]?.title ?? stage;
}

export default function AdminOnboardingPage() {
  const client = useQueryClient();
  const [status, setStatus] = useState<WorkspaceStatus | "all">("all");
  const [step, setStep] = useState<StepKey | "all">("all");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Row | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [search]);

  const params = toSearchParams({
    status: status === "all" ? undefined : status,
    step: step === "all" ? undefined : step,
    q: q || undefined,
    page,
  });

  const overview = useQuery({
    queryKey: ["admin", "onboarding", params],
    queryFn: () => api<Overview>(`/api/admin/onboarding?${params}`),
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
  });

  const disabled = overview.error instanceof ApiError && overview.error.status === 404;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Onboarding"
        description="Setup progress of every workspace in the smart onboarding rollout, computed live from their real data."
        icon={<Rocket className="size-5" />}
        actions={
          disabled ? null : (
            <a
              href={`/api/admin/onboarding/export?${toSearchParams({ status: status === "all" ? undefined : status, step: step === "all" ? undefined : step, q: q || undefined })}`}
              className={buttonVariants({ size: "sm", variant: "secondary" })}
            >
              <Download /> Export CSV
            </a>
          )
        }
      />

      {disabled ? (
        <EmptyState
          icon={Rocket}
          title="Smart onboarding is off"
          description="Set ONBOARDING_V2_ENABLED=true and ONBOARDING_V2_ORG_ALLOWLIST (org ids, or *) on the server to use this page."
        />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: "Workspaces", value: overview.data?.metrics.workspaces },
              { label: "Activated", value: overview.data ? `${overview.data.metrics.activated} (${overview.data.metrics.activationRate}%)` : undefined },
              {
                label: "Median time to activate",
                value:
                  overview.data?.metrics.medianHoursToActivation == null
                    ? overview.data
                      ? "—"
                      : undefined
                    : `${overview.data.metrics.medianHoursToActivation} h`,
              },
              {
                label: "Need attention",
                value: overview.data
                  ? `${overview.data.metrics.needsAssistance} help · ${overview.data.metrics.blocked} blocked · ${overview.data.metrics.stalled} stalled`
                  : undefined,
              },
            ].map((m) => (
              <Card key={m.label}>
                <CardContent className="py-4">
                  <p className="text-xs text-muted">{m.label}</p>
                  <p className="mt-1 text-lg font-semibold text-ink">{m.value ?? "…"}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          {overview.data ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Conversion funnel</CardTitle>
                <CardDescription>
                  Workspaces that reached each step.{" "}
                  {overview.data.truncated ? `Covers the ${overview.data.scanned} most recent workspaces.` : null}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {overview.data.funnel.map((stage) => {
                  const top = overview.data!.funnel[0]?.count || 1;
                  const pct = Math.round((stage.count / top) * 100);
                  return (
                    <div key={stage.stage} className="grid grid-cols-[180px_minmax(0,1fr)_70px] items-center gap-3 text-sm">
                      <span className="truncate text-muted">{stageLabel(stage.stage)}</span>
                      <div className="h-2.5 overflow-hidden rounded-full bg-surface-soft">
                        <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="text-right tabular-nums text-ink">
                        {stage.count} <span className="text-xs text-muted">({pct}%)</span>
                      </span>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Input
              className="w-64"
              placeholder="Search workspace name or id"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search workspaces"
            />
            <Select value={status} onValueChange={(v) => { setStatus(v as WorkspaceStatus | "all"); setPage(1); }}>
              <SelectTrigger className="w-48" aria-label="Status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_FILTERS.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={step} onValueChange={(v) => { setStep(v as StepKey | "all"); setPage(1); }}>
              <SelectTrigger className="w-60" aria-label="Current step">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Any current step</SelectItem>
                {STEP_KEYS.map((key) => (
                  <SelectItem key={key} value={key}>
                    {STEP_META[key].title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <DataTable<Row>
            columns={columns(setSelected)}
            data={overview.data?.items ?? []}
            loading={overview.isPending}
            error={overview.error && !disabled ? "Could not load onboarding data." : undefined}
            page={page}
            pageSize={overview.data?.pageSize ?? 25}
            total={overview.data?.total ?? 0}
            onPageChange={setPage}
            getRowId={(row) => row.organizationId}
            emptyTitle="No workspaces match"
          />

          <FollowupTemplatesCard />
        </>
      )}

      <WorkspaceDialog
        row={selected}
        onClose={() => setSelected(null)}
        onDone={() => client.invalidateQueries({ queryKey: ["admin", "onboarding"] })}
      />
    </div>
  );
}

function columns(onOpen: (row: Row) => void): DataTableColumn<Row>[] {
  return [
    {
      id: "name",
      header: "Workspace",
      fill: true,
      cell: (row) => (
        <button type="button" className="text-left font-medium text-ink hover:text-brand" onClick={() => onOpen(row)}>
          {row.name}
          <span className="block font-mono text-xs text-muted">{row.organizationId.slice(0, 8)}</span>
        </button>
      ),
    },
    { id: "created", header: "Created", cell: (row) => formatDate(row.createdAt) },
    {
      id: "status",
      header: "Status",
      cell: (row) => <Badge variant={STATUS_VARIANT[row.status]}>{STATUS_FILTERS.find((s) => s.value === row.status)?.label}</Badge>,
    },
    { id: "progress", header: "Progress", cell: (row) => `${row.progress}%` },
    {
      id: "current",
      header: "Current step",
      cell: (row) => (row.currentStep ? STEP_META[row.currentStep].title : "—"),
    },
    {
      id: "actions",
      header: "",
      hug: true,
      cell: (row) => (
        <Button type="button" size="xs" variant="secondary" onClick={() => onOpen(row)}>
          Manage
        </Button>
      ),
    },
  ];
}

function WorkspaceDialog({ row, onClose, onDone }: { row: Row | null; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [rule, setRule] = useState("welcome_incomplete_24h");
  const action = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api<{ ok: true; result: { sent?: boolean; reason?: string } }>(`/api/admin/onboarding/workspaces/${row!.organizationId}/actions`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: (data, body) => {
      if (body.action === "send_followup") {
        if (data.result?.sent) toast.success("Follow-up sent.");
        else toast.message(`Not sent: ${data.result?.reason ?? "unknown"}`);
      } else toast.success("Saved and recorded in the audit log.");
      onDone();
      onClose();
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Action failed."),
  });

  return (
    <Dialog open={Boolean(row)} onOpenChange={(open) => (!open ? onClose() : null)}>
      <DialogContent className="max-w-2xl">
        {row ? (
          <>
            <DialogHeader>
              <DialogTitle>{row.name}</DialogTitle>
              <DialogDescription>
                {row.progress}% complete · created {formatDate(row.createdAt)}
                {row.followupsPaused ? " · follow-ups paused" : ""}
              </DialogDescription>
            </DialogHeader>
            <ul className="max-h-[45vh] space-y-2 overflow-y-auto pr-1">
              {row.steps.map((step) => (
                <li key={step.key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2 text-sm">
                  <span>
                    {STEP_META[step.key].title}
                    {step.reason ? <span className="ml-1 text-xs text-error">({step.reason})</span> : null}
                    {step.source !== "auto" ? <span className="ml-1 text-xs text-muted">set by {step.source}</span> : null}
                  </span>
                  <span className="flex items-center gap-1">
                    <OnboardingStepBadge status={step.status} />
                    {step.status !== "completed" ? (
                      step.source === "auto" ? (
                        <>
                          <Button size="xs" variant="ghost" type="button" disabled={action.isPending}
                            onClick={() => action.mutate({ action: "set_step", stepKey: step.key, status: "skipped", note: note || null })}>
                            Skip
                          </Button>
                          <Button size="xs" variant="ghost" type="button" disabled={action.isPending}
                            onClick={() => action.mutate({ action: "set_step", stepKey: step.key, status: "needs_assistance", note: note || null })}>
                            {STATUS_LABELS.needs_assistance}
                          </Button>
                        </>
                      ) : (
                        <Button size="xs" variant="ghost" type="button" disabled={action.isPending}
                          onClick={() => action.mutate({ action: "clear_step", stepKey: step.key })}>
                          Clear
                        </Button>
                      )
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
            <div className="space-y-2">
              <Label htmlFor="onboarding-admin-note">Note for step changes (optional)</Label>
              <Input id="onboarding-admin-note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-2">
                <Label htmlFor="onboarding-admin-rule">WhatsApp follow-up</Label>
                <Select value={rule} onValueChange={setRule}>
                  <SelectTrigger id="onboarding-admin-rule" className="w-72">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {["welcome_incomplete_24h", "credentials_pending_48h", "awb_pending_72h", "first_booking_pending_5d", "blocked_step_24h"].map((key) => (
                      <SelectItem key={key} value={key}>
                        {key}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button type="button" size="sm" variant="secondary" disabled={action.isPending}
                onClick={() => action.mutate({ action: "send_followup", ruleKey: rule })}>
                Send now
              </Button>
            </div>
            <DialogFooter className="gap-2 sm:gap-2">
              <Button type="button" variant="ghost" size="sm" disabled={action.isPending} onClick={() => action.mutate({ action: "reset_welcome" })}>
                Reset welcome
              </Button>
              <Button type="button" variant="secondary" size="sm" disabled={action.isPending}
                onClick={() => action.mutate({ action: row.followupsPaused ? "resume_followups" : "pause_followups" })}>
                {row.followupsPaused ? "Resume follow-ups" : "Pause follow-ups"}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function FollowupTemplatesCard() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["admin", "onboarding", "templates"], queryFn: () => api<Templates>("/api/admin/onboarding/templates") });
  const [draft, setDraft] = useState<Templates["templates"] | null>(null);
  const current = draft ?? query.data?.templates ?? {};
  const save = useMutation({
    mutationFn: () => api<Templates>("/api/admin/onboarding/templates", { method: "PUT", body: JSON.stringify({ templates: current }) }),
    onSuccess: (data) => {
      client.setQueryData(["admin", "onboarding", "templates"], data);
      setDraft(null);
      toast.success("Follow-up templates saved.");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not save."),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">WhatsApp follow-up templates</CardTitle>
        <CardDescription>
          Approved VaChat template per reminder. A reminder with no template is never sent. The first body variable is the
          owner&apos;s first name. Sent 09:00–20:00 IST, once per workspace, never after opt-out or activation.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {(query.data?.rules ?? []).map((rule) => (
          <div key={rule.key} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_220px_90px] sm:items-center">
            <span className="text-sm text-ink">{rule.label}</span>
            <Input
              aria-label={`${rule.label} template name`}
              placeholder="template_name"
              value={current[rule.key]?.name ?? ""}
              onChange={(e) => setDraft({ ...current, [rule.key]: { name: e.target.value, language: current[rule.key]?.language ?? "en" } })}
            />
            <Input
              aria-label={`${rule.label} template language`}
              placeholder="en"
              value={current[rule.key]?.language ?? ""}
              onChange={(e) => setDraft({ ...current, [rule.key]: { name: current[rule.key]?.name ?? "", language: e.target.value } })}
            />
          </div>
        ))}
        <Button type="button" size="sm" disabled={!draft || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? "Saving…" : "Save templates"}
        </Button>
      </CardContent>
    </Card>
  );
}
