"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown, ChevronUp, ChevronsUpDown, Search } from "lucide-react";
import {
  STAGE_LABEL,
  SegmentFlags,
  SetupCell,
  StageLabel,
  TrialLine,
  selectClass,
  teamName,
  useCrmTeam,
  useSalesBase,
  type CrmAccountRow,
  type CrmOnboardingBrief,
} from "@/components/admin/crm/crm-shared";
import { TrialReopenActions } from "@/components/admin/crm/trial-reopen-card";
import { PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/hooks/use-api";
import { indiaPostContractualLabel } from "@/lib/auth/register-schema";
import { formatDate, formatNumber, formatPaise, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CRM_SEGMENTS, CRM_SEGMENT_LABEL, CRM_STAGES, parseCrmAccountQuery, type CrmSegment } from "@/modules/crm/schema";

type AccountPage = { total: number; page: number; pageSize: number; items: CrmAccountRow[] };

/** Calendar days from today until the period end. */
function periodDaysLeft(end: string | null): string | null {
  if (!end) return null;
  const endDate = new Date(end);
  if (Number.isNaN(endDate.getTime())) return null;
  const today = new Date();
  const startOfToday = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const startOfEnd = Date.UTC(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
  const days = Math.round((startOfEnd - startOfToday) / 86_400_000);
  if (days < 0) return "Ended";
  if (days === 0) return "Ends today";
  return days === 1 ? "1 day left" : `${days} days left`;
}

const STATUS_TEXT: Record<string, string> = {
  TRIAL: "Trial",
  ACTIVE: "Active",
  PAST_DUE: "Past due",
  PAYMENT_FAILED: "Payment failed",
  PAUSED: "Paused",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired",
};

function planStatusText(row: CrmAccountRow) {
  if (!row.subscription_status) return "No subscription";
  return STATUS_TEXT[row.subscription_status] ?? row.subscription_status;
}

function AccountsList() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initial = parseCrmAccountQuery(searchParams);
  const [segment, setSegment] = useState<CrmSegment>(initial.segment);
  const [stage, setStage] = useState(initial.stage ?? "");
  const [owner, setOwner] = useState(initial.owner);
  const [page, setPage] = useState(initial.page);
  const [q, setQ] = useState(initial.q);
  const [debounced, setDebounced] = useState(initial.q);
  const [sort, setSort] = useState(initial.sort);
  const [dir, setDir] = useState(initial.dir);
  const team = useCrmTeam();
  const base = useSalesBase();

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(q.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [q]);

  const params = new URLSearchParams();
  if (segment !== "all") params.set("segment", segment);
  if (stage) params.set("stage", stage);
  if (owner) params.set("owner", owner);
  if (debounced) params.set("q", debounced);
  if (page > 1) params.set("page", String(page));
  if (sort) params.set("sort", sort);
  if (sort && dir) params.set("dir", dir);
  const queryString = params.toString();

  useEffect(() => {
    router.replace(`${base}/accounts${queryString ? `?${queryString}` : ""}`, { scroll: false });
  }, [base, queryString, router]);

  const accounts = useQuery({
    queryKey: ["admin", "crm", "accounts", queryString],
    queryFn: () => api<AccountPage>(`/api/admin/crm/accounts?${queryString}`),
    placeholderData: (previous) => previous,
  });
  const data = accounts.data;
  // Setup progress loads after the table so the list itself stays fast.
  const visibleIds = (data?.items ?? []).map((row) => row.organization_id).join(",");
  const onboarding = useQuery({
    queryKey: ["admin", "crm", "onboarding", visibleIds],
    queryFn: () => api<{ items: CrmOnboardingBrief[] }>(`/api/admin/crm/onboarding?ids=${visibleIds}`),
    enabled: Boolean(visibleIds),
    staleTime: 60_000,
  });
  const setupById = new Map((onboarding.data?.items ?? []).map((item) => [item.organizationId, item]));
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const reset = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setPage(1);
  };
  const expiredActive = sort === "expired" || (segment === "trial_expired" && sort !== "expired");
  const expiredDir = sort === "expired" && dir === "asc" ? "asc" : "desc";
  function toggleExpiredSort() {
    setSort("expired");
    setDir(expiredActive && expiredDir === "desc" ? "asc" : "desc");
    setPage(1);
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Merchant accounts"
        description="Filter by lifecycle, open an account to log calls and plan follow-ups."
        actions={
          <Link href={base} className="inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
            <ArrowLeft className="size-4" />
            Sales & Support
          </Link>
        }
      />

      <div className="flex flex-wrap gap-1.5">
        {CRM_SEGMENTS.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => reset(setSegment)(id)}
            className={cn(
              "rounded-full border px-3 py-1 text-xs font-medium",
              segment === id ? "border-ink bg-ink text-white dark:border-white dark:bg-white dark:text-ink" : "border-border text-muted hover:bg-surface-soft"
            )}
          >
            {CRM_SEGMENT_LABEL[id]}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input
            value={q}
            onChange={(event) => {
              setQ(event.target.value);
              setPage(1);
            }}
            placeholder="Search workspace, owner, email or WhatsApp"
            className="h-9 pl-9"
          />
        </div>
        <select aria-label="Stage" className={selectClass} value={stage} onChange={(event) => reset(setStage)(event.target.value)}>
          <option value="">Any stage (auto or set)</option>
          {CRM_STAGES.map((item) => (
            <option key={item} value={item}>
              {STAGE_LABEL[item]}
            </option>
          ))}
        </select>
        <select aria-label="Account owner" className={selectClass} value={owner} onChange={(event) => reset(setOwner)(event.target.value)}>
          <option value="">Any owner</option>
          <option value="me">Mine</option>
          <option value="unassigned">Unassigned</option>
          {team.data?.team.map((member) => (
            <option key={member.userId} value={member.userId}>
              {member.name || member.email}
            </option>
          ))}
        </select>
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-sm">
            <thead className="bg-surface-soft text-left text-xs text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Account</th>
                <th className="px-3 py-2 font-medium">India Post</th>
                <th className="px-3 py-2 font-medium">Plan</th>
                <th className="px-3 py-2 font-medium">Lifecycle</th>
                <th className="px-3 py-2 font-medium">Setup</th>
                <th className="px-3 py-2 text-right font-medium">Shipments 14d / 30d</th>
                <th className="px-3 py-2 font-medium">Last seen</th>
                <th className="px-3 py-2 font-medium">Stage · owner</th>
                <th className="px-3 py-2 font-medium">Next follow-up</th>
                <th className="px-3 py-2 font-medium" aria-sort={expiredActive ? (expiredDir === "asc" ? "ascending" : "descending") : "none"}>
                  <button
                    type="button"
                    onClick={toggleExpiredSort}
                    className={cn(
                      "-ml-1 inline-flex items-center gap-0.5 rounded-md px-1 py-0.5 font-medium hover:bg-card hover:text-ink",
                      expiredActive ? "text-ink" : "text-muted"
                    )}
                  >
                    Expired
                    {expiredActive ? (
                      expiredDir === "asc" ? (
                        <ChevronUp className="size-3.5 shrink-0" aria-hidden />
                      ) : (
                        <ChevronDown className="size-3.5 shrink-0" aria-hidden />
                      )
                    ) : (
                      <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" aria-hidden />
                    )}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {accounts.isLoading
                ? [0, 1, 2, 3, 4].map((key) => (
                    <tr key={key}>
                      <td colSpan={10} className="px-3 py-2">
                        <Skeleton className="h-8 w-full" />
                      </td>
                    </tr>
                  ))
                : data?.items.map((row) => (
                    <tr key={row.organization_id} className="hover:bg-surface-soft/60">
                      <td className="px-3 py-2">
                        <Link href={`${base}/accounts/${row.organization_id}`} className="font-medium text-ink hover:text-brand">
                          {row.name}
                        </Link>
                        <p className="text-xs text-muted">
                          {row.owner_name ?? row.owner_email ?? "No owner"}
                          {row.owner_whatsapp ? ` · ${row.owner_whatsapp}` : ""}
                        </p>
                        <p className="text-[11px] text-muted">Joined {formatDate(row.created_at)}</p>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-medium text-ink">
                        {indiaPostContractualLabel(row.owner_india_post_contractual)}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        <p className="font-medium">{row.plan_name ?? "—"}</p>
                        <p className="text-muted">
                          {planStatusText(row)}
                          {row.amount_paise ? ` · ${formatPaise(row.amount_paise)}/${row.billing_cycle === "yearly" ? "yr" : "mo"}` : ""}
                        </p>
                        <TrialLine row={row} />
                        {row.is_paid && row.current_period_start ? (
                          <p className="text-muted">Paid {formatDate(row.current_period_start)}</p>
                        ) : null}
                        {row.is_paid && periodDaysLeft(row.current_period_end) ? (
                          <p className="text-muted">{periodDaysLeft(row.current_period_end)}</p>
                        ) : null}
                      </td>
                      <td className="px-3 py-2">
                        <SegmentFlags row={row} />
                      </td>
                      <td className="px-3 py-2">
                        {onboarding.isLoading ? <Skeleton className="h-8 w-32" /> : <SetupCell brief={setupById.get(row.organization_id)} />}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {formatNumber(row.shipments_14d)} / {formatNumber(row.shipments_30d)}
                      </td>
                      <td className="px-3 py-2 text-xs text-muted">{row.last_active_at ? formatRelative(row.last_active_at) : "Never"}</td>
                      <td className="px-3 py-2 text-xs">
                        <p>
                          <StageLabel row={row} />
                        </p>
                        <p className="text-muted">{teamName(team.data?.team, row.owner_admin_id)}</p>
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {row.next_followup_at ? (
                          <span className={cn(new Date(row.next_followup_at) < new Date() ? "font-medium text-red-600" : "text-muted")}>
                            {formatDate(row.next_followup_at)} · {row.open_followups} open
                          </span>
                        ) : (
                          <span className="text-muted">None</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        {row.expired_at ? (
                          <>
                            <p className="tabular-nums text-ink">{formatDate(row.expired_at)}</p>
                            <p className="text-xs text-muted">{formatRelative(row.expired_at)}</p>
                          </>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                        {row.is_trial_expired ? (
                          <div className="mt-1">
                            <TrialReopenActions organizationId={row.organization_id} merchantName={row.name} compact />
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
              {data && data.items.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-3 py-10 text-center text-sm text-muted">
                    No accounts match these filters.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {data && data.total > 0 ? (
          <div className="flex items-center justify-between border-t border-border px-3 py-2 text-xs text-muted">
            <span>
              {formatNumber(data.total)} accounts · page {data.page} of {pageCount}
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
      {accounts.error ? (
        <p className="text-sm text-red-700">{accounts.error instanceof Error ? accounts.error.message : "Could not load accounts."}</p>
      ) : null}
    </div>
  );
}

export default function SalesAccountsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <AccountsList />
    </Suspense>
  );
}
