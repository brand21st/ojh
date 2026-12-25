"use client";

import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { Pause, Play } from "lucide-react";
import type { StoreMotion } from "@/modules/storefront/layout/schema";
import market from "./marketplace.module.css";

/**
 * Motion for store sections.
 *
 * Something that arrives when it is scrolled to (store-arrivals.tsx): put `data-reveal` on it (it fades and rises) or `data-reveal="photo"`
 * (a photo, which unmasks in Lively). Never on anything that holds a price or an Add to cart button, and not inside
 * another arriving element. Headings, product tiles, category tiles, banners and reviews arrive without it.
 *
 * Something that keeps moving: `useLoop` says when it may move, `PauseButton` lets the shopper stop it.
 */

/** The motion this shopper gets: the store's choice, or "off" when their device asks for less motion. */
export const MotionContext = createContext<StoreMotion>("off");

const REDUCED = "(prefers-reduced-motion: reduce)";
function watchReduced(onChange: () => void) {
  const query = window.matchMedia(REDUCED);
  query.addEventListener?.("change", onChange);
  return () => query.removeEventListener?.("change", onChange);
}

/** What the shopper saw before the arrivals started, on `at`: how far down, and which content before that. */
export type BeforeArrivals = { at: string; content: string[]; reached: number } | null;

export type StoreMotionHandle = { play: (sectionId: string | null) => void };

/** `level`, or "off" when the device asks for less motion. */
export function useMotionLevel(level: StoreMotion): StoreMotion {
  return useSyncExternalStore(watchReduced, () => window.matchMedia(REDUCED).matches, () => false) ? "off" : level;
}

function watchTab(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

/** False while the shopper is in another browser tab. */
export const useTabShown = () => useSyncExternalStore(watchTab, () => document.visibilityState !== "hidden", () => true);

/**
 * For anything that keeps moving. `ref` is the moving element, or a box around it that is always there.
 * Move only while `moving` is true: it is false when paused, off screen, in a background tab, in a store with Motion off
 * and with reduced motion. Show a PauseButton while `available`, which is false when there is nothing to pause (also before the page is ready).
 */
export function useLoop(ref: RefObject<HTMLElement | null>, /** Only for something that moves whatever the store's Motion is. */ level?: StoreMotion) {
  const chosen = useContext(MotionContext);
  const allowed = useMotionLevel(level ?? chosen) !== "off";
  const tabShown = useTabShown();
  const [onScreen, setOnScreen] = useState<boolean | null>(null);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (!allowed || !ref.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => setOnScreen(entries[entries.length - 1].isIntersecting));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [allowed, ref]);
  const available = allowed && onScreen !== null;
  const toggle = useCallback(() => setPaused((current) => !current), []);
  return { moving: available && onScreen && tabShown && !paused, paused, toggle, available };
}

/** `label` names what moves, as in "announcement". The box around it places it and gives it its colours. */
export function PauseButton({ paused, onToggle, label }: { paused: boolean; onToggle: () => void; label: string }) {
  return (
    <button type="button" className={market.pause} aria-label={`${paused ? "Play" : "Pause"} ${label}`} onClick={onToggle}>
      {paused ? <Play size={14} fill="currentColor" aria-hidden /> : <Pause size={14} fill="currentColor" aria-hidden />}
    </button>
  );
}
