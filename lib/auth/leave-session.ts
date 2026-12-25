"use client";

import { createClient } from "@/lib/supabase/client";
import { dropUnsavedCampaigns } from "@/lib/unsaved-campaigns";

/*
 * All pages share one in-memory TanStack Query cache, and many of its keys carry no account id.
 * Client-side navigation (router.push / router.replace) keeps that cache, so the next account on
 * the same tab would see the previous account's data. Only a full page load empties it.
 */

/** The only way to sign out in the browser. Leaves the page even when the request fails. */
export async function signOutTo(href: string) {
  try {
    await createClient().auth.signOut();
  } catch {
    // Still leave: the cached data must not stay on screen.
  }
  dropUnsavedCampaigns();
  // The Back button can revive this page, cache included, from the browser's page cache.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) window.location.reload();
  });
  window.location.assign(href);
}

/** Open the app after signing in. Also covers sessions that expired or were ended in another tab. */
export function enterSignedIn(href: string) {
  window.location.replace(href);
}
