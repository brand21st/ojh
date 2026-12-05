"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Logo } from "@/components/layout/logo";
import { DemoSandbox } from "@/components/onboarding/demo-sandbox";
import { buttonVariants } from "@/components/ui/button";
import { useOnboarding } from "@/lib/hooks/use-onboarding";

export default function OnboardingDemoPage() {
  const router = useRouter();
  const { state, isLoading } = useOnboarding();
  const disabled = !isLoading && !state;

  useEffect(() => {
    if (disabled) router.replace("/dashboard");
  }, [disabled, router]);

  return (
    <div className="min-h-screen bg-surface">
      <header className="flex items-center justify-between border-b border-border bg-white px-4 py-3 sm:px-6 dark:bg-card">
        <Logo href="/dashboard" />
        <Link href="/onboarding" className={buttonVariants({ size: "sm", variant: "secondary" })}>
          Exit demo
        </Link>
      </header>
      <main id="main-content" className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
        <h1 className="mb-6 text-2xl font-semibold tracking-tight text-ink">Try PostBus with demo orders</h1>
        {state ? <DemoSandbox /> : <div className="h-64" aria-busy="true" />}
      </main>
    </div>
  );
}
