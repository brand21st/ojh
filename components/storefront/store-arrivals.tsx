"use client";

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, type Ref, type RefObject } from "react";
import type { StoreMotion } from "@/modules/storefront/layout/schema";
import market from "./marketplace.module.css";
import "./store-arrivals.css";
import { useMotionLevel, type BeforeArrivals, type StoreMotionHandle } from "./store-motion";

/** Sections arriving as they are scrolled to. Loaded only by stores whose Motion is on. */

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

function createArrivals(rootRef: RefObject<HTMLElement | null>, before?: BeforeArrivals) {
  if (typeof IntersectionObserver === "undefined") return null;
  /** Everything looked at so far. It is never made to wait a second time, except by `play`. */
  const seen = new WeakSet<Element>();
  const seenContent = new Set(before?.content);
  /** How far down the first content was seen before this started. */
  let reachedBefore = before?.reached ?? 0;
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
      const shownTo = reachedBefore;
      reachedBefore = 0;
      if (again) return;
      for (const { trigger, group, rect } of groups(fresh, root)) {
        if (rect.top >= window.innerHeight && rect.top + window.scrollY >= shownTo) wait(trigger, [...(waiting.get(trigger) ?? []), ...group]);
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
function startArrivals(root: RefObject<HTMLElement | null>, before?: BeforeArrivals) {
  try {
    return createArrivals(root, before);
  } catch {
    // Older browsers refuse a document as the observer's root.
    return null;
  }
}

/**
 * Makes the store's sections arrive as they are scrolled to. Call it once, on the element with `data-motion`.
 * `contentKey` names what is on the page. A new one is looked over for things to animate, so leave out of it whatever
 * must never replay: text, filters and loaded products.
 * `play` replays one section, or with null everything from the top of the screen down.
 */
export function useStoreMotion(root: RefObject<HTMLElement | null>, level: StoreMotion, contentKey: string, beforeRef?: RefObject<BeforeArrivals>): StoreMotionHandle {
  const moves = useMotionLevel(level) !== "off";
  const arrivals = useRef<ReturnType<typeof createArrivals>>(null);
  useEffect(() => {
    if (!moves) return;
    const created = startArrivals(root, beforeRef?.current);
    if (beforeRef) beforeRef.current = null;
    arrivals.current = created;
    return () => {
      created?.stop();
      arrivals.current = null;
    };
  }, [moves, root, beforeRef]);
  useEffect(() => {
    if (moves) arrivals.current?.scan(contentKey);
  }, [contentKey, moves]);
  const play = useCallback((sectionId: string | null) => arrivals.current?.play(sectionId), []);
  return useMemo(() => ({ play }), [play]);
}

/** useStoreMotion for a store that loads it only when its Motion is on. */
export function StoreArrivals({ root, level, contentKey, handle, beforeRef }: { root: RefObject<HTMLElement | null>; level: StoreMotion; contentKey: string; handle?: Ref<StoreMotionHandle>; beforeRef?: RefObject<BeforeArrivals> }) {
  const motion = useStoreMotion(root, level, contentKey, beforeRef);
  useImperativeHandle(handle, () => motion, [motion]);
  return null;
}
