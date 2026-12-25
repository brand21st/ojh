"use client";

import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { setSidekickOffset, useSidekickOffset, type SidekickOffset, type SidekickPart } from "@/components/sidekick/sidekick-position";

/** Kept free between Sidekick and the edges of the window. */
const EDGE = 12;
/** Movement before a press becomes a drag, so a slightly shaky click stays a click. */
const THRESHOLD = 5;
/** How long a thrown window keeps gliding, in ms of its last speed. */
const GLIDE_MS = 110;
/** The longest glide, so it always lands near where it was let go. */
const GLIDE_MAX = 64;
const KEY_STEP = 24;
/** Below this width (md) Sidekick fills the screen and stays put. */
const MIN_WIDTH = 768;

const between = (value: number, min: number, max: number) => (max < min ? 0 : Math.min(max, Math.max(min, value)));

/** Keeps the whole element inside the window. offsetLeft/Top are its usual place, before the move. */
function keepInside(element: HTMLElement, { x, y }: SidekickOffset): SidekickOffset {
  const width = document.documentElement.clientWidth || window.innerWidth;
  const height = window.innerHeight;
  const { offsetLeft: left, offsetTop: top } = element;
  return {
    x: Math.round(between(x, EDGE - left, width - EDGE - element.offsetWidth - left)),
    y: Math.round(between(y, EDGE - top, height - EDGE - element.offsetHeight - top)),
  };
}

/** Where it is on screen right now, also halfway through a glide. */
function currentOffset(element: HTMLElement, saved: SidekickOffset): SidekickOffset {
  const [x, y = "0"] = getComputedStyle(element).translate?.split(" ") ?? [];
  const now = { x: parseFloat(x), y: parseFloat(y) };
  return Number.isFinite(now.x) && Number.isFinite(now.y) ? now : saved;
}

/**
 * Lets the merchant drag a floating element with mouse, pen or finger, or move it with the arrow
 * keys. The place is remembered on this device and always stays inside the window.
 * `handle` goes on the part that is dragged; presses on `ignore` inside it stay normal clicks.
 */
export function useDragToMove<T extends HTMLElement>(part: SidekickPart, { ignore, refit }: { ignore?: string; refit?: unknown } = {}) {
  const ref = useRef<T>(null);
  const offset = useSidekickOffset(part);
  const saved = useRef(offset);
  const stop = useRef<(() => void) | null>(null);
  const justDragged = useRef(false);

  const place = (next: SidekickOffset) => {
    if (ref.current) ref.current.style.translate = `${next.x}px ${next.y}px`;
  };
  const save = (next: SidekickOffset) => {
    place(next);
    setSidekickOffset(part, next);
  };

  useEffect(() => {
    saved.current = offset;
  }, [offset]);

  // A smaller window, or a saved place from a bigger screen, must not leave Sidekick out of reach.
  // The remembered place is kept, so it returns there when the window grows again.
  useEffect(() => {
    const fit = () => {
      const element = ref.current;
      if (!element) return;
      const { x, y } = keepInside(element, saved.current);
      element.style.translate = `${x}px ${y}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [offset.x, offset.y, refit]);

  useEffect(() => () => stop.current?.(), []);

  function onPointerDown(event: ReactPointerEvent) {
    const element = ref.current;
    justDragged.current = false;
    if (!element || event.button !== 0 || window.innerWidth < MIN_WIDTH) return;
    if (ignore && (event.target as Element).closest(ignore)) return;
    const from = { x: event.clientX, y: event.clientY };
    const start = currentOffset(element, saved.current);
    const { pointerId } = event;
    let dragging = false;
    let last = { ...from, at: performance.now() };
    let speed = { x: 0, y: 0 };

    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      const dx = next.clientX - from.x;
      const dy = next.clientY - from.y;
      if (!dragging) {
        if (Math.hypot(dx, dy) < THRESHOLD) return;
        dragging = true;
        element.dataset.dragging = "true";
      }
      const at = performance.now();
      const elapsed = Math.max(at - last.at, 1);
      speed = { x: (next.clientX - last.x) / elapsed, y: (next.clientY - last.y) / elapsed };
      last = { x: next.clientX, y: next.clientY, at };
      place(keepInside(element, { x: start.x + dx, y: start.y + dy }));
    };
    const end = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      stop.current?.();
      if (!dragging) return;
      justDragged.current = true;
      // That click comes at once; a later one, such as from the keyboard, is a real click.
      window.setTimeout(() => (justDragged.current = false), 50);
      // Held still before letting go: no glide.
      const distance = performance.now() - last.at < 60 ? Math.hypot(speed.x, speed.y) * GLIDE_MS : 0;
      const glide = distance > 0 ? (Math.min(distance, GLIDE_MAX) / distance) * GLIDE_MS : 0;
      save(
        keepInside(element, {
          x: start.x + last.x - from.x + speed.x * glide,
          y: start.y + last.y - from.y + speed.y * glide,
        })
      );
    };
    stop.current?.();
    stop.current = () => {
      delete element.dataset.dragging;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      stop.current = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  /** The click that ends a drag must not also press the button that was dragged. */
  function onClickCapture(event: MouseEvent) {
    if (!justDragged.current) return;
    justDragged.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  function onKeyDown(event: KeyboardEvent) {
    const element = ref.current;
    if (!element) return;
    const step = event.shiftKey ? KEY_STEP * 4 : KEY_STEP;
    const moves: Record<string, SidekickOffset> = {
      ArrowLeft: { x: -step, y: 0 },
      ArrowRight: { x: step, y: 0 },
      ArrowUp: { x: 0, y: -step },
      ArrowDown: { x: 0, y: step },
    };
    const by = moves[event.key];
    if (!by && event.key !== "Home") return;
    event.preventDefault();
    save(by ? keepInside(element, { x: saved.current.x + by.x, y: saved.current.y + by.y }) : { x: 0, y: 0 });
  }

  return {
    ref,
    moved: offset.x !== 0 || offset.y !== 0,
    style: { translate: `${offset.x}px ${offset.y}px` },
    reset: () => save({ x: 0, y: 0 }),
    handle: { onPointerDown, onClickCapture },
    onKeyDown,
  };
}
