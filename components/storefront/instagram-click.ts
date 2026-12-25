"use client";

import { useEffect } from "react";

/** The Buy now tap that brought this shopper from Instagram. Sent with the order so the seller can count it. */
type StoredClick = { code: string; savedAt: number };

const KEY = (workspace: string) => `postbus:instagram-click:${workspace}`;
const CODE = /^[A-Za-z0-9_-]{16}$/;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Used when the browser blocks storage. It lasts until the page is reloaded. */
const inMemory = new Map<string, StoredClick>();

function stored(workspace: string): StoredClick | null {
  try {
    return JSON.parse(window.localStorage.getItem(KEY(workspace)) ?? "null") as StoredClick | null;
  } catch {
    return null;
  }
}

/** Never throws: it runs while an order is being sent. */
export function readInstagramClick(workspace: string): string | undefined {
  const click = inMemory.get(workspace) ?? stored(workspace);
  return click && CODE.test(click.code) && Date.now() - click.savedAt < TTL_MS ? click.code : undefined;
}

/** Reads `?ig=` once, remembers it for 7 days and removes it from the address, so a shared link does not carry it. */
export function useInstagramClick(workspace: string) {
  useEffect(() => {
    const url = new URL(window.location.href);
    const code = url.searchParams.get("ig");
    if (code === null) return;
    url.searchParams.delete("ig");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    if (!CODE.test(code)) return;
    const click = { code, savedAt: Date.now() };
    inMemory.delete(workspace);
    try {
      window.localStorage.setItem(KEY(workspace), JSON.stringify(click));
    } catch {
      inMemory.set(workspace, click);
    }
  }, [workspace]);
}
