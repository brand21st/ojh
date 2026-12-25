"use client";

import { useContext, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { cardInStock, cardName } from "@/modules/storefront/variants";
import { openHere, ProductBuy, ProductPrice } from "./marketplace-tile";
import type { ProfileView } from "./profile";
import { StoreImage } from "./store-image";
import { MotionContext, PauseButton, useTabShown } from "./store-motion";
import type { StoreProduct } from "./store-types";
import { useDialogFocus } from "./use-dialog-focus";
import s from "./product-viewer.module.css";

const SLIDE_MS = 5000;
/** A finger held longer than this is stopping the story, not tapping. */
const TAP_MS = 350;
const SWIPE = 40;
const SWIPE_AWAY = 80;
const PHOTO_SIZES = "(max-width: 599px) 100vw, 480px";

export type ProductViewerProps = {
  view: ProfileView;
  quantity: (id: string) => number;
  onAdd: (product: StoreProduct) => void;
  onDecrease: (id: string) => void;
  productHref: (product: StoreProduct) => string | undefined;
  onDetails: (product: StoreProduct) => void;
  /** Where the story's last slide leads. */
  categoryHref: string;
  onSeeAll: () => void;
  onClose: () => void;
};

/** Products on the whole screen, one at a time. A story has bars, may move on by itself and ends at its category. */
export default function ProductViewer({ view, quantity, onAdd, onDecrease, productHref, onDetails, categoryHref, onSeeAll, onClose }: ProductViewerProps) {
  const { items } = view;
  const story = view.kind === "story" ? view.category : null;
  const [index, setIndex] = useState(view.index);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [ready, setReady] = useState<{ id: string; ratio?: number } | null>(null);
  const [said, setSaid] = useState("");
  const details = useRef<HTMLDivElement>(null);
  const dialog = useDialogFocus<HTMLDivElement>(onClose);
  const tabShown = useTabShown();
  const moves = useContext(MotionContext) !== "off" && story !== null;
  const last = story ? items.length : items.length - 1;
  const product = items.at(index);
  const running = moves && !paused && !held && !choosing && tabShown && Boolean(product) && ready?.id === product?.id;

  /** What is left of the slide's time when it is paused. */
  const left = useRef({ index: -1, ms: SLIDE_MS });
  useEffect(() => {
    if (!running) return;
    if (left.current.index !== index) left.current = { index, ms: SLIDE_MS };
    const started = Date.now();
    const timer = window.setTimeout(() => {
      setIndex(index + 1);
      setSaid("");
    }, left.current.ms);
    return () => {
      window.clearTimeout(timer);
      left.current.ms = Math.max(0, left.current.ms - (Date.now() - started));
    };
  }, [running, index]);

  // The button that had the focus can go with its slide, or give way to a counter once the product is in the cart.
  const inCart = product ? quantity(product.id) : 0;
  const shownIndex = useRef(index);
  useEffect(() => {
    const sameSlide = shownIndex.current === index;
    shownIndex.current = index;
    if (!dialog.current || dialog.current.contains(document.activeElement)) return;
    const buttons = sameSlide ? details.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") : null;
    (buttons?.[buttons.length - 1] ?? dialog.current).focus({ preventScroll: true });
  }, [dialog, index, inCart]);

  const photo = useRef<HTMLDivElement>(null);
  function onPhotoLoad(id: string) {
    const { naturalWidth = 0, naturalHeight = 0 } = photo.current?.querySelector("img") ?? {};
    setReady({ id, ratio: naturalWidth / naturalHeight || undefined });
  }
  const ratio = product && ready?.id === product.id ? ready.ratio : undefined;

  function go(step: 1 | -1) {
    const next = index + step;
    if (next < 0 || next > last) return;
    const item = items.at(next);
    setIndex(next);
    // Back to a slide seen before: it gets its full time again.
    left.current = { index: -1, ms: SLIDE_MS };
    setChoosing(Boolean(details.current?.contains(document.activeElement)));
    setSaid(item ? `${next + 1} of ${items.length}: ${cardName(item)}` : `See all in ${story?.name}`);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowRight") go(1);
    else if (event.key === "ArrowLeft") go(-1);
    else return;
    event.preventDefault();
  }

  function add(item: StoreProduct) {
    setPaused(true);
    onAdd(item);
    if (!item.group) setSaid(`Added to cart: ${cardName(item)}`);
  }

  const start = useRef<{ x: number; y: number; at: number } | null>(null);
  useEffect(() => {
    const release = () => setHeld(false);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, []);
  function onPhotoDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button > 0 || !event.isPrimary) return;
    start.current = { x: event.clientX, y: event.clientY, at: event.timeStamp };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }
  function onPhotoUp(event: PointerEvent<HTMLDivElement>) {
    const from = start.current;
    start.current = null;
    if (!from) return;
    const [x, y] = [event.clientX - from.x, event.clientY - from.y];
    if (y > SWIPE_AWAY && y > Math.abs(x)) onClose();
    else if (Math.abs(x) > SWIPE && Math.abs(x) > Math.abs(y)) go(x < 0 ? 1 : -1);
    else if (story && Math.hypot(x, y) < 10 && event.timeStamp - from.at < TAP_MS) {
      const box = event.currentTarget.getBoundingClientRect();
      go(from.x - box.left < box.width / 3 ? -1 : 1);
    }
  }

  const upcoming = items.at(index + 1)?.imageUrls[0];
  const href = product && productHref(product);
  return (
    <div className={s.screen} data-view={view.kind} onPointerDown={() => setHeld(true)} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-label={story ? story.name : "Quick view"} tabIndex={-1} className={s.stage} onKeyDown={onKeyDown}>
        {story ? (
          <div className={s.bars} aria-hidden data-running={running || undefined}>
            {[...items, null].map((item, at) => <i key={at} data-state={at < index ? "done" : at > index ? undefined : moves && item ? "on" : "done"} />)}
          </div>
        ) : null}
        <div className={s.top}>
          <p>
            <strong>{story ? story.name : product ? cardName(product) : ""}</strong>
            {items.length > 1 || story ? <span>{product ? `${index + 1} of ${items.length}` : `${items.length} shown`}</span> : null}
          </p>
          {moves ? <PauseButton paused={paused} onToggle={() => setPaused((current) => !current)} label="story" /> : null}
          <button type="button" data-autofocus="" aria-label="Close" onClick={onClose}><X size={22} aria-hidden /></button>
        </div>
        <div className={s.photoArea}>
          <div ref={photo} className={s.photo} data-photo="" style={ratio ? { "--photo-ratio": ratio } as CSSProperties : undefined} data-shaped={ratio ? "" : undefined} data-end={product ? undefined : ""} onPointerDown={onPhotoDown} onPointerUp={onPhotoUp} onPointerCancel={() => { start.current = null; }}>
            {product ? (
              product.imageUrls[0]
                ? <StoreImage key={product.id} src={product.imageUrls[0]} alt={cardName(product)} sizes={PHOTO_SIZES} eager onLoad={() => onPhotoLoad(product.id)} onFail={() => setReady({ id: product.id })} />
                : <span className={s.name}>{cardName(product)}</span>
            ) : <span className={s.name}>That is all for now</span>}
          </div>
          {last > 0 ? <>
            <button type="button" className={s.step} data-side="left" aria-label="Previous" aria-disabled={index === 0 || undefined} onClick={() => go(-1)}><ChevronLeft size={22} aria-hidden /></button>
            <button type="button" className={s.step} data-side="right" aria-label="Next" aria-disabled={index === last || undefined} onClick={() => go(1)}><ChevronRight size={22} aria-hidden /></button>
          </> : null}
          {upcoming ? <span className={s.upcoming} aria-hidden><StoreImage key={upcoming} src={upcoming} alt="" sizes={PHOTO_SIZES} eager /></span> : null}
        </div>
        {/* The slide does not change under a finger or focus that is about to press something. */}
        <div ref={details} className={s.details} onFocus={() => setChoosing(true)} onBlur={() => setChoosing(false)} onPointerEnter={(event) => { if (event.pointerType === "mouse") setChoosing(true); }} onPointerLeave={(event) => { if (event.pointerType === "mouse") setChoosing(false); }}>
          {product ? <>
            <h2>{cardName(product)}</h2>
            <ProductPrice product={product} size="lg" />
            <div className={s.buy} data-soldout={!cardInStock(product) || undefined}>
              <ProductBuy product={product} quantity={inCart} onAdd={() => add(product)} onDecrease={() => { onDecrease(product.id); setSaid(""); }} size="lg" />
              <a className={s.more} href={href ?? "#"} data-opens-here="" onClick={openHere(() => onDetails(product))}>View details<span className="sr-only"> of {cardName(product)}</span></a>
            </div>
          </> : story ? <a className={s.all} href={categoryHref} data-opens-here="" onClick={openHere(onSeeAll)}>See all in {story.name}</a> : null}
          <p role="status" className={said.startsWith("Added") ? s.added : "sr-only"}>{said}</p>
        </div>
      </div>
    </div>
  );
}
