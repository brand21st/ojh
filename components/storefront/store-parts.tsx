"use client";

import dynamic from "next/dynamic";
import { Component, createContext, use, useEffect, useState, type ComponentType, type ReactNode } from "react";
import type { LayoutSection } from "@/modules/storefront/layout/schema";
import { homeFeatured, sectionContent } from "./section-content";
import { profileOf } from "./profile";
import type { StorePayload } from "./store-types";

/**
 * The parts that only some stores use. A store downloads the code and styles of those it shows, and no others, so
 * nothing that every store loads may import these files itself (store-parts.test.tsx).
 *
 * The server's HTML has them like everything else, with their styles, and the page becomes interactive once their code
 * is there too. There is no Suspense boundary on purpose: a state change during loading would replace the HTML with it.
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
function keep<F extends File>(file: F, code: Loaded[F]) {
  loaded[file] = code;
  return code;
}

const ALL = Object.keys(FILES) as File[];

/** Gets parts before they are shown, so that they are there at once. Never fails: a part that did not come is asked for again when it is shown. */
export async function loadParts(files: Iterable<File> = ALL) {
  // What the page came with is here already, in files of its own: asking again would download it twice.
  await Promise.allSettled([...files].filter((file) => !loaded[file]).map(async (file) => keep(file, await FILES[file]())));
}

/** The parts this page of a store shows, or the store behind an opened product. */
export function partsOf(store: StorePayload): Set<File> {
  const parts = new Set<File>();
  if (!store.marketplace) return parts;
  if ((store.layout?.motion ?? "off") !== "off") parts.add("motion");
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
class PartBoundary extends Component<{ instead: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.instead : this.props.children;
  }
}

const Opening = createContext<() => boolean>(() => true);
/** Tells parts whether the store is only now being opened: on the server, while React takes over its HTML, or coming from another page. */
export function StoreParts({ children }: { children: ReactNode }) {
  const [opening] = useState(() => {
    let on = true;
    return { is: () => on, end: () => { on = false; } };
  });
  useEffect(() => opening.end(), [opening]);
  return <Opening value={opening.is}>{children}</Opening>;
}

/**
 * `Waits` is the part in a store that is being opened. Next adds the part's styles and a preload of its code to the
 * server's HTML for it, and the store opens complete.
 * A part that first shows later must not wait like that, which would hide the page: until its code is there, nothing shows.
 */
function part<F extends File, P extends object>(file: F, pick: (code: Loaded[F]) => ComponentType<P>, Waits: ComponentType<P>) {
  return function StorePart({ instead = null, ...props }: P & { /** Shown when the part can't be loaded. */ instead?: ReactNode }) {
    const opening = use(Opening);
    // Chosen once: another component in its place would start over.
    const [Part, setPart] = useState<ComponentType<P> | null>(() => {
      const code = typeof window === "undefined" ? undefined : loaded[file];
      return code ? pick(code) : opening() ? Waits : null;
    });
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (Part) return;
      let here = true;
      FILES[file]().then(
        (code) => { if (here) setPart(() => pick(keep(file, code as Loaded[F]))); },
        () => { if (here) setFailed(true); }
      );
      return () => { here = false; };
    }, [Part]);
    if (!Part) return failed ? instead : null;
    return <PartBoundary instead={instead}><Part {...(props as unknown as P)} /></PartBoundary>;
  };
}

// The import has to be written out inside dynamic(), or Next can't tell which files the page needs.
export const HeroMoving = part("photo", (code) => code.HeroMoving, dynamic(() => import("./premium-photo-sections").then((code) => keep("photo", code).HeroMoving)));
export const HeroDuo = part("photo", (code) => code.HeroDuo, dynamic(() => import("./premium-photo-sections").then((code) => keep("photo", code).HeroDuo)));
export const PhotoStrip = part("photo", (code) => code.PhotoStrip, dynamic(() => import("./premium-photo-sections").then((code) => keep("photo", code).PhotoStrip)));
export const ScrollingWords = part("photo", (code) => code.ScrollingWords, dynamic(() => import("./premium-photo-sections").then((code) => keep("photo", code).ScrollingWords)));
export const TileMosaic = part("photo", (code) => code.TileMosaic, dynamic(() => import("./premium-photo-sections").then((code) => keep("photo", code).TileMosaic)));

export const ProductSpotlight = part("product", (code) => code.ProductSpotlight, dynamic(() => import("./premium-product-sections").then((code) => keep("product", code).ProductSpotlight)));
export const ShopLook = part("product", (code) => code.ShopLook, dynamic(() => import("./premium-product-sections").then((code) => keep("product", code).ShopLook)));

export const BeforeAfter = part("story", (code) => code.BeforeAfter, dynamic(() => import("./premium-story-sections").then((code) => keep("story", code).BeforeAfter)));
export const StorySteps = part("story", (code) => code.StorySteps, dynamic(() => import("./premium-story-sections").then((code) => keep("story", code).StorySteps)));
export const FestiveCountdown = part("story", (code) => code.FestiveCountdown, dynamic(() => import("./premium-story-sections").then((code) => keep("story", code).FestiveCountdown)));

export const HeroProfile = part("profile", (code) => code.HeroProfile, dynamic(() => import("./profile-sections").then((code) => keep("profile", code).HeroProfile)));
export const ProfileTabRow = part("profile", (code) => code.ProfileTabRow, dynamic(() => import("./profile-sections").then((code) => keep("profile", code).ProfileTabRow)));
export const ProfilePanel = part("profile", (code) => code.ProfilePanel, dynamic(() => import("./profile-sections").then((code) => keep("profile", code).ProfilePanel)));
export const PhotoSection = part("profile", (code) => code.PhotoSection, dynamic(() => import("./profile-sections").then((code) => keep("profile", code).PhotoSection)));
export const StorySection = part("profile", (code) => code.StorySection, dynamic(() => import("./profile-sections").then((code) => keep("profile", code).StorySection)));
export const CategoriesTab = part("profile", (code) => code.CategoriesTab, dynamic(() => import("./profile-sections").then((code) => keep("profile", code).CategoriesTab)));
export const ContactTab = part("profile", (code) => code.ContactTab, dynamic(() => import("./profile-sections").then((code) => keep("profile", code).ContactTab)));

export const StoreArrivals = part("motion", (code) => code.StoreArrivals, dynamic(() => import("./store-arrivals").then((code) => keep("motion", code).StoreArrivals)));
