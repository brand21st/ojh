import { z } from "zod";

/** Sellers ask about Indian days, while the database stores UTC. India has no daylight saving. */
const OFFSET = "+05:30";
const OFFSET_MS = 5.5 * 3_600_000;
const DAY_MS = 86_400_000;

const isRealDate = (value: string) => {
  const at = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(value);
};

export const dateArg = z
  .string()
  .regex(/^2\d{3}-\d{2}-\d{2}$/, "Use YYYY-MM-DD, from the year 2000.")
  .refine(isRealDate, "That date does not exist.")
  .describe("Indian date, YYYY-MM-DD");

export function indiaToday(now = new Date()) {
  return new Date(now.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

export function indiaRange(from: string, to: string) {
  return {
    from: new Date(`${from}T00:00:00.000${OFFSET}`).toISOString(),
    to: new Date(`${to}T23:59:59.999${OFFSET}`).toISOString(),
  };
}

/** A stored time written in Indian time, so its date is the date the seller means. */
export function indiaTime(value: unknown) {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  if (Number.isNaN(at)) return null;
  return `${new Date(at + OFFSET_MS).toISOString().slice(0, 19)}${OFFSET}`;
}

export const START_AFTER_END = "The start date is after the end date.";

/** Days from `from` to `to`, counting both. */
export function dayCount(from: string, to: string) {
  return (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
}
