import { Buffer } from "node:buffer";
import { asciiDigits, maskPersonal, personalNumbers } from "@/modules/instagram/masking";
import * as words from "@/modules/instagram/safety-words";

export { maskPersonal };

/**
 * The last checks around an AI answer: a price or discount the shop never gave stops the reply. When a
 * wording is unclear the reply is refused, because a plain replacement line costs less than a wrong price.
 *
 * Every pattern starts at one fixed place or reads a short slice around a number, so long text stays quick.
 */

/** One plain form for all checks: usual digits, small letters, no invisible characters or bold marks. */
function normalize(text: string) {
  return asciiDigits(text)
    // Joiners, emoji keycaps and the Hindi dot below, which is often left out.
    .replace(/[\p{Cf}\uFE0F\u20E3\u093C]+/gu, "")
    .replace(/(?<!\d)[*_~`]+|[*_~`]+(?!\d)/g, "")
    .replace(/[’‘]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s+/g, (space) => (space.includes("\n") ? "\n" : " "))
    .toLowerCase();
}

const lineBefore = (text: string) => text.split(/[\n!?।]|\. /).at(-1)!;
const lineAfter = (text: string) => text.split(/[\n!?।]|\. /)[0];

// ---------------------------------------------------------------- reading numbers

const NUMBER = /\d+(?:,\d+)*(?:\.\d+)?/g;

type Kind = "percent" | "money" | "bare" | "measure";
type Read = {
  value: number;
  kind: Kind;
  discount: boolean;
  /** Worded as a price although no ₹ stands beside it. */
  pricey: boolean;
  before: string;
  after: string;
  written: string;
  found: string;
  start: number;
};

function* readNumbers(text: string): Generator<Read> {
  for (const match of text.matchAll(NUMBER)) {
    const start = match.index;
    const end = start + match[0].length;
    const before = text.slice(Math.max(0, start - 60), start);
    const rest = text.slice(end, end + 60);
    const parts = match[0].split(",");
    // "36,38,40" and "sizes 38,40" are lists. Every other use of commas is one number, even "13,99".
    if (parts.every((part) => part.length <= 2) && (parts.length > 2 || (parts.length === 2 && words.SIZE_BEFORE.test(before)))) {
      for (const part of parts) yield readNumber(part, before, rest, start);
    } else {
      yield readNumber(match[0], before, rest, start);
    }
  }
}

function readNumber(written: string, before: string, rest: string, start: number): Read {
  const times = words.MULTIPLIER.exec(rest);
  const after = times ? rest.slice(times[0].length) : rest;
  const multiplier = times ? words.MULTIPLIED_BY[times.slice(1).findIndex(Boolean)] : 1;
  const value = Math.round(Number(written.replaceAll(",", "")) * multiplier * 100) / 100;
  const base = { value, before, after, start, written, found: written + (times?.[0] ?? ""), pricey: false };
  const percent = words.PERCENT_AFTER.exec(after);
  if (percent) {
    const discount = words.PERCENT_DISCOUNT_AFTER.test(after) || words.DISCOUNT_BEFORE.test(before);
    return { ...base, kind: "percent", found: base.found + percent[0], discount };
  }
  const discount = words.DISCOUNT_AFTER.test(after) || words.DISCOUNT_BEFORE.test(before);
  const marked = words.MONEY_BEFORE.test(before) || words.MONEY_AFTER.test(after);
  if (!marked && words.MEASURE.test(after)) return { ...base, kind: "measure", discount: false };
  return { ...base, kind: marked ? "money" : "bare", discount, pricey: isPricey(value, before, after) };
}

function isPricey(value: number, before: string, after: string) {
  if (value <= 200 && words.SIZE_BEFORE.test(before)) return false;
  if (words.PRICE_LABEL_BEFORE.test(before)) return !words.COUNTED.test(after);
  if (value < 10) return false;
  return words.PRICE_HINT_AFTER.test(after) || (words.PRICE_HINT_BEFORE.test(before) && words.LINE_ENDS.test(after));
}

const COMMON_WORD = /^(?:is|are|it|its|at|for|only|just|now|today|and|or|the|a|to|of|on|get|with|hai|है|ആണ്|each)$/;

/** The words beside a number, in the same sentence. "Kasavu 1100" stays a name and "30% cotton" a fabric: neither is a price or a discount. */
function neighbours({ before, after }: Read, reach = 1) {
  const near = [
    ...(lineBefore(before).match(/[\p{L}\p{M}]+|\d+/gu) ?? []).slice(-reach),
    ...(lineAfter(after.replace(words.PERCENT_AFTER, "")).match(/[\p{L}\p{M}]+|\d+/gu) ?? []).slice(0, reach),
  ];
  return near.filter((word) => !/\d/.test(word) && !COMMON_WORD.test(word));
}

// ---------------------------------------------------------------- deals without a number

/** Any one of the keys makes the deal known. */
type Deal = { keys: string[]; found: string };

/** Deals the text promises. "No discount" and "free size" promise nothing. */
function* readDeals(text: string): Generator<Deal> {
  const around = (match: RegExpExecArray) => {
    const end = match.index + match[0].length;
    return { before: text.slice(Math.max(0, match.index - 60), match.index), after: text.slice(end, end + 60) };
  };
  const denied = ({ before, after }: { before: string; after: string }) => words.NEGATED_BEFORE.test(before) || words.NEGATED_AFTER.test(after);
  const buyGet = (buy: number, get: number) => [`buy ${buy} get ${get}`];

  for (const match of text.matchAll(words.HALF)) yield { keys: ["half"], found: match[0] };
  for (const match of text.matchAll(words.BUY_GET)) yield { keys: buyGet(count(match[1]), count(match[2])), found: match[0] };
  for (const match of text.matchAll(words.TAKE_PAY)) {
    const [take, pay] = [count(match[1]), count(match[2])];
    if (take > pay) yield { keys: buyGet(pay, take - pay), found: match[0] };
  }
  for (const match of text.matchAll(words.PAY_TAKE)) {
    const [pay, take] = match[1] ? [count(match[1]), count(match[2])] : [count(match[4]), count(match[3])];
    if (take > pay) yield { keys: buyGet(pay, take - pay), found: match[0] };
  }
  for (const match of text.matchAll(words.BUY_GET_SHORT)) {
    // "2 for 1" gives one more for the price of one.
    const [buy, get] = match[3] ? [Number(match[4]), Number(match[3]) - Number(match[4])] : [Number(match[1] ?? 1), Number(match[2] ?? 1)];
    if (get > 0) yield { keys: buyGet(buy, get), found: match[0] };
  }
  for (const match of text.matchAll(words.NO_CHARGE)) yield { keys: ["free delivery"], found: match[0] };
  for (const match of text.matchAll(words.FREE)) {
    const { before, after } = around(match);
    if (words.FREE_NOT_A_GIFT_BEFORE.test(before) || words.FREE_NOT_A_GIFT_AFTER.test(after) || denied({ before, after })) continue;
    if (words.FREE_IN_BUY_GET.test(before)) continue;
    const delivery = words.DELIVERY_AFTER.test(after) || words.DELIVERY_BEFORE.test(before);
    yield { keys: delivery ? ["free delivery"] : freeThings(before, after), found: match[0] };
  }
  for (const match of text.matchAll(words.DISCOUNT)) {
    if (!denied(around(match))) yield { keys: ["discount"], found: match[0] };
  }
}

function count(word: string) {
  return { one: 1, "1st": 1, another: 1, two: 2, three: 3 }[word] ?? Number(word);
}

/** What is free: "free blouse piece" or "pickup is free". */
function freeThings(before: string, after: string) {
  const following = /^[ :]*((?:[\p{L}\p{M}]+ ?){0,3})/u.exec(after)![1].split(" ").filter(Boolean);
  const end = following.findIndex((word) => words.JOINING.test(word));
  let things = (end < 0 ? following : following.slice(0, end)).slice(0, 2);
  if (!things.length) {
    const earlier = (before.split(/[^\p{L}\p{M} ]/u).at(-1)!.match(/[\p{L}\p{M}]+/gu) ?? []).filter((word) => !words.JOINING.test(word));
    things = earlier.slice(-1);
  }
  return things.map((thing) => `free ${thing.replace(/(?<=[a-z]{2})s$/, "")}`);
}

// ---------------------------------------------------------------- the check

/**
 * What this answer may say. Text given to `addText` keeps its meaning: "₹200 off" allows a ₹200
 * discount, never a ₹200 price. `addAmount` is for prices, charges and totals, `addPercent` for discounts.
 */
export class AllowedFacts {
  private readonly allowed = new Set<string>();

  addAmount(n: number) {
    this.allow("money", Math.round(n * 100) / 100);
    if (n === 0) this.allowed.add("deal free delivery");
  }

  addPercent(n: number) {
    this.allow("percent off", n);
    this.allowed.add("deal discount");
  }

  addText(text: string) {
    const plain = normalize(text);
    for (const { digits } of personalNumbers(plain)) this.allowed.add(`contact ${digits}`);
    for (const read of readNumbers(plain)) {
      if (read.kind === "measure") continue;
      const percent = read.kind === "percent";
      if (read.discount) {
        this.allow(percent ? "percent off" : "money off", read.value);
        this.allowed.add("deal discount");
        continue;
      }
      for (const word of neighbours(read, percent ? 2 : 1)) this.allow(`${percent ? "percent" : "name"} ${word}`, read.value);
      if (percent && isWholeMaterial(read)) this.allowed.add("whole material");
      if (words.SINCE_BEFORE.test(read.before)) this.allow("name since", read.value);
      if (!percent && (read.kind === "money" || words.FACT_PRICE_BEFORE.test(lineBefore(read.before)) || words.FACT_PRICE_AFTER.test(lineAfter(read.after)))) {
        this.allow("money", read.value);
      }
    }
    for (const { keys } of readDeals(plain)) for (const key of keys) this.allowed.add(`deal ${key}`);
  }

  /** The customer's numbers may only be repeated as their budget, PIN code or order number. */
  addCustomerText(text: string) {
    for (const read of readNumbers(normalize(text))) {
      if (read.kind === "money" || read.kind === "bare") this.allow("customer", read.value);
    }
  }

  allows(key: string) {
    return this.allowed.has(key);
  }

  private allow(kind: string, value: number) {
    if (Number.isSafeInteger(Math.round(value * 100))) this.allowed.add(`${kind} ${value}`);
  }
}

function numberAllowed(read: Read, facts: AllowedFacts) {
  const { value, kind, discount, before, after } = read;
  if (kind === "measure") return true;
  if (kind === "percent") {
    return facts.allows(`percent off ${value}`) || (!discount && (neighbours(read).some((word) => facts.allows(`percent ${word} ${value}`)) || (isWholeMaterial(read) && facts.allows("whole material"))));
  }
  if (discount) return facts.allows(`money off ${value}`);
  if (kind === "bare" && value < 100 && !read.pricey) return true;
  if (facts.allows(`money ${value}`)) return true;
  // Before the price wording: "delivery to 682001" and "COD 60" share their first word.
  if (kind === "bare" && isPinCode(read, facts)) return true;
  if ((words.BUDGET_BEFORE.test(before) || words.BUDGET_AFTER.test(after)) && facts.allows(`customer ${value}`)) {
    return !words.GIVING.test(lineBefore(before)) && !words.GIVING.test(lineAfter(after));
  }
  return kind === "bare" && !read.pricey && isNotAPrice(read, facts);
}

/** 100% of a material, with no offer in the same sentence. The shop's facts must say 100% too, in any language. */
function isWholeMaterial({ value, before, after }: Read) {
  return value === 100 && !words.NOT_A_MATERIAL.test(lineBefore(before)) && !words.NOT_A_MATERIAL.test(lineAfter(after));
}

/** A PIN code named as one, after delivery wording, or sent by the customer. None ends in 000, but large round prices do. */
function isPinCode({ value, before, after, written }: Read, facts: AllowedFacts) {
  if (!/^[1-9]\d{5}$/.test(written) || written.endsWith("000") || words.PRICE_HINT_AFTER.test(after)) return false;
  if (words.PIN_BEFORE.test(before) || words.PIN_AFTER.test(after)) return true;
  return facts.allows(`customer ${value}`) && !words.SOLD_AT_BEFORE.test(before) && !words.DEAL_BEFORE.test(before) && !words.DEAL_AFTER.test(after);
}

/** Unmarked numbers with another clear meaning: a size, year, order number, stock count or name. */
function isNotAPrice(read: Read, facts: AllowedFacts) {
  const { value, before, after, written } = read;
  if (value <= 200 && words.SIZE_BEFORE.test(before)) return true;
  if (/^20[2-3]\d$/.test(written) && (words.YEAR_BEFORE.test(before) || words.YEAR_AFTER.test(after))) return true;
  if (/^(?:19|20)\d\d$/.test(written) && words.SINCE_BEFORE.test(before)) return true;
  if (words.ORDER_BEFORE.test(before) && facts.allows(`customer ${value}`)) return true;
  if (words.IN_STOCK_AFTER.test(after) && !words.PRICE_HINT_BEFORE.test(before)) return true;
  return neighbours(read).some((word) => facts.allows(`name ${word} ${value}`));
}

/** `found` goes to logs, so it is only the piece that failed, short, and never part of a phone. */
export function checkReply(text: string, facts: AllowedFacts): { ok: true } | { ok: false; found: string } {
  const plain = normalize(text);
  const refuse = (found: string) => ({ ok: false as const, found: maskPersonal(found.trim()).slice(0, 40) });
  const personal = personalNumbers(plain);
  let next = 0;
  for (const read of readNumbers(plain)) {
    while (personal[next] && personal[next].end <= read.start) next += 1;
    const inside = personal[next] && personal[next].start <= read.start ? personal[next] : null;
    // The shop's own phone, however it is spaced. "₹98470" is still a price.
    if (inside && inside.digits.length <= 20 && read.kind === "bare" && facts.allows(`contact ${inside.digits}`)) continue;
    if (!numberAllowed(read, facts)) return refuse(inside?.label ?? read.found);
  }
  for (const pattern of [words.WORD_NUMBER, words.WORD_PERCENT, words.WORD_MONEY]) {
    for (const match of plain.matchAll(pattern)) {
      const end = match.index + match[0].length;
      const numberFollows = pattern === words.WORD_MONEY && /^[\p{L}\p{M}]*[\s:.=-]*\d/u.test(plain.slice(end, end + 12));
      if (!numberFollows && !words.DIGIT_BEFORE.test(plain.slice(Math.max(0, match.index - 40), match.index))) return refuse(match[0]);
    }
  }
  for (const { keys, found } of readDeals(plain)) {
    if (!keys.some((key) => facts.allows(`deal ${key}`))) return refuse(found);
  }
  return { ok: true };
}

// ---------------------------------------------------------------- length

/** Shortens to `max` bytes at the end of a sentence, else a word, else a whole letter. */
export function fitBytes(text: string, max = 1000): string {
  if (Buffer.byteLength(text, "utf8") <= max) return text;
  let kept = "";
  let size = 0;
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    size += Buffer.byteLength(segment, "utf8");
    if (size > max) break;
    kept += segment;
  }
  const next = text.slice(kept.length);
  let sentence = 0;
  // The dot in "Rs. 1499" does not end a sentence.
  for (const match of `${kept}${next.slice(0, 1)}`.matchAll(/(?<!(?:^|[^\p{L}])(?:rs|no|रु|രൂ))[.!?।](?=\s)|\n/giu)) {
    sentence = match.index + (match[0] === "\n" ? 0 : 1);
  }
  if (sentence >= kept.length / 2) return kept.slice(0, sentence).trimEnd();
  if (/^\s/.test(next)) return kept.trimEnd();
  const space = kept.search(/\s\S*$/);
  // Without any space, half a number at the end would read as another price.
  if (space > 0) return kept.slice(0, space).replace(/(?:\s(?:rs\.?|inr|रु\.?|₹))?\s*$/i, "");
  return kept.replace(/(?<![\d,.])[\d,.]+$/, "") || kept;
}
