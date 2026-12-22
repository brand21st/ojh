"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { trackOnboarding, useOnboarding } from "@/lib/hooks/use-onboarding";
import { cn } from "@/lib/utils";
import { WELCOME_OPTIONS, type WelcomeAnswers } from "@/modules/onboarding/steps";

type Key = keyof WelcomeAnswers;

const QUESTIONS: Array<{ key: Key; title: string; help?: string; labels: Record<string, string> }> = [
  {
    key: "hasIndiaPostContract",
    title: "Do you have an India Post business contract?",
    help: "A contract gives you a Customer ID and bulk rates. PostBus books with your own contract.",
    labels: { yes: "Yes, I have one", no: "Not yet", unsure: "I'm not sure" },
  },
  {
    key: "hasApiCredentials",
    title: "Do you have India Post API credentials?",
    help: "An API username and password issued with your contract, separate from the India Post website login.",
    labels: { yes: "Yes", no: "No", unsure: "I'm not sure" },
  },
  {
    key: "businessType",
    title: "What best describes your business?",
    labels: {
      d2c_brand: "My own brand (D2C)",
      reseller: "Reseller",
      marketplace_seller: "Marketplace seller",
      offline_store: "Shop that also ships",
      other: "Something else",
    },
  },
  {
    key: "monthlyVolume",
    title: "How many parcels do you ship a month?",
    labels: { lt_100: "Under 100", "100_500": "100 – 500", "500_2000": "500 – 2,000", gt_2000: "More than 2,000" },
  },
  {
    key: "salesChannel",
    title: "Where do most of your orders come from?",
    labels: {
      shopify: "Shopify",
      woocommerce: "WooCommerce",
      website_other: "Another website",
      whatsapp_instagram: "WhatsApp / Instagram",
      offline: "Phone or walk-in",
    },
  },
  {
    key: "preferredLanguage",
    title: "Which language do you prefer for tutorials?",
    help: "Videos fall back to English when your language is not ready yet.",
    labels: { en: "English", ml: "മലയാളം (Malayalam)", hi: "हिन्दी (Hindi)", ta: "தமிழ் (Tamil)" },
  },
];

export function personalisedPlan(answers: Partial<WelcomeAnswers>) {
  if (answers.hasIndiaPostContract !== "yes") {
    return {
      title: "First, get an India Post business contract",
      body: "Visit your nearest Head Post Office or the India Post Business Development cell and ask for a bulk customer (BNPL) contract for Speed Post or Registered Parcel. Meanwhile you can explore PostBus with demo data.",
    };
  }
  if (answers.hasApiCredentials !== "yes") {
    return {
      title: "Next, request your API credentials",
      body: "Ask the post office that issued your contract for India Post API access. You will get an API username and password. Add your address and barcode series in PostBus while you wait.",
    };
  }
  return {
    title: "You're ready to connect India Post",
    body: "Add your API login, Customer ID, contract and barcode series. Most merchants book their first parcel the same day.",
  };
}

export function WelcomeWizard() {
  const router = useRouter();
  const { saveWelcome } = useOnboarding();
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Partial<WelcomeAnswers>>({});
  const onPlan = index === QUESTIONS.length;
  const question = QUESTIONS[index];
  const plan = personalisedPlan(answers);

  async function finish(dismissed: boolean) {
    try {
      await saveWelcome.mutateAsync(dismissed ? { dismissed: true } : (answers as WelcomeAnswers));
      router.replace("/onboarding");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save your answers.");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between text-xs text-muted">
        <span>{onPlan ? "Your plan" : `Question ${index + 1} of ${QUESTIONS.length}`}</span>
        <button type="button" className="font-medium hover:text-ink" onClick={() => finish(true)} disabled={saveWelcome.isPending}>
          Skip for now
        </button>
      </div>

      {!onPlan && question ? (
        <fieldset className="space-y-3">
          <legend className="text-lg font-semibold text-ink">{question.title}</legend>
          {question.help ? <p className="text-sm text-muted">{question.help}</p> : null}
          <div className="grid gap-2 pt-1 sm:grid-cols-2">
            {(WELCOME_OPTIONS[question.key] as readonly string[]).map((option) => {
              const selected = answers[question.key] === option;
              return (
                <button
                  key={option}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setAnswers((a) => ({ ...a, [question.key]: option }));
                    if (index === 0) trackOnboarding("onboarding_welcome_viewed", { source: "wizard" });
                    setIndex((i) => i + 1);
                  }}
                  className={cn(
                    "flex items-center justify-between rounded-xl border px-4 py-3 text-left text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                    selected ? "border-brand bg-rose-50 text-ink dark:bg-brand/10" : "border-border hover:border-zinc-300"
                  )}
                >
                  {question.labels[option] ?? option}
                  {selected ? <Check className="size-4 text-brand" aria-hidden /> : null}
                </button>
              );
            })}
          </div>
        </fieldset>
      ) : (
        <div className="space-y-3 rounded-2xl border border-border bg-surface-soft/50 p-5">
          <h2 className="text-lg font-semibold text-ink">{plan.title}</h2>
          <p className="text-sm text-muted">{plan.body}</p>
        </div>
      )}

      <div className="flex items-center justify-between">
        <Button type="button" variant="ghost" size="sm" onClick={() => setIndex((i) => Math.max(0, i - 1))} disabled={index === 0}>
          <ArrowLeft /> Back
        </Button>
        {onPlan ? (
          <Button type="button" onClick={() => finish(false)} disabled={saveWelcome.isPending}>
            {saveWelcome.isPending ? "Saving…" : "Start setup"} <ArrowRight />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
