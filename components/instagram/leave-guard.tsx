"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Confirm } from "@/components/instagram/shared";
import { hasSignedOut } from "@/lib/unsaved-campaigns";

export type LeaveGuard = {
  /** What to do when the seller agrees to lose the changes. Null when there are none. */
  setUnsaved: (discard: (() => void) | null) => void;
  /** Whether there are changes now. */
  unsaved: boolean;
  /** Does it at once, or after the seller agreed to lose the changes. */
  ask: (leave: () => void) => void;
  dialog: ReactNode;
};

/**
 * Asks before unsaved changes are lost: for links, the browser's back button, a reload, and whatever goes through `ask`.
 * `address` is the current one. A screen that opens another page by itself does not ask: the editor keeps a copy for that.
 */
export function useLeaveGuard(address: string): LeaveGuard {
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const unsaved = discard !== null;
  const setUnsaved = useCallback((next: (() => void) | null) => setDiscard(() => next), []);
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const agreed = useRef(false);

  useEffect(() => {
    agreed.current = false;
    if (!unsaved) return;
    const here = { state: window.history.state, href: window.location.href };
    const onUnload = (event: BeforeUnloadEvent) => {
      // The session is over: staying would leave a page that can save nothing.
      if (!agreed.current && !hasSignedOut()) event.preventDefault();
    };
    const onClick = (event: MouseEvent) => {
      if (agreed.current || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download") || link.getAttribute("href")!.startsWith("#")) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaving({ go: () => link.click() });
    };
    // The address has changed by now. Next.js must not hear of it, or it would close this screen.
    const onBack = (event: PopStateEvent) => {
      if (agreed.current) return;
      event.stopImmediatePropagation();
      window.history.pushState(here.state, "", here.href);
      setLeaving({ go: () => window.history.back() });
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onBack, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onBack, true);
    };
  }, [unsaved, address]);

  const ask = (go: () => void) => (unsaved ? setLeaving({ go }) : go());
  const dialog = leaving ? (
    <Confirm
      title="Leave without saving?"
      text="Your changes to this campaign are not saved. If you leave now, they are lost."
      action="Leave"
      cancel="Stay"
      safe
      onClose={() => setLeaving(null)}
      onConfirm={() => {
        agreed.current = true;
        discard?.();
        setLeaving(null);
        leaving.go();
      }}
    />
  ) : null;
  return { setUnsaved, unsaved, ask, dialog };
}
