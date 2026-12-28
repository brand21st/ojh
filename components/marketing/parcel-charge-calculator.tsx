"use client";

import { useId, useState } from "react";
import {
  MAX_PARCEL_GRAMS,
  PARCEL_DISTANCES,
  parcelCharge,
  volumetricGrams,
} from "@/lib/marketing/india-post-parcel-rates";

const field =
  "mt-1.5 h-12 w-full rounded-xl border border-border bg-white px-3 text-base text-ink outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/30";

const kilos = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const rupees = new Intl.NumberFormat("en-IN");

const services = [
  { name: "India Post Parcel", note: "By surface, costs less", retail: "indiaPostRetail", contract: "indiaPostContract" },
  { name: "Speed Post Parcel", note: "By air, faster", retail: "speedPostRetail", contract: "speedPostContract" },
] as const;

export function ParcelChargeCalculator() {
  const id = useId();
  const [weight, setWeight] = useState("1");
  const [distance, setDistance] = useState(PARCEL_DISTANCES.length - 1);
  const [size, setSize] = useState({ length: "", width: "", height: "" });

  const grams = Number(weight) * 1000;
  const sides = [size.length, size.width, size.height];
  const filled = sides.filter((side) => Number(side) > 0).length;
  const volume = filled === 3 ? volumetricGrams(Number(sides[0]), Number(sides[1]), Number(sides[2])) : 0;
  const chargeable = Math.max(grams, volume);
  const problem = !(grams > 0)
    ? "Enter the weight in kilograms, for example 0.5 for 500 g."
    : grams > MAX_PARCEL_GRAMS
      ? "India Post accepts parcels up to 35 kg."
      : null;

  return (
    <div className="mt-6 rounded-[24px] border border-brand/20 bg-brand/5 p-5 sm:p-7">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-semibold text-ink" htmlFor={`${id}-weight`}>
          Weight (kg)
          <input
            id={`${id}-weight`}
            className={field}
            type="number"
            inputMode="decimal"
            min="0.05"
            max="35"
            step="any"
            value={weight}
            onChange={(event) => setWeight(event.target.value)}
          />
        </label>
        <label className="text-sm font-semibold text-ink" htmlFor={`${id}-distance`}>
          Going to
          <select
            id={`${id}-distance`}
            className={field}
            value={distance}
            onChange={(event) => setDistance(Number(event.target.value))}
          >
            {PARCEL_DISTANCES.map((label, index) => (
              <option key={label} value={index}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="mt-4">
        <legend className="text-sm font-semibold text-ink">Box size in cm (optional)</legend>
        <div className="grid grid-cols-3 gap-3">
          {(["length", "width", "height"] as const).map((side) => (
            <label key={side} className="text-sm capitalize text-muted" htmlFor={`${id}-${side}`}>
              {side}
              <input
                id={`${id}-${side}`}
                className={field}
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                value={size[side]}
                onChange={(event) => setSize({ ...size, [side]: event.target.value })}
              />
            </label>
          ))}
        </div>
      </fieldset>

      <div aria-live="polite" className="mt-6">
        {problem ? (
          <p className="font-semibold text-ink">{problem}</p>
        ) : (
          <>
            <p className="text-sm leading-relaxed text-zinc-700">
              {volume > grams
                ? `Charged as ${kilos.format(volume / 1000)} kg, because the box is large for its weight.`
                : `Charged on the actual weight, ${kilos.format(grams / 1000)} kg.`}
              {filled > 0 && filled < 3 ? " Enter all three sides to check the box size." : ""}
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {services.map((service) => (
                <div key={service.name} className="rounded-[18px] border border-border bg-white p-5">
                  <h3 className="font-semibold text-ink">{service.name}</h3>
                  <p className="text-sm text-muted">{service.note}</p>
                  <p className="mt-3 text-3xl font-extrabold tracking-tight text-ink">
                    ₹{rupees.format(parcelCharge(service.retail, distance, chargeable))}
                    <span className="ml-2 text-sm font-medium tracking-normal text-muted">at the counter</span>
                  </p>
                  <p className="mt-1 text-sm text-zinc-700">
                    ₹{rupees.format(parcelCharge(service.contract, distance, chargeable))} with an India Post contract
                  </p>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      <p className="mt-4 text-sm leading-relaxed text-muted">
        Estimates before GST, from India Post&apos;s rates of 1 August 2026. Not sure about the distance? Other
        states is the highest price.
      </p>
    </div>
  );
}
