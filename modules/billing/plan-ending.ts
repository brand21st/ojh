/** The "your plan ends soon" reminder. Worked out when a page opens, so it needs no scheduled task. No server imports. */

export const PLAN_ENDING_DAYS = 7;
const TIME_ZONE = "Asia/Kolkata";

export type PlanEnding = {
  endsAt: string;
  /** Monthly payments can be started now; the paid days are kept. */
  canStartMonthly: boolean;
};

const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const longDate = new Intl.DateTimeFormat("en-IN", { timeZone: TIME_ZONE, day: "numeric", month: "long", year: "numeric" });
const clock = new Intl.DateTimeFormat("en-IN", { timeZone: TIME_ZONE, hour: "numeric", minute: "2-digit", hour12: true });

/** Today's date in India, as YYYY-MM-DD. */
export function indiaDay(at: number) {
  return dayKey.format(at);
}

/** Whole days left in India's calendar, or null once the time has passed. */
export function daysUntilEnd(endsAt: string | null | undefined, now: number) {
  const end = endsAt ? Date.parse(endsAt) : NaN;
  if (!Number.isFinite(end) || end <= now) return null;
  return Math.round((Date.parse(indiaDay(end)) - Date.parse(indiaDay(now))) / 86_400_000);
}

export function planEndsSoon(endsAt: string | null | undefined, now: number) {
  const days = daysUntilEnd(endsAt, now);
  return days !== null && days <= PLAN_ENDING_DAYS;
}

export function planEndingCopy(input: { planName?: string | null; ending?: PlanEnding | null; now: number }) {
  const { ending, now } = input;
  const days = daysUntilEnd(ending?.endsAt, now);
  if (!ending || days === null || days > PLAN_ENDING_DAYS) return null;
  const end = Date.parse(ending.endsAt);

  const when = days === 0 ? `today at ${clock.format(end)}` : days === 1 ? "tomorrow" : `in ${days} days`;
  const date = longDate.format(end);
  const name = input.planName ? `Your ${input.planName} plan` : "Your PostBus plan";
  const stops = "After that you cannot book parcels until you pay.";
  return {
    title: days === 0 ? `${name} ends ${when}.` : `${name} ends ${when}, on ${date}.`,
    message:
      ending.canStartMonthly && days > 0
        ? `${stops} Start monthly payments now: the first payment is taken that day, so you lose no paid days.`
        : stops,
    ctaLabel: ending.canStartMonthly ? "Continue my plan" : "Renew plan",
    urgent: days <= 1,
  };
}
