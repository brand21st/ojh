"use client";

import "./accountant.css";
import { Fragment, createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, CheckCircle2, Circle, Settings2 } from "lucide-react";
import { FEATURES, FEATURE_GROUPS, GLOSSARY, SETUP_STEP_COPY, featureFor, type Feature } from "@/components/ai-accountant/features";
import { Meter, Tile } from "@/components/ai-accountant/look";
import { warmTab } from "@/components/ai-accountant/queries";
import { SideSheet } from "@/components/dashboard/side-sheet";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import type { UpdateState } from "@/modules/ai-accountant/ledger/update-job";

type AccessMode = "FULL" | "READ_ONLY" | "NONE";

export type AccountantStatus = {
  accessMode: AccessMode;
  addon: { status: string; currentPeriodEnd: string | null };
  quota: { included: number; used: number; remaining: number };
  /** `answered`: said No, or Yes with a GSTIN. No update runs before that. */
  gst: { registered: boolean | null; answered: boolean; gstin: string | null; needsItemRates: boolean; chargedFrom: string | null };
  booksFrom: string;
  lastSyncedAt: string | null;
  update: UpdateState;
  counts: { activeProducts: number; productsMissingRate: number; productsMissingCost: number; codToReview: number };
  setup: { steps: Array<{ key: string; done: boolean }>; done: number; total: number };
};

const AccessContext = createContext<AccessMode>("FULL");

/** True when the add-on has lapsed: pages show data but disable changes. */
export function useReadOnly() {
  return useContext(AccessContext) !== "FULL";
}

const CHECK_EVERY_MS = 5000;

/**
 * Shared status (badges, quota, setup). Any ["ai-accountant"] invalidation refreshes it. With
 * `follow` it is checked while an update is queued or running, or as long as `keepChecking` is
 * set, but never in a hidden tab and not before GST is answered, when nothing runs.
 */
export function useAccountantStatus(follow?: { keepChecking: boolean }) {
  const checking = (status?: AccountantStatus) =>
    Boolean(follow && status?.gst.answered !== false && (follow.keepChecking || status?.update.state === "queued" || status?.update.state === "running"));
  return useQuery({
    queryKey: ["ai-accountant", "status"],
    queryFn: () => api<AccountantStatus>("/api/v1/ai-accountant/status"),
    staleTime: 30_000,
    refetchInterval: (query) => (checking(query.state.data) ? CHECK_EVERY_MS : false),
    refetchOnWindowFocus: (query) => (checking(query.state.data) ? "always" : false),
  });
}

function Chip({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "warn" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-medium",
        tone === "good" && "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300",
        tone === "warn" && "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200",
        tone === "neutral" && "border-border bg-card text-muted"
      )}
    >
      {children}
    </span>
  );
}

function badgeFor(key: string, status?: AccountantStatus): string | null {
  if (!status) return null;
  if (key === "cod" && status.counts.codToReview) return String(status.counts.codToReview);
  if (key === "products") return String(status.counts.productsMissingCost || status.counts.productsMissingRate || "") || null;
  if (key === "assistant" && status.quota.included) return `${status.quota.remaining}`;
  return null;
}

function GuideSheet({ open, onClose, status }: { open: boolean; onClose: () => void; status?: AccountantStatus }) {
  return (
    <SideSheet open={open} onClose={onClose} title="AI Accountant guide" description="Every feature, where its settings live, and what the terms mean.">
      <div className="space-y-6 text-sm">
        {status && status.setup.done < status.setup.total ? (
          <section className="space-y-2">
            <h3 className="font-semibold text-ink">
              Setup · {status.setup.done} of {status.setup.total} done
            </h3>
            <Meter share={status.setup.done / status.setup.total} tone="emerald" />
            {status.setup.steps.map((step) => {
              const copy = SETUP_STEP_COPY[step.key]!;
              return (
                <Link key={step.key} href={copy.href} onClick={onClose} className="flex items-start gap-2 rounded-lg p-1.5 hover:bg-surface-soft">
                  {step.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <Circle className="mt-0.5 size-4 shrink-0 text-muted" />}
                  <span>
                    <span className={cn("block", step.done ? "text-muted line-through" : "text-ink")}>{copy.title}</span>
                    {!step.done ? <span className="block text-xs text-muted">{copy.why}</span> : null}
                  </span>
                </Link>
              );
            })}
          </section>
        ) : null}
        {FEATURE_GROUPS.map((group) => (
          <section key={group} className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{group}</h3>
            {FEATURES.filter((f) => f.group === group).map((feature) => (
              <Link key={feature.key} href={feature.href} onClick={onClose} data-tone={feature.tone} className="acct-hover flex gap-3 rounded-xl border border-border p-3">
                <Tile icon={feature.icon} />
                <span className="min-w-0 space-y-1">
                  <span className="block font-medium text-ink">{feature.label}</span>
                  <span className="block text-muted">{feature.summary}</span>
                  {feature.configuredIn ? <span className="block text-xs text-muted">Configure in {feature.configuredIn}</span> : null}
                </span>
              </Link>
            ))}
          </section>
        ))}
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Who can do what</h3>
          <p className="text-muted">Owners and admins can change books and settings. Managers, operators and viewers can view everything, export and ask the AI.</p>
        </section>
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Terms</h3>
          <dl className="space-y-2">
            {GLOSSARY.map((item) => (
              <div key={item.term}>
                <dt className="font-medium text-ink">{item.term}</dt>
                <dd className="text-muted">{item.meaning}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </SideSheet>
  );
}

/** Loads a tab when the pointer rests on it or it gets the focus, so that it is ready by the click. */
function useWarmTab() {
  const client = useQueryClient();
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const leave = () => clearTimeout(timer.current);
  const enter = (feature: Feature) => {
    leave();
    // Passing over the tabs on the way to something else loads nothing.
    timer.current = setTimeout(() => {
      router.prefetch(feature.href);
      void warmTab(client, feature.key);
    }, 80);
  };
  return (feature: Feature) => ({ onPointerEnter: () => enter(feature), onFocus: () => enter(feature), onPointerLeave: leave, onBlur: leave });
}

export function AccountantShell({ accessMode, children }: { accessMode: AccessMode; children: ReactNode }) {
  const pathname = usePathname();
  const [guideOpen, setGuideOpen] = useState(false);
  const status = useAccountantStatus().data;
  const current = featureFor(pathname);
  const periodEnd = status?.addon.currentPeriodEnd;
  const warm = useWarmTab();
  const tabs = useRef<HTMLElement>(null);

  // On a phone the open tab can be outside the part of the row that shows.
  useEffect(() => {
    const row = tabs.current;
    const tab = row?.querySelector<HTMLElement>("[aria-current]");
    if (row && tab && row.scrollWidth > row.clientWidth) row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
    // The counts on the tabs arrive with the status and move the tabs along.
  }, [current.key, status]);

  return (
    <AccessContext.Provider value={accessMode}>
      <div data-tone={current.tone} className="space-y-4">
        <header className="acct-tint flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-3 sm:p-4">
          <div className="flex min-w-0 items-center gap-3">
            <Tile key={current.key} icon={current.icon} className="size-11 rounded-xl" />
            <div className="min-w-0">
              <h1 className="text-xl font-semibold leading-tight text-ink sm:text-2xl">AI Accountant</h1>
              <p className="line-clamp-2 text-xs text-muted sm:text-sm">{current.summary}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {accessMode === "READ_ONLY" ? (
              <Chip tone="warn">Read-only · renew in Integrations</Chip>
            ) : periodEnd ? (
              <Chip tone="good">Active · renews {formatDate(periodEnd)}</Chip>
            ) : null}
            {status?.quota.included ? (
              <Chip>
                {status.quota.remaining}/{status.quota.included} AI questions left
              </Chip>
            ) : null}
            <Button size="xs" variant="secondary" className="h-11 sm:h-9" onClick={() => setGuideOpen(true)}>
              <BookOpen className="size-3.5" /> Guide
            </Button>
            <Link
              href="/dashboard/ai-accountant/settings"
              aria-label="AI Accountant settings"
              title="Settings"
              className="flex size-11 items-center justify-center rounded-[var(--radius-input)] sm:size-9 border border-border bg-card text-muted hover:text-ink"
            >
              <Settings2 className="size-4" />
            </Link>
          </div>
        </header>

        {accessMode === "READ_ONLY" ? (
          <p className="rounded-xl border border-amber-300/60 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            Your add-on has lapsed. You can view and export your books; renew it from Integrations to make changes.
          </p>
        ) : null}

        <nav
          ref={tabs}
          aria-label="AI Accountant sections"
          className="sticky top-16 z-20 -mx-1 flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-b border-border bg-surface/90 px-1 py-1.5 backdrop-blur supports-[backdrop-filter]:bg-surface/75"
        >
          {FEATURE_GROUPS.map((group, index) => (
            <Fragment key={group}>
              {index > 0 ? <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" /> : null}
              {FEATURES.filter((f) => f.group === group).map((item) => {
                const active = item.key === current.key;
                const badge = badgeFor(item.key, status);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    title={item.summary}
                    data-tone={item.tone}
                    {...warm(item)}
                    className={cn(
                      "relative flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm transition-colors sm:min-h-9",
                      active ? "acct-active font-medium" : "text-muted hover:bg-surface-soft/60 hover:text-ink"
                    )}
                  >
                    <item.icon aria-hidden className="acct-text size-4" />
                    {item.label}
                    {badge ? (
                      <span
                        className={cn(
                          "rounded-full px-1.5 text-[11px] leading-5 tabular-nums",
                          item.key === "assistant" ? "bg-surface-soft text-muted" : "bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200"
                        )}
                      >
                        {badge}
                      </span>
                    ) : null}
                    {active ? <span aria-hidden className="acct-fill acct-grow absolute inset-x-2.5 bottom-0 h-0.5 rounded-full" /> : null}
                  </Link>
                );
              })}
            </Fragment>
          ))}
        </nav>
        <div className="acct-page">{children}</div>
      </div>
      <GuideSheet open={guideOpen} onClose={() => setGuideOpen(false)} status={status} />
    </AccessContext.Provider>
  );
}
