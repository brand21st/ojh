"use client";

import { useRef } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { trackOnboarding } from "@/lib/hooks/use-onboarding";

/** Self-hosted (public/videos), so they play under the app's `default-src 'self'` CSP. */
export const WELCOME_VIDEO_SRC = "/videos/postbus-welcome.mp4";
export const WELCOME_VIDEO_POSTER = "/videos/postbus-welcome-poster.webp";
export const INDIA_POST_SETUP_VIDEO_SRC = "/videos/postbus-india-post-setup.mp4";
export const INDIA_POST_SETUP_VIDEO_POSTER = "/videos/postbus-india-post-setup-poster.webp";
export const CONTRACT_SETUP_VIDEO_SRC = "/videos/postbus-contract-setup.mp4";
export const CONTRACT_SETUP_VIDEO_POSTER = "/videos/postbus-contract-setup-poster.webp";

/**
 * A Getting Started video. English captions are burned into the videos, so they read with the
 * sound off and need no caption track.
 */
function OnboardingVideoCard({
  title,
  description,
  src,
  poster,
  label,
  tutorialId,
}: {
  title: string;
  description: string;
  src: string;
  poster: string;
  label: string;
  tutorialId: string;
}) {
  const tracked = useRef(false);

  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="overflow-hidden rounded-xl border border-border bg-black">
          <video
            className="aspect-video w-full"
            src={src}
            poster={poster}
            controls
            playsInline
            preload="metadata"
            aria-label={label}
            onPlay={() => {
              if (tracked.current) return;
              tracked.current = true;
              trackOnboarding("onboarding_tutorial_played", { tutorial_id: tutorialId, source: "getting_started" });
            }}
          />
        </div>
      </CardContent>
    </Card>
  );
}

/** The 59 s "Welcome to PostBus" introduction at the top of Getting Started. */
export function WelcomeVideoCard() {
  return (
    <OnboardingVideoCard
      title="Welcome to PostBus"
      description="A one-minute tour of what PostBus does and what to set up first."
      src={WELCOME_VIDEO_SRC}
      poster={WELCOME_VIDEO_POSTER}
      label="Welcome to PostBus introduction video"
      tutorialId="welcome_video"
    />
  );
}

/** Tutorial 02 (81 s): connect India Post with the Customer ID and password, then add Contract IDs. */
export function IndiaPostSetupVideoCard() {
  return (
    <OnboardingVideoCard
      title="Step 2: Connect your India Post account"
      description="See where to enter your Customer ID, password and Contract IDs, and what to do if the login fails."
      src={INDIA_POST_SETUP_VIDEO_SRC}
      poster={INDIA_POST_SETUP_VIDEO_POSTER}
      label="How to connect your India Post account tutorial video"
      tutorialId="india_post_setup_video"
    />
  );
}

/** Tutorial 03 (74 s): where the Customer ID and each service's Contract ID go, and how they save. */
export function ContractSetupVideoCard() {
  return (
    <OnboardingVideoCard
      title="Step 3: Add your Customer ID and Contract ID"
      description="See what each ID is, where to find it, and how to add a Contract ID for each service you ship."
      src={CONTRACT_SETUP_VIDEO_SRC}
      poster={CONTRACT_SETUP_VIDEO_POSTER}
      label="How to add your India Post Customer ID and Contract ID tutorial video"
      tutorialId="contract_setup_video"
    />
  );
}
