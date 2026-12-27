"use client";

import { createClient } from "@/lib/supabase/client";
import { dropUnsavedCampaigns } from "@/lib/unsaved-campaigns";

/*
 * All pages share one in-memory TanStack Query cache, and many of its keys carry no account id.
 * Client-side navigation (router.push / router.replace) keeps that cache, so the next account on
 * the same tab would see the previous account's data. Only a full page load empties it.
 */

const sessionEnds = new Set<() => void>();

/**
 * Runs `clear` before the page is left for another session. For data kept in memory outside the
 * query cache: the full page load drops it too, but only if no "unsaved changes" warning stops it.
 */
export function onSessionEnd(clear: () => void) {
  sessionEnds.add(clear);
}

function endSession() {
  for (const clear of sessionEnds) {
    try {
      clear();
    } catch {
      // Leaving matters more, and the full page load drops the data as well.
    }
  }
}

/**
 * The only way to sign out in the browser. Leaves the page even when the request fails.
 * Ends this browser's sign-in only: Supabase's default ends every one, the mobile app's included.
 */
export async function signOutTo(href: string) {
  try {
    await createClient().auth.signOut({ scope: "local" });
  } catch {
    // Still leave: the cached data must not stay on screen.
  }
  // Only here: a seller whose session expired gets the unsaved campaign back after signing in.
  dropUnsavedCampaigns();
  endSession();
  // The Back button can revive this page, cache included, from the browser's page cache.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) window.location.reload();
  });
  window.location.assign(href);
}

/** Open the app after signing in. Also covers sessions that expired or were ended in another tab. */
export function enterSignedIn(href: string) {
  endSession();
  window.location.replace(href);
}
