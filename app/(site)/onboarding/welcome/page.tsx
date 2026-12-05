"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Logo } from "@/components/layout/logo";
import { WelcomeWizard } from "@/components/onboarding/welcome-wizard";
import { useMe } from "@/lib/hooks/use-me";
import { useOnboarding } from "@/lib/hooks/use-onboarding";

export default function OnboardingWelcomePage() {
  const router = useRouter();
  const me = useMe();
  const { state, isLoading } = useOnboarding();
  const name = me.data?.user.fullName?.split(" ")[0];
  // Only owners/admins answer; everyone else and disabled workspaces go back.
  const leave = !me.isLoading && (!me.data?.organization || (!isLoading && (!state || !state.canManage)));

  useEffect(() => {
    if (leave) router.replace(me.data?.organization ? "/onboarding" : "/dashboard");
  }, [leave, me.data?.organization, router]);

  return (
    <div className="flex min-h-screen flex-col bg-surface">
      <div className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-[560px]">
          <div className="mb-8 flex justify-center">
            <Logo href="/dashboard" />
          </div>
          <div className="rounded-3xl border border-border bg-white p-7 shadow-[0_1px_2px_rgb(9_9_11/0.05),0_12px_40px_rgb(9_9_11/0.08)] sm:p-8 dark:bg-card">
            <h1 className="text-2xl font-semibold tracking-tight text-ink">
              {name ? `Welcome to PostBus, ${name}` : "Welcome to PostBus"}
            </h1>
            <p className="mt-1.5 mb-6 text-sm text-muted">
              A few quick questions so we can set up India Post shipping the right way for your business.
            </p>
            {state?.canManage ? <WelcomeWizard /> : <div className="h-40" aria-busy="true" />}
          </div>
        </div>
      </div>
    </div>
  );
}
