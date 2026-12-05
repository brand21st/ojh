"use client";

import { useState } from "react";
import { PlayCircle, Video } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { trackOnboarding } from "@/lib/hooks/use-onboarding";
import { cn } from "@/lib/utils";
import { TUTORIAL_LANGUAGE_LABELS, type StepTutorial } from "@/modules/tutorials/localization";

/**
 * One tutorial for an onboarding step. With no playable video in any language it shows a text
 * card instead, so the merchant never sees an empty or broken player.
 */
export function TutorialSlot({ tutorial }: { tutorial: StepTutorial }) {
  const [open, setOpen] = useState(false);
  const video = tutorial.video;

  if (!video) {
    return (
      <div className="flex gap-3 rounded-xl border border-dashed border-border p-3 text-sm">
        <Video className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
        <div>
          <p className="font-medium text-ink">{tutorial.title}</p>
          <p className="text-muted">{tutorial.description || "The video for this step is coming soon."}</p>
        </div>
      </div>
    );
  }

  const portrait = video.provider === "instagram";
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          trackOnboarding("onboarding_tutorial_played", { tutorial_id: tutorial.id, language: tutorial.language });
        }}
        className="group flex w-full items-center gap-3 rounded-xl border border-border p-2 text-left transition hover:border-brand/40 hover:bg-surface-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
      >
        <span className="relative flex h-14 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-900">
          {video.thumbnailUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- remote provider thumbnails, same as TutorialThumbnail
            <img src={video.thumbnailUrl} alt="" className="h-full w-full object-cover opacity-80" loading="lazy" />
          ) : null}
          <PlayCircle className="absolute size-6 text-white" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-ink">{tutorial.title}</span>
          <span className="mt-1 flex flex-wrap gap-1">
            <Badge variant="outline">{TUTORIAL_LANGUAGE_LABELS[tutorial.language]}</Badge>
            {tutorial.fellBack ? <Badge variant="default">Not yet in your language</Badge> : null}
          </span>
        </span>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl gap-4 p-0 sm:p-0">
          <div className={cn("overflow-hidden rounded-t-2xl bg-black", portrait ? "flex max-h-[70vh] justify-center" : "aspect-video")}>
            {open ? (
              <iframe
                title={tutorial.title}
                src={video.embedUrl}
                className={portrait ? "h-[min(70vh,700px)] w-[min(100%,394px)]" : "h-full w-full"}
                allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                allowFullScreen
              />
            ) : null}
          </div>
          <div className="px-6 pb-6">
            <DialogHeader className="pr-8">
              <DialogTitle>{tutorial.title}</DialogTitle>
              <DialogDescription className={tutorial.description ? "text-left" : "sr-only"}>
                {tutorial.description || "Tutorial video"}
              </DialogDescription>
            </DialogHeader>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
