import { AutoSlider } from "@/components/landing/auto-slider";
import type { CustomerReview } from "@/components/landing/reviews-data";
import { cn } from "@/lib/utils";

/** Below this many ratings an average says very little, so it is left out. */
const MIN_RATINGS_FOR_AVERAGE = 3;

const avatarColors = ["bg-blue-700", "bg-red-700", "bg-emerald-700", "bg-purple-700", "bg-orange-700", "bg-teal-700"];

const STAR_PATH = "M12 1.6l3.1 6.7 7.3.8-5.4 5 1.5 7.2L12 17.6l-6.5 3.7L7 14.1l-5.4-5 7.3-.8z";

/** Five gold stars. Part ratings such as 4.6 fill part of the last star. */
function Stars({ value, className }: { value: number; className?: string }) {
  const row = (color: string) => (
    <svg viewBox="0 0 120 24" aria-hidden="true" className={cn("block h-full w-auto max-w-none", color)}>
      {[0, 1, 2, 3, 4].map((star) => (
        <path key={star} d={STAR_PATH} transform={`translate(${star * 24} 0)`} fill="currentColor" />
      ))}
    </svg>
  );
  return (
    <span role="img" aria-label={`${value} out of 5 stars`} className={cn("relative inline-block h-5", className)}>
      {row("text-zinc-300")}
      <span className="absolute inset-y-0 left-0 overflow-hidden" style={{ width: `${(value / 5) * 100}%` }}>
        {row("text-[#fbbc04]")}
      </span>
    </span>
  );
}

function AverageRating({ reviews }: { reviews: readonly CustomerReview[] }) {
  const ratings = reviews.flatMap((review) => (review.rating ? [review.rating] : []));
  if (ratings.length < MIN_RATINGS_FOR_AVERAGE) return null;
  const average = Math.round((ratings.reduce<number>((sum, rating) => sum + rating, 0) / ratings.length) * 10) / 10;
  return (
    <div className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
      <span className="text-5xl font-semibold tracking-tight text-ink">{average.toFixed(1)}</span>
      <span className="flex flex-col items-start gap-1">
        <Stars value={average} className="h-6" />
        <span className="text-sm text-muted">Average of {ratings.length} customer ratings</span>
      </span>
    </div>
  );
}

export function CustomerReviews({ reviews }: { reviews: readonly CustomerReview[] }) {
  return (
    <AutoSlider
      id="reviews"
      eyebrow="Customer reviews"
      title="What sellers say about PostBus"
      itemName="review"
      summary={<AverageRating reviews={reviews} />}
      items={reviews.map((review, index) => ({
        key: `${review.name}-${review.business}`,
        content: (
          <figure className="flex h-full flex-col rounded-2xl border border-border bg-white p-6 shadow-sm">
            <figcaption className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-11 shrink-0 items-center justify-center rounded-full text-xl font-medium text-white",
                  avatarColors[index % avatarColors.length]
                )}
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
            {review.rating || review.date ? (
              <div className="mt-4 flex items-center gap-2.5">
                {review.rating ? <Stars value={review.rating} /> : null}
                {review.date ? <span className="text-sm text-muted">{review.date}</span> : null}
              </div>
            ) : null}
            <blockquote className="mt-3 text-pretty text-base leading-relaxed text-ink">{review.quote}</blockquote>
          </figure>
        ),
      }))}
    />
  );
}
