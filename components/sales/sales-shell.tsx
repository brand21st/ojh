"use client";

import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { BarChart3, Building2, Handshake, UserPlus } from "lucide-react";
import { AdminAccountMenu } from "@/components/admin/account-menu";
import { useAdminSession } from "@/components/admin/admin-session";
import { Logo } from "@/components/layout/logo";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, isConfirmedSessionLoss, isTransientApiAuthError } from "@/lib/hooks/use-api";
import { SALES_AREA_NAV } from "@/lib/admin/staff-access";
import { cn } from "@/lib/utils";

const ICONS = {
  "/sales": BarChart3,
  "/sales/accounts": Building2,
  "/sales/signups": UserPlus,
  "/sales/affiliates": Handshake,
} as const;

function isActive(pathname: string, href: string) {
  if (href === "/sales") return pathname === "/sales" || pathname.startsWith("/sales/leads");
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Separate workspace for the Sales & Marketing team. Super Admins can open it too. */
export function SalesShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname() ?? "/sales";
  const session = useAdminSession();

  useEffect(() => {
    if (isConfirmedSessionLoss(session.error)) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [pathname, router, session.error]);

  if (session.isLoading) {
    return (
      <div className="min-h-screen bg-surface">
        <div className="h-14 border-b border-border bg-card" />
        <div className="mx-auto max-w-7xl p-6">
          <Skeleton className="h-10 w-64" />
        </div>
      </div>
    );
  }

  if (isTransientApiAuthError(session.error)) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-surface px-6">
        <p className="text-sm text-muted">Connection issue. Retrying your session without signing you out…</p>
        {session.isFetching ? null : (
          <button type="button" className="rounded-md border border-border px-3 py-1 text-sm text-ink" onClick={() => void session.refetch()}>
            Retry
          </button>
        )}
      </div>
    );
  }

  if (session.error instanceof ApiError && session.error.status === 403) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface px-6">
        <div className="max-w-md text-center">
          <h1 className="text-2xl font-semibold text-ink">Not found</h1>
          <p className="mt-2 text-sm text-muted">This page does not exist.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-surface">
      <header className="sticky top-0 z-30 border-b border-border bg-card">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-3 sm:px-5">
          <Logo href="/sales" className="[&_img]:h-7 [&_img]:sm:h-8" />
          <span className="hidden rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-brand-dark sm:inline">
            Sales
          </span>
          <nav aria-label="Sales" className="ml-2 flex min-w-0 flex-1 gap-1 overflow-x-auto">
            {SALES_AREA_NAV.map((item) => {
              const Icon = ICONS[item.href];
              const active = isActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium transition-colors",
                    active ? "bg-rose-100 text-brand-dark" : "text-muted hover:bg-surface-soft hover:text-foreground"
                  )}
                >
                  <Icon className="size-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
          {session.data?.role === "super" ? (
            <Link href="/admin" className="hidden text-xs text-muted hover:text-foreground md:inline">
              Super Admin
            </Link>
          ) : null}
          <AdminAccountMenu compact />
        </div>
      </header>
      <main className="mx-auto min-w-0 max-w-7xl px-4 py-5 sm:px-5 lg:py-6">{children}</main>
    </div>
  );
}
