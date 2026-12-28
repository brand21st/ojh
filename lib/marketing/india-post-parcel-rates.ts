/**
 * India Post's published parcel prices from 1 August 2026, in rupees before GST.
 * The rates guide and its calculator both read this file. Sources are listed in the guide.
 */
export const PARCEL_DISTANCES = ["Local", "Within state", "Zone or metro", "Other states"] as const;

export const PARCEL_SLABS = [
  { label: "Up to 500 g", upToGrams: 500 },
  { label: "501 g to 1 kg", upToGrams: 1000 },
  { label: "1 to 1.5 kg", upToGrams: 1500 },
  { label: "1.5 to 2 kg", upToGrams: 2000 },
  { label: "2 to 3 kg", upToGrams: 3000 },
  { label: "3 to 4 kg", upToGrams: 4000 },
  { label: "4 to 5 kg", upToGrams: 5000 },
] as const;

type Prices = readonly [number, number, number, number];
type RateCard = { slabs: readonly Prices[]; extraKg: Prices };

export const PARCEL_RATES = {
  indiaPostRetail: {
    slabs: [
      [28, 65, 70, 72],
      [48, 91, 106, 114],
      [60, 117, 142, 171],
      [87, 160, 198, 239],
      [116, 219, 277, 337],
      [145, 268, 344, 420],
      [174, 324, 420, 515],
    ],
    extraKg: [30, 50, 70, 90],
  },
  speedPostRetail: {
    slabs: [
      [28, 76, 82, 90],
      [48, 101, 137, 143],
      [60, 130, 182, 228],
      [87, 178, 254, 319],
      [116, 243, 355, 450],
      [145, 298, 441, 560],
      [174, 361, 539, 686],
    ],
    extraKg: [35, 60, 95, 120],
  },
  indiaPostContract: {
    slabs: [
      [27, 31, 34, 35],
      [31, 44, 51, 57],
      [36, 58, 70, 80],
      [45, 80, 100, 115],
      [57, 100, 125, 145],
      [69, 120, 150, 175],
      [81, 140, 175, 205],
    ],
    extraKg: [15, 20, 25, 30],
  },
  speedPostContract: {
    slabs: [
      [28, 36, 40, 47],
      [31, 49, 65, 71],
      [36, 64, 110, 150],
      [45, 89, 140, 190],
      [57, 111, 190, 250],
      [69, 133, 235, 305],
      [81, 156, 275, 350],
    ],
    extraKg: [15, 25, 60, 65],
  },
} as const satisfies Record<string, RateCard>;

export type ParcelRateKey = keyof typeof PARCEL_RATES;

export const MAX_PARCEL_GRAMS = 35_000;

/** Volumetric weight: length × width × height in cm, divided by 5,000, in grams. */
export function volumetricGrams(lengthCm: number, widthCm: number, heightCm: number) {
  return (lengthCm * widthCm * heightCm) / 5;
}

/** Price before GST. `distance` is an index into PARCEL_DISTANCES. */
export function parcelCharge(key: ParcelRateKey, distance: number, chargeableGrams: number) {
  const card: RateCard = PARCEL_RATES[key];
  const slab = PARCEL_SLABS.findIndex(({ upToGrams }) => chargeableGrams <= upToGrams);
  if (slab >= 0) return card.slabs[slab][distance];
  const extraKg = Math.ceil((chargeableGrams - 5000) / 1000);
  return card.slabs[card.slabs.length - 1][distance] + extraKg * card.extraKg[distance];
}

/** Table rows for one rate card, with the extra-kilo row last. */
export function parcelRateRows(key: ParcelRateKey): string[][] {
  const card: RateCard = PARCEL_RATES[key];
  return [
    ...card.slabs.map((prices, index) => [PARCEL_SLABS[index].label, ...prices.map(String)]),
    ["Each extra kg", ...card.extraKg.map(String)],
  ];
}
