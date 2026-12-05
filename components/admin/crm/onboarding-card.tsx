"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Circle, CircleAlert, CircleDashed, CircleMinus, LifeBuoy } from "lucide-react";
import {
  ONBOARDING_STATUS,
  ProgressBar,
  STEP_SHORT_LABEL,
  type CrmOnboardingBrief,
} from "@/components/admin/crm/crm-shared";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/hooks/use-api";
import { formatDate, formatNumber, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

type StepRow = { key: string; status: string; source: string; reason?: string; note?: string | null };

type AccountOnboarding = CrmOnboardingBrief & {
  activatedAt: string | null;
  steps: StepRow[];
  welcomeAnswers: Record<string, string> | null;
  welcomeCompletedAt: string | null;
};

const STEP_STATUS: Record<string, { label: string; icon: typeof Circle; tone: string }> = {
  completed: { label: "Done", icon: CheckCircle2, tone: "text-emerald-600" },
  in_progress: { label: "In progress", icon: CircleDashed, tone: "text-sky-600" },
  blocked: { label: "Blocked", icon: CircleAlert, tone: "text-red-600" },
  needs_assistance: { label: "Asked for help", icon: LifeBuoy, tone: "text-red-600" },
  skipped: { label: "Skipped", icon: CircleMinus, tone: "text-muted" },
  not_started: { label: "Not started", icon: Circle, tone: "text-muted opacity-50" },
};

const ANSWER_LABEL: Record<string, Record<string, string>> = {
  businessType: {
    d2c_brand: "D2C brand",
    reseller: "Reseller",
    marketplace_seller: "Marketplace seller",
    offline_store: "Offline store",
    other: "Other",
  },
  monthlyVolume: { lt_100: "Under 100 / month", "100_500": "100–500 / month", "500_2000": "500–2,000 / month", gt_2000: "2,000+ / month" },
  salesChannel: {
    shopify: "Shopify",
    woocommerce: "WooCommerce",
    website_other: "Own website",
    whatsapp_instagram: "WhatsApp / Instagram",
    offline: "Offline",
  },
  hasIndiaPostContract: { yes: "Yes", no: "No", unsure: "Not sure" },
  hasApiCredentials: { yes: "Yes", no: "No", unsure: "Not sure" },
  preferredLanguage: { en: "English", ml: "Malayalam", hi: "Hindi", ta: "Tamil" },
};

const ANSWER_FIELDS: Array<[string, string]> = [
  ["businessType", "Business"],
  ["monthlyVolume", "Volume"],
  ["salesChannel", "Sells on"],
  ["hasIndiaPostContract", "India Post contract"],
  ["hasApiCredentials", "Has API login"],
  ["preferredLanguage", "Language"],
];

/** Account page: where this merchant is in setup, step by step, plus what they told us in the welcome wizard. */
export function AccountOnboardingCard({ organizationId }: { organizationId: string }) {
  const query = useQuery({
    queryKey: ["admin", "crm", "onboarding", "account", organizationId],
    queryFn: () => api<{ onboarding: AccountOnboarding }>(`/api/admin/crm/accounts/${organizationId}/onboarding`),
    staleTime: 60_000,
  });
  const data = query.data?.onboarding;
  const status = data ? ONBOARDING_STATUS[data.status] : null;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <CardTitle className="text-base">Onboarding</CardTitle>
        {status && data ? (
          <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", status.text)}>
            <span className={cn("size-1.5 rounded-full", status.dot)} aria-hidden />
            {status.label}
            {data.activated && data.activatedAt ? <span className="font-normal text-muted">· {formatDate(data.activatedAt)}</span> : null}
          </span>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {query.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-3 w-full" />
            {[0, 1, 2, 3].map((key) => (
              <Skeleton key={key} className="h-6 w-full" />
            ))}
          </div>
        ) : query.error || !data ? (
          <p className="text-sm text-red-700">{query.error instanceof Error ? query.error.message : "Could not load onboarding."}</p>
        ) : (
          <>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>
                  Core setup <b className="text-foreground">{data.coreCompleted}/{data.coreTotal}</b> · all steps {data.completed}/{data.total}
                </span>
                <span className="tabular-nums">{data.progress}%</span>
              </div>
              <ProgressBar value={data.progress} className="h-2" />
              {data.lastStepChangeAt && !data.activated ? (
                <p className="text-[11px] text-muted">Last progress {formatRelative(data.lastStepChangeAt)}</p>
              ) : null}
            </div>

            <ol className="divide-y divide-border rounded-lg border border-border">
              {data.steps.map((step) => {
                const meta = STEP_STATUS[step.status] ?? STEP_STATUS.not_started;
                const Icon = meta.icon;
                const isNext = !data.activated && data.currentStep === step.key;
                return (
                  <li key={step.key} className={cn("flex items-center gap-2.5 px-3 py-2 text-sm", isNext && "bg-brand/5")}>
                    <Icon className={cn("size-4 shrink-0", meta.tone)} aria-hidden />
                    <span className={cn("flex-1", step.status === "completed" ? "text-muted" : "text-foreground", isNext && "font-medium")}>
                      {STEP_SHORT_LABEL[step.key] ?? step.key}
                      {isNext ? <span className="ml-1.5 text-[11px] font-medium text-brand">next</span> : null}
                    </span>
                    <span className={cn("text-xs", meta.tone)}>{meta.label}</span>
                  </li>
                );
              })}
            </ol>

            <div>
              <p className="mb-1.5 text-xs font-medium text-muted">
                Welcome answers{data.welcomeCompletedAt ? ` · ${formatDate(data.welcomeCompletedAt)}` : ""}
              </p>
              {data.welcomeAnswers ? (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
                  {ANSWER_FIELDS.map(([field, label]) =>
                    data.welcomeAnswers?.[field] ? (
                      <div key={field}>
                        <dt className="text-[11px] text-muted">{label}</dt>
                        <dd className="text-sm">{ANSWER_LABEL[field]?.[data.welcomeAnswers[field]] ?? data.welcomeAnswers[field]}</dd>
                      </div>
                    ) : null
                  )}
                </dl>
              ) : (
                <p className="text-sm text-muted">Not answered yet.</p>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

type Summary = {
  days: number;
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
  funnel: Array<{ key: string; label: string; count: number }>;
  needsNudge: Array<{
    organizationId: string;
    name: string;
    status: CrmOnboardingBrief["status"];
    currentStep: string | null;
    progress: number;
    stuckSince: string;
  }>;
  truncated: boolean;
};

function hoursLabel(hours: number | null) {
  if (hours === null) return "—";
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** Sales dashboard: setup funnel for recent signups and the merchants who need a nudge right now. */
export function OnboardingSummaryCard({ base }: { base: string }) {
  const query = useQuery({
    queryKey: ["admin", "crm", "onboarding", "summary"],
    queryFn: () => api<Summary>("/api/admin/crm/onboarding/summary"),
    staleTime: 2 * 60_000,
    refetchInterval: 5 * 60_000,
  });
  const data = query.data;
  const top = data ? Math.max(1, data.funnel[0]?.count ?? 1) : 1;

  return (
    <Card>
      <CardHeader className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <CardTitle className="text-base">Onboarding · signups in the last {data?.days ?? 30} days</CardTitle>
        {data ? (
          <p className="text-xs text-muted">
            <b className="text-foreground">{data.metrics.activationRate}%</b> activated · median {hoursLabel(data.metrics.medianHoursToActivation)} to
            first booking
          </p>
        ) : null}
      </CardHeader>
      <CardContent>
        {query.isLoading ? (
          <div className="grid gap-6 md:grid-cols-2">
            <Skeleton className="h-56 w-full" />
            <Skeleton className="h-56 w-full" />
          </div>
        ) : query.error || !data ? (
          <p className="text-sm text-red-700">{query.error instanceof Error ? query.error.message : "Could not load onboarding."}</p>
        ) : (
          <div className="grid gap-6 md:grid-cols-2">
            <div className="space-y-1.5" aria-label="Setup funnel">
              {data.funnel.map((stage) => {
                const pct = Math.round((stage.count / top) * 100);
                return (
                  <div key={stage.key} className="grid grid-cols-[7.5rem_1fr_3.5rem] items-center gap-2 text-xs">
                    <span className="truncate text-muted">{stage.label}</span>
                    <div className="h-2 overflow-hidden rounded-full bg-surface-soft">
                      <div
                        className={cn("h-full rounded-full", stage.key === "activated" ? "bg-emerald-500" : "bg-brand/70")}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="text-right tabular-nums">
                      {formatNumber(stage.count)} <span className="text-muted">{pct}%</span>
                    </span>
                  </div>
                );
              })}
              <div className="flex flex-wrap gap-3 border-t border-border pt-2 text-xs text-muted">
                <span>
                  <b className="text-red-600">{data.metrics.blocked}</b> blocked
                </span>
                <span>
                  <b className="text-red-600">{data.metrics.needsAssistance}</b> asked for help
                </span>
                <span>
                  <b className="text-amber-700">{data.metrics.stalled}</b> stalled 72h+
                </span>
              </div>
              {data.truncated ? <p className="text-[11px] text-muted">Showing the 300 most recent workspaces.</p> : null}
            </div>

            <div>
              <p className="mb-2 text-xs font-medium text-muted">Needs a nudge</p>
              {data.needsNudge.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-sm text-muted">
                  Nobody is stuck right now.
                </p>
              ) : (
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {data.needsNudge.map((row) => {
                    const status = ONBOARDING_STATUS[row.status];
                    return (
                      <li key={row.organizationId}>
                        <Link
                          href={`${base}/accounts/${row.organizationId}`}
                          className="flex items-center gap-3 px-3 py-2 text-sm hover:bg-surface-soft"
                        >
                          <span className={cn("size-2 shrink-0 rounded-full", status.dot)} title={status.label} aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-ink">{row.name}</span>
                            <span className="block text-xs text-muted">
                              {status.label} · {row.currentStep ? (STEP_SHORT_LABEL[row.currentStep] ?? row.currentStep) : "—"}
                            </span>
                          </span>
                          <span className="shrink-0 text-right text-xs text-muted">
                            <span className="block tabular-nums">{row.progress}%</span>
                            <span className="block">{formatRelative(row.stuckSince)}</span>
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
