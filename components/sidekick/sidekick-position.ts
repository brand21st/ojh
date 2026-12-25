"use client";

import { useSyncExternalStore } from "react";

/** How far the merchant moved a floating part of Sidekick from its usual place, in pixels. */
export type SidekickOffset = { x: number; y: number };
export type SidekickPart = "panel" | "bar";

const POSITION_EVENT = "postbus:sidekick-position";
const HOME: SidekickOffset = { x: 0, y: 0 };
const keyOf = (part: SidekickPart) => `postbus.sidekick.position.${part}`;

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(POSITION_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(POSITION_EVENT, onChange);
  };
}

function readRaw(part: SidekickPart) {
  try {
    return window.localStorage.getItem(keyOf(part)) ?? "";
  } catch {
    return "";
  }
}

export function setSidekickOffset(part: SidekickPart, offset: SidekickOffset) {
  try {
    if (offset.x === 0 && offset.y === 0) window.localStorage.removeItem(keyOf(part));
    else window.localStorage.setItem(keyOf(part), `${offset.x},${offset.y}`);
  } catch {
    // the place simply won't be remembered
  }
  window.dispatchEvent(new Event(POSITION_EVENT));
}

export function useSidekickOffset(part: SidekickPart): SidekickOffset {
  const raw = useSyncExternalStore(subscribe, () => readRaw(part), () => "");
  const [x, y] = raw.split(",").map(Number);
  return raw && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : HOME;
}
