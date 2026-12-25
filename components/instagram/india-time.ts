/** Every time a seller sees or enters is India time, also when the browser is in another zone. */
const INDIA_MS = 5.5 * 60 * 60_000;

const DAY = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
const DAY_AND_TIME = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

export const indiaDay = (time: string) => DAY.format(new Date(time));
export const indiaTime = (time: string) => DAY_AND_TIME.format(new Date(time));

/** For `<input type="datetime-local">`, which knows no zone. */
export const toIndiaInput = (time: string) => new Date(Date.parse(time) + INDIA_MS).toISOString().slice(0, 16);

/** Null while the field is empty or half filled in. */
export function fromIndiaInput(value: string): string | null {
  const time = new Date(`${value}:00+05:30`);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

/** Today in India as 2026-12-25, or some days before that. */
export const indiaToday = (daysAgo = 0) => new Date(Date.now() + INDIA_MS - daysAgo * 24 * 60 * 60_000).toISOString().slice(0, 10);

const DATE = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const SHORT_DATE = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });

/** For days such as 2026-12-25, which are India days already. */
export const dateText = (day: string) => DATE.format(new Date(day));
export const shortDate = (day: string) => SHORT_DATE.format(new Date(day));
