"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { PartyPopper, PlayCircle } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/dashboard/page-header";
import { STEP_META } from "@/components/onboarding/step-meta";
import { OnboardingStepRow } from "@/components/onboarding/step-row";
import { OnboardingSupportCard } from "@/components/onboarding/support-card";
import { requestTour } from "@/components/onboarding/tour-runner";
import { TutorialSlot } from "@/components/onboarding/tutorial-slot";
import {
  AddressSetupVideoCard,
  AwbSetupVideoCard,
  ContractSetupVideoCard,
  IndiaPostSetupVideoCard,
  ShopifySetupVideoCard,
  WelcomeVideoCard,
} from "@/components/onboarding/welcome-video";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useOnboarding, useStepTutorials } from "@/lib/hooks/use-onboarding";
import { ONBOARDING_LANGUAGES, type OnboardingLanguage, type OverrideStatus, type StepKey } from "@/modules/onboarding/steps";
import { TUTORIAL_LANGUAGE_LABELS } from "@/modules/tutorials/localization";

export function GettingStarted() {
  const router = useRouter();
  const { state, isLoading, setStep, setPreferences } = useOnboarding();
  const tutorials = useStepTutorials(state?.preferredLanguage ?? "en", Boolean(state));

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (!state) return null;

  // The India Post tutorial stays until both India Post steps it covers are done.
  const indiaPostConnected = (["india_post_credentials", "contract_ids"] as const).every((key) => {
    const status = state.steps.find((step) => step.key === key)?.status;
    return status === "completed" || status === "skipped";
  });
  // The Customer ID / Contract ID tutorial stays until that step is done.
  const contractStatus = state.steps.find((step) => step.key === "contract_ids")?.status;
  const contractsDone = contractStatus === "completed" || contractStatus === "skipped";
  // The barcode (AWB) tutorial stays until a usable series is saved or the step is skipped.
  const awbStatus = state.steps.find((step) => step.key === "awb_series")?.status;
  const awbDone = awbStatus === "completed" || awbStatus === "skipped";
  // The address tutorial stays until the sender address (or a pickup office) is saved or the step is skipped.
  const addressStatus = state.steps.find((step) => step.key === "sender_address")?.status;
  const addressDone = addressStatus === "completed" || addressStatus === "skipped";
  // The Shopify tutorial stays until the store is connected or the step is skipped.
  const shopifyStatus = state.steps.find((step) => step.key === "shopify")?.status;
  const shopifyDone = shopifyStatus === "completed" || shopifyStatus === "skipped";

  const byStep = new Map<string, NonNullable<typeof tutorials.data>["tutorials"]>();
  for (const t of tutorials.data?.tutorials ?? []) {
    byStep.set(t.stepKey, [...(byStep.get(t.stepKey) ?? []), t]);
  }

  function override(key: StepKey, status: OverrideStatus | null) {
    setStep.mutate(
      { key, status },
      {
        onSuccess: () => {
          if (status === "needs_assistance") toast.success("Marked as needing help. Our team can see it and will reach out.");
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : "Could not update the step."),
      }
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Getting started"
        description="Finish these steps to book your first India Post parcel. Steps tick themselves off as you set things up."
        actions={
          state.canManage && !state.welcomeCompletedAt ? (
            <Link href="/onboarding/welcome" className={buttonVariants({ size: "sm", variant: "secondary" })}>
              Answer welcome questions
            </Link>
          ) : null
        }
      />

      {state.activated ? (
        <Card className="border-emerald-200 bg-emerald-50/60 dark:bg-emerald-500/5">
          <CardContent className="flex items-center gap-3 py-4 text-sm">
            <PartyPopper className="size-5 text-emerald-600" aria-hidden />
            Setup complete: your workspace has booked with India Post. The remaining steps are optional.
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-6">
          {state.activated ? null : <WelcomeVideoCard />}
          {indiaPostConnected ? null : <IndiaPostSetupVideoCard />}
          {contractsDone ? null : <ContractSetupVideoCard />}
          {awbDone ? null : <AwbSetupVideoCard />}
          {addressDone ? null : <AddressSetupVideoCard />}
          {shopifyDone ? null : <ShopifySetupVideoCard />}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Your setup checklist</CardTitle>
              <CardDescription>{state.progress}% complete</CardDescription>
              <div
                className="h-2 w-full overflow-hidden rounded-full bg-surface-soft"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={state.progress}
                aria-label="Setup progress"
              >
                <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${state.progress}%` }} />
              </div>
            </CardHeader>
            <CardContent>
              <ol className="space-y-3">
                {state.steps.map((step, index) => {
                  const meta = STEP_META[step.key];
                  const stepTutorials = byStep.get(step.key) ?? [];
                  return (
                    <li key={step.key} className="space-y-2">
                      <OnboardingStepRow
                        step={step}
                        index={index}
                        canManage={state.canManage}
                        busy={setStep.isPending}
                        onOverride={(status) => override(step.key, status)}
                        onTour={meta.tourId ? () => requestTour(meta.tourId!, (href) => router.push(href)) : undefined}
                      />
                      {step.status !== "completed" && stepTutorials.length > 0 ? (
                        <div className="ml-8 grid gap-2 sm:grid-cols-2">
                          {stepTutorials.slice(0, 2).map((t) => (
                            <TutorialSlot key={t.id} tutorial={t} />
                          ))}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <OnboardingSupportCard />

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <PlayCircle className="size-4 text-brand" aria-hidden /> Try it with demo data
              </CardTitle>
              <CardDescription>
                Walk through booking and printing with sample orders. Nothing is sent to India Post and no barcode is used.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Link href="/onboarding/demo" className={buttonVariants({ size: "sm", variant: "secondary" })}>
                Open demo
              </Link>
            </CardContent>
          </Card>

          {state.canManage ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Preferences</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="onboarding-language">Tutorial language</Label>
                  <Select
                    value={state.preferredLanguage}
                    onValueChange={(value) => setPreferences.mutate({ preferredLanguage: value as OnboardingLanguage })}
                  >
                    <SelectTrigger id="onboarding-language">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ONBOARDING_LANGUAGES.map((lang) => (
                        <SelectItem key={lang} value={lang}>
                          {TUTORIAL_LANGUAGE_LABELS[lang]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-start justify-between gap-3">
                  <Label htmlFor="onboarding-whatsapp" className="text-sm font-normal leading-snug">
                    Send me setup reminders on WhatsApp
                  </Label>
                  <Switch
                    id="onboarding-whatsapp"
                    checked={!state.whatsappOptOut}
                    onCheckedChange={(on) => setPreferences.mutate({ whatsappOptOut: !on })}
                  />
                </div>
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
