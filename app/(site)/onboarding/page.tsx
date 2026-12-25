"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Logo } from "@/components/layout/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AFTER_SIGNUP } from "@/lib/auth/safe-next";
import { api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { useOnboarding } from "@/lib/hooks/use-onboarding";
import { GettingStarted } from "@/components/onboarding/getting-started";
import { buttonVariants } from "@/components/ui/button";
import Link from "next/link";

const schema = z.object({
  name: z.string().min(2, "Enter a workspace name."),
});

type FormValues = z.infer<typeof schema>;

export default function OnboardingPage() {
  const me = useMe();
  if (me.data?.organization) return <WorkspaceGettingStarted />;
  return <CreateWorkspace />;
}

/**
 * With a workspace: the smart onboarding Getting Started dashboard when it is enabled for this
 * workspace, otherwise straight to the dashboard (the previous behaviour).
 */
function WorkspaceGettingStarted() {
  const router = useRouter();
  const { state, isLoading, error } = useOnboarding();
  const disabled = !isLoading && (!state || Boolean(error));

  useEffect(() => {
    if (disabled) router.replace("/dashboard");
  }, [disabled, router]);

  if (!state) return <div className="min-h-screen bg-surface" aria-busy="true" />;

  return (
    <div className="min-h-screen bg-surface">
      <header className="flex items-center justify-between border-b border-border bg-white px-4 py-3 sm:px-6 dark:bg-card">
        <Logo href="/dashboard" />
        <Link href="/dashboard" className={buttonVariants({ size: "sm", variant: "secondary" })}>
          Go to dashboard
        </Link>
      </header>
      <main id="main-content" className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
        <GettingStarted />
      </main>
    </div>
  );
}

function CreateWorkspace() {
  const router = useRouter();
  const [formError, setFormError] = useState<string | null>(null);

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: "" },
  });

  async function onSubmit(values: FormValues) {
    setFormError(null);
    try {
      await api("/api/v1/organizations", {
        method: "POST",
        body: JSON.stringify({ name: values.name }),
      });
      // Sends itself on to the dashboard when autopay is not on offer.
      router.replace(AFTER_SIGNUP);
      router.refresh();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Could not create the workspace.");
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-surface">
      <div className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-[480px]">
          <div className="mb-8 flex justify-center">
            <Logo href="/" />
          </div>
          <div className="rounded-3xl border border-border bg-white p-7 shadow-[0_1px_2px_rgb(9_9_11/0.05),0_12px_40px_rgb(9_9_11/0.08)] sm:p-8 dark:bg-card">
            <h1 className="text-2xl font-semibold tracking-tight text-ink">Create your workspace</h1>
            <p className="mt-1.5 text-sm text-muted">
              This is the merchant account your orders, shipments, and billing will belong to. A
              customer tracking link is created from this name, and you can change it later.
            </p>

            <form className="mt-7 space-y-5" onSubmit={form.handleSubmit(onSubmit)}>
              <div className="space-y-2">
                <Label htmlFor="name">Workspace name</Label>
                <Input
                  id="name"
                  placeholder="Northwind Retail"
                  autoComplete="organization"
                  {...form.register("name")}
                />
                {form.formState.errors.name ? (
                  <p className="text-sm text-error">{form.formState.errors.name.message}</p>
                ) : null}
              </div>

              {formError ? <p className="text-sm text-error">{formError}</p> : null}

              <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? "Creating workspace…" : "Continue"}
              </Button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
