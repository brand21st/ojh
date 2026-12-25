/**
 * What a premium section can show shoppers: rows are saved half-written, so the store leaves out the unfinished ones.
 * Client-safe. Imports nothing from schema.ts, so the two files can never depend on each other in a circle.
 */

/** The festive countdown's words when the seller has not set any, and after its end date. */
export const FESTIVE_TEXT = { title: "Festive picks are here", ctaLabel: "Shop now" } as const;

const SAMPLE_REVIEW = { name: "Customer", quote: "Lovely quality and quick delivery!" };

const filled = (value: string) => value.trim() !== "";

/** The review that "Add review" used to fill in, which no customer wrote. */
export function isSampleReview(item: { name: string; quote: string }): boolean {
  return item.name === SAMPLE_REVIEW.name && item.quote === SAMPLE_REVIEW.quote;
}

export function completeTestimonials<T extends { name: string; quote: string }>(items: T[]): T[] {
  return items.filter((item) => filled(item.name) && filled(item.quote) && !isSampleReview(item));
}

/** Steps with a photo and a title. The section needs at least 2 of them to show. */
export function completeSteps<T extends { imageUrl: string; title: string }>(steps: T[]): T[] {
  return steps.filter((step) => filled(step.imageUrl) && filled(step.title));
}

export function completeTiles<T extends { imageUrl: string; label: string }>(tiles: T[]): T[] {
  return tiles.filter((tile) => filled(tile.imageUrl) && filled(tile.label));
}
