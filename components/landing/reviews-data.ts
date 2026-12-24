export type CustomerReview = {
  name: string;
  business: string;
  /** Town or city, for example "Kochi". */
  place?: string;
  /** The customer's own words. */
  quote: string;
  /** Only when the customer gave one. */
  rating?: 1 | 2 | 3 | 4 | 5;
};

/**
 * Real customers only, with their permission to be named. The homepage shows the
 * review slider once this list has an entry; until then it shows the trust section.
 */
export const customerReviews: readonly CustomerReview[] = [];
