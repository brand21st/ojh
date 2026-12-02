"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Building2, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ChevronsUpDown, Download, MailWarning, Search, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { AccountAdminActions } from "@/components/admin/account-actions";
import { useIsSuperAdmin } from "@/components/admin/admin-session";
import { useSalesBase } from "@/components/admin/crm/crm-shared";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatusBadge } from "@/components/dashboard/status-badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ADMIN_ACCOUNT_PAGE_SIZE,
  defaultAdminAccountSortDir,
  type AdminAccountSort,
  type AdminAccountSortDir,
} from "@/lib/admin/account-list";
import { isUserOnline } from "@/lib/admin/user-presence";
import { api } from "@/lib/hooks/use-api";
import { indiaPostContractualLabel } from "@/lib/auth/register-schema";
import { formatDate, formatNumber, formatRelative, initials } from "@/lib/format";
import { cn } from "@/lib/utils";

type AccountRow = {
  id: string;
  name: string;
  slug: string;
  account_status: string;
  created_at: string;
  lastActiveAt?: string | null;
  trial_end?: string | null;
  is_trial_expired?: boolean;
  is_trial_ending?: boolean;
  subscription?: {
    status?: string;
    billing_cycle?: string;
    plan_id?: string;
    plans?: { name?: string } | { name?: string }[] | null;
  } | null;
  ownerIndiaPostContractualCustomer?: boolean | null;
};

type SignupRow = {
  id: string;
  fullName: string | null;
  email: string | null;
  whatsappNumber: string | null;
  pincode: string | null;
  city: string | null;
  indiaPostContractualCustomer?: boolean | null;
  createdAt: string;
  lastActiveAt?: string | null;
  organization: { id: string; name: string; slug: string } | null;
};

type TabId = "workspaces" | "signups" | "abandoned";
type StatusFilter = "all" | "ACTIVE" | "BLOCKED" | "SUSPENDED" | "HOLD" | "DISABLED";

type AccountsResponse = {
  accounts: AccountRow[];
  signups: SignupRow[];
  totals?: {
    workspaces: number;
    signups: number;
    abandoned?: number;
    statuses?: Record<StatusFilter, number>;
  };
  page?: number;
  pageSize?: number;
};

function AccountsPager({
  page,
  pageSize,
  total,
  busy = false,
  onPageChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  busy?: boolean;
  onPageChange: (page: number) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  if (total === 0) return null;
  return (
    <div className="flex flex-col gap-2 border-t border-border px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-xs tabular-nums text-muted">
        Showing {formatNumber(from)}–{formatNumber(to)} of {formatNumber(total)}
      </p>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={busy || page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft className="size-4" />
          Previous
        </Button>
        <span className="text-xs tabular-nums text-muted">
          {formatNumber(page)} / {formatNumber(pageCount)}
        </span>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={busy || page >= pageCount}
          onClick={() => onPageChange(page + 1)}
        >
          Next
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}

function ActiveTimeCell({ lastActiveAt, now }: { lastActiveAt?: string | null; now: number }) {
  const online = isUserOnline(lastActiveAt, now);
  return (
    <td
      className="whitespace-nowrap px-3 py-2 text-xs"
      title={lastActiveAt ? formatDate(lastActiveAt, true) : "Never seen"}
    >
      {online ? (
        <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          Online
        </span>
      ) : (
        <span className="text-muted">{lastActiveAt ? formatRelative(lastActiveAt) : "Never"}</span>
      )}
    </td>
  );
}

const STATUS_FILTERS: Array<{ id: StatusFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "ACTIVE", label: "Active" },
  { id: "HOLD", label: "Hold" },
  { id: "BLOCKED", label: "Blocked" },
  { id: "SUSPENDED", label: "Suspended" },
  { id: "DISABLED", label: "Disabled" },
];

function planName(account: AccountRow) {
  const plan = account.subscription?.plans;
  return Array.isArray(plan) ? plan[0]?.name : plan?.name;
}

function PlanCell({ account }: { account: AccountRow }) {
  const name = planName(account) ?? "—";
  const trialEnded = account.is_trial_expired;
  const trialEnd = account.trial_end;
  const onTrial = account.subscription?.status === "TRIAL";
  return (
    <td className="hidden px-3 py-2 text-muted sm:table-cell">
      <div className="font-medium text-ink">{name}</div>
      {trialEnded ? (
        <div className="text-xs text-brand">Trial ended</div>
      ) : onTrial && trialEnd ? (
        <div className="text-xs">{account.is_trial_ending ? "Trial ending " : "Trial ends "}{formatDate(trialEnd)}</div>
      ) : null}
    </td>
  );
}

const WORKSPACE_SORTS: Array<{ id: AdminAccountSort; label: string }> = [
  { id: "created", label: "Created" },
  { id: "workspace", label: "Workspace" },
  { id: "active", label: "Active" },
  { id: "trial", label: "Trial end" },
];

const SIGNUP_SORTS: Array<{ id: AdminAccountSort; label: string }> = [
  { id: "created", label: "Created" },
  { id: "workspace", label: "Workspace" },
  { id: "active", label: "Active" },
];

function SortableTh({
  label,
  sortKey,
  sort,
  dir,
  className,
  onSort,
}: {
  label: string;
  sortKey: AdminAccountSort;
  sort: AdminAccountSort;
  dir: AdminAccountSortDir;
  className?: string;
  onSort: (next: AdminAccountSort) => void;
}) {
  const active = sort === sortKey;
  return (
    <th
      className={cn("px-3 py-2", className)}
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn(
          "-ml-1 inline-flex items-center gap-0.5 rounded-md px-1 py-0.5 font-semibold uppercase tracking-wide hover:bg-surface-soft hover:text-ink",
          active ? "text-ink" : "text-muted"
        )}
      >
        {label}
        {active ? (
          dir === "asc" ? (
            <ChevronUp className="size-3.5 shrink-0" aria-hidden />
          ) : (
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          )
        ) : (
          <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" aria-hidden />
        )}
      </button>
    </th>
  );
}

export default function AdminAccountsPage() {
  // Sales & Marketing staff get a read-only list: no export, no account actions, rows open in Sales & Support.
  const isSuper = useIsSuperAdmin();
  const salesBase = useSalesBase();
  const accountHref = (id: string) => (isSuper ? `/admin/accounts/${id}` : `${salesBase}/accounts/${id}`);
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [tab, setTab] = useState<TabId>("workspaces");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<AdminAccountSort>("created");
  const [dir, setDir] = useState<AdminAccountSortDir>("desc");
  const [workspacePage, setWorkspacePage] = useState(1);
  const [signupPage, setSignupPage] = useState(1);
  const [abandonedPage, setAbandonedPage] = useState(1);
  const [now, setNow] = useState(() => Date.now());
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(q.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    setWorkspacePage(1);
    setSignupPage(1);
    setAbandonedPage(1);
  }, [debounced]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const page = tab === "signups" ? signupPage : tab === "abandoned" ? abandonedPage : workspacePage;
  const query = useQuery({
    queryKey: ["admin", "accounts", debounced, tab, page, status, sort, dir],
    queryFn: ({ queryKey }) => {
      const q = String(queryKey[2] ?? "");
      const activeTab = queryKey[3] as TabId;
      const activePage = Number(queryKey[4] ?? 1);
      const activeStatus = queryKey[5] as StatusFilter;
      const activeSort = queryKey[6] as AdminAccountSort;
      const activeDir = queryKey[7] as AdminAccountSortDir;
      const params = new URLSearchParams({
        q,
        tab: activeTab,
        page: String(activePage),
        pageSize: String(ADMIN_ACCOUNT_PAGE_SIZE),
        sort: activeTab === "workspaces" || activeSort !== "trial" ? activeSort : "created",
        dir: activeDir,
      });
      if (activeTab === "workspaces" && activeStatus !== "all") params.set("status", activeStatus);
      return api<AccountsResponse>(`/api/admin/accounts?${params.toString()}`, { cache: "no-store" });
    },
    staleTime: 0,
    refetchInterval: 15_000,
  });
  const pagePending = query.isFetching && query.data?.page !== page;
  const signups = query.data?.signups ?? [];
  const accounts = query.data?.accounts ?? [];
  const totals = query.data?.totals;
  const workspaceCount = totals?.workspaces ?? accounts.length;
  const signupCount = totals?.signups ?? signups.length;
  const abandonedCount = totals?.abandoned ?? (tab === "abandoned" ? signups.length : 0);

  const statusCounts = useMemo(() => {
    const empty: Record<StatusFilter, number> = {
      all: workspaceCount,
      ACTIVE: 0,
      BLOCKED: 0,
      SUSPENDED: 0,
      HOLD: 0,
      DISABLED: 0,
    };
    return { ...empty, ...(totals?.statuses ?? {}) };
  }, [totals?.statuses, workspaceCount]);

  const visibleAccounts = accounts;
  const listTotal =
    tab === "signups" ? signupCount : tab === "abandoned" ? abandonedCount : status === "all" ? workspaceCount : statusCounts[status];
  const setPage =
    tab === "signups" ? setSignupPage : tab === "abandoned" ? setAbandonedPage : setWorkspacePage;

  function resetListPages() {
    setWorkspacePage(1);
    setSignupPage(1);
    setAbandonedPage(1);
  }

  function applySortKey(next: AdminAccountSort) {
    setSort(next);
    setDir(defaultAdminAccountSortDir(next));
    resetListPages();
  }

  function applyColumnSort(next: AdminAccountSort) {
    if (sort === next) {
      setDir((current) => (current === "asc" ? "desc" : "asc"));
      resetListPages();
      return;
    }
    applySortKey(next);
  }

  const visibleFilters = STATUS_FILTERS.filter((filter) => filter.id === "all" || statusCounts[filter.id] > 0);

  async function downloadExcel() {
    if (tab !== "workspaces" && tab !== "abandoned") return;
    setExporting(true);
    try {
      const params = new URLSearchParams({ tab, q: debounced });
      if (tab === "workspaces" && status !== "all") params.set("status", status);
      const response = await fetch(`/api/admin/accounts/export?${params.toString()}`, {
        credentials: "same-origin",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        toast.error(body?.message || "Could not download the workbook.");
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const match = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "");
      anchor.href = url;
      anchor.download = match?.[1] || (tab === "abandoned" ? "postbus-abandoned.xlsx" : "postbus-workspaces.xlsx");
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error("Could not download the workbook.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        className="gap-3 sm:items-center"
        title="Accounts"
        description={
          query.isLoading
            ? "Loading workspaces and signups"
            : `${formatNumber(workspaceCount)} workspace${workspaceCount === 1 ? "" : "s"} · ${formatNumber(signupCount)} signup${signupCount === 1 ? "" : "s"} · ${formatNumber(abandonedCount)} abandoned`
        }
        actions={
          <label className="relative block w-full sm:w-80">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <Input
              placeholder="Search name, email, WhatsApp, PIN, city…"
              value={q}
              onChange={(event) => setQ(event.target.value)}
              className="h-9 pl-9 shadow-none"
            />
          </label>
        }
      />

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex min-w-0 flex-col gap-3 border-b border-border px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="grid w-full min-w-0 grid-cols-3 rounded-lg bg-surface-soft p-0.5 sm:max-w-xl sm:flex-1">
            {(
              [
                { id: "workspaces", label: "Workspaces", count: workspaceCount, icon: Building2 },
                { id: "signups", label: "Signups", count: signupCount, icon: UserPlus },
                { id: "abandoned", label: "Abandoned", count: abandonedCount, icon: MailWarning },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    if (item.id !== "workspaces" && sort === "trial") applySortKey("created");
                  }}
                  className={cn(
                    "inline-flex min-w-0 w-full items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-xs font-medium transition-colors sm:gap-1.5 sm:px-2.5 sm:text-sm",
                    active ? "bg-card text-ink shadow-sm" : "text-muted hover:text-ink"
                  )}
                >
                  <Icon className="size-3.5 shrink-0" />
                  <span className="truncate">{item.label}</span>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-1.5 text-[11px] tabular-nums",
                      active ? "bg-surface-soft text-ink" : "bg-card text-muted",
                      (item.id === "signups" || item.id === "abandoned") &&
                        item.count > 0 &&
                        !active &&
                        "bg-rose-100 text-brand-dark"
                    )}
                  >
                    {formatNumber(item.count)}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            {tab === "workspaces" ? (
              <div className="flex flex-wrap items-center gap-1">
                {visibleFilters.map((filter) => {
                  const active = status === filter.id;
                  return (
                    <button
                      key={filter.id}
                      type="button"
                      onClick={() => {
                        setStatus(filter.id);
                        setWorkspacePage(1);
                      }}
                      className={cn(
                        "rounded-full px-2.5 py-1 text-xs font-medium tabular-nums transition-colors",
                        active ? "bg-ink text-white" : "bg-surface-soft text-muted hover:text-ink"
                      )}
                    >
                      {filter.label}
                      <span className="ml-1 opacity-70">{formatNumber(statusCounts[filter.id])}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="hidden text-xs text-muted sm:block">
                {tab === "abandoned"
                  ? "Started signup and have not confirmed email yet."
                  : "People who registered, with or without a workspace."}
              </p>
            )}
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <span className="hidden sm:inline">Sort</span>
              <select
                aria-label="Sort accounts"
                value={tab === "workspaces" ? sort : sort === "trial" ? "created" : sort}
                onChange={(event) => applySortKey(event.target.value as AdminAccountSort)}
                className="h-8 rounded-lg border border-border bg-card px-2 text-xs font-medium text-ink"
              >
                {(tab === "workspaces" ? WORKSPACE_SORTS : SIGNUP_SORTS).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {isSuper && (tab === "workspaces" || tab === "abandoned") ? (
              <Button type="button" variant="secondary" size="sm" disabled={exporting} onClick={() => void downloadExcel()}>
                <Download className="size-4" />
                {exporting ? "Downloading" : "Download Excel"}
              </Button>
            ) : null}
          </div>
        </div>

        {query.error ? (
          <p className="border-t border-border px-3 py-2 text-sm text-danger">
            Could not load this page. Try Next again.
          </p>
        ) : null}
        {query.isLoading ? (
          <div className="space-y-2 p-3">
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton key={index} className="h-10 w-full" />
            ))}
          </div>
        ) : tab === "signups" || tab === "abandoned" ? (
          signups.length === 0 ? (
            <EmptyState
              icon={tab === "abandoned" ? MailWarning : UserPlus}
              title={
                debounced
                  ? tab === "abandoned"
                    ? "No abandoned signups match"
                    : "No signups match"
                  : tab === "abandoned"
                    ? "No abandoned signups"
                    : "No new signups"
              }
              description={
                debounced
                  ? "Try a different name, email, WhatsApp, PIN, or city."
                  : tab === "abandoned"
                    ? "People who start signup but have not confirmed email will appear here."
                    : "New registrations will appear here."
              }
              className="border-0 py-12 shadow-none"
            />
          ) : (
            <div>
              <div className={cn("overflow-x-auto", pagePending && "pointer-events-none opacity-50")}>
              <table className="w-full text-sm">
                <thead className="bg-surface-soft/60 text-left text-[11px] font-semibold uppercase tracking-wide text-muted">
                  <tr>
                    <th className="px-3 py-2">Person</th>
                    <SortableTh label="Active" sortKey="active" sort={sort} dir={dir} onSort={applyColumnSort} />
                    <th className="hidden px-3 py-2 sm:table-cell">WhatsApp</th>
                    <th className="hidden px-3 py-2 sm:table-cell">PIN</th>
                    <th className="hidden px-3 py-2 sm:table-cell">City</th>
                    <th className="px-3 py-2">India Post</th>
                    <SortableTh label="Workspace" sortKey="workspace" sort={sort} dir={dir} onSort={applyColumnSort} />
                    <SortableTh
                      label="Created"
                      sortKey="created"
                      sort={sort}
                      dir={dir}
                      className="hidden md:table-cell"
                      onSort={applyColumnSort}
                    />
                  </tr>
                </thead>
                <tbody>
                  {signups.map((signup) => (
                    <tr key={signup.id} className="border-t border-border hover:bg-surface-soft/50">
                      <td className="px-3 py-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-soft text-[11px] font-semibold text-ink">
                            {initials(signup.fullName, "NA")}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate font-medium text-ink">{signup.fullName || "—"}</div>
                            <div className="truncate text-xs text-muted">{signup.email || "No email"}</div>
                            <Link
                              href={
                                signup.organization
                                  ? `${salesBase}/accounts/${signup.organization.id}`
                                  : `${salesBase}/leads/${signup.id}`
                              }
                              className="text-[11px] font-medium text-brand hover:underline"
                            >
                              Sales follow-up
                            </Link>
                          </div>
                        </div>
                      </td>
                      <ActiveTimeCell lastActiveAt={signup.lastActiveAt} now={now} />
                      <td className="hidden whitespace-nowrap px-3 py-2 tabular-nums text-muted sm:table-cell">
                        {signup.whatsappNumber || "—"}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2 tabular-nums text-muted sm:table-cell">
                        {signup.pincode || "—"}
                      </td>
                      <td className="hidden px-3 py-2 text-muted sm:table-cell">
                        {signup.city || "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-medium text-ink">
                        {indiaPostContractualLabel(signup.indiaPostContractualCustomer)}
                      </td>
                      <td className="px-3 py-2">
                        {signup.organization ? (
                          <Link href={accountHref(signup.organization.id)} className="block min-w-0 hover:text-brand">
                            <div className="truncate font-medium text-ink">{signup.organization.name}</div>
                            <div className="truncate text-xs font-normal text-muted">{signup.organization.slug}</div>
                          </Link>
                        ) : (
                          <span className="text-xs text-muted">No workspace</span>
                        )}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2 text-xs md:table-cell">
                        <div className="tabular-nums text-ink">{formatDate(signup.createdAt, true)}</div>
                        <div className="text-muted">{formatRelative(signup.createdAt)}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              <AccountsPager
                page={page}
                pageSize={ADMIN_ACCOUNT_PAGE_SIZE}
                total={listTotal}
                busy={pagePending}
                onPageChange={setPage}
              />
            </div>
          )
        ) : visibleAccounts.length === 0 ? (
          <EmptyState
            icon={Building2}
            title={debounced || status !== "all" ? "No workspaces match" : "No workspaces yet"}
            description={
              debounced || status !== "all"
                ? "Clear the search or status filter to see more accounts."
                : "New workspaces will show up in this list."
            }
            className="border-0 py-12 shadow-none"
          />
        ) : (
          <div>
            <div className={cn("overflow-x-auto", pagePending && "pointer-events-none opacity-50")}>
            <table className="w-full text-sm">
              <thead className="bg-surface-soft/60 text-left text-[11px] font-semibold uppercase tracking-wide text-muted">
                <tr>
                  <SortableTh label="Account" sortKey="workspace" sort={sort} dir={dir} onSort={applyColumnSort} />
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">India Post</th>
                  <SortableTh
                    label="Plan"
                    sortKey="trial"
                    sort={sort}
                    dir={dir}
                    className="hidden sm:table-cell"
                    onSort={applyColumnSort}
                  />
                  <SortableTh label="Active" sortKey="active" sort={sort} dir={dir} onSort={applyColumnSort} />
                  <SortableTh
                    label="Created"
                    sortKey="created"
                    sort={sort}
                    dir={dir}
                    className="hidden md:table-cell"
                    onSort={applyColumnSort}
                  />
                  <th className="w-10 px-2 py-2 text-right">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleAccounts.map((account) => (
                  <tr key={account.id} className="border-t border-border hover:bg-surface-soft/50">
                    <td className="px-3 py-2">
                      <Link href={accountHref(account.id)} className="flex min-w-0 items-center gap-2.5 hover:text-brand">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-[11px] font-semibold text-brand-dark">
                          {initials(account.name)}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-ink">{account.name}</span>
                          <span className="block truncate text-xs text-muted">{account.slug}</span>
                        </span>
                      </Link>
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge value={account.account_status} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-medium text-ink">
                      {indiaPostContractualLabel(account.ownerIndiaPostContractualCustomer)}
                    </td>
                    <PlanCell account={account} />
                    <ActiveTimeCell lastActiveAt={account.lastActiveAt} now={now} />
                    <td
                      className="hidden whitespace-nowrap px-3 py-2 text-xs text-muted md:table-cell"
                      title={formatDate(account.created_at)}
                    >
                      {formatRelative(account.created_at)}
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      {isSuper ? (
                        <AccountAdminActions
                          accountId={account.id}
                          accountName={account.name}
                          currentPlanId={account.subscription?.plan_id}
                          currentBillingCycle={account.subscription?.billing_cycle}
                        />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
              <AccountsPager
                page={page}
                pageSize={ADMIN_ACCOUNT_PAGE_SIZE}
                total={listTotal}
                busy={pagePending}
                onPageChange={setPage}
              />
          </div>
        )}
      </div>
    </div>
  );
}
