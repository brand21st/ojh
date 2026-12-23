import { afterEach, describe, expect, it, vi } from "vitest";
import {
  calculateCheckoutRates,
  cartWeightGrams,
  checkoutPricePaise,
  checkoutRatesConfigSchema,
  createQuoteCache,
  DEFAULT_CHECKOUT_RATES,
  QUOTE_FRESH_MS,
  QUOTE_STALE_MS,
  readCheckoutRatesConfig,
  type CarrierRateRequest,
  type CheckoutRatesConfig,
} from "@/modules/shopify/checkout-rates";
import type { TariffInput } from "@/modules/india-post/tariff-contract";

const parcel = { sourcePincode: "673001", weightGrams: 400, lengthCm: 20, widthCm: 15, heightCm: 5 };
const both: CheckoutRatesConfig = {
  enabled: true,
  services: ["SP_INLAND_PARCEL", "BUSINESS_PARCEL"],
  handlingFee: 0,
  roundTo: 0,
};
const cart = (over: Partial<CarrierRateRequest["rate"]["destination"]> = {}, grams: number | null = 500): CarrierRateRequest => ({
  rate: {
    destination: { country: "IN", postal_code: "110001", ...over },
    items: [{ quantity: 2, grams, requires_shipping: true }],
  },
});

describe("settings", () => {
  it("stay off when nothing valid is stored", () => {
    expect(readCheckoutRatesConfig(null)).toEqual(DEFAULT_CHECKOUT_RATES);
    expect(readCheckoutRatesConfig({ ...both, handlingFee: -5 }).enabled).toBe(false);
  });
  it("need a service before they can be on", () => {
    expect(checkoutRatesConfigSchema.safeParse({ ...both, services: [] }).success).toBe(false);
    expect(checkoutRatesConfigSchema.safeParse({ ...both, enabled: false, services: [] }).success).toBe(true);
  });
});

describe("cartWeightGrams", () => {
  it("multiplies by quantity and skips items that don't ship", () => {
    expect(
      cartWeightGrams([{ quantity: 3, grams: 100 }, { quantity: 1, grams: 900, requires_shipping: false }], 400)
    ).toBe(300);
    expect(cartWeightGrams([{ quantity: 1, grams: 900, requires_shipping: false }], 400)).toBe(0);
  });
  it("adds the default parcel once when a product has no weight", () => {
    expect(cartWeightGrams([{ quantity: 1, grams: 100 }, { quantity: 5, grams: 0 }], 400)).toBe(500);
    expect(cartWeightGrams([{ quantity: 1, grams: 0 }], null)).toBeNull();
  });
});

describe("checkoutPricePaise", () => {
  it("adds the fee and rounds up only when asked", () => {
    expect(checkoutPricePaise(82.6, { handlingFee: 0, roundTo: 0 })).toBe(8260);
    expect(checkoutPricePaise(82.6, { handlingFee: 10, roundTo: 1 })).toBe(9300);
    expect(checkoutPricePaise(82.6, { handlingFee: 0, roundTo: 5 })).toBe(8500);
    expect(checkoutPricePaise(80, { handlingFee: 0, roundTo: 10 })).toBe(8000);
  });
});

describe("calculateCheckoutRates", () => {
  it("returns one price per service in paise", async () => {
    const quote = vi.fn(async (input: TariffInput) => (input.service === "BUSINESS_PARCEL" ? 60 : 82.6));
    const rates = await calculateCheckoutRates(cart({ postal_code: "110 001" }), both, parcel, quote, 1000);
    expect(rates.map((rate) => [rate.service_code, rate.total_price, rate.currency])).toEqual([
      ["india_post_speed_post", "8260", "INR"],
      ["india_post_business_parcel", "6000", "INR"],
    ]);
    expect(quote).toHaveBeenCalledWith(
      expect.objectContaining({ sourcePincode: "673001", destinationPincode: "110001", weightGrams: 1000 })
    );
  });

  it.each([
    ["another country", cart({ country: "US", postal_code: "10001" })],
    ["no PIN code yet", cart({ postal_code: null })],
    ["a parcel over 35 kg", cart({}, 20_000)],
  ])("offers nothing for %s, without asking India Post", async (_, request) => {
    const quote = vi.fn();
    await expect(calculateCheckoutRates(request, both, parcel, quote, 1000)).resolves.toEqual([]);
    expect(quote).not.toHaveBeenCalled();
  });

  it("keeps the service that answered when the other one fails", async () => {
    const onError = vi.fn();
    const quote = async (input: TariffInput) => {
      if (input.service === "BUSINESS_PARCEL") throw new Error("down");
      return 50;
    };
    const rates = await calculateCheckoutRates(cart(), both, parcel, quote, 1000, onError);
    expect(rates.map((rate) => rate.service_code)).toEqual(["india_post_speed_post"]);
    expect(onError).toHaveBeenCalledWith("BUSINESS_PARCEL", expect.any(Error));
  });

  it("falls back to backup rates on a timeout, a zero price or missing parcel details", async () => {
    const never = () => new Promise<number>(() => undefined);
    await expect(calculateCheckoutRates(cart(), both, parcel, never, 10)).rejects.toMatchObject({ reason: "no_quotes" });
    await expect(calculateCheckoutRates(cart(), both, parcel, async () => 0, 1000)).rejects.toThrow("no_quotes");
    await expect(
      calculateCheckoutRates(cart(), both, { ...parcel, lengthCm: null }, async () => 50, 1000)
    ).rejects.toThrow("no_quotes");
    await expect(
      calculateCheckoutRates(cart({}, 0), both, { ...parcel, weightGrams: null }, async () => 50, 1000)
    ).rejects.toMatchObject({ reason: "missing_weight" });
  });
});

describe("createQuoteCache", () => {
  const input = {
    service: "SP_INLAND_PARCEL",
    sourcePincode: "673001",
    destinationPincode: "110001",
    weightGrams: 500,
    lengthCm: 20,
    widthCm: 15,
    heightCm: 5,
  } as TariffInput;
  afterEach(() => vi.restoreAllMocks());

  it("shares one request between identical carts and reuses it while fresh", async () => {
    let now = 0;
    const cached = createQuoteCache(() => now);
    const quote = vi.fn(async () => 82);
    expect(await Promise.all([cached("c1", input, quote), cached("c1", input, quote)])).toEqual([82, 82]);
    now = QUOTE_FRESH_MS - 1;
    await cached("c1", input, quote);
    expect(quote).toHaveBeenCalledTimes(1);
    now = QUOTE_FRESH_MS + 1;
    await cached("c1", input, quote);
    expect(quote).toHaveBeenCalledTimes(2);
  });

  it("never shares a price between India Post accounts", async () => {
    const cached = createQuoteCache();
    await cached("c1", input, async () => 82);
    expect(await cached("c2", input, async () => 60)).toBe(60);
  });

  it("covers an outage with an older price, but not a very old one", async () => {
    let now = 0;
    const cached = createQuoteCache(() => now);
    const down = async () => Promise.reject(new Error("down"));
    await cached("c1", input, async () => 82);
    now = QUOTE_FRESH_MS + 1;
    expect(await cached("c1", input, down)).toBe(82);
    now = QUOTE_STALE_MS + 1;
    await expect(cached("c1", input, down)).rejects.toThrow("down");
  });
});
