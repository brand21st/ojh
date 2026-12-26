"use client";

import * as Sentry from "@sentry/nextjs";
import dynamic from "next/dynamic";
import { Component, createContext, Suspense, use, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type ComponentType, type ReactNode } from "react";
import type { LayoutSection } from "@/modules/storefront/layout/schema";
import { homeFeatured, sectionContent } from "./section-content";
import { profileOf } from "./profile";
import type { BeforeArrivals } from "./store-motion";
import type { StorePayload } from "./store-types";

/**
 * The parts that only some stores use. A store downloads the code and styles of those it shows, and no others, so
 * nothing that every store loads may import these files itself (store-parts.test.tsx).
 *
 * The server's HTML has them like everything else, with their styles, and the page becomes interactive once their code
 * is there too. They have no Suspense boundary then, on purpose: a state change during loading would replace the HTML
 * with its fallback.
 */
const FILES = {
  photo: () => import("./premium-photo-sections"),
  product: () => import("./premium-product-sections"),
  story: () => import("./premium-story-sections"),
  profile: () => import("./profile-sections"),
  motion: () => import("./store-arrivals"),
};
type File = keyof typeof FILES;
type Loaded = { [F in File]: Awaited<ReturnType<(typeof FILES)[F]>> };

const loaded: Partial<Loaded> = {};
const coming: { [F in File]?: Promise<Loaded[F]> } = {};

const reported = new Set<File>();
/** Once for each part until the page is loaded again. The report has no address, shopper, clicks or recording: they can hold an order. */
function report(file: File, error: unknown) {
  if (reported.has(file)) return;
  reported.add(file);
  Sentry.withScope((scope) => {
    scope.addEventProcessor((event) => {
      for (const key of ["request", "breadcrumbs", "user", "extra", "contexts"] as const) delete event[key];
      // Sentry sends its recording of the page only with an error that carries the recording's id as a tag.
      event.tags = { store_part: file };
      return event;
    });
    Sentry.captureException(error);
  });
}

async function arrive<F extends File>(file: F, code: Promise<Loaded[F]>): Promise<Loaded[F]> {
  Object.assign(coming, { [file]: code });
  try {
    return (loaded[file] = await code);
  } catch (error) {
    delete coming[file];
    report(file, error);
    throw error;
  }
}

const ALL = Object.keys(FILES) as File[];

/** Gets parts before they are shown, so that they are there at once. Never fails: a part that did not come is asked for again when it is shown. */
export async function loadParts(files: Iterable<File> = ALL) {
  // What the page came with is here or on its way, in files of its own: asking again would download it twice.
  await Promise.allSettled([...files].filter((file) => !loaded[file]).map((file) => coming[file] ?? arrive(file, FILES[file]() as Promise<Loaded[typeof file]>)));
}

/** The parts this page of a store shows, or the store behind an opened product. Not the motion: nothing waits for that, and StoreArrivals gets it. */
export function partsOf(store: StorePayload): Set<File> {
  const parts = new Set<File>();
  if (!store.marketplace) return parts;
  if (profileOf(store)) parts.add("profile");
  const sections = store.page?.content.sections ?? store.layout?.sections ?? [];
  const { isEmpty } = sectionContent(store, sections, homeFeatured(store));
  for (const section of sections) {
    if (!section.visible || isEmpty(section)) continue;
    switch (section.type) {
      case "hero": {
        const { style } = (section as LayoutSection<"hero">).settings;
        if (store.page) break;
        if (style === "profile") parts.add("profile");
        if (style === "moving" || style === "duo") parts.add("photo");
        break;
      }
      case "photo_strip":
      case "scrolling_words":
      case "tile_mosaic": parts.add("photo"); break;
      case "product_spotlight":
      case "shop_look": parts.add("product"); break;
      case "before_after":
      case "story_steps": parts.add("story"); break;
      case "countdown": if ((section as LayoutSection<"countdown">).settings.style === "festive") parts.add("story"); break;
    }
  }
  return parts;
}

/** Keeps the rest of the store when a part does not load or work. */
class PartBoundary extends Component<{ file: File; instead: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    report(this.props.file, error);
  }
  render() {
    return this.state.failed ? this.props.instead : this.props.children;
  }
}

const never = () => () => {};
/** True on the server and while React takes over its HTML, but not when React gives up on that HTML and draws the page anew. */
const useServerHtml = () => useSyncExternalStore(never, () => false, () => true);
/** True from when React starts on the server's HTML of a store until that store is on the page, taken over or drawn anew. */
const page = { takingOver: false };

const Opening = createContext<() => boolean>(() => true);
/**
 * Tells parts whether they may wait for their code: on the server, while React takes over its HTML, and in a store that
 * is opened from another page. Not in the builder's preview (`canWait` false), which would stay empty until they came.
 * Anything that goes wrong while React takes over makes it draw the whole store anew. A part that waited then would put
 * the loading screen in the store's place.
 */
export function StoreParts({ canWait = true, children }: { canWait?: boolean; children: ReactNode }) {
  const serverHtml = useServerHtml();
  const [opening] = useState(() => {
    let on = canWait && (serverHtml || !page.takingOver);
    if (serverHtml && typeof window !== "undefined") page.takingOver = true;
    return { is: () => on, end: () => { on = page.takingOver = false; } };
  });
  useEffect(() => opening.end(), [opening]);
  return <Opening value={opening.is}>{children}</Opening>;
}

/**
 * `Waits` is the part as Next loads it. Next adds the part's styles and a preload of its code to the server's HTML for
 * it, and the store opens complete.
 * A part that first shows later has a boundary of its own: only its place waits, with `instead` in it.
 */
function part<F extends File, P extends object>(file: F, pick: (code: Loaded[F]) => ComponentType<P>, Waits: ComponentType<P>) {
  return function StorePart({ instead = null, ...props }: P & { /** Shown until the part is there, and when it can't be loaded. */ instead?: ReactNode }) {
    const opening = use(Opening);
    // Chosen once: another component in its place would start over.
    const [{ Part, alone }] = useState(() => {
      const code = typeof window === "undefined" ? undefined : loaded[file];
      return { Part: code ? pick(code) : Waits, alone: !code && !opening() };
    });
    const shown = <Part {...(props as unknown as P)} />;
    return <PartBoundary file={file} instead={instead}>{alone ? <Suspense fallback={instead}>{shown}</Suspense> : shown}</PartBoundary>;
  };
}

// The import has to be written out inside dynamic(), or Next can't tell which files the page needs.
export const HeroMoving = part("photo", (code) => code.HeroMoving, dynamic(() => arrive("photo", import("./premium-photo-sections")).then((code) => code.HeroMoving)));
export const HeroDuo = part("photo", (code) => code.HeroDuo, dynamic(() => arrive("photo", import("./premium-photo-sections")).then((code) => code.HeroDuo)));
export const PhotoStrip = part("photo", (code) => code.PhotoStrip, dynamic(() => arrive("photo", import("./premium-photo-sections")).then((code) => code.PhotoStrip)));
export const ScrollingWords = part("photo", (code) => code.ScrollingWords, dynamic(() => arrive("photo", import("./premium-photo-sections")).then((code) => code.ScrollingWords)));
export const TileMosaic = part("photo", (code) => code.TileMosaic, dynamic(() => arrive("photo", import("./premium-photo-sections")).then((code) => code.TileMosaic)));

export const ProductSpotlight = part("product", (code) => code.ProductSpotlight, dynamic(() => arrive("product", import("./premium-product-sections")).then((code) => code.ProductSpotlight)));
export const ShopLook = part("product", (code) => code.ShopLook, dynamic(() => arrive("product", import("./premium-product-sections")).then((code) => code.ShopLook)));

export const BeforeAfter = part("story", (code) => code.BeforeAfter, dynamic(() => arrive("story", import("./premium-story-sections")).then((code) => code.BeforeAfter)));
export const StorySteps = part("story", (code) => code.StorySteps, dynamic(() => arrive("story", import("./premium-story-sections")).then((code) => code.StorySteps)));
export const FestiveCountdown = part("story", (code) => code.FestiveCountdown, dynamic(() => arrive("story", import("./premium-story-sections")).then((code) => code.FestiveCountdown)));

export const HeroProfile = part("profile", (code) => code.HeroProfile, dynamic(() => arrive("profile", import("./profile-sections")).then((code) => code.HeroProfile)));
export const ProfileTabRow = part("profile", (code) => code.ProfileTabRow, dynamic(() => arrive("profile", import("./profile-sections")).then((code) => code.ProfileTabRow)));
export const ProfilePanel = part("profile", (code) => code.ProfilePanel, dynamic(() => arrive("profile", import("./profile-sections")).then((code) => code.ProfilePanel)));
export const PhotoSection = part("profile", (code) => code.PhotoSection, dynamic(() => arrive("profile", import("./profile-sections")).then((code) => code.PhotoSection)));
export const StorySection = part("profile", (code) => code.StorySection, dynamic(() => arrive("profile", import("./profile-sections")).then((code) => code.StorySection)));
export const CategoriesTab = part("profile", (code) => code.CategoriesTab, dynamic(() => arrive("profile", import("./profile-sections")).then((code) => code.CategoriesTab)));
export const ContactTab = part("profile", (code) => code.ContactTab, dynamic(() => arrive("profile", import("./profile-sections")).then((code) => code.ContactTab)));

const Arrivals = dynamic(() => arrive("motion", import("./store-arrivals")).then((code) => code.StoreArrivals));
/**
 * Draws nothing, so nothing waits for it: the server's HTML gets its styles, and it starts whenever its code is there.
 * What the shopper has seen by then stays as it is.
 */
export function StoreArrivals(props: Omit<ComponentProps<typeof Arrivals>, "beforeRef">) {
  const { contentKey } = props;
  const serverHtml = useServerHtml();
  // Chosen once: another component in its place would forget what the shopper has seen.
  const [Part] = useState(() => loaded.motion?.StoreArrivals ?? Arrivals);
  const before = useRef<BeforeArrivals>({ at: contentKey, content: [], reached: 0 });
  // Before the arrivals' own effects, which may start in the same moment.
  useLayoutEffect(() => {
    const { current } = before;
    if (!current) return;
    if (current.at !== contentKey) before.current = { at: contentKey, content: [...current.content, current.at], reached: 0 };
    const look = () => {
      if (before.current) before.current.reached = Math.max(before.current.reached, window.scrollY + window.innerHeight);
    };
    look();
    window.addEventListener("scroll", look, { passive: true });
    return () => window.removeEventListener("scroll", look);
  }, [contentKey]);
  if (typeof window === "undefined") return <Arrivals {...props} beforeRef={before} />;
  return serverHtml ? null : <PartBoundary file="motion" instead={null}><Suspense fallback={null}><Part {...props} beforeRef={before} /></Suspense></PartBoundary>;
}
