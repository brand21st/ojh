"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import { PENDING_TOUR_KEY, pendingTourFor, TOURS, type TourId } from "@/lib/dashboard/tours";
import { trackOnboarding } from "@/lib/hooks/use-onboarding";

/** Queue a tour and send the user to its page. TourRunner starts it there. */
export function requestTour(id: TourId, navigate: (href: string) => void) {
  try {
    window.sessionStorage.setItem(PENDING_TOUR_KEY, id);
  } catch {
    // Storage blocked: the page still opens, just without the tour.
  }
  navigate(TOURS[id].path);
}

function visible(selector: string) {
  for (const node of document.querySelectorAll(selector)) {
    if (!(node instanceof HTMLElement)) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width > 1 && rect.height > 1) return node;
  }
  return undefined;
}

/** Mounted once in the dashboard shell while smart onboarding is enabled. */
export function OnboardingTourRunner() {
  const pathname = usePathname();

  useEffect(() => {
    let pending: string | null = null;
    try {
      pending = window.sessionStorage.getItem(PENDING_TOUR_KEY);
    } catch {
      return;
    }
    const id = pendingTourFor(pending, pathname);
    if (!id) return;

    let active: Driver | null = null;
    // Give the page a moment to load its data so the anchors exist.
    const timer = window.setTimeout(() => {
      try {
        window.sessionStorage.removeItem(PENDING_TOUR_KEY);
      } catch {
        // ignore
      }
      const steps = TOURS[id].steps.flatMap((step) => {
        if (typeof step.element !== "string") return [step];
        const element = visible(step.element);
        return element ? [{ ...step, element }] : [];
      });
      if (steps.length === 0) return;
      trackOnboarding("onboarding_tour_started", { tour_id: id });
      let reachedEnd = false;
      active = driver({
        steps,
        showProgress: steps.length > 1,
        allowClose: true,
        overlayColor: "#09090b",
        overlayOpacity: 0.55,
        stagePadding: 8,
        stageRadius: 14,
        popoverClass: "driver-popover-postbus",
        nextBtnText: "Next",
        prevBtnText: "Back",
        doneBtnText: "Got it",
        onHighlighted: (_el, _step, opts) => {
          if (opts.state.activeIndex === steps.length - 1) reachedEnd = true;
        },
        onDestroyed: () => {
          if (reachedEnd) trackOnboarding("onboarding_tour_completed", { tour_id: id });
          active = null;
        },
      });
      active.drive();
    }, 900);

    return () => {
      window.clearTimeout(timer);
      active?.destroy();
    };
  }, [pathname]);

  return null;
}
