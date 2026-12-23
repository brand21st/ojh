import { z } from "zod";
import { tariffEstimateKey, tariffInputSchema, type TariffInput } from "@/modules/india-post/tariff-contract";

export const CHECKOUT_RATE_SERVICES = {
  SP_INLAND_PARCEL: { name: "India Post Speed Post", code: "india_post_speed_post" },
  BUSINESS_PARCEL: { name: "India Post Business Parcel", code: "india_post_business_parcel" },
} as const;
export type CheckoutRateService = keyof typeof CHECKOUT_RATE_SERVICES;

export const checkoutRatesConfigSchema = z
  .object({
    enabled: z.boolean(),
    services: z.array(z.enum(["SP_INLAND_PARCEL", "BUSINESS_PARCEL"])).max(2).transform((list) => [...new Set(list)]),
    /** Rupees added to every India Post price. */
    handlingFee: z.number().finite().min(0).max(10_000),
    /** Round the final price up to a multiple of this many rupees; 0 keeps the exact price. */
    roundTo: z.union([z.literal(0), z.literal(1), z.literal(5), z.literal(10)]),
  })
  .strict()
  .refine((config) => !config.enabled || config.services.length > 0, {
    message: "Choose at least one India Post service.",
    path: ["services"],
  });
export type CheckoutRatesConfig = z.infer<typeof checkoutRatesConfigSchema>;

export const DEFAULT_CHECKOUT_RATES: CheckoutRatesConfig = {
  enabled: false,
  services: ["SP_INLAND_PARCEL"],
  handlingFee: 0,
  roundTo: 0,
};

/** Saved settings, or the defaults (off) when nothing valid is stored. */
export function readCheckoutRatesConfig(value: unknown): CheckoutRatesConfig {
  const parsed = checkoutRatesConfigSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_CHECKOUT_RATES;
}

/** The parts of Shopify's rate request PostBus uses. Everything else is ignored. */
export const carrierRateRequestSchema = z.object({
  rate: z.object({
    destination: z.object({
      country: z.string().nullish(),
      postal_code: z.string().nullish(),
    }),
    items: z.array(
      z.object({
        quantity: z.number().int().nonnegative(),
        grams: z.number().nonnegative().nullish(),
        requires_shipping: z.boolean().nullish(),
      })
    ),
  }),
});
export type CarrierRateRequest = z.infer<typeof carrierRateRequestSchema>;

export type ParcelSetup = {
  sourcePincode: string;
  weightGrams: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
};

export type CheckoutRate = {
  service_name: string;
  service_code: string;
  description: string;
  currency: "INR";
  /** Paise, as Shopify expects. */
  total_price: string;
};

/**
 * Weight of the parcel in grams, 0 when nothing in the cart ships, or null when it can't be known.
 * Products without a weight are covered once by the default parcel weight, so they never ship free.
 */
export function cartWeightGrams(items: CarrierRateRequest["rate"]["items"], defaultGrams: number | null) {
  const shipped = items.filter((item) => item.requires_shipping !== false && item.quantity > 0);
  if (!shipped.length) return 0;
  const known = shipped.reduce((sum, item) => sum + (item.grams ?? 0) * item.quantity, 0);
  const missing = shipped.some((item) => !item.grams);
  if (!missing) return Math.ceil(known);
  return defaultGrams ? Math.ceil(known + defaultGrams) : null;
}

/** Customer price in paise: India Post's price plus the fee, rounded up when the merchant asked for it. */
export function checkoutPricePaise(tariffRupees: number, config: Pick<CheckoutRatesConfig, "handlingFee" | "roundTo">) {
  const paise = Math.round(tariffRupees * 100) + Math.round(config.handlingFee * 100);
  if (!config.roundTo) return paise;
  const step = config.roundTo * 100;
  return Math.ceil(paise / step) * step;
}

/** India Post's heaviest parcel; above it neither service can carry the order. */
const MAX_PARCEL_GRAMS = 35_000;

/** India Post could not be asked, or did not answer: Shopify should fall back to the merchant's backup rates. */
export class CheckoutRatesUnavailable extends Error {
  constructor(readonly reason: string) {
    super(`Checkout rates unavailable: ${reason}`);
    this.name = "CheckoutRatesUnavailable";
  }
}

export type QuoteTariff = (input: TariffInput) => Promise<number>;

/**
 * Rates for one cart. An empty list means India Post can't take the parcel (abroad, no PIN, too heavy).
 * Throws CheckoutRatesUnavailable when no price came back before the deadline; a late or failed service
 * is left out if the other one answered.
 */
export async function calculateCheckoutRates(
  request: CarrierRateRequest,
  config: CheckoutRatesConfig,
  parcel: ParcelSetup,
  quote: QuoteTariff,
  deadlineMs: number,
  onError: (service: CheckoutRateService, error: unknown) => void = () => undefined
): Promise<CheckoutRate[]> {
  const { destination, items } = request.rate;
  if ((destination.country ?? "").toUpperCase() !== "IN") return [];
  const destinationPincode = (destination.postal_code ?? "").replace(/\s/g, "");
  if (!/^[1-9]\d{5}$/.test(destinationPincode)) return [];

  const weightGrams = cartWeightGrams(items, parcel.weightGrams);
  if (weightGrams === 0) return [];
  if (weightGrams === null) throw new CheckoutRatesUnavailable("missing_weight");
  if (weightGrams > MAX_PARCEL_GRAMS) return [];

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CheckoutRatesUnavailable("timeout")), deadlineMs);
  });
  // Handled per service below; this only stops an unhandled rejection when no service is waiting on it.
  deadline.catch(() => undefined);

  try {
    const rates = await Promise.all(
      config.services.map(async (service): Promise<CheckoutRate | null> => {
        try {
          const input = tariffInputSchema.parse({
            service,
            sourcePincode: parcel.sourcePincode,
            destinationPincode,
            weightGrams,
            lengthCm: parcel.lengthCm,
            widthCm: parcel.widthCm,
            heightCm: parcel.heightCm,
          });
          const tariff = await Promise.race([quote(input), deadline]);
          // A free or broken quote must never reach a customer.
          if (!(tariff > 0)) throw new CheckoutRatesUnavailable("empty_quote");
          return {
            service_name: CHECKOUT_RATE_SERVICES[service].name,
            service_code: CHECKOUT_RATE_SERVICES[service].code,
            description: "Delivered by India Post with tracking",
            currency: "INR",
            total_price: String(checkoutPricePaise(tariff, config)),
          };
        } catch (error) {
          onError(service, error);
          return null;
        }
      })
    );
    const available = rates.filter((rate): rate is CheckoutRate => rate !== null);
    if (!available.length) throw new CheckoutRatesUnavailable("no_quotes");
    return available;
  } finally {
    clearTimeout(timer);
  }
}

type CachedQuote = { price: number; at: number };

/** Prices change rarely; a fresh one is reused, an older one only covers an India Post outage. */
export const QUOTE_FRESH_MS = 6 * 60 * 60 * 1000;
export const QUOTE_STALE_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_CACHED_QUOTES = 5_000;

/**
 * Remembers quotes per India Post connection and shares one request between identical carts.
 * A quote that misses the checkout deadline still finishes here, so the next attempt is instant.
 */
export function createQuoteCache(now: () => number = Date.now) {
  const saved = new Map<string, CachedQuote>();
  const running = new Map<string, Promise<number>>();

  return async function cachedQuote(connectionId: string, input: TariffInput, quote: QuoteTariff): Promise<number> {
    const key = `${connectionId}|${tariffEstimateKey(input)}`;
    const hit = saved.get(key);
    if (hit && now() - hit.at < QUOTE_FRESH_MS) return hit.price;

    let request = running.get(key);
    if (!request) {
      request = quote(input)
        .then((price) => {
          saved.delete(key);
          saved.set(key, { price, at: now() });
          if (saved.size > MAX_CACHED_QUOTES) saved.delete(saved.keys().next().value as string);
          return price;
        })
        .finally(() => running.delete(key));
      running.set(key, request);
    }
    try {
      return await request;
    } catch (error) {
      if (hit && now() - hit.at < QUOTE_STALE_MS) return hit.price;
      throw error;
    }
  };
}
