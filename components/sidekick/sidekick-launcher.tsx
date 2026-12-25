"use client";

import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";

const OPEN_KEY = "postbus.sidekick.open";
const OPEN_EVENT = "postbus:sidekick-open";
export const SIDEKICK_UNREAD_KEY = ["sidekick", "unread"] as const;
const UNREAD_POLL_MS = 60_000;

function subscribeOpen(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(OPEN_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(OPEN_EVENT, onChange);
  };
}

function readOpen() {
  try {
    return window.localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

let focusRequested = false;

/** True once after the merchant opened the panel; the panel then moves focus into its input. */
export function consumeSidekickFocusRequest() {
  const requested = focusRequested;
  focusRequested = false;
  return requested;
}

export function setSidekickOpen(open: boolean) {
  focusRequested = open;
  try {
    window.localStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {
    // the panel still toggles for this tab
  }
  window.dispatchEvent(new Event(OPEN_EVENT));
}

const EXIT_MS = 150;
let closing = false;

/** Closes the panel, letting it shrink away first unless the merchant asked for less motion. */
export function closeSidekick() {
  const panel = document.getElementById("postbus-sidekick");
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (!panel || still || document.hidden || typeof panel.animate !== "function") {
    setSidekickOpen(false);
    return;
  }
  if (closing) return;
  closing = true;
  panel.animate(
    [
      { opacity: 1, transform: "none" },
      { opacity: 0, transform: "translateY(14px) scale(0.96)" },
    ],
    { duration: EXIT_MS, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" }
  );
  window.setTimeout(() => {
    closing = false;
    setSidekickOpen(false);
  }, EXIT_MS);
}

/** Whether the panel is open. Read after mount (false on the server) so hydration matches. */
export function useSidekickOpen() {
  return useSyncExternalStore(subscribeOpen, readOpen, () => false);
}

function isNotFound(error: unknown) {
  return error instanceof ApiError && error.status === 404;
}

/**
 * Unread PostBus team replies, polled every 60s and on window focus. Also the feature check: the
 * route 404s while SIDEKICK_ENABLED is off, and then `available` stays false and polling stops.
 */
export function useSidekickUnread(enabled = true) {
  const query = useQuery({
    queryKey: SIDEKICK_UNREAD_KEY,
    queryFn: () => api<{ unread: number }>("/api/v1/sidekick/unread"),
    enabled,
    retry: (count, error) => !isNotFound(error) && count < 2,
    refetchInterval: (q) => (isNotFound(q.state.error) ? false : UNREAD_POLL_MS),
    refetchOnWindowFocus: (q) => !isNotFound(q.state.error),
    refetchOnReconnect: (q) => !isNotFound(q.state.error),
    refetchOnMount: (q) => !isNotFound(q.state.error),
    staleTime: 15_000,
  });
  return {
    available: enabled && query.data !== undefined && !isNotFound(query.error),
    unread: query.data?.unread ?? 0,
  };
}

export function SidekickLauncher({ enabled }: { enabled: boolean }) {
  const { available, unread } = useSidekickUnread(enabled);
  const open = useSidekickOpen();
  if (!available) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn("relative", open && "bg-surface-soft")}
      aria-label={unread > 0 ? `PostBus Sidekick, ${unread} unread ${unread === 1 ? "reply" : "replies"}` : "PostBus Sidekick"}
      aria-expanded={open}
      aria-controls="postbus-sidekick"
      data-sidekick-launcher
      onClick={() => (open ? closeSidekick() : setSidekickOpen(true))}
    >
      <Sparkles className="size-4 text-violet-600 dark:text-violet-300" />
      {unread > 0 ? <span aria-hidden className="absolute right-1.5 top-1.5 size-2 rounded-full bg-brand" /> : null}
    </Button>
  );
}
