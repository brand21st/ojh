"use client";

import { useContext, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent, type PointerEvent } from "react";
import { MoveHorizontal } from "lucide-react";
import { festiveGround } from "@/modules/storefront/layout/contrast";
import { completeSteps, FESTIVE_TEXT } from "@/modules/storefront/layout/premium";
import { SECTION_LABELS, SECTION_SETTINGS, type LayoutSection } from "@/modules/storefront/layout/schema";
import market from "./marketplace.module.css";
import { EmptySection, LiftedWords, titleFit, useWorking, withPhoto, type Photo } from "./premium-photo-sections";
import s from "./premium.module.css";
import { StoreImage } from "./store-image";
import { MotionContext, PauseButton, useLoop } from "./store-motion";
import { Action, remaining, SectionHead } from "./store-sections";

/** The premium sections that tell something: a comparison, a story and a festive offer. */

type Side = Photo & { label: string };
type Step = Photo & { title: string; body: string };

export const MIN_STEPS = 2;

/** The before and the after photo, or none unless both are there. */
export function comparedPhotos({ settings }: LayoutSection<"before_after">): Side[] {
  const sides = withPhoto([
    { url: settings.beforeUrl, alt: settings.beforeAlt, label: settings.beforeLabel },
    { url: settings.afterUrl, alt: settings.afterAlt, label: settings.afterLabel },
  ]);
  return sides.length < 2 ? [] : sides;
}

/** Empty when there are too few to show. */
export function storySteps({ settings }: LayoutSection<"story_steps">): Step[] {
  const steps = withPhoto(completeSteps(settings.steps).map(({ imageUrl, imageAlt, title, body }) => ({ url: imageUrl, alt: imageAlt, title, body })));
  return steps.length < MIN_STEPS ? [] : steps;
}

/* ---------- Before and after ---------- */

/** The divider never leaves the photo, so its handle can always be seen. */
const [LEAST, MOST] = [4, 96];
/** How far a finger goes before it is a drag and not a tap or a scroll. */
const DRAG_PX = 6;
const PHOTO_SIZES = "(max-width: 1440px) 96vw, 1384px";

export function BeforeAfter({ id, title, sides, first = false }: { id: string; title: string; sides: Side[]; /** Nothing above it has photos, so these load first. */ first?: boolean }) {
  const { working, fail } = useWorking(sides);
  const [divider, setDivider] = useState(50);
  const slider = useRef<HTMLInputElement>(null);
  const touch = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  if (working.length < 2) return <EmptySection label={SECTION_LABELS.before_after.label} hint="Add a before photo and an after photo." />;
  const [before, after] = working;

  const moveTo = ({ clientX, currentTarget }: PointerEvent<HTMLElement>) => {
    const { left, width } = currentTarget.getBoundingClientRect();
    if (width) setDivider(Math.min(MOST, Math.max(LEAST, ((clientX - left) / width) * 100)));
  };
  // The slider alone would do on a computer, but on an iPhone it only moves by its handle.
  const drag = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button || !event.isPrimary) return;
      const mouse = event.pointerType === "mouse";
      touch.current = { x: event.clientX, y: event.clientY, dragging: mouse };
      if (!mouse) return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      moveTo(event);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (!touch.current || !event.isPrimary) return;
      const [across, down] = [Math.abs(event.clientX - touch.current.x), Math.abs(event.clientY - touch.current.y)];
      if (!touch.current.dragging && (across < DRAG_PX || across <= down)) return;
      touch.current.dragging = true;
      moveTo(event);
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      const from = touch.current;
      if (!from || !event.isPrimary) return;
      touch.current = null;
      if (!from.dragging && Math.hypot(event.clientX - from.x, event.clientY - from.y) < DRAG_PX * 2) moveTo(event);
    },
    /** The browser scrolls the page with this touch. */
    onPointerCancel: () => { touch.current = null; },
    // Arrow keys work after a click, and nothing gets selected.
    onMouseDown: (event: MouseEvent) => {
      event.preventDefault();
      slider.current?.focus({ preventScroll: true });
    },
  };
  const names = [before.label || "Before", after.label || "After"];
  return (
    <section id={`section-${id}`} className={`${market.section} ${s.photos}`} aria-label={title ? undefined : "Before and after"} aria-labelledby={title ? `compare-${id}` : undefined}>
      <SectionHead id={`compare-${id}`} title={title} />
      <div className={s.compare} data-reveal="" style={{ "--divider": `${divider}%`, touchAction: "pan-y pinch-zoom" } as CSSProperties} {...drag}>
        {[after, before].map((side) => (
          <div key={side === before ? "before" : "after"} className={side === before ? `${s.side} ${s.before}` : s.side}>
            <StoreImage src={side.url} alt={side.alt} sizes={PHOTO_SIZES} preload={first} onFail={() => fail(side.url)} />
          </div>
        ))}
        <span className={s.divider} aria-hidden><span><MoveHorizontal size={20} /></span></span>
        {before.label ? <span className={s.sideLabel} aria-hidden>{before.label}</span> : null}
        {after.label ? <span className={s.sideLabel} data-side="after" aria-hidden>{after.label}</span> : null}
        <input ref={slider} type="range" min={LEAST} max={MOST} value={Math.round(divider)} aria-label={`Compare ${names[0]} and ${names[1]}`} aria-valuetext={`${Math.round(divider)}% ${names[0]}`} onChange={(event) => setDivider(Number(event.target.value))} />
      </div>
    </section>
  );
}

/* ---------- Story steps ---------- */

type StoryProps = { id: string; title: string; steps: Step[]; /** Nothing above it has photos, so its first photo loads first. */ first?: boolean };

export function StorySteps(props: StoryProps) {
  const { working, fail } = useWorking(props.steps);
  if (working.length < MIN_STEPS) return <EmptySection label={SECTION_LABELS.story_steps.label} hint={`Add ${MIN_STEPS} steps with photos to show this section.`} />;
  return <Story {...props} working={working} onPhotoFail={fail} />;
}

/** Narrower than this, the photo is above the text and not beside it (premium.module.css). */
const BESIDE_PX = 760;

/**
 * The step whose text is being read. Also tells the styles how much of the screen the store header covers.
 * Without motion nothing needs either.
 */
function useCurrentStep(count: number) {
  const box = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const moves = useContext(MotionContext) !== "off";
  useEffect(() => {
    const story = box.current;
    const header = document.querySelector<HTMLElement>(`.${market.header}`);
    if (!moves || !story || !header || typeof IntersectionObserver === "undefined") return;
    let watch: IntersectionObserver | null = null;
    let line = 0;
    const inView = new Set<number>();
    const onReach: IntersectionObserverCallback = (entries) => {
      for (const { target, isIntersecting } of entries) inView[isIntersecting ? "add" : "delete"](Number((target as HTMLElement).dataset.step));
      // Between two steps both can be in view: the later one shows until it has left.
      if (inView.size) setCurrent(Math.max(...inView));
    };
    function measure() {
      story!.style.setProperty("--bar", `${header!.offsetHeight}px`);
      // Where on the screen a step's text starts to count, in percent: the middle of the space it is read in.
      const at = header!.offsetWidth < BESIDE_PX ? 76 : 55;
      if (at === line) return;
      line = at;
      watch?.disconnect();
      inView.clear();
      const rootMargin = `-${line}% 0px -${99 - line}% 0px`;
      try {
        // Inside a frame, the margin only counts when the root is the document.
        watch = new IntersectionObserver(onReach, { root: document, rootMargin });
      } catch {
        watch = new IntersectionObserver(onReach, { rootMargin });
      }
      for (const step of story!.querySelectorAll("[data-step]")) watch.observe(step);
    }
    measure();
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    sizes?.observe(header);
    return () => {
      watch?.disconnect();
      sizes?.disconnect();
    };
  }, [moves, count]);
  return { box, current: Math.min(current, count - 1) };
}

/**
 * With motion the photos lie on top of each other and stay in view, and the one that belongs to the text shows.
 * Without it, and without JavaScript, every step is just its own photo and text.
 */
function Story({ id, title, steps, first = false, working, onPhotoFail }: StoryProps & { working: Step[]; onPhotoFail: (url: string) => void }) {
  const { box, current } = useCurrentStep(steps.length);
  const Heading = title ? "h3" : "h2";
  // A step without its photo keeps the one before it.
  const shown = [...steps.slice(0, current + 1).reverse(), ...steps.slice(current + 1)].find((step) => working.includes(step));
  return (
    <section id={`section-${id}`} className={`${market.section} ${s.photos}`} aria-label={title ? undefined : "Step by step"} aria-labelledby={title ? `story-${id}` : undefined}>
      <SectionHead id={`story-${id}`} title={title} />
      <div ref={box} className={s.story} style={{ "--rows": steps.length + 1 } as CSSProperties}>
        {steps.map((step, index) => (
          <div key={index} className={s.step} style={{ "--at": index } as CSSProperties}>
            {working.includes(step) ? (
              <div className={s.stepPhoto} data-on={step === shown ? "" : undefined}>
                <span><StoreImage src={step.url} alt={step.alt} sizes="(max-width: 759px) 94vw, 54vw" preload={first && index === 0} onFail={() => onPhotoFail(step.url)} /></span>
              </div>
            ) : null}
            <div className={s.stepCopy} data-step={index}>
              <Heading className={s.heroTitle} data-reveal="" {...titleFit(step.title)}>{step.title}</Heading>
              {step.body ? <p data-reveal="">{step.body}</p> : null}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ---------- Festive countdown ---------- */

const BUILT_IN = SECTION_SETTINGS.countdown.parse({});
/** What the seller wrote. The words a new countdown starts with promise a deadline or a limited offer. */
const written = (value: string, builtIn: string) => {
  const plain = (text: string) => text.trim().toLowerCase().replace(/[\s.!…]+$/, "");
  return plain(value) === plain(builtIn) ? "" : value;
};

/** What shoppers read. The editor compares it with what the seller typed. */
export function festiveWords(settings: LayoutSection<"countdown">["settings"], ended: boolean) {
  const ctaLabel = settings.ctaLabel && FESTIVE_TEXT.ctaLabel;
  if (ended) return { eyebrow: "", title: FESTIVE_TEXT.title, body: "", ctaLabel };
  return {
    eyebrow: written(settings.eyebrow, BUILT_IN.eyebrow),
    title: (settings.endsAt ? settings.title : written(settings.title, BUILT_IN.title)) || FESTIVE_TEXT.title,
    body: settings.body,
    ctaLabel: written(settings.ctaLabel, BUILT_IN.ctaLabel) || ctaLabel,
  };
}

const everySecond = (onTick: () => void) => {
  const timer = window.setInterval(onTick, 1000);
  return () => window.clearInterval(timer);
};
const never = () => () => {};
const sectionId = (id: string) => `section-${id}`;

/**
 * Whole seconds until the end: null without an end date, and before the page is ready.
 * The first answer in the browser must be the one the server gave, however long ago that was, so it is read from the page.
 */
function useSecondsLeft(id: string, endsAt: string | null) {
  const left = () => (endsAt ? Math.max(0, Math.floor((Date.parse(endsAt) - Date.now()) / 1000)) : null);
  const sent = () => {
    const section = typeof document === "undefined" ? null : document.getElementById(sectionId(id));
    return (section ? section.hasAttribute("data-ended") : left() === 0) ? 0 : null;
  };
  return useSyncExternalStore(endsAt ? everySecond : never, left, sent);
}

const PETALS = Array.from({ length: 18 }, (_, i) => ({ left: `${(i * 37) % 100}%`, "--drift": `${((i % 5) - 2) * 40}px`, "--fall": `${7 + (i % 6)}s`, "--from": `-${((i * 17) % 90) / 10}s` }) as CSSProperties);

export function FestiveCountdown({ section: { id, settings }, accent, linkFor }: { section: LayoutSection<"countdown">; accent: string; linkFor: (href: string) => string }) {
  const section = useRef<HTMLElement>(null);
  const { moving, paused, toggle, available } = useLoop(section);
  const left = useSecondsLeft(id, settings.endsAt);
  const ended = left === 0;
  const { eyebrow, title, body, ctaLabel } = festiveWords(settings, ended);
  const href = settings.ctaHref ? linkFor(settings.ctaHref) : "";
  const { days, hours, mins, secs } = remaining((left ?? 0) * 1000);
  return (
    <section ref={section} id={sectionId(id)} className={`${s.photos} ${s.wide} ${s.festive}`} style={{ "--ground": festiveGround(accent) } as CSSProperties} data-ended={ended ? "" : undefined} data-moving={moving ? "" : undefined} aria-labelledby={`festive-${id}`}>
      {available ? <div className={s.petals} aria-hidden>{PETALS.map((style, index) => <i key={index} style={style} />)}</div> : null}
      {eyebrow ? <p className={s.festiveEyebrow} data-reveal="">{eyebrow}</p> : null}
      <h2 id={`festive-${id}`} className={s.heroTitle} data-reveal="" {...titleFit(title)}><LiftedWords text={title} /></h2>
      {body ? <p data-reveal="">{body}</p> : null}
      {settings.endsAt && !ended ? (
        <div className={s.clock} role="timer" data-reveal="" aria-label={left === null ? "Offer timer" : `${days} days ${hours} hours ${mins} minutes left`}>
          {Object.entries({ days, hours, mins, secs }).map(([label, value]) => <span key={label}><strong>{left === null ? "--" : String(value).padStart(2, "0")}</strong>{label}</span>)}
        </div>
      ) : null}
      {ctaLabel && href ? <div data-reveal=""><Action to={{ href }} className={`${market.primary} ${s.heroButton}`}>{ctaLabel}</Action></div> : null}
      {available ? <div className={s.tickerPause}><PauseButton paused={paused} onToggle={toggle} label="petals" /></div> : null}
    </section>
  );
}
