"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, Star } from "lucide-react";
import type { CustomerReview } from "@/components/landing/reviews-data";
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

export function CustomerReviews({ reviews }: { reviews: readonly CustomerReview[] }) {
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
    <section id="reviews" className="bg-surface py-14 sm:py-20 lg:py-24">
      <Container>
        <SectionHeading eyebrow="Customer reviews" title="What sellers say about PostBus" />
        <div
          ref={trackRef}
          role="group"
          aria-label="Customer reviews"
          tabIndex={0}
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
          className="-mx-5 mt-10 snap-x snap-mandatory scroll-px-5 overflow-x-auto px-5 pb-2 [scrollbar-width:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand sm:mx-0 sm:mt-12 sm:scroll-px-0 sm:px-0 [&::-webkit-scrollbar]:hidden"
        >
          <ul className={cn("flex gap-4 lg:gap-6", !overflows && "sm:justify-center")}>
            {reviews.map((review) => (
              <li
                key={`${review.name}-${review.business}`}
                className="w-[85%] shrink-0 snap-start sm:w-[calc((100%-1rem)/2)] lg:w-[calc((100%-3rem)/3)]"
              >
                <figure className="flex h-full flex-col rounded-[24px] border border-border bg-white p-6">
                  {review.rating ? (
                    <div role="img" aria-label={`${review.rating} out of 5 stars`} className="mb-4 flex gap-1">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <Star
                          key={star}
                          aria-hidden="true"
                          className={cn(
                            "size-4",
                            star <= (review.rating ?? 0) ? "fill-amber-400 text-amber-400" : "text-zinc-300"
                          )}
                        />
                      ))}
                    </div>
                  ) : null}
                  <blockquote className="text-pretty text-base leading-relaxed text-ink">“{review.quote}”</blockquote>
                  <figcaption className="mt-auto flex items-center gap-3 pt-6">
                    <span
                      aria-hidden="true"
                      className="flex size-11 shrink-0 items-center justify-center rounded-full bg-brand/10 text-base font-bold text-brand-dark"
                    >
                      {Array.from(review.name)[0]}
                    </span>
                    <span className="min-w-0">
                      <span className="block font-semibold text-ink">{review.name}</span>
                      <span className="block text-sm text-muted">
                        {[review.business, review.place].filter(Boolean).join(", ")}
                      </span>
                    </span>
                  </figcaption>
                </figure>
              </li>
            ))}
          </ul>
        </div>
        {overflows ? (
          <div className="mt-6 flex justify-center gap-3">
            <button type="button" className={controlClass} aria-label="Previous review" onClick={() => move(-1)}>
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
            <button type="button" className={controlClass} aria-label="Next review" onClick={() => move(1)}>
              <ChevronRight className="size-5" aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </Container>
    </section>
  );
}
