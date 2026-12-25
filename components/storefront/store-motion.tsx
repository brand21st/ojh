"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { Pause, Play } from "lucide-react";
import type { StoreMotion } from "@/modules/storefront/layout/schema";
import market from "./marketplace.module.css";
import s from "./premium.module.css";

/**
 * Motion for store sections.
 *
 * Something that arrives when it is scrolled to: put `data-reveal` on it (it fades and rises) or `data-reveal="photo"`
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

/** `level`, or "off" when the device asks for less motion. */
export function useMotionLevel(level: StoreMotion): StoreMotion {
  return useSyncExternalStore(watchReduced, () => window.matchMedia(REDUCED).matches, () => false) ? "off" : level;
}

/** Hidden until it is reached. Set only on things below the screen, and has no effect in print or with reduced motion. */
const WAIT = "data-wait";
/** On its way in. The value is what moves and its place in the one-after-another order. */
const ARRIVE = "data-arrive";
const LAST_STEP = 4;
/** Longer than any arrival, which takes at most 0.9 s. */
const ARRIVED_MS = 1200;

const PRODUCT = `.${market.product}`;
const PHOTO = `[data-reveal="photo"], .${market.imageText} > img`;
const TARGETS = [
  "[data-reveal]",
  PHOTO,
  PRODUCT,
  ...[market.sectionHead, market.categoryRowHead, market.categoryTile, market.categoryCard, market.categoryBanner, market.promo, market.countdown, market.imageTextCopy].map((name) => `.${name}`),
  ...[market.reading, market.richText].map((name) => `.${name} > h2`),
  `.${market.testimonials} > li`,
].join(", ");

/** A product tile's price and button never hide, so only its photo arrives. */
const kindOf = (item: Element) => (item.matches(PRODUCT) ? "tile" : item.matches(PHOTO) ? "photo" : "rise");

/** Things in a row that scrolls sideways arrive with the row: the ones past its edge are never reached by scrolling down. */
function triggerOf(item: HTMLElement, root: HTMLElement) {
  for (let parent = item.parentElement; parent && parent !== root; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowX)) return parent;
  }
  return item;
}

function createArrivals(rootRef: RefObject<HTMLElement | null>) {
  if (typeof IntersectionObserver === "undefined") return null;
  /** Everything looked at so far. It is never made to wait a second time, except by `play`. */
  const seen = new WeakSet<Element>();
  const seenContent = new Set<string>();
  const waiting = new Map<Element, HTMLElement[]>();
  const arriving = new Map<HTMLElement, number>();
  let replay: IntersectionObserver | null = null;
  let stopped = false;

  const observer = new IntersectionObserver((entries) => {
    const reached: HTMLElement[] = [];
    for (const { isIntersecting, boundingClientRect, target } of entries) {
      if (!isIntersecting) continue;
      const items = release(target);
      if (boundingClientRect.bottom > 0) reached.push(...items);
    }
    arrive(reached);
    releaseRemoved();
    // The huge top margin makes everything above the screen count as reached, however fast the page jumped past it.
    // It is only honoured inside a frame when the root is the document.
  }, { root: document, rootMargin: "1000000px 0px 0px 0px" });

  function wait(trigger: Element, items: HTMLElement[]) {
    waiting.set(trigger, items);
    for (const item of items) item.setAttribute(WAIT, kindOf(item));
    observer.observe(trigger);
  }

  function release(trigger: Element) {
    observer.unobserve(trigger);
    const items = waiting.get(trigger) ?? [];
    waiting.delete(trigger);
    for (const item of items) item.removeAttribute(WAIT);
    return items;
  }

  function releaseRemoved() {
    for (const trigger of [...waiting.keys()]) if (!trigger.isConnected) release(trigger);
  }

  function settle(item: HTMLElement) {
    window.clearTimeout(arriving.get(item));
    arriving.delete(item);
    item.removeAttribute(ARRIVE);
  }

  function arrive(items: HTMLElement[]) {
    const steps = new Map<Element | null, number>();
    for (const item of items) {
      if (arriving.has(item)) {
        settle(item);
        // Read so that the browser sees the attribute go, or the same animation would not start again.
        void item.offsetWidth;
      }
      const section = item.closest("section");
      const step = steps.get(section) ?? 0;
      steps.set(section, step + 1);
      item.setAttribute(ARRIVE, `${kindOf(item)} ${Math.min(step, LAST_STEP)}`);
      arriving.set(item, window.setTimeout(() => settle(item), ARRIVED_MS));
    }
  }

  function targetsIn(scope: ParentNode) {
    return [...scope.querySelectorAll<HTMLElement>(TARGETS)].filter((item) => !item.closest("#all-products") && !item.parentElement?.closest(TARGETS));
  }

  function groups(items: HTMLElement[], root: HTMLElement) {
    const found = new Map<Element, HTMLElement[]>();
    for (const item of items) {
      const trigger = triggerOf(item, root);
      found.set(trigger, [...(found.get(trigger) ?? []), item]);
    }
    return [...found].map(([trigger, group]) => ({ trigger, group, rect: trigger.getBoundingClientRect() }));
  }

  // Tab can land on something that has not arrived yet.
  function onFocus(event: FocusEvent) {
    const item = event.target instanceof Element ? event.target.closest(`[${WAIT}]`) : null;
    if (!item) return;
    for (const [trigger, items] of waiting) if (items.some((one) => one === item)) release(trigger);
  }
  document.addEventListener("focusin", onFocus);

  function stop() {
    stopped = true;
    observer.disconnect();
    replay?.disconnect();
    document.removeEventListener("focusin", onFocus);
    for (const trigger of [...waiting.keys()]) release(trigger);
    for (const item of [...arriving.keys()]) settle(item);
  }

  /** Whatever goes wrong, everything ends up visible and stays so. */
  function safely(work: (root: HTMLElement) => void) {
    if (stopped) return;
    try {
      if (rootRef.current) work(rootRef.current);
    } catch (error) {
      stop();
      console.error(error);
    }
  }

  return {
    stop,
    scan: (contentKey: string) => safely((root) => {
      releaseRemoved();
      // Back from a product, say: the shopper has been here, so it is all simply there.
      const again = seenContent.has(contentKey);
      seenContent.add(contentKey);
      const fresh = targetsIn(root).filter((item) => !seen.has(item));
      for (const item of fresh) seen.add(item);
      if (again) return;
      for (const { trigger, group, rect } of groups(fresh, root)) {
        if (rect.top >= window.innerHeight) wait(trigger, [...(waiting.get(trigger) ?? []), ...group]);
      }
    }),
    play: (sectionId: string | null) => safely((root) => {
      const scope = sectionId === null ? root
        : [...root.querySelectorAll<HTMLElement>("[data-preview-section]")].find((mark) => mark.dataset.previewSection === sectionId) ?? document.getElementById(`section-${sectionId}`);
      if (!scope) return;
      const above = new Map<Element, HTMLElement[]>();
      const onScreen: HTMLElement[] = [];
      for (const { trigger, group, rect } of groups(targetsIn(scope), root)) {
        if (rect.top >= window.innerHeight) {
          group.forEach(settle);
          wait(trigger, group);
        } else if (rect.bottom > 0) onScreen.push(...group);
        else if (sectionId !== null) above.set(trigger, group);
      }
      arrive(onScreen);
      replay?.disconnect();
      replay = null;
      if (!above.size) return;
      // The editor is scrolling up to this section. It stays visible until it is on screen.
      const observing = replay = new IntersectionObserver((entries) => {
        const reached = entries.filter((entry) => entry.isIntersecting).map((entry) => entry.target);
        for (const trigger of reached) observing.unobserve(trigger);
        arrive(reached.flatMap((trigger) => above.get(trigger) ?? []));
      }, { root: document });
      for (const trigger of above.keys()) observing.observe(trigger);
    }),
  };
}

/** Null when the browser can't watch the page: then nothing ever waits. */
function startArrivals(root: RefObject<HTMLElement | null>) {
  try {
    return createArrivals(root);
  } catch {
    // Older browsers refuse a document as the observer's root.
    return null;
  }
}

export type StoreMotionHandle = { play: (sectionId: string | null) => void };

/**
 * Makes the store's sections arrive as they are scrolled to. Call it once, on the element with `data-motion`.
 * `contentKey` names what is on the page. A new one is looked over for things to animate, so leave out of it whatever
 * must never replay: text, filters and loaded products.
 * `play` replays one section, or with null everything from the top of the screen down.
 */
export function useStoreMotion(root: RefObject<HTMLElement | null>, level: StoreMotion, contentKey: string): StoreMotionHandle {
  const moves = useMotionLevel(level) !== "off";
  const arrivals = useRef<ReturnType<typeof createArrivals>>(null);
  useEffect(() => {
    if (!moves) return;
    const created = startArrivals(root);
    arrivals.current = created;
    return () => {
      created?.stop();
      arrivals.current = null;
    };
  }, [moves, root]);
  useEffect(() => {
    if (moves) arrivals.current?.scan(contentKey);
  }, [contentKey, moves]);
  const play = useCallback((sectionId: string | null) => arrivals.current?.play(sectionId), []);
  return useMemo(() => ({ play }), [play]);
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
    <button type="button" className={s.pause} aria-label={`${paused ? "Play" : "Pause"} ${label}`} onClick={onToggle}>
      {paused ? <Play size={14} fill="currentColor" aria-hidden /> : <Pause size={14} fill="currentColor" aria-hidden />}
    </button>
  );
}
