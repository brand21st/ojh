"use client";

import { usePathname } from "next/navigation";
import { X } from "lucide-react";
import { useDragToMove } from "@/components/sidekick/use-drag-to-move";
import { AiMark } from "@/components/ui/ai-mark";
import { cn } from "@/lib/utils";

/** Pages with their own bar fixed to the bottom of the screen; the Sidekick bar sits above it. */
const PAGES_WITH_BOTTOM_BAR = ["/dashboard/orders/new", "/dashboard/labels", "/dashboard/ai-accountant/settings", "/dashboard/ai-accountant/products"];

export type SidekickBarState = "idle" | "thinking" | "ready" | "failed";

const LABEL: Record<SidekickBarState, string> = {
  idle: "Ask Sidekick",
  thinking: "Thinking…",
  ready: "Answer ready",
  failed: "Could not answer",
};

/** Moving bars while Sidekick works on an answer. */
export function ThinkingWave({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("sidekick-wave flex h-4 items-center gap-[3px]", className)}>
      {[0, 1, 2, 3, 4].map((bar) => (
        <span key={bar} className="h-full w-[3px] rounded-full bg-current" style={{ animationDelay: `${bar * 110}ms` }} />
      ))}
    </span>
  );
}

/**
 * Sidekick while closed: a small bar floating at the bottom of the page. It can be dragged
 * anywhere, or put away with its small close button. Phones use the top bar button.
 */
export function SidekickBar({
  state,
  unread,
  onOpen,
  onHide,
}: {
  state: SidekickBarState;
  unread: number;
  onOpen: () => void;
  onHide: () => void;
}) {
  const pathname = usePathname() ?? "";
  const raised = PAGES_WITH_BOTTOM_BAR.some((page) => pathname === page || pathname.startsWith(`${page}/`));
  const { ref, style, handle } = useDragToMove<HTMLDivElement>("bar", { ignore: "[data-sidekick-hide]", refit: raised });
  const replies = unread > 0 ? `${unread} new ${unread === 1 ? "reply" : "replies"}` : null;
  const label = state === "idle" && replies ? replies : LABEL[state];
  return (
    <div
      ref={ref}
      style={style}
      data-sidekick-bar-box
      {...handle}
      className={cn("sidekick-bar-in sidekick-move group fixed inset-x-0 z-30 mx-auto hidden w-fit touch-none md:block", raised ? "bottom-24" : "bottom-5")}
    >
      <button
        type="button"
        data-sidekick-bar
        aria-expanded={false}
        aria-keyshortcuts="Control+/ Meta+/"
        title="Ask Sidekick (Ctrl + /). Drag to move."
        onClick={onOpen}
        className="sidekick-bar flex h-11 select-none items-center gap-2.5 rounded-full pl-2.5 pr-4 text-sm font-medium text-white transition-[scale,box-shadow] duration-200 ease-out hover:scale-[1.03] active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-violet-400 focus-visible:ring-offset-2 focus-visible:ring-offset-background outline-none!"
      >
        {state === "thinking" ? <ThinkingWave className="mx-0.5 text-fuchsia-300" /> : <AiMark size="sm" className="size-6 rounded-full" />}
        <span key={label} className="sidekick-fade">{label}</span>
        {state === "ready" || (state === "idle" && replies) ? <span aria-hidden className="size-2 rounded-full bg-emerald-400" /> : null}
        {state === "failed" ? <span aria-hidden className="size-2 rounded-full bg-amber-400" /> : null}
      </button>
      <button
        type="button"
        data-sidekick-hide
        aria-label="Hide Sidekick bar"
        title="Hide"
        onClick={onHide}
        className="absolute -right-2 -top-2 flex size-6 scale-75 items-center justify-center rounded-full border border-border bg-card text-muted opacity-0 shadow-md transition-[opacity,scale,color] duration-150 hover:text-ink focus-visible:scale-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-violet-400 outline-none! group-hover:scale-100 group-hover:opacity-100 [@media(hover:none)]:scale-100 [@media(hover:none)]:opacity-100"
      >
        <X className="size-3" strokeWidth={2.5} aria-hidden />
      </button>
    </div>
  );
}
