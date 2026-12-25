"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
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

/**
 * A section of cards that scrolls on its own. It waits while someone points at or
 * focuses the cards, and stops for good once they click, tap or swipe them.
 */
export function AutoSlider({
  id,
  eyebrow,
  title,
  description,
  summary,
  items,
}: {
  id: string;
  eyebrow: string;
  title: string;
  description?: string;
  /** Shown between the heading and the cards. */
  summary?: ReactNode;
  items: readonly { key: string; content: ReactNode }[];
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false
  );
  /** True once the visitor clicks, taps or swipes the cards. */
  const [stopped, setStopped] = useState(false);
  /** True while someone is reading: pointer over the cards, or keyboard focus on them. */
  const [held, setHeld] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const playing = !stopped && !reducedMotion;

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const observer = new ResizeObserver(() => setOverflows(track.scrollWidth > track.clientWidth + 1));
    observer.observe(track);
    return () => observer.disconnect();
  }, []);

  function next() {
    const track = trackRef.current;
    const cards = track?.querySelectorAll<HTMLElement>("li");
    if (!track || !cards?.length) return;
    const step = cards.length > 1 ? cards[1].offsetLeft - cards[0].offsetLeft : track.clientWidth;
    const atEnd = track.scrollLeft >= track.scrollWidth - track.clientWidth - 2;
    track.scrollTo({ left: atEnd ? 0 : track.scrollLeft + step, behavior: "smooth" });
  }

  useEffect(() => {
    if (!playing || held || !overflows) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) next();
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
          onPointerDown={() => setStopped(true)}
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
      </Container>
    </section>
  );
}
