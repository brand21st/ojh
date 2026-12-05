"use client";

import Link from "next/link";
import { AlertTriangle, CheckCircle2, Circle, CircleDashed, LifeBuoy, MinusCircle } from "lucide-react";
import { STATUS_LABELS, STEP_META } from "@/components/onboarding/step-meta";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { EvaluatedStep, OverrideStatus, StepStatus } from "@/modules/onboarding/steps";

const VARIANT: Record<StepStatus, "default" | "success" | "warning" | "error" | "brand" | "outline"> = {
  not_started: "outline",
  in_progress: "warning",
  completed: "success",
  skipped: "default",
  blocked: "error",
  needs_assistance: "brand",
};

function StatusIcon({ status }: { status: StepStatus }) {
  const cls = "size-5 shrink-0";
  if (status === "completed") return <CheckCircle2 className={cn(cls, "text-emerald-600")} aria-hidden />;
  if (status === "in_progress") return <CircleDashed className={cn(cls, "text-amber-600")} aria-hidden />;
  if (status === "blocked") return <AlertTriangle className={cn(cls, "text-red-600")} aria-hidden />;
  if (status === "needs_assistance") return <LifeBuoy className={cn(cls, "text-brand")} aria-hidden />;
  if (status === "skipped") return <MinusCircle className={cn(cls, "text-muted")} aria-hidden />;
  return <Circle className={cn(cls, "text-muted")} aria-hidden />;
}

export function OnboardingStepBadge({ status }: { status: StepStatus }) {
  return <Badge variant={VARIANT[status]}>{STATUS_LABELS[status]}</Badge>;
}

export function OnboardingStepRow({
  step,
  index,
  canManage,
  busy,
  compact,
  onOverride,
  onTour,
}: {
  step: EvaluatedStep;
  index: number;
  canManage: boolean;
  busy?: boolean;
  compact?: boolean;
  onOverride?: (status: OverrideStatus | null) => void;
  onTour?: () => void;
}) {
  const meta = STEP_META[step.key];
  const done = step.status === "completed";
  const blockedHelp = step.reason ? meta.blockedHelp?.[step.reason] : undefined;
  const manual = step.source !== "auto";

  return (
    <div
      className={cn("flex gap-3 rounded-xl border border-border p-3 sm:p-4", done && "bg-surface-soft/60")}
      data-tour={`onboarding-step-${step.key}`}
    >
      <StatusIcon status={step.status} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn("text-sm font-medium text-ink", done && "text-muted line-through decoration-1")}>
            <span className="sr-only">Step {index + 1}: </span>
            {meta.title}
          </span>
          <OnboardingStepBadge status={step.status} />
        </div>
        {!compact ? <p className="text-sm text-muted">{meta.description}</p> : null}
        {blockedHelp ? <p className="text-sm text-error">{blockedHelp}</p> : null}
        {step.note ? <p className="text-xs text-muted">Note: {step.note}</p> : null}
        {!done ? (
          <div className="flex flex-wrap gap-2 pt-1">
            <Link href={meta.href} className={buttonVariants({ size: "sm" })}>
              {meta.cta}
            </Link>
            {meta.tourId && onTour && !compact ? (
              <Button size="sm" variant="secondary" type="button" onClick={onTour}>
                Show me how
              </Button>
            ) : null}
            {canManage && onOverride && !compact ? (
              manual ? (
                <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={() => onOverride(null)}>
                  Undo
                </Button>
              ) : (
                <>
                  <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={() => onOverride("skipped")}>
                    Skip
                  </Button>
                  <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={() => onOverride("needs_assistance")}>
                    I need help
                  </Button>
                </>
              )
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
