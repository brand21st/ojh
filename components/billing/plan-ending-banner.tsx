"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarClock, X } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { indiaDay, planEndingCopy } from "@/modules/billing/plan-ending";
import type { MeResponse } from "@/types/api";

const DISMISS_KEY = "postbus.plan-ending-hidden";

function readHidden() {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

/** Reminds people who can pay that a plan paid once is about to end. Hiding it lasts until tomorrow. */
export function PlanEndingBanner({ me, now }: { me: MeResponse; now: number }) {
  const pathname = usePathname();
  const [hidden, setHidden] = useState(readHidden);
  const copy = planEndingCopy({ planName: me.subscription?.planName, ending: me.subscription?.planEnding, now });
  if (!copy || !me.permissions?.includes("org.billing") || pathname.startsWith("/dashboard/billing")) return null;
  const today = `${me.organization?.id}:${indiaDay(now)}`;
  if (hidden === today) return null;

  return (
    <div
      role="status"
      className={cn(
        "mb-4 flex items-start gap-3 rounded-xl border px-3 py-2.5 text-sm",
        copy.urgent
          ? "border-red-200 bg-red-50 text-red-900 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
          : "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200"
      )}
    >
      <CalendarClock className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <p className="min-w-0">
          <strong className="font-semibold">{copy.title}</strong> {copy.message}
        </p>
        <Link
          href="/dashboard/billing#plans"
          prefetch={false}
          className={cn(buttonVariants({ variant: "primary", size: "xs" }), "shrink-0")}
        >
          {copy.ctaLabel}
        </Link>
      </div>
      <button
        type="button"
        aria-label="Hide until tomorrow"
        title="Hide until tomorrow"
        className="shrink-0 rounded-md p-0.5 opacity-70 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        onClick={() => {
          try {
            window.localStorage.setItem(DISMISS_KEY, today);
          } catch {
            // It stays hidden until the page is reloaded.
          }
          setHidden(today);
        }}
      >
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}
