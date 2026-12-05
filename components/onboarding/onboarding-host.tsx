"use client";

import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Rocket } from "lucide-react";
import { OnboardingTourRunner } from "@/components/onboarding/tour-runner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { trackOnboarding, useOnboarding } from "@/lib/hooks/use-onboarding";

/**
 * Smart onboarding entry points inside the dashboard shell: the first-run welcome popup (new,
 * unconfigured workspaces only, owners/admins only) and the tour runner. Renders nothing when
 * onboarding is disabled for the workspace.
 */
export function OnboardingHost() {
  const router = useRouter();
  const pathname = usePathname();
  const { state, saveWelcome } = useOnboarding();
  const [closed, setClosed] = useState(false);

  if (!state) return null;
  const open = state.showWelcome && !closed && pathname === "/dashboard";

  return (
    <>
      <OnboardingTourRunner />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) setClosed(true);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-rose-100 text-brand">
              <Rocket className="size-5" aria-hidden />
            </div>
            <DialogTitle>Welcome to PostBus</DialogTitle>
            <DialogDescription>
              Answer six quick questions and we will build a setup plan for your India Post shipping. It takes about a
              minute.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={saveWelcome.isPending}
              onClick={() => {
                setClosed(true);
                saveWelcome.mutate({ dismissed: true });
              }}
            >
              Don&apos;t show again
            </Button>
            <Button
              type="button"
              onClick={() => {
                trackOnboarding("onboarding_welcome_viewed", { source: "popup" });
                setClosed(true);
                router.push("/onboarding/welcome");
              }}
            >
              Let&apos;s get started
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
