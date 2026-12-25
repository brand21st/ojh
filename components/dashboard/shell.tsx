"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { MobileNav } from "@/components/dashboard/mobile-nav";
import { IndiaPostStatusBanner } from "@/components/dashboard/india-post-status-banner";
import { IndiaPostOnboardingHost } from "@/components/dashboard/india-post-onboarding-host";
import { ProductTour } from "@/components/dashboard/product-tour";
import { NewOrderAlerts } from "@/components/dashboard/new-order-alerts";
import { WebusbJobListener } from "@/components/dashboard/webusb-job-listener";
import { Sidebar } from "@/components/dashboard/sidebar";
import { Topbar } from "@/components/dashboard/topbar";
import { SidekickPanel } from "@/components/sidekick/sidekick-panel";
import { useSidekickLayout } from "@/components/sidekick/sidekick-layout";
import { useSidekickOffset } from "@/components/sidekick/sidekick-position";
import { useSidekickOpen, useSidekickUnread } from "@/components/sidekick/sidekick-launcher";
import { cn } from "@/lib/utils";
import { WalletBalanceBanner } from "@/components/wallet/wallet-balance-banner";
import { Skeleton } from "@/components/ui/skeleton";
import { isConfirmedSessionLoss, isTransientApiAuthError } from "@/lib/hooks/use-api";
import { membershipsFromMe, useMe } from "@/lib/hooks/use-me";
import { useUserPresenceHeartbeat } from "@/lib/hooks/use-user-presence-heartbeat";
import { usePlanEntitlements } from "@/lib/hooks/use-plan-entitlements";
import { PlanLock } from "@/components/billing/plan-lock";
import { PlanEndingBanner } from "@/components/billing/plan-ending-banner";
import { TrialEndedModal } from "@/components/billing/trial-ended-modal";
import { TrialStatusBar } from "@/components/dashboard/trial-status-bar";
import { billingBlockKind, shouldBlockDashboardForBilling, trialBannerCopy } from "@/modules/billing/trial-policy";
import {
  shouldMountDashboardChildren,
  shouldRedirectToLoginFromMe,
  shouldRedirectToOnboardingFromMe,
} from "@/lib/dashboard/shell-gate";

const SIDEBAR_COLLAPSED_KEY = "postbus.sidebar.collapsed";
const SIDEBAR_PREF_EVENT = "postbus:sidebar-pref";
const TABLET_QUERY = "(min-width: 768px) and (max-width: 1023px)";
const SMALL_LAPTOP_QUERY = "(min-width: 1024px) and (max-width: 1279px)";

function subscribeSidebarLayout(onChange: () => void) {
  const queries = [TABLET_QUERY, SMALL_LAPTOP_QUERY].map((query) => window.matchMedia(query));
  queries.forEach((query) => query.addEventListener("change", onChange));
  window.addEventListener("storage", onChange);
  window.addEventListener(SIDEBAR_PREF_EVENT, onChange);
  return () => {
    queries.forEach((query) => query.removeEventListener("change", onChange));
    window.removeEventListener("storage", onChange);
    window.removeEventListener(SIDEBAR_PREF_EVENT, onChange);
  };
}

function readSidebarPref(): "1" | "0" | null {
  try {
    const saved = window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
    return saved === "1" || saved === "0" ? saved : null;
  } catch {
    return null;
  }
}

function subscribeNever() {
  return () => {};
}

function DashboardPlanGate({ pathname, children }: { pathname: string; children: ReactNode }) {
  const entitlements = usePlanEntitlements();
  const lockedFeature = entitlements.loading ? null : entitlements.lockForPath(pathname);
  return (
    <div className="relative min-h-[12rem]">
      <div className={entitlements.loading ? "invisible" : undefined}>
        <PlanLock locked={!entitlements.loading && Boolean(lockedFeature)} feature={lockedFeature}>
          {children}
        </PlanLock>
      </div>
      {entitlements.loading ? (
        <div className="absolute inset-0">
          <Skeleton className="h-10 w-64" />
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function DashboardShell({
  children,
  announcement,
}: {
  children: ReactNode;
  announcement?: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const me = useMe();
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);
  // No saved choice: small laptops (1024-1279px) start on the icon rail, wider screens expanded.
  const tablet = useSyncExternalStore(subscribeSidebarLayout, () => window.matchMedia(TABLET_QUERY).matches, () => false);
  const smallLaptop = useSyncExternalStore(
    subscribeSidebarLayout,
    () => window.matchMedia(SMALL_LAPTOP_QUERY).matches,
    () => false
  );
  const savedCollapsed = useSyncExternalStore(subscribeSidebarLayout, readSidebarPref, () => null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const collapsed = tablet || (savedCollapsed === null ? smallLaptop : savedCollapsed === "1");
  const setCollapsed = (next: boolean) => {
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
    } catch {
      // preference simply won't persist
    }
    window.dispatchEvent(new Event(SIDEBAR_PREF_EVENT));
  };

  const [navPath, setNavPath] = useState(pathname);
  if (navPath !== pathname) {
    setNavPath(pathname);
    if (mobileOpen) setMobileOpen(false);
  }

  const subscription = me.data?.subscription;
  const [trialElapsed, setTrialElapsed] = useState(false);
  const trialEndKey = subscription?.trialEnd ?? "";
  const [seenTrialEnd, setSeenTrialEnd] = useState(trialEndKey);
  if (trialEndKey !== seenTrialEnd) {
    setSeenTrialEnd(trialEndKey);
    setTrialElapsed(false);
  }
  const trialExpired = shouldBlockDashboardForBilling({
    status: subscription?.status,
    trial: Boolean(subscription?.trial) && !trialElapsed,
    coverageEnded: Boolean(subscription?.coverageEnded) || trialElapsed,
  });
  const trialCopy = trialBannerCopy({
    trial: Boolean(subscription?.trial) && !trialElapsed,
    coverageEnded: trialExpired,
    trialEnd: subscription?.trialEnd,
    cohort: subscription?.trialCohort,
    status: subscription?.status,
  });

  useEffect(() => {
    const end = subscription?.trialEnd ? Date.parse(subscription.trialEnd) : NaN;
    if (!subscription?.trial || !Number.isFinite(end)) return;
    const wait = end - Date.now();
    const timer = window.setTimeout(() => {
      setTrialElapsed(true);
      void me.refetch();
    }, wait <= 0 ? 0 : Math.min(wait, 2_147_000_000));
    return () => window.clearTimeout(timer);
  }, [me.refetch, subscription?.trial, subscription?.trialEnd]);

  const confirmedLoss = isConfirmedSessionLoss(me.error);
  const transientAuth = isTransientApiAuthError(me.error);
  useUserPresenceHeartbeat(Boolean(me.data) && !confirmedLoss);
  const sidekickEnabled = Boolean(me.data?.organization) && !confirmedLoss;
  const sidekickOpen = useSidekickOpen();
  const sidekick = useSidekickUnread(sidekickEnabled);
  const sidekickLayout = useSidekickLayout();
  const sidekickOffset = useSidekickOffset("panel");
  const sidekickMoved = sidekickOffset.x !== 0 || sidekickOffset.y !== 0;
  // On wide screens the panel at the side takes room from the page instead of covering it.
  const sidekickBeside = sidekickOpen && sidekick.available && sidekickLayout === "side" && !sidekickMoved;

  useEffect(() => {
    if (
      shouldRedirectToLoginFromMe({
        isLoading: me.isLoading,
        isConfirmedSessionLoss: confirmedLoss,
        isTransient: transientAuth,
      })
    ) {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      return;
    }
    if (
      shouldRedirectToOnboardingFromMe({
        isLoading: me.isLoading,
        hasError: Boolean(me.error),
        isConfirmedSessionLoss: confirmedLoss,
        isTransient: transientAuth,
        hasOrganization: Boolean(me.data?.organization),
        membershipCount: membershipsFromMe(me.data).length,
      })
    ) {
      router.replace("/onboarding");
    }
  }, [confirmedLoss, me.data, me.error, me.isLoading, pathname, router, transientAuth]);

  const mountChildren = shouldMountDashboardChildren({
    isUnauthorized: confirmedLoss,
    hydrated,
    hasMe: Boolean(me.data),
    isTransient: transientAuth,
  });

  return (
    <div className="flex w-full min-h-screen min-w-0 bg-surface">
      <Sidebar
        me={me.data}
        collapsed={collapsed}
        onCollapsedChange={tablet ? undefined : setCollapsed}
        className="hidden md:flex"
      />
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col transition-[margin] duration-300 ease-out",
          sidekickBeside && "xl:mr-[476px]",
          // Room to scroll the end of the page clear of the floating Sidekick bar.
          sidekick.available && "md:pb-16"
        )}
      >
        {trialCopy ? <TrialStatusBar {...trialCopy} /> : announcement}
        <div className="sticky top-0 z-30 bg-background">
          <Topbar me={me.data} onMenuClick={() => setMobileOpen(true)} />
        </div>
        {me.data && !confirmedLoss ? <NewOrderAlerts /> : null}
        {me.data && !confirmedLoss ? <WebusbJobListener /> : null}
        <main
          id="main-content"
          className={
            pathname === "/dashboard/orders" || pathname.startsWith("/dashboard/support")
              ? "min-w-0 flex-1 px-3 py-3 sm:px-4 sm:py-4 lg:px-5 lg:py-4 xl:px-6"
              : "min-w-0 flex-1 px-4 py-5 sm:px-5 lg:px-6 lg:py-6 xl:px-8"
          }
        >
          <div
            className={
              pathname === "/dashboard/orders" || pathname.startsWith("/dashboard/support")
                ? "mx-auto w-full min-w-0 max-w-full"
                : "mx-auto w-full min-w-0 max-w-[1400px]"
            }
          >
            {me.data?.organization && !confirmedLoss ? <IndiaPostStatusBanner /> : null}
            {me.data && !confirmedLoss ? <IndiaPostOnboardingHost /> : null}
            {me.data && !confirmedLoss ? <PlanEndingBanner me={me.data} now={me.dataUpdatedAt} /> : null}
            {me.data && !confirmedLoss ? <WalletBalanceBanner me={me.data} /> : null}
            {transientAuth ? (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm text-muted">
                <p>Connection issue. Retrying your session without signing you out…</p>
                {me.isFetching ? null : (
                  <button
                    type="button"
                    className="rounded-md border border-border px-3 py-1 text-ink"
                    onClick={() => void me.refetch()}
                  >
                    Retry
                  </button>
                )}
              </div>
            ) : null}
            {mountChildren ? (
              <DashboardPlanGate pathname={pathname}>{children}</DashboardPlanGate>
            ) : (
              <div>
                <Skeleton className="h-10 w-64" />
                <div className="mt-6 grid gap-4 md:grid-cols-3">
                  <Skeleton className="h-28" />
                  <Skeleton className="h-28" />
                  <Skeleton className="h-28" />
                </div>
              </div>
            )}
          </div>
        </main>
      </div>
      <MobileNav open={mobileOpen} onOpenChange={setMobileOpen} me={me.data} />
      <SidekickPanel enabled={sidekickEnabled} />
      <ProductTour userId={me.data?.user.id} />
      <TrialEndedModal
        open={Boolean(trialExpired)}
        kind={billingBlockKind({
          status: subscription?.status,
          trial: Boolean(subscription?.trial) && !trialElapsed,
        })}
      />
    </div>
  );
}
