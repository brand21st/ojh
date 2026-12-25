"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AutopayButton } from "@/components/billing/autopay-button";
import type { AutopayInfo } from "@/components/billing/autopay-card";
import type { PublicPlan } from "@/components/billing/plan-picker";
import { Logo } from "@/components/layout/logo";
import { buttonVariants } from "@/components/ui/button";
import { formatDate, formatPaise } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { cn } from "@/lib/utils";

type Billing = {
  autopay?: AutopayInfo;
  subscription?: { status?: string; trialEnd?: string | null; coverageEnded?: boolean } | null;
};

/** Shown once after signup, to the owner only. Skipping keeps the full free trial. */
export function AutopayOffer() {
  const router = useRouter();
  const [chosen, setChosen] = useState<string | null>(null);
  // Loading the session creates a new customer's workspace, so billing has to wait for it.
  const me = useMe();
  const ready = Boolean(me.data?.organization);
  const billing = useQuery({
    queryKey: ["billing", "subscription"],
    queryFn: () => api<Billing>("/api/v1/billing/subscription"),
    enabled: ready,
  });
  const plans = useQuery({
    queryKey: ["billing", "plans"],
    queryFn: () => api<{ plans: PublicPlan[] }>("/api/v1/billing/plans"),
    enabled: ready,
  });

  const { autopay, subscription } = billing.data ?? {};
  const offer = Boolean(autopay?.available && !autopay.on && subscription?.status === "TRIAL" && !subscription.coverageEnded);
  // Any problem here must not stand between a new customer and their trial.
  const leave =
    me.isError ||
    billing.isError ||
    plans.isError ||
    (me.isSuccess && (!ready || me.data.role !== "OWNER")) ||
    (billing.isSuccess && !offer) ||
    (plans.isSuccess && !plans.data.plans.length);

  useEffect(() => {
    if (leave) router.replace("/dashboard");
  }, [leave, router]);

  if (leave || !billing.data || !plans.data) return <div className="min-h-screen bg-surface" aria-busy="true" />;

  const list = plans.data.plans;
  const plan = list.find((item) => item.id === chosen) ?? list.find((item) => item.slug === "pro") ?? list[0];
  const trialEnd = formatDate(subscription?.trialEnd);

  return (
    <div className="flex min-h-screen flex-col bg-surface">
      <main id="main-content" className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-[520px]">
          <div className="mb-8 flex justify-center">
            <Logo href="/dashboard" />
          </div>
          <div className="rounded-3xl border border-border bg-white p-7 shadow-[0_1px_2px_rgb(9_9_11/0.05),0_12px_40px_rgb(9_9_11/0.08)] sm:p-8 dark:bg-card">
            <h1 className="text-2xl font-semibold tracking-tight text-ink">Your free trial has started</h1>
            <p className="mt-1.5 text-sm text-muted">
              Every feature is free until {trialEnd}. Choose your plan now and PostBus keeps working after that.
            </p>

            <fieldset className="mt-6 space-y-2">
              <legend className="mb-2 text-sm font-medium text-ink">Plan after the trial</legend>
              {list.map((item) => (
                <label
                  key={item.id}
                  className={cn(
                    "flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 text-sm focus-within:ring-2 focus-within:ring-brand",
                    item.id === plan.id ? "border-brand bg-rose-50 dark:bg-brand/10" : "border-border hover:border-zinc-300"
                  )}
                >
                  <input type="radio" name="plan" className="accent-brand" checked={item.id === plan.id} onChange={() => setChosen(item.id)} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-ink">{item.name}</span>
                    <span className="block text-muted">Up to {item.monthlyOrderLimit.toLocaleString("en-IN")} orders a month</span>
                  </span>
                  <span className="font-medium text-ink">{formatPaise(item.monthlyPricePaise)}/month</span>
                </label>
              ))}
            </fieldset>

            <p className="mt-4 text-sm text-muted">
              First payment of {formatPaise(plan.monthlyPricePaise)} on {trialEnd}, then every month. Your bank may take a small
              amount now to check your account and refund it. Stop monthly payments in Billing before {trialEnd} and you pay nothing.
            </p>

            <div className="mt-6 space-y-2">
              <AutopayButton planId={plan.id} label="Continue to Razorpay" onApproved={() => router.replace("/dashboard")} />
              <Link href="/dashboard" className={cn(buttonVariants({ variant: "ghost" }), "w-full")}>
                Skip for now
              </Link>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
