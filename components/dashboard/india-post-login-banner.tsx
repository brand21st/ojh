"use client";

import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { INDIA_POST_INTEGRATION_HREF } from "@/lib/dashboard/india-post-onboarding";

/** Shown on every dashboard page, except the India Post page, while India Post refuses the saved login. */
export function IndiaPostLoginBanner({ canLogIn }: { canLogIn: boolean }) {
  return (
    <div
      role="status"
      className="mb-4 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-900 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">
        <strong className="font-semibold">Please log in to India Post again</strong> to keep booking parcels.{" "}
        {canLogIn ? (
          <Link href={INDIA_POST_INTEGRATION_HREF} className="font-semibold underline underline-offset-2">
            Log in again
          </Link>
        ) : (
          "Ask your workspace owner or admin to do this."
        )}
      </p>
    </div>
  );
}
