"use client";

import { AutopayButton } from "@/components/billing/autopay-button";
import { CheckoutButton } from "@/components/billing/checkout-button";
import { buttonVariants } from "@/components/ui/button";
import { formatPaise } from "@/lib/format";
import { displayPlanFeatures } from "@/modules/billing/plan-features";
import { yearlyListPricePaise, yearlySavingsPaise } from "@/modules/billing/prices";
import { cn } from "@/lib/utils";
import { Check } from "lucide-react";
import Link from "next/link";

export type PublicPlan = {
  id: string;
  slug: string;
  name: string;
  description?: string | null;
  monthlyPricePaise: number;
  yearlyPricePaise: number;
  monthlyOrderLimit: number;
  features: string[];
};

export function PlanPicker({
  plans,
  cycle,
  cta = "checkout",
  currentPlanId,
  currentPlanSlug,
  currentCycle,
  subscriptionStatus,
  coverageEnded = false,
  inclusiveLabel = false,
  autopay = "off",
  canPayNext = false,
}: {
  plans: PublicPlan[];
  cycle: "monthly" | "yearly";
  cta?: "checkout" | "register";
  currentPlanId?: string | null;
  currentPlanSlug?: string | null;
  currentCycle?: "monthly" | "yearly" | null;
  subscriptionStatus?: string | null;
  coverageEnded?: boolean;
  inclusiveLabel?: boolean;
  /** "by-hand": paid one period at a time. "offer": monthly plans can renew by themselves. "on": already approved, so nothing here may charge again. */
  autopay?: "off" | "offer" | "on" | "by-hand";
  /** The current plan ends soon, so its next period can be paid now. */
  canPayNext?: boolean;
}) {
  const hasCurrent = Boolean(currentPlanId || currentPlanSlug) && !coverageEnded;
  const currentPaise =
    plans.find((plan) => (currentPlanId ? plan.id === currentPlanId : plan.slug === currentPlanSlug))?.monthlyPricePaise ?? 0;
  const trial = (subscriptionStatus ?? "").toUpperCase() === "TRIAL" && !coverageEnded;

  return (
    <div className="grid gap-5 lg:grid-cols-3">
      {plans.map((plan) => {
        const isCurrent =
          Boolean(currentPlanId && currentPlanId === plan.id) ||
          Boolean(currentPlanSlug && currentPlanSlug === plan.slug);
        const sameCycle = !currentCycle || currentCycle === cycle;
        const paidCurrent = isCurrent && sameCycle && !trial && !coverageEnded;
        const featured = plan.slug === "pro";
        const highlight = (isCurrent && !coverageEnded) || (featured && !hasCurrent);
        const price = cycle === "yearly" ? plan.yearlyPricePaise : plan.monthlyPricePaise;
        const savings =
          cycle === "yearly"
            ? yearlyListPricePaise(plan.monthlyPricePaise) - plan.yearlyPricePaise
            : yearlySavingsPaise(plan.monthlyPricePaise);
        const featureLines = displayPlanFeatures(plan.features, plan.slug);
        return (
          <article
            key={plan.id}
            className={cn(
              "flex flex-col rounded-[28px] border bg-white p-7 card-shadow",
              highlight ? "border-brand shadow-[0_0_0_1px_rgba(225,29,72,0.15)]" : "border-border"
            )}
          >
            {isCurrent && coverageEnded ? (
              <span className="mb-4 w-fit rounded-full bg-surface-soft px-2.5 py-1 text-[11px] font-semibold text-ink">
                Renew
              </span>
            ) : isCurrent ? (
              <span className="mb-4 w-fit rounded-full bg-brand px-2.5 py-1 text-[11px] font-semibold text-white">
                Current plan
              </span>
            ) : featured ? (
              <span className="mb-4 w-fit rounded-full bg-brand/10 px-2.5 py-1 text-[11px] font-semibold text-brand">
                Popular
              </span>
            ) : (
              <span className="mb-4 h-6" />
            )}
            <h2 className="text-2xl font-semibold tracking-tight text-ink">{plan.name}</h2>
            <p className="mt-3 text-sm leading-relaxed text-muted">{plan.description}</p>
            <p className="mt-6 text-3xl font-semibold tracking-tight text-ink" data-billing-cycle={cycle} data-price-paise={price}>
              {formatPaise(price)}
              <span className="text-sm font-medium text-muted">{cycle === "yearly" ? "/year" : "/month"}</span>
            </p>
            {inclusiveLabel ? <p className="mt-1 text-xs text-muted">Inclusive of applicable GST</p> : null}
            {cycle === "yearly" ? (
              <p className="mt-1 text-xs font-medium text-brand">
                Save {formatPaise(savings)}/year · about 2 months free
              </p>
            ) : (
              <p className="mt-1 text-xs text-muted">Up to {plan.monthlyOrderLimit.toLocaleString("en-IN")} orders/month</p>
            )}
            <ul className="mt-6 space-y-3">
              {(featureLines.length
                ? featureLines
                : [`Up to ${plan.monthlyOrderLimit.toLocaleString("en-IN")} orders/month`]).map(
                (point) => (
                  <li key={point} className="flex gap-2 text-sm text-foreground">
                    <Check className="mt-0.5 size-4 shrink-0 text-brand" />
                    {point}
                  </li>
                )
              )}
            </ul>
            <div className="mt-8">
              {cta === "checkout" && autopay === "on" ? (
                <p className="text-center text-sm text-muted">{isCurrent && !trial ? "Current plan" : "Stop monthly payments to change plan"}</p>
              ) : cta === "checkout" && autopay === "offer" && cycle === "monthly" ? (
                <div className="space-y-2">
                  <AutopayButton
                    planId={plan.id}
                    label={`Choose ${plan.name}`}
                    variant={isCurrent || featured ? "primary" : "secondary"}
                  />
                  <p className="text-center text-xs text-muted">Renews every month. Stop anytime.</p>
                  {paidCurrent ? null : (
                    <CheckoutButton planId={plan.id} billingCycle="monthly" label="Pay for one month only" variant="ghost" />
                  )}
                </div>
              ) : cta === "checkout" ? (
                <CheckoutButton
                  planId={plan.id}
                  billingCycle={cycle}
                  disabled={paidCurrent && !canPayNext}
                  label={
                    paidCurrent
                      ? canPayNext
                        ? `Pay for next ${cycle === "yearly" ? "year" : "month"}`
                        : "Current plan"
                      : isCurrent && coverageEnded
                        ? `Renew ${plan.name}`
                        : isCurrent && trial
                          ? `Pay for ${plan.name}`
                          : featured
                            ? "Upgrade to Pro"
                            : `Choose ${plan.name}`
                  }
                  variant={isCurrent || featured ? "primary" : "secondary"}
                />
              ) : (
                <Link
                  href="/register"
                  className={cn(buttonVariants({ variant: featured ? "primary" : "secondary", size: "lg" }), "w-full")}
                >
                  Start Free Trial
                </Link>
              )}
              {cta === "checkout" && (autopay === "offer" || autopay === "by-hand") && hasCurrent && !trial && (!paidCurrent || canPayNext) ? (
                <p className="mt-2 text-center text-xs text-muted">
                  {cycle === "yearly" || autopay === "by-hand" ? "Paying now" : "Paying for one month now"} keeps your unused days
                  {plan.monthlyPricePaise > currentPaise ? ", adjusted to this plan's price." : "."}
                </p>
              ) : null}
            </div>
          </article>
        );
      })}
    </div>
  );
}
