"use client";

import { usePathname } from "next/navigation";
import { AiMark } from "@/components/ui/ai-mark";
import { cn } from "@/lib/utils";

/** Pages with their own bar fixed to the bottom of the screen; the Sidekick bar sits above it. */
const PAGES_WITH_BOTTOM_BAR = ["/dashboard/orders/new", "/dashboard/labels", "/dashboard/ai-accountant/settings"];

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

/** Sidekick while closed: a small bar floating at the bottom of the page. Phones use the top bar button. */
export function SidekickBar({ state, unread, onOpen }: { state: SidekickBarState; unread: number; onOpen: () => void }) {
  const pathname = usePathname() ?? "";
  const raised = PAGES_WITH_BOTTOM_BAR.some((page) => pathname === page || pathname.startsWith(`${page}/`));
  const replies = unread > 0 ? `${unread} new ${unread === 1 ? "reply" : "replies"}` : null;
  const label = state === "idle" && replies ? replies : LABEL[state];
  return (
    <button
      type="button"
      data-sidekick-bar
      aria-expanded={false}
      aria-keyshortcuts="Control+/ Meta+/"
      title="Ask Sidekick (Ctrl + /)"
      onClick={onOpen}
      className={cn(
        "sidekick-bar-in group fixed left-1/2 z-30 hidden h-11 -translate-x-1/2 items-center gap-2.5 rounded-full bg-zinc-950 pl-2.5 pr-4 text-sm font-medium text-white shadow-[0_10px_30px_-8px_rgb(9_9_11/0.55)] ring-1 ring-white/15 transition-[padding,box-shadow] duration-200 hover:pl-3 hover:pr-5 hover:shadow-[0_14px_36px_-8px_rgb(9_9_11/0.7)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand md:flex dark:bg-zinc-800",
        raised ? "bottom-24" : "bottom-5"
      )}
    >
      {state === "thinking" ? <ThinkingWave className="mx-0.5" /> : <AiMark size="sm" className="size-6 rounded-full" />}
      <span>{label}</span>
      {state === "ready" || (state === "idle" && replies) ? <span aria-hidden className="size-2 rounded-full bg-emerald-400" /> : null}
      {state === "failed" ? <span aria-hidden className="size-2 rounded-full bg-amber-400" /> : null}
    </button>
  );
}
