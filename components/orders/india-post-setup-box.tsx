"use client";

import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { indiaPostMissingSetup } from "@/lib/dashboard/india-post-missing-setup";
import { useMe } from "@/lib/hooks/use-me";
import { meCan } from "@/lib/permissions/me";
import { cn } from "@/lib/utils";
import type { IndiaPostConfig } from "@/types/api";

/** Lists the India Post setup that stops booking. It stays until everything is saved. */
export function IndiaPostSetupBox({ config }: { config?: IndiaPostConfig | null }) {
  const me = useMe();
  const missing = indiaPostMissingSetup(config);
  if (!missing || !me.data) return null;
  return (
    <section
      aria-label="India Post setup"
      className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-amber-950 sm:flex-row sm:items-center dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-100"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="min-w-0 space-y-1 text-sm">
          <h2 className="font-semibold">
            {missing.canBookSome ? "Some parcels can't be booked yet" : "Finish your India Post setup to book parcels"}
          </h2>
          <ul className="list-disc space-y-0.5 pl-4">
            {missing.items.map((item) => (
              <li key={item.key}>{item.label}</li>
            ))}
          </ul>
        </div>
      </div>
      {meCan(me.data, "integrations.manage") ? (
        <Link
          href="/dashboard/integrations/india-post"
          className={cn(buttonVariants({ size: "sm" }), "shrink-0 self-start sm:self-auto")}
        >
          Complete setup
        </Link>
      ) : (
        <p className="shrink-0 text-sm sm:max-w-56">Ask your workspace owner or admin to do this.</p>
      )}
    </section>
  );
}
