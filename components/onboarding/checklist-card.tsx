"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, Rocket, X } from "lucide-react";
import { OnboardingStepRow } from "@/components/onboarding/step-row";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useMe } from "@/lib/hooks/use-me";
import { useOnboarding } from "@/lib/hooks/use-onboarding";

const DISMISS_PREFIX = "postbus.onboarding.checklist.v1:";

function subscribeNever() {
  return () => {};
}

function readDismissed(userId: string | undefined) {
  if (!userId || typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(DISMISS_PREFIX + userId) === "1";
  } catch {
    return false;
  }
}

/** Persistent "Getting started" checklist on the main dashboard. Hidden once activated. */
export function OnboardingChecklistCard() {
  const me = useMe();
  const userId = me.data?.user.id;
  const { state } = useOnboarding();
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);
  const [dismissedNow, setDismissedNow] = useState(false);
  const [expanded, setExpanded] = useState(true);

  // Once activated, regressions show on their own pages; the first-time checklist never returns.
  if (!hydrated || !state || state.activated || state.activatedAt) return null;
  if (dismissedNow || readDismissed(userId)) return null;

  const done = state.steps.filter((s) => s.status === "completed" || s.status === "skipped").length;
  const next = state.steps.filter((s) => s.status !== "completed" && s.status !== "skipped").slice(0, 3);

  function dismiss() {
    if (userId) {
      try {
        window.localStorage.setItem(DISMISS_PREFIX + userId, "1");
      } catch {
        // ignore blocked storage
      }
    }
    setDismissedNow(true);
  }

  return (
    <Card data-tour="onboarding-checklist">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            <Rocket className="size-4 text-brand" aria-hidden /> Getting started
          </CardTitle>
          <CardDescription>
            {done} of {state.steps.length} steps done. Finish setup to book your first India Post parcel.
          </CardDescription>
          <div
            className="mt-2 h-1.5 w-56 max-w-full overflow-hidden rounded-full bg-surface-soft"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={state.progress}
            aria-label="Setup progress"
          >
            <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${state.progress}%` }} />
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            aria-label={expanded ? "Collapse checklist" : "Expand checklist"}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? <ChevronUp /> : <ChevronDown />}
          </Button>
          <Button variant="ghost" size="icon-xs" type="button" aria-label="Hide checklist" onClick={dismiss}>
            <X />
          </Button>
        </div>
      </CardHeader>
      {expanded ? (
        <CardContent className="space-y-3">
          <ol className="space-y-2">
            {next.map((step) => (
              <li key={step.key}>
                <OnboardingStepRow step={step} index={state.steps.indexOf(step)} canManage={state.canManage} compact />
              </li>
            ))}
          </ol>
          <Link href="/onboarding" className={buttonVariants({ variant: "secondary", size: "sm" })}>
            See all steps
          </Link>
        </CardContent>
      ) : null}
    </Card>
  );
}
