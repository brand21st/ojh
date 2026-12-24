"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { Container } from "@/components/ui/container";
import { SectionHeading } from "@/components/ui/section-heading";
import { cn } from "@/lib/utils";

const SLIDE_MS = 5000;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void) {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const controlClass =
  "inline-flex size-11 items-center justify-center rounded-full border border-border bg-white text-ink transition-colors hover:border-brand hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2";

/** A section of cards that scrolls on its own, with previous, pause and next buttons. */
export function AutoSlider({
  id,
  eyebrow,
  title,
  description,
  summary,
  itemName,
  items,
}: {
  id: string;
  eyebrow: string;
  title: string;
  description?: string;
  /** Shown between the heading and the cards. */
  summary?: ReactNode;
  /** One card, for the button labels: "review" gives "Next review". */
  itemName: string;
  items: readonly { key: string; content: ReactNode }[];
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false
  );
  /** The visitor's own play or pause choice, which wins over the motion setting. */
  const [choice, setChoice] = useState<boolean | null>(null);
  /** True while someone is reading: pointer over the cards, or keyboard focus on them. */
  const [held, setHeld] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const playing = choice ?? !reducedMotion;

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const observer = new ResizeObserver(() => setOverflows(track.scrollWidth > track.clientWidth + 1));
    observer.observe(track);
    return () => observer.disconnect();
  }, []);

  function move(direction: 1 | -1) {
    const track = trackRef.current;
    const cards = track?.querySelectorAll<HTMLElement>("li");
    if (!track || !cards?.length) return;
    const step = cards.length > 1 ? cards[1].offsetLeft - cards[0].offsetLeft : track.clientWidth;
    const end = track.scrollWidth - track.clientWidth;
    let left = track.scrollLeft + direction * step;
    if (direction === 1 && track.scrollLeft >= end - 2) left = 0;
    if (direction === -1 && track.scrollLeft <= 2) left = end;
    track.scrollTo({ left, behavior: reducedMotion ? "auto" : "smooth" });
  }

  useEffect(() => {
    if (!playing || held || !overflows) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) move(1);
    }, SLIDE_MS);
    return () => window.clearInterval(timer);
  });

  return (
    <section id={id} className="bg-surface py-14 sm:py-20 lg:py-24">
      <Container>
        <SectionHeading eyebrow={eyebrow} title={title} description={description} />
        {summary}
        <div
          ref={trackRef}
          role="group"
          aria-label={eyebrow}
          tabIndex={0}
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
          className="-mx-5 mt-10 snap-x snap-mandatory scroll-px-5 overflow-x-auto px-5 pb-2 [scrollbar-width:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand sm:mx-0 sm:mt-12 sm:scroll-px-0 sm:px-0 [&::-webkit-scrollbar]:hidden"
        >
          <ul className={cn("flex gap-4 lg:gap-6", !overflows && "sm:justify-center")}>
            {items.map((item) => (
              <li
                key={item.key}
                className="w-[85%] shrink-0 snap-start sm:w-[calc((100%-1rem)/2)] lg:w-[calc((100%-3rem)/3)]"
              >
                {item.content}
              </li>
            ))}
          </ul>
        </div>
        {overflows ? (
          <div className="mt-6 flex justify-center gap-3">
            <button type="button" className={controlClass} aria-label={`Previous ${itemName}`} onClick={() => move(-1)}>
              <ChevronLeft className="size-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              className={controlClass}
              aria-label={playing ? "Pause auto-scroll" : "Start auto-scroll"}
              onClick={() => setChoice(!playing)}
            >
              {playing ? <Pause className="size-5" aria-hidden="true" /> : <Play className="size-5" aria-hidden="true" />}
            </button>
            <button type="button" className={controlClass} aria-label={`Next ${itemName}`} onClick={() => move(1)}>
              <ChevronRight className="size-5" aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </Container>
    </section>
  );
}
