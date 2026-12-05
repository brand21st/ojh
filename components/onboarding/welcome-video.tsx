"use client";

import { useRef } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { trackOnboarding } from "@/lib/hooks/use-onboarding";

/** Self-hosted (public/videos), so it plays under the app's `default-src 'self'` CSP. */
export const WELCOME_VIDEO_SRC = "/videos/postbus-welcome.mp4";
export const WELCOME_VIDEO_POSTER = "/videos/postbus-welcome-poster.webp";

/**
 * The 59 s "Welcome to PostBus" introduction at the top of Getting Started. English captions are
 * burned into the video, so it reads with the sound off and needs no caption track.
 */
export function WelcomeVideoCard() {
  const tracked = useRef(false);

  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle className="text-base">Welcome to PostBus</CardTitle>
        <CardDescription>A one-minute tour of what PostBus does and what to set up first.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="overflow-hidden rounded-xl border border-border bg-black">
          <video
            className="aspect-video w-full"
            src={WELCOME_VIDEO_SRC}
            poster={WELCOME_VIDEO_POSTER}
            controls
            playsInline
            preload="metadata"
            aria-label="Welcome to PostBus introduction video"
            onPlay={() => {
              if (tracked.current) return;
              tracked.current = true;
              trackOnboarding("onboarding_tutorial_played", { tutorial_id: "welcome_video", source: "getting_started" });
            }}
          />
        </div>
      </CardContent>
    </Card>
  );
}
