import { Defined } from "@/components/instagram/defined";
import { MEANING } from "@/components/instagram/results";
import { formatNumber } from "@/lib/format";
import type { Funnel } from "@/modules/instagram/analytics";

/** Null when there is nothing to take a share of. Never rounds to "0%" or "100%" what is not. */
function share(part: number, whole: number): string | null {
  if (!whole) return null;
  const percent = (part / whole) * 100;
  if (percent > 0 && percent < 1) return "less than 1%";
  return `${percent < 100 ? Math.min(99, Math.round(percent)) : 100}%`;
}

/** DMed, Answered, Tapped, Ordered. All four count people, and each bar is a part of the people DMed. */
export function FunnelSteps({ funnel }: { funnel: Funnel }) {
  const { dmed, answered, tapped, ordered, notConfirmed } = funnel;
  const steps = [
    { label: "DMed", meaning: MEANING.dmed, value: dmed, share: null },
    { label: "Answered", meaning: MEANING.answered, value: answered, share: share(answered, dmed), of: "of those DMed" },
    { label: "Tapped", meaning: MEANING.tapped, value: tapped, share: share(tapped, dmed), of: "of those DMed" },
    { label: "Ordered", meaning: MEANING.ordered, value: ordered, share: share(ordered, tapped), of: "of those who tapped" },
  ];
  return (
    <div className="space-y-4">
      <ol className="space-y-4">
        {steps.map((step) => (
          <li key={step.label}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-sm text-muted">
                <Defined label={step.label} meaning={step.meaning} />
              </span>
              <span className="text-lg font-semibold tabular-nums text-ink">{formatNumber(step.value)}</span>
            </div>
            <div aria-hidden className="mt-1 h-2.5 overflow-hidden rounded-r bg-surface-soft">
              <div className="h-full rounded-r bg-brand" style={{ width: dmed ? `${Math.max((step.value / dmed) * 100, step.value ? 1 : 0)}%` : 0 }} />
            </div>
            {step.share ? (
              <p className="mt-1 text-xs text-muted">
                {step.share} {step.of}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
      {notConfirmed ? (
        <p className="text-xs text-muted">
          <span className="font-medium text-foreground">{formatNumber(notConfirmed)} not confirmed.</span> Instagram did not say whether these DMs arrived, so
          these people are not counted as DMed. PostBus does not send them again, so that nobody gets a DM twice.
        </p>
      ) : null}
    </div>
  );
}
