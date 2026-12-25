export type CustomerReview = {
  name: string;
  business: string;
  /** Town or city, for example "Kochi". */
  place?: string;
  /** The customer's own words. */
  quote: string;
  /** Only when the customer gave one. */
  rating?: 1 | 2 | 3 | 4 | 5;
  /** When they wrote it, for example "December 2026". */
  date?: string;
};

/**
 * Real customers only, with their permission to be named. The homepage shows the
 * review slider once this list has an entry.
 */
export const customerReviews: readonly CustomerReview[] = [];
