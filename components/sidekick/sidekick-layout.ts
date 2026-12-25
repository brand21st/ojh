"use client";

import { useSyncExternalStore } from "react";

/** "center": a wide panel floating over the page. "side": floating on the right, beside the page. */
export type SidekickLayout = "center" | "side";

const LAYOUT_KEY = "postbus.sidekick.layout";
const LAYOUT_EVENT = "postbus:sidekick-layout";

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(LAYOUT_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(LAYOUT_EVENT, onChange);
  };
}

function read(): SidekickLayout {
  try {
    return window.localStorage.getItem(LAYOUT_KEY) === "side" ? "side" : "center";
  } catch {
    return "center";
  }
}

export function setSidekickLayout(layout: SidekickLayout) {
  try {
    window.localStorage.setItem(LAYOUT_KEY, layout);
  } catch {
    // the choice simply won't be remembered
  }
  window.dispatchEvent(new Event(LAYOUT_EVENT));
}

export function useSidekickLayout() {
  return useSyncExternalStore(subscribe, read, () => "center" as const);
}
