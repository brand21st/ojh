"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import type { OnboardingState } from "@/modules/onboarding/service";
import type { OnboardingLanguage, OverrideStatus, StepKey, WelcomeAnswers } from "@/modules/onboarding/steps";
import type { StepTutorial } from "@/modules/tutorials/localization";

export const ONBOARDING_QUERY_KEY = ["onboarding"] as const;

/** null when smart onboarding is off for this workspace (the API answers 404). */
async function fetchOnboarding(): Promise<OnboardingState | null> {
  try {
    return await api<OnboardingState>("/api/v1/onboarding");
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export function useOnboarding() {
  const me = useMe();
  const hasOrg = Boolean(me.data?.organization);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ONBOARDING_QUERY_KEY,
    queryFn: fetchOnboarding,
    enabled: hasOrg,
    retry: false,
    staleTime: 30_000,
  });

  const setState = (state: OnboardingState) => client.setQueryData(ONBOARDING_QUERY_KEY, state);

  const saveWelcome = useMutation({
    mutationFn: (body: WelcomeAnswers | { dismissed: true }) =>
      api<OnboardingState>("/api/v1/onboarding/welcome", { method: "POST", body: JSON.stringify(body) }),
    onSuccess: setState,
  });

  const setStep = useMutation({
    mutationFn: (input: { key: StepKey; status: OverrideStatus | null; note?: string | null }) =>
      api<OnboardingState>(`/api/v1/onboarding/steps/${input.key}`, {
        method: "PATCH",
        body: JSON.stringify({ status: input.status, note: input.note ?? null }),
      }),
    onSuccess: setState,
  });

  const setPreferences = useMutation({
    mutationFn: (body: { demoMode?: boolean; whatsappOptOut?: boolean; preferredLanguage?: OnboardingLanguage }) =>
      api<OnboardingState>("/api/v1/onboarding/preferences", { method: "PATCH", body: JSON.stringify(body) }),
    onSuccess: setState,
  });

  return {
    state: query.data ?? null,
    isLoading: hasOrg && query.isPending,
    error: query.error,
    refetch: query.refetch,
    saveWelcome,
    setStep,
    setPreferences,
  };
}

export function useStepTutorials(language: OnboardingLanguage, enabled: boolean) {
  return useQuery({
    queryKey: ["onboarding", "tutorials", language],
    queryFn: () => api<{ tutorials: StepTutorial[] }>(`/api/v1/onboarding/tutorials?lang=${language}`),
    enabled,
    retry: false,
    staleTime: 5 * 60_000,
  });
}

/** Fire-and-forget telemetry. Allowed events and props are enforced on the server. */
export function trackOnboarding(event: string, props: Record<string, string | number | boolean> = {}) {
  void api("/api/v1/onboarding/events", { method: "POST", body: JSON.stringify({ event, props }) }).catch(() => {});
}
