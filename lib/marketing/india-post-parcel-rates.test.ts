import { describe, expect, it } from "vitest";
import { parcelCharge, parcelRateRows, volumetricGrams } from "@/lib/marketing/india-post-parcel-rates";

const OTHER_STATES = 3;

describe("India Post parcel charges", () => {
  it("uses the slab that holds the weight, up to its last gram", () => {
    expect(parcelCharge("indiaPostRetail", OTHER_STATES, 500)).toBe(72);
    expect(parcelCharge("indiaPostRetail", OTHER_STATES, 501)).toBe(114);
    expect(parcelCharge("speedPostRetail", OTHER_STATES, 1000)).toBe(143);
    expect(parcelCharge("indiaPostContract", 0, 5000)).toBe(81);
  });

  it("adds each started kilo above 5 kg", () => {
    expect(parcelCharge("indiaPostRetail", OTHER_STATES, 5001)).toBe(515 + 90);
    expect(parcelCharge("indiaPostRetail", OTHER_STATES, 10_000)).toBe(515 + 5 * 90);
    expect(parcelCharge("speedPostContract", OTHER_STATES, 35_000)).toBe(350 + 30 * 65);
  });

  it("matches the guide's worked example for a bulky box", () => {
    const grams = volumetricGrams(30, 25, 15);
    expect(grams).toBe(2250);
    expect(parcelCharge("indiaPostContract", OTHER_STATES, grams)).toBe(145);
  });

  it("never charges less for more weight or distance", () => {
    for (const key of ["indiaPostRetail", "speedPostRetail", "indiaPostContract", "speedPostContract"] as const) {
      for (let distance = 0; distance < 4; distance++) {
        for (let grams = 250; grams < 12_000; grams += 250) {
          const price = parcelCharge(key, distance, grams);
          expect(parcelCharge(key, distance, grams + 250)).toBeGreaterThanOrEqual(price);
          if (distance) expect(price).toBeGreaterThanOrEqual(parcelCharge(key, distance - 1, grams));
        }
      }
    }
  });

  it("lists seven slabs and the extra kilo", () => {
    const rows = parcelRateRows("indiaPostRetail");
    expect(rows).toHaveLength(8);
    expect(rows[1]).toEqual(["501 g to 1 kg", "48", "91", "106", "114"]);
    expect(rows[7]).toEqual(["Each extra kg", "30", "50", "70", "90"]);
  });
});
