/**
 * Hides phones, emails and long numbers before the AI reads a chat. Customers control this text, so
 * no pattern may slow down on long input. When a number could be personal it is hidden.
 */

const MAIL_CHAR = String.raw`[\p{L}\p{M}\p{N}._%+-]`;
const MAIL_PART = String.raw`[\p{L}\p{M}\p{N}-]+`;
/** Also UPI addresses (name@okaxis). "@shop.name" alone is an Instagram name and stays. */
const EMAIL = new RegExp(String.raw`(?<!${MAIL_CHAR})${MAIL_CHAR}+@(?=\p{L}|\p{N}+\p{L})${MAIL_PART}(?:\.${MAIL_PART})*`, "gu");
const SPACED_EMAIL = new RegExp(
  String.raw`(?<!${MAIL_CHAR})${MAIL_CHAR}+\s{0,3}(?:@|\(at\)|\[at\]|\sat\s)\s{0,3}(?:gmail|yahoo|hotmail|outlook|icloud|rediffmail)(?!\p{L})(?:\s{0,2}(?:\.|dot)\s{0,2}(?:com|co\.in|in)(?!\p{L}))?`,
  "giu",
);

/** A price with commas (1,49,900), or a run of digits. A letter O or l typed inside a run is a digit. */
const DIGIT_GROUP =
  /(?<!\p{Nd}|\p{Nd},)\p{Nd}{1,3}(?:,\p{Nd}{2,3}){0,4},\p{Nd}{3}(?!,?\p{Nd})|\p{Nd}(?:[\p{Nd}OoIl]*\p{Nd})?(?:[Oo]{1,2}(?!\p{L}))?/gu;
/** People split a mobile with almost anything. Money signs, "/-" and "=" belong to prices and sums. */
const PHONE_GAP = /^(?![^]*\/-)[^\p{L}\p{M}\p{Nd}₹$€£%+=]{1,8}$/u;
/** Other long numbers are split more plainly. */
const PLAIN_GAP = /^[ .()\u00a0\-\u2010-\u2015]{1,3}$/;
const INDIAN_MOBILE = /^(?:0091|91|0)?[6-9]\d{9}$/;
const LANDLINE = /^0[1-9]\d{8,9}$/;
const MAX_DIGITS = 20;

/** `whole`: a price with commas or part of a date, never part of a longer number. */
type Group = { start: number; end: number; digits: string; whole: boolean };
export type PersonalSpan = { start: number; end: number; label: string; digits: string };

/** Every Indian script keeps its digits at …6 to …F, so one rule reads them all. */
export function asciiDigits(text: string) {
  return text
    .normalize("NFKC")
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) & 15))
    .replace(/(?=[\u0900-\u0D7F])\p{Nd}/gu, (digit) => String((digit.charCodeAt(0) & 15) - 6));
}

export function maskPersonal(text: string): string {
  const source = text.replace(EMAIL, "[email]").replace(SPACED_EMAIL, "[email]");
  let out = "";
  let from = 0;
  for (const { start, end, label } of personalNumbers(source)) {
    out += source.slice(from, start) + label;
    from = end;
  }
  return out + source.slice(from);
}

/** Where the phones and other long numbers are. Phones come without their country code. */
export function personalNumbers(source: string): PersonalSpan[] {
  const groups: Group[] = [...source.matchAll(DIGIT_GROUP)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    digits: asciiDigits(match[0]).replace(/o/gi, "0").replace(/[il]/gi, "1").replaceAll(",", ""),
    whole: match[0].includes(","),
  }));
  markDates(source, groups);
  const mobiles = groups.map((_group, i) => joined(source, groups, i, PHONE_GAP, (digits) => INDIAN_MOBILE.test(digits), isWrittenAsPrices));
  const spans: PersonalSpan[] = [];
  for (let i = 0; i < groups.length; ) {
    const plus = hasPlus(source, groups[i]);
    const found = mobiles[i] ? { count: mobiles[i], label: "[phone]" } : otherNumber(source, groups, mobiles, i, plus);
    if (!found) {
      i += 1;
      continue;
    }
    const digits = groups.slice(i, i + found.count).map((group) => group.digits).join("");
    spans.push({
      start: groups[i].start - (plus ? 1 : 0),
      end: groups[i + found.count - 1].end,
      label: found.label,
      digits: INDIAN_MOBILE.test(digits) ? digits.slice(-10) : digits,
    });
    i += found.count;
  }
  return spans;
}

function hasPlus(source: string, group: Group) {
  return /(?:^|[^\p{Nd}])\+$/u.test(source.slice(Math.max(0, group.start - 3), group.start));
}

type Exception = (source: string, groups: Group[]) => boolean;

/** How many groups from `first` on together pass the test, most first. 0 when none do. */
function joined(source: string, groups: Group[], first: number, gap: RegExp, test: (digits: string) => boolean, exception: Exception, last = groups.length) {
  // Commas can still turn out to be one mobile (98,76,54,3210).
  if (groups[first].whole) return test(groups[first].digits) ? 1 : 0;
  let digits = "";
  let best = 0;
  for (let i = first; i < last; i++) {
    const { start, digits: more, whole } = groups[i];
    if (i > first) {
      const between = groups[i - 1].end;
      if (whole || digits.length + more.length > MAX_DIGITS || start - between > 8 || !gap.test(source.slice(between, start))) break;
    }
    digits += more;
    if (test(digits) && (i === first || !exception(source, groups.slice(first, i + 1)))) best = i - first + 1;
  }
  return best;
}

function otherNumber(source: string, groups: Group[], mobiles: number[], first: number, plus: boolean) {
  if (groups[first].whole) return null;
  // Stop before a mobile, so "PIN 682001 98765 43210" keeps its PIN.
  let last = first + 1;
  while (last < groups.length && last < first + MAX_DIGITS && !mobiles[last]) last += 1;
  const phone = joined(source, groups, first, PLAIN_GAP, (run) => LANDLINE.test(run) || (plus && run.length >= 8 && run.length <= 15), isTimes, last);
  if (phone) return { count: phone, label: "[phone]" };
  const count = joined(source, groups, first, PLAIN_GAP, (run) => run.length >= 9, isOrdinary, last);
  if (count) return { count, label: "[number]" };
  return groups[first].digits.length >= 8 ? { count: 1, label: "[number]" } : null;
}

/** 25/12/2025 and 2025-12-25. */
function markDates(source: string, groups: Group[]) {
  for (let i = 0; i + 2 < groups.length; i++) {
    const [first, month, last] = groups.slice(i, i + 3);
    const mark = source.slice(first.end, month.start);
    if (!/^[./-]$/.test(mark) || source.slice(month.end, last.start) !== mark) continue;
    const [day, year] = first.digits.length === 4 ? [last, first] : [first, last];
    if (/^(?:0?[1-9]|[12]\d|3[01])$/.test(day.digits) && /^(?:0?[1-9]|1[0-2])$/.test(month.digits) && /^(?:19|20)\d\d$/.test(year.digits)) {
      for (const group of [first, month, last]) group.whole = true;
    }
  }
}

const PRICE_END = /^\d{1,3}(?:00|50|49|99|90|95)$/;

const digitsBetween = (source: string, groups: Group[]) => asciiDigits(source.slice(groups[0].start, groups[groups.length - 1].end));
const stepsOf = (groups: Group[]) => groups.slice(1).map((group, i) => Number(group.digits) - Number(groups[i].digits));

/** 9:30 - 10:30 */
function isTimes(source: string, groups: Group[]) {
  return !hasPlus(source, groups[0]) && /(?<!\d)(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)/.test(digitsBetween(source, groups));
}

/** 6 7 8 9 10 11 12 */
function isSizes(groups: Group[]) {
  return groups.length > 2 && groups.every(({ digits }) => digits.length <= 2) && stepsOf(groups).every((step) => step > 0 && step <= 4);
}

/**
 * Ten digits that would make a mobile are prices only when written like prices: with a comma, a slash
 * or a money sign (69999/74999). "98700 43200" is a mobile, and so is anything after +, 91 or 0.
 */
function isWrittenAsPrices(source: string, groups: Group[]) {
  if (isTimes(source, groups)) return true;
  if (hasPlus(source, groups[0]) || groups.reduce((sum, { digits }) => sum + digits.length, 0) > 10) return false;
  if (isSizes(groups)) return true;
  const start = groups[0].start;
  const end = groups[groups.length - 1].end;
  const priced =
    /[,/]/.test(source.slice(start, end)) ||
    /(?:[₹$€£]|(?<!\p{L})(?:rs|inr|रु|രൂ)\.?) ?$/iu.test(source.slice(Math.max(0, start - 6), start)) ||
    /^ ?(?:\/-|₹|(?:rs|inr|rupees?)(?!\p{L})|रुप|രൂപ)(?!\.?\s*\p{Nd})/iu.test(source.slice(end, end + 12));
  return priced && isOrdinary(source, groups);
}

/** Sizes (38 40 42), prices (1499 1599, 799.00 899.00) and times in a row, not one long number. */
function isOrdinary(source: string, groups: Group[]) {
  if (isTimes(source, groups) || isSizes(groups)) return true;
  const written = digitsBetween(source, groups);
  if (/\.\d\d(?!\d)/.test(written) && /^\d{1,5}(?:\.\d\d)?(?:[^.\d]+\d{1,5}(?:\.\d\d)?)+$/.test(written)) return true;
  if (groups.length === 2) return groups.every(({ digits }) => /^\d{1,3}(?:00|99)$/.test(digits));
  if (groups.some(({ digits }) => PRICE_END.test(digits)) && groups.every(({ digits }) => digits.length <= 2 || PRICE_END.test(digits))) return true;
  const steps = stepsOf(groups);
  return groups.every(({ digits }) => digits.length <= 2 || /[05]$/.test(digits)) && steps.every((step) => step > 0 && step <= 500 && step === steps[0]);
}
