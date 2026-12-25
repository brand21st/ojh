"use client";

import { useContext, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type FocusEvent, type ReactNode } from "react";
import { completeTiles } from "@/modules/storefront/layout/premium";
import { PREMIUM_ROW_LIMITS as LIMITS, SECTION_LABELS, type LayoutSection } from "@/modules/storefront/layout/schema";
import { cardName } from "@/modules/storefront/variants";
import market from "./marketplace.module.css";
import s from "./premium.module.css";
import { usePreviewEditing } from "./preview-mark";
import { StoreImage } from "./store-image";
import { MotionContext, PauseButton, useLoop } from "./store-motion";
import { Action, SectionHead, type ActionTarget, type HeroHeading } from "./store-sections";
import type { StoreCategory, StoreProduct } from "./store-types";
import { widestWord } from "./word-width";

/** The premium sections that are made of photos and large words, and what each of them shows. */

export type Photo = { url: string; alt: string };
type LinkedPhoto = Photo & { to?: ActionTarget; /** Names the link. */ label: string };
type Tile = LinkedPhoto;

/** Turns what a photo is of into where it leads. */
export type PhotoLinks = { seller: (href: string) => ActionTarget | undefined; category: (category: StoreCategory) => ActionTarget; product: (product: StoreProduct) => ActionTarget };

export const MIN_STRIP_PHOTOS = 3;
export const MIN_TILES = 2;

export const withPhoto = <T extends { url: string }>(photos: T[]) => photos.filter((photo) => photo.url && !photo.url.startsWith("#"));

const productPhotos = (products: StoreProduct[], links: PhotoLinks, max: number): LinkedPhoto[] =>
  products.filter((product) => product.imageUrls[0]).slice(0, max).map((product) => ({ url: product.imageUrls[0], alt: "", label: cardName(product), to: links.product(product) }));

export function heroPhotos(settings: LayoutSection<"hero">["settings"], products: StoreProduct[]): Photo[] {
  const own = withPhoto(settings.photos);
  const photos = own.length ? own : products.filter((product) => product.imageUrls[0]).map((product) => ({ url: product.imageUrls[0], alt: "" }));
  return [...new Map(photos.map((photo) => [photo.url, photo])).values()].slice(0, LIMITS.heroPhotos);
}

/** Empty when there are too few to show. */
export function stripPhotos({ settings }: LayoutSection<"photo_strip">, products: StoreProduct[], links: PhotoLinks): LinkedPhoto[] {
  const own = withPhoto(settings.photos).map(({ url, alt, href }, index) => ({ url, alt, label: alt || `Photo ${index + 1}`, to: links.seller(href) }));
  const photos = own.length ? own : productPhotos(products, links, LIMITS.stripPhotos);
  return photos.length < MIN_STRIP_PHOTOS ? [] : photos;
}

export function shownWords({ settings }: LayoutSection<"scrolling_words">, categories: StoreCategory[]): string[] {
  const own = settings.words.filter((word) => word.trim());
  return own.length || categories.length < 2 ? own : categories.slice(0, LIMITS.words).map((category) => category.name);
}

/** Empty when there are too few to show. */
export function mosaicTiles({ settings }: LayoutSection<"tile_mosaic">, categories: StoreCategory[], products: StoreProduct[], links: PhotoLinks): Tile[] {
  const own = completeTiles(settings.tiles).map((tile) => ({ url: tile.imageUrl, alt: tile.imageAlt, label: tile.label, to: links.seller(tile.href) }));
  const ofCategories = categories.flatMap((category) => {
    const url = category.imageUrl || category.photoUrl;
    return url ? [{ url, alt: "", label: category.name, to: links.category(category) }] : [];
  }).slice(0, LIMITS.tiles);
  const tiles = own.length ? own : ofCategories.length >= MIN_TILES ? ofCategories : productPhotos(products, links, LIMITS.tiles);
  return tiles.length < MIN_TILES ? [] : tiles;
}

/** Stands in for a section that shoppers don't see yet. Only in an editor. */
export function EmptySection({ label, hint }: { label: string; hint: string }) {
  return usePreviewEditing() ? <div className={s.empty}><strong>{label}</strong><span>{hint}</span></div> : null;
}

/** Leaves out the photos that turn out not to load. */
export function useWorking<T extends Photo>(photos: T[]) {
  const [failed, setFailed] = useState<string[]>([]);
  return { working: photos.filter((photo) => !failed.includes(photo.url)), fail: (url: string) => setFailed((current) => [...current, url]) };
}

/* ---------- Heroes ---------- */

type HeroProps = { id: string; title: string; subtitle: string; ctaLabel: string; photos: Photo[]; cta: ActionTarget; heading: HeroHeading };

const LONG_TITLE = 32;
/** So that large text takes the size its widest word needs. */
const widest = (text: string) => ({ "--widest": widestWord(text) }) as CSSProperties;
/** For a large heading (.heroTitle), so that it takes the size its words need. */
export const titleFit = (title: string) => ({ "data-long": title.length > LONG_TITLE ? "" : undefined, style: widest(title) });

/** Every word rises from behind an edge. */
export function LiftedWords({ text }: { text: string }) {
  return text.split(/\s+/).filter(Boolean).map((word, index) => (
    <span key={index}>{index ? " " : null}<span className={s.word}><span style={{ "--at": Math.min(index, 5) } as CSSProperties}>{word}</span></span></span>
  ));
}

function HeroCopy({ id, title, subtitle, ctaLabel, cta, heading: Heading }: Omit<HeroProps, "photos">) {
  return (
    <div className={s.heroCopy}>
      <Heading id={`hero-${id}`} className={s.heroTitle} data-reveal="" {...titleFit(title)}><LiftedWords text={title} /></Heading>
      {subtitle ? <p data-reveal="">{subtitle}</p> : null}
      <div data-reveal=""><Action to={cta} className={`${market.primary} ${s.heroButton}`}>{ctaLabel}</Action></div>
    </div>
  );
}

const never = () => () => {};
/** The shopper asked their browser to use less data. */
function useDataSaver() {
  return useSyncExternalStore(never, () => Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData), () => false);
}

const PHOTO_MS = 5000;

/** Wide photos that drift and change. The others are asked for once the first is there, and only when they will be shown. */
export function HeroMoving({ photos, ...copy }: HeroProps) {
  const section = useRef<HTMLElement>(null);
  const { working, fail } = useWorking(photos);
  const loop = useLoop(section);
  const saver = useDataSaver();
  const [loaded, setLoaded] = useState<string[]>([]);
  const [shown, setShown] = useState("");
  /** Stays under the new photo while that one fades in. */
  const [covered, setCovered] = useState("");
  const current = Math.max(0, working.findIndex((photo) => photo.url === shown));
  const url = working[current]?.url;
  const changes = loop.available && !saver && working.length > 1;
  const next = [...working.slice(current + 1), ...working.slice(0, current)].find((photo) => loaded.includes(photo.url))?.url;
  const moving = Boolean(changes && loop.moving && url && next && loaded.includes(url));

  /** What is left of the photo's time when it is paused. */
  const left = useRef({ url: "", ms: PHOTO_MS });
  useEffect(() => {
    if (!moving || !url || !next) return;
    if (left.current.url !== url) left.current = { url, ms: PHOTO_MS };
    const started = Date.now();
    const timer = window.setTimeout(() => {
      left.current = { url: "", ms: PHOTO_MS };
      setCovered(url);
      setShown(next);
    }, left.current.ms);
    return () => {
      window.clearTimeout(timer);
      if (left.current.url) left.current.ms = Math.max(0, left.current.ms - (Date.now() - started));
    };
  }, [moving, url, next]);

  const others = changes && loaded.length > 0;
  return (
    <section ref={section} id={`section-${copy.id}`} className={`${s.photos} ${s.wide} ${s.moving}`} data-blank={working.length ? undefined : ""} data-moving={moving ? "" : undefined} data-many={working.length > 1 ? "" : undefined} aria-labelledby={`hero-${copy.id}`}>
      {working.map((photo, index) => {
        const state = index === current ? "on" : photo.url === covered ? "covered" : undefined;
        if (!state && !others) return null;
        return (
          <div key={photo.url} className={s.slide} data-state={state} data-drift={changes ? (index % 2 ? "in" : "out") : undefined} aria-hidden={state !== "on" || undefined}
            onTransitionEnd={state === "on" ? (event) => { if (event.target === event.currentTarget) setCovered(""); } : undefined}>
            <StoreImage src={photo.url} alt={photo.alt} sizes="100vw" preload={index === 0} eager objectPosition="50% 14%" onLoad={() => setLoaded((all) => (all.includes(photo.url) ? all : [...all, photo.url]))} onFail={() => fail(photo.url)} />
          </div>
        );
      })}
      <HeroCopy {...copy} />
      {changes ? (
        <div className={s.heroControls}>
          <PauseButton paused={loop.paused} onToggle={loop.toggle} label="photos" />
          <span className={s.dots} aria-hidden>{working.map((photo, index) => <i key={photo.url} data-on={index === current ? "" : undefined} />)}</span>
        </div>
      ) : null}
    </section>
  );
}

/** Two photos beside the copy. Phones show the first. */
export function HeroDuo({ photos, ...copy }: HeroProps) {
  const { working, fail } = useWorking(photos);
  const [large, small] = working;
  return (
    <section id={`section-${copy.id}`} className={`${s.photos} ${s.duo}`} data-count={Math.min(working.length, 2)} data-blank={large ? undefined : ""} aria-labelledby={`hero-${copy.id}`}>
      <HeroCopy {...copy} />
      {large ? <div className={s.duoLarge} data-reveal="photo"><StoreImage key={large.url} src={large.url} alt={large.alt} sizes="(max-width: 759px) 94vw, 40vw" preload objectPosition="50% 25%" onFail={() => fail(large.url)} /></div> : null}
      {small ? <div className={s.duoSmall} data-reveal="photo"><StoreImage key={small.url} src={small.url} alt={small.alt} sizes="24vw" objectPosition="50% 25%" onFail={() => fail(small.url)} /></div> : null}
    </section>
  );
}

/* ---------- Things that scroll by ---------- */

/**
 * A row that moves without an end: its items, repeated until they fill any screen, move by one round and start over.
 * Without motion they are shown once. `width` is about how much of a screen one round fills.
 */
function Ticker({ as: Track = "div", items, width, seconds, label, className, children }: { as?: "ul" | "div"; items: number; width: number; /** Per round. */ seconds: number; label: string; className: string; children: (at: number, near: boolean) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const { moving, paused, toggle, available } = useLoop(box);
  const still = useContext(MotionContext) === "off";
  // Every other item looks different, so an odd number needs two turns before it starts over.
  const turns = items % 2 ? 2 : 1;
  const rounds = still ? 1 : 1 + Math.ceil(1 / (width * turns));
  const count = still ? items : items * turns * rounds;
  // Focus on a link that is out of view scrolls the box, which nothing would scroll back. Not when only the window loses focus.
  const onBlur = ({ target, currentTarget, relatedTarget }: FocusEvent<HTMLElement>) => {
    if (available && box.current && target !== document.activeElement && !currentTarget.contains(relatedTarget)) box.current.scrollLeft = 0;
  };
  return (
    <div ref={box} className={`${s.ticker} ${className}`} data-still={still ? "" : undefined} data-ready={available ? "" : undefined} data-moving={moving ? "" : undefined}>
      <Track className={s.track} onBlur={onBlur} style={{ "--round": `${-100 / rounds}%`, "--seconds": seconds * turns } as CSSProperties}>
        {Array.from({ length: count }, (_, at) => children(at, moving))}
      </Track>
      {available ? <div className={s.tickerPause}><PauseButton paused={paused} onToggle={toggle} label={label} /></div> : null}
    </div>
  );
}

export function PhotoStrip({ id, title, photos, first = false }: { id: string; title: string; photos: LinkedPhoto[]; /** Nothing above it has photos, so these load first. */ first?: boolean }) {
  const { working, fail } = useWorking(photos);
  if (!working.length) return <EmptySection label={SECTION_LABELS.photo_strip.label} hint={`Add at least ${MIN_STRIP_PHOTOS} photos and this will show in your store.`} />;
  return (
    <section id={`section-${id}`} className={`${s.photos} ${s.stripSection}`} aria-label={title ? undefined : "Photos"} aria-labelledby={title ? `strip-${id}` : undefined}>
      <SectionHead id={`strip-${id}`} title={title} />
      {/* A photo is at least a seventh of the screen wide. */}
      <Ticker as="ul" items={working.length} width={working.length / 7} seconds={working.length} label="photos" className={`${s.wide} ${s.strip}`}>
        {(at, near) => {
          const [index, repeat] = [at % working.length, at >= working.length];
          const photo = working[index];
          const image = <StoreImage src={photo.url} alt={repeat || photo.to ? "" : photo.alt} sizes="(max-width: 772px) 170px, (max-width: 1500px) 22vw, 330px" preload={first && !repeat && index < 3} eager={near} objectPosition="50% 25%" onFail={() => fail(photo.url)} />;
          return (
            <li key={at} aria-hidden={repeat || undefined}>
              {photo.to ? <Action to={photo.to} aria-label={photo.label} tabIndex={repeat ? -1 : undefined}>{image}</Action> : image}
            </li>
          );
        }}
      </Ticker>
    </section>
  );
}

export function ScrollingWords({ id, words }: { id: string; words: string[] }) {
  if (!words.length) return <EmptySection label={SECTION_LABELS.scrolling_words.label} hint="Add a few words about your store, or at least 2 categories." />;
  const letters = words.reduce((total, word) => total + word.length + 1, 0);
  return (
    <section id={`section-${id}`} className={`${s.photos} ${s.wide} ${s.words}`} style={widest(words.join(" "))}>
      <p className="sr-only">{words.join(", ")}</p>
      {/* About 28 letters fill the widest screen. */}
      <Ticker items={words.length} width={letters / 28} seconds={letters / 4} label="words" className={s.wordRow}>
        {(at) => <span key={at} aria-hidden>{words[at % words.length]}</span>}
      </Ticker>
    </section>
  );
}

/* ---------- Mosaic ---------- */

/** Tile shapes that fill every row, on phones (2 columns) and wider screens (4). Any other tile takes one place. */
const SHAPES: Record<number, Array<"big" | "wide" | undefined>> = {
  2: ["big", "big"],
  3: ["big", "wide", "wide"],
  4: ["big", undefined, undefined, "wide"],
  5: ["big"],
  6: ["big", undefined, undefined, "wide", "wide", "wide"],
};

export function TileMosaic({ id, title, tiles, first = false }: { id: string; title: string; tiles: Tile[]; /** Nothing above it has photos, so these load first. */ first?: boolean }) {
  const { working, fail } = useWorking(tiles);
  if (!tiles.length) return <EmptySection label={SECTION_LABELS.tile_mosaic.label} hint={`Add at least ${MIN_TILES} tiles with a photo and a label.`} />;
  return (
    <section id={`section-${id}`} className={`${market.section} ${s.photos}`} aria-label={title ? undefined : "Explore the store"} aria-labelledby={title ? `mosaic-${id}` : undefined}>
      <SectionHead id={`mosaic-${id}`} title={title} />
      <div className={s.mosaic}>
        {tiles.map((tile, index) => {
          const shape = SHAPES[tiles.length]?.[index];
          const props = { className: s.tile, "data-tile": shape ?? "", "data-reveal": "" };
          const content = (
            <>
              {working.includes(tile) ? <span className={s.tilePhoto}><StoreImage src={tile.url} alt={tile.alt} sizes={shape ? "(max-width: 759px) 94vw, 50vw" : "(max-width: 759px) 46vw, 25vw"} preload={first && index < 3} objectPosition="50% 25%" onFail={() => fail(tile.url)} /></span> : null}
              <span className={s.tileLabel} style={widest(tile.label)}>{tile.label}</span>
            </>
          );
          return tile.to ? <Action key={index} to={tile.to} {...props}>{content}</Action> : <div key={index} {...props}>{content}</div>;
        })}
      </div>
    </section>
  );
}
