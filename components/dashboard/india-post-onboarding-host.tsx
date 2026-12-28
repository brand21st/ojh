"use client";

import { IndiaPostConnectBanner } from "@/components/dashboard/india-post-connect-banner";
import { IndiaPostLoginBanner } from "@/components/dashboard/india-post-login-banner";
import { IndiaPostOnboardingDialog } from "@/components/dashboard/india-post-onboarding-dialog";
import { OnboardingHost } from "@/components/onboarding/onboarding-host";
import { useIndiaPostOnboarding } from "@/lib/hooks/use-india-post-onboarding";
import { useOnboarding } from "@/lib/hooks/use-onboarding";

export function IndiaPostOnboardingHost() {
  const { showModal, showBanner, showLoginBanner, canLogIn, dismiss } = useIndiaPostOnboarding();
  // Smart onboarding replaces the India Post first-run dialog so nobody sees two popups.
  // Hold the old dialog until we know whether smart onboarding is on for this workspace.
  const onboarding = useOnboarding();
  const smartOnboarding = Boolean(onboarding.state) || onboarding.isLoading;

  return (
    <>
      {showLoginBanner ? (
        <IndiaPostLoginBanner canLogIn={canLogIn} />
      ) : showBanner ? (
        <IndiaPostConnectBanner />
      ) : null}
      <IndiaPostOnboardingDialog open={showModal && !smartOnboarding} onDismiss={dismiss} />
      <OnboardingHost />
    </>
  );
}
