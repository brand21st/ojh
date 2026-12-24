import { Star } from "lucide-react";
import { AutoSlider } from "@/components/landing/auto-slider";
import type { CustomerReview } from "@/components/landing/reviews-data";
import { cn } from "@/lib/utils";

export function CustomerReviews({ reviews }: { reviews: readonly CustomerReview[] }) {
  return (
    <AutoSlider
      id="reviews"
      eyebrow="Customer reviews"
      title="What sellers say about PostBus"
      itemName="review"
      items={reviews.map((review) => ({
        key: `${review.name}-${review.business}`,
        content: (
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
        ),
      }))}
    />
  );
}
