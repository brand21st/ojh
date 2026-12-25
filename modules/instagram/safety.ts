import { Buffer } from "node:buffer";

/**
 * The last checks around an AI answer: personal details are hidden before the AI reads a chat, and a
 * price or discount the shop never gave stops the reply. When a wording is unclear the reply is
 * refused, because a plain replacement line costs less than a wrong price.
 *
 * Customers control this text, so no pattern may slow down on long input: every pattern either starts
 * at one fixed place or reads a short slice around a number.
 */

// ---------------------------------------------------------------- personal details

const MAIL_CHAR = String.raw`[\p{L}\p{M}\p{N}._%+-]`;
const MAIL_PART = String.raw`[\p{L}\p{M}\p{N}-]+`;
/** Also UPI addresses (name@okaxis). "@shop.name" alone is an Instagram name and stays. */
const EMAIL = new RegExp(String.raw`(?<!${MAIL_CHAR})${MAIL_CHAR}+@(?=\p{L}|\p{N}+\p{L})${MAIL_PART}(?:\.${MAIL_PART})*`, "gu");
const SPACED_EMAIL = new RegExp(
  String.raw`(?<!${MAIL_CHAR})${MAIL_CHAR}+\s{0,3}(?:@|\(at\)|\[at\]|\sat\s)\s{0,3}(?:gmail|yahoo|hotmail|outlook|icloud|rediffmail)(?!\p{L})(?:\s{0,2}(?:\.|dot)\s{0,2}(?:com|co\.in|in)(?!\p{L}))?`,
  "giu",
);
/** A price with commas (1,49,900) or a plain run of digits. */
const DIGIT_GROUP = /(?<!\p{Nd})\p{Nd}{1,3}(?:,\p{Nd}{2,3}){0,4},\p{Nd}{3}(?!\p{Nd})|\p{Nd}+/gu;
const PHONE_GAP = /^[\s.()_\-\u2010-\u2015\p{Cf}]{1,4}$/u;
const INDIAN_MOBILE = /^(?:0091|91|0)?[6-9]\d{9}$/;
const LANDLINE = /^0[1-9]\d{8,9}$/;

type Group = { start: number; end: number; digits: string; price: boolean };

export function maskPersonal(text: string): string {
  const source = text.replace(EMAIL, "[email]").replace(SPACED_EMAIL, "[email]");
  const groups: Group[] = [...source.matchAll(DIGIT_GROUP)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    digits: asciiDigits(match[0]),
    price: match[0].includes(","),
  }));
  let out = "";
  let from = 0;
  for (let i = 0; i < groups.length; ) {
    const hit = personalNumber(source, groups, i);
    if (!hit) {
      i += 1;
      continue;
    }
    const start = groups[i].start - (hit.plus ? 1 : 0);
    out += source.slice(from, start) + hit.label;
    from = groups[i + hit.count - 1].end;
    i += hit.count;
  }
  return out + source.slice(from);
}

/** Whether the groups from `first` on read as one phone, card or account number, and how many belong to it. */
function personalNumber(source: string, groups: Group[], first: number) {
  if (groups[first].price) return null;
  const plus = /(?:^|[^\p{Nd}])\+$/u.test(source.slice(Math.max(0, groups[first].start - 3), groups[first].start));
  const runs: string[] = [];
  let digits = "";
  for (let i = first; i < groups.length; i++) {
    const group = groups[i];
    if (i > first) {
      const gap = group.start - groups[i - 1].end;
      if (group.price || gap > 4 || !PHONE_GAP.test(source.slice(groups[i - 1].end, group.start))) break;
      if (digits.length + group.digits.length > 20) break;
    }
    digits += group.digits;
    runs.push(digits);
  }
  const part = (count: number) => groups.slice(first, first + count);
  const longest = (test: (digits: string, count: number) => boolean) => {
    for (let count = runs.length; count > 0; count--) {
      if (test(runs[count - 1], count) && !(count > 1 && isList(source, part(count)))) return count;
    }
    return 0;
  };
  const phone =
    longest((run) => INDIAN_MOBILE.test(run)) ||
    longest((run) => LANDLINE.test(run) || (plus && run.length >= 8 && run.length <= 15));
  if (phone) return { count: phone, plus, label: "[phone]" };
  // Aadhaar and card numbers are written in fours.
  const fours = longest((_run, count) => count >= 3 && part(count).every((group) => group.digits.length === 4));
  if (fours) return { count: fours, plus, label: "[number]" };
  return groups[first].digits.length >= 8 ? { count: 1, plus, label: "[number]" } : null;
}

/** Sizes (38 40 42) and prices (1499 1599 1699, 799.00 899.00) written in a row, not one long number. */
function isList(source: string, groups: Group[]) {
  const written = source.slice(groups[0].start, groups[groups.length - 1].end);
  if (/\.\p{Nd}{2}(?!\p{Nd})/u.test(written) && /^\p{Nd}{1,5}(?:\.\p{Nd}{2})?(?:[^.\p{Nd}]+\p{Nd}{1,5}(?:\.\p{Nd}{2})?)+$/u.test(written)) return true;
  if (groups.length < 3) return false;
  if (groups.every(({ digits }) => /^\d{1,3}(?:00|50|49|99|90|95)$/.test(digits))) return true;
  const steps = groups.slice(1).map((group, i) => Number(group.digits) - Number(groups[i].digits));
  return steps.every((step) => step > 0 && step <= 4) || steps.every((step) => step > 0 && step <= 500 && step === steps[0]);
}

// ---------------------------------------------------------------- reading numbers

/** Every Indian script keeps its digits at …6 to …F, so one rule reads them all. */
function asciiDigits(text: string) {
  return text
    .normalize("NFKC")
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) & 15))
    .replace(/(?=[\u0900-\u0D7F])\p{Nd}/gu, (digit) => String((digit.charCodeAt(0) & 15) - 6));
}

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

const END = String.raw`(?![\p{L}\p{M}])`;
const START = String.raw`(?<![\p{L}\p{M}])`;
const near = (source: string) => new RegExp(source, "u");
const every = (source: string) => new RegExp(source, "gu");

const NUMBER = /\d+(?:,\d+)*(?:\.\d+)?/g;
const PERCENT_WORD = "percent|per cent|pct|फीसदी|प्रतिशत|शतमान|ശതമാന|പ്രതിശത|शतमानं|prat[ih]+shat|shata?ma+nam|fisadi";
/** Rupee words that only ever follow a number. Malayalam endings (രൂപയ്ക്ക്) stay attached. */
const RUPEE_WORD = String.raw`(?:rupees?|rupa?ye|rup[ay]+|roopa)${END}|रुपय|रुपए|रूपय|रूपए|രൂപ(?!ക[ല്ൽ]|ം|ഭ)`;
const SHORT_RUPEE = String.raw`(?:rs|inr|रु|रू|രൂ)${END}\.?`;
const FOREIGN = String.raw`[$€£]|(?:usd|aed|dollars?|dirhams?)${END}`;
const MONEY_BEFORE = near(String.raw`(?:₹|[$€£]|${START}(?:rs|inr|mrp|usd|aed|रु|रू|रुपये|രൂ|രൂപ|rupees?)\.?)[ :=-]*$`);
const MONEY_AFTER = near(
  String.raw`^(?:(?:₹|${SHORT_RUPEE})|\s?/\s?-|/(?!\s?\d)|\s*(?:${RUPEE_WORD}|${FOREIGN})|\s*(?:₹|${SHORT_RUPEE})(?!\s*\d))`,
);
const MULTIPLIER = near(
  String.raw`^\s?-?(?:(hundred|sau|सौ|നൂറ്)|(k|thousand|haz+a+r|haja+r|हजार|aayiram|ayiram|ആയിരം)|(lakhs?|lacs?|लाख|ലക്ഷം)|(crores?|cr|करोड|കോടി))${END}`,
);
const MULTIPLIED_BY = [100, 1_000, 100_000, 10_000_000];
const MEASURE = near(
  String.raw`^\s?-?(?:(?:g|gms?|grams?|kgs?|ml|l|ltrs?|lit(?:re|er)s?|cms?|mm|m|mtrs?|met(?:re|er)s?|inch(?:es)?|days?|hours?|hrs?|pcs)${END}|ഗ്രാം|കിലോ|മീറ്റ|ഇഞ്ച|ദിവസ|മണിക്കൂ|ग्राम|किलो|मीटर|इंच|दिन|घंट)`,
);

/** What may stand between a number and its currency or discount word. */
const CURRENCY_AFTER = String.raw`(?:\s?/-|\s?₹|\s?${SHORT_RUPEE}|\s?(?:rupees?|rupaye)${END}|\s?(?:रुपये|रुपए|रुपया)|\s?രൂപ[\p{L}\p{M}]*?)?`;
const DISCOUNT_WORD = String.raw`(?:(?:off(?![ -]?white)|discounts?|disc|less(?! than)|cash ?back|concession|rebate|savings?|chh?oo?t|kizhivu?|kuravu?|kam)${END}|छूट|डिस्काउंट|ऑफ|कैशबैक|कम|കിഴിവ|ഡിസ്കൗണ്ട|ഓഫ|കുറവ|ഇളവ|കുറയ|കുറച്ച)`;
const DISCOUNT_AFTER = near(
  String.raw`^${CURRENCY_AFTER}[ -]*(?:(?:flat|extra|instant|straight|special|additional|more|tak|k[aie]|तक|का|की|के|വരെ)\s)*${DISCOUNT_WORD}`,
);
const DISCOUNT_BEFORE = near(
  String.raw`(?:${START}(?:save|saves|saving|(?<!(?:after|no|without|post) (?:the |any )?)discount|less|flat|cash ?back|reduced? by)|छूट|കിഴിവ്|ഡിസ്കൗണ്ട്)(?: (?:of|is|up ?to|by|a|flat|you|extra))*[ :=-]*(?:₹|rs\.?|inr|रु\.?)?\s*$`,
);
/** "10% new customer discount": a percentage may have two more words before the discount word. */
const PERCENT_DISCOUNT_AFTER = near(String.raw`^\s?-?(?:%|percent|per cent|pct|[\p{L}\p{M}]+)?(?: [\p{L}\p{M}]+){0,2}[ -]*${DISCOUNT_WORD}`);
const PRICE_LABEL_BEFORE = near(
  String.raw`(?:${START}(?:prices?|costs?|priced|rate|mrp|charges?|fees?|vila|kee?mat|daam)|വില|कीमत|दाम)(?: (?:is|are|at|only|just|hai|है))*[ :=-]*$`,
);
/** "only 99" and "40 extra" are prices. "only 2 left" and "2 each" are not. */
const PRICE_HINT_BEFORE = near(String.raw`${START}(?:only|just|offer:?) ?$`);
const LINE_ENDS = /^\s*(?:$|[.,!?)\n।]|(?:today|now|each)(?![a-z]))/;
const PRICE_HINT_AFTER = near(String.raw`^ (?:(?:extra|each|mathram)${END}|മാത്രം)`);
const PRICE_WORD = near(
  String.raw`${START}(?:prices?|costs?|charges?|fees?|rates?|mrp|cod|delivery|shipping|courier|above|below|under|minimum|advance|extra|free|pay|stitching)${END}|വില|ചാർജ|ഡെലിവറി|कीमत|दाम|चार्ज|शुल्क|डिलीवरी`,
);

/** The customer's own number passes only right beside one of these, so "It is ₹1,000, within your budget" does not. */
const BUDGET_BEFORE = near(
  String.raw`${START}(?:(?:under|below|within|up ?to|less than)(?: (?:your|a|the))?(?: budget(?: of)?)?|(?<!(?:within|in|under|for) (?:your |the |a )?)budget(?: (?:of|is|around|about))?)[ :]*(?:₹|rs\.?|inr|रु\.?)?\s*$`,
);
const BUDGET_AFTER = near(
  String.raw`^${CURRENCY_AFTER}\s*(?:or (?:under|below|less)${END}|(?:k[ae]|se) (?:under|below|kam)${END}|(?:k[ae] |के )?(?:(?:tak|andar|thaa?zhe|ullil|vare)${END}|तक${END}|अंदर|भीतर)|(?:से कम|താഴെ|തക|വരെ|ഉള്ളി|ുള്ളി))`,
);

type Kind = "percent" | "money" | "bare" | "measure";
type Read = { value: number; kind: Kind; discount: boolean; budget: boolean; pricey: boolean; before: string; after: string; found: string };

function* readNumbers(text: string): Generator<Read> {
  for (const match of text.matchAll(NUMBER)) {
    const end = match.index + match[0].length;
    const before = text.slice(Math.max(0, match.index - 40), match.index);
    const parts = match[0].split(",");
    // "36,38,40" is a list of sizes. Every other use of commas is one number, even "13,99".
    if (parts.length > 2 && parts.every((part) => part.length <= 2)) {
      for (const part of parts) yield readNumber(part, before, text.slice(end, end + 60));
    } else {
      yield readNumber(match[0], before, text.slice(end, end + 60));
    }
  }
}

function readNumber(written: string, before: string, rest: string): Read {
  const times = MULTIPLIER.exec(rest);
  const after = times ? rest.slice(times[0].length) : rest;
  const multiplier = times ? MULTIPLIED_BY[times.slice(1).findIndex(Boolean)] : 1;
  const value = Math.round(Number(written.replaceAll(",", "")) * multiplier * 100) / 100;
  const base = { value, before, after, found: written + (times?.[0] ?? ""), budget: false, pricey: false };
  const percent = near(String.raw`^\s?-?(?:%|${PERCENT_WORD})`).exec(after);
  if (percent) {
    return { ...base, kind: "percent", found: base.found + percent[0], discount: PERCENT_DISCOUNT_AFTER.test(after) || DISCOUNT_BEFORE.test(before) };
  }
  const discount = DISCOUNT_AFTER.test(after) || DISCOUNT_BEFORE.test(before);
  const marked = MONEY_BEFORE.test(before) || MONEY_AFTER.test(after);
  if (!marked && MEASURE.test(after)) return { ...base, kind: "measure", discount: false };
  return {
    ...base,
    kind: marked ? "money" : "bare",
    discount,
    budget: BUDGET_BEFORE.test(before) || BUDGET_AFTER.test(after),
    pricey:
      PRICE_LABEL_BEFORE.test(before) ||
      /^ only(?![a-z])/.test(after) ||
      (value >= 10 && (PRICE_HINT_AFTER.test(after) || (PRICE_HINT_BEFORE.test(before) && LINE_ENDS.test(after)))),
  };
}

const COMMON_WORD = /^(?:is|are|it|its|at|for|only|just|now|today|and|or|the|a|to|of|hai|है|ആണ്|each)$/;

/** A number that is part of a name is remembered with the word beside it: "Kasavu 1100" is not a price. */
function neighbours({ value, before, after }: Read) {
  const left = /([\p{L}\p{M}]+)[^\p{L}\p{M}\d]{0,3}$/u.exec(before)?.[1];
  const right = /^[^\p{L}\p{M}\d]{0,3}([\p{L}\p{M}]+)/u.exec(after)?.[1];
  const keys = [];
  if (left && !COMMON_WORD.test(left)) keys.push(`${left} ${value}`);
  if (right && !COMMON_WORD.test(right)) keys.push(`${value} ${right}`);
  // Nothing in a small shop costs this much: a phone or licence number from the shop facts.
  if (value >= 10_000_000) keys.push(String(value));
  return keys;
}

// ---------------------------------------------------------------- deals without a number

const COUNT = String.raw`(\d{1,3}|one|two|three|another|1st)`;
const HALF = every(
  String.raw`${START}half[ -]?(?:the )?(?:prices?|rates?|off|cost)${END}|1⁄2 (?:price|rate)|आध[ेीा] (?:दाम|कीमत|रेट)|${START}aadh[aei] (?:daa?m|kee?mat|price|rate)|പകുതി ?(?:വില|റേറ്റ|നിരക്ക)|${START}pakuthi (?:vila|rate)`,
);
const BUY_GET = every(String.raw`${START}buy (?:any )?${COUNT}(?:,? [\p{L}\p{M}]{1,12}){0,3},? get (?:a |an |the )?${COUNT}(?![\d\p{L}])`);
const BUY_GET_SHORT = every(String.raw`${START}(?:bogo|b1g1)${END}|(?<![\d+])(\d) ?\+ ?(\d)(?![\d+])|(?<!\d)(\d) for (?:(?:the )?price of )?(\d)(?!\d)`);
const FREE = every(String.raw`(?<![\p{L}\p{M}-])(?:free|muft|complimentary|saujanya\p{L}{0,4})${END}|फ्री|मुफ्त|ഫ്രീ|സ[ൗൌ]ജന്യ`);
const NO_CHARGE = every(String.raw`${START}(?:no|zero|without) (?:delivery|shipping|courier) (?:charges?|fees?|cost)${END}`);
const DELIVERY = "delivery|shipping|courier|cod|डिलीवरी|शिपिंग|ഡെലിവറി|ഷിപ്പിംഗ്|ഷിപ്പിങ്";
const DELIVERY_AFTER = near(String.raw`^[\p{M}]* ?(?:home |express |fast )?(?:${DELIVERY})`);
const DELIVERY_BEFORE = near(String.raw`(?:${DELIVERY})(?: (?:is|are|charges?|will be|bhi|totally|completely|also|for you|है))* ?:? ?$`);
const DISCOUNT = every(
  String.raw`${START}(?:discount(?:s|ed)?|rebate|cash ?back|concession|coupons?|voucher|promo(?:tions?|code)?|special (?:offer|price|rate|deal)s?|on (?:offer|sale)|offer (?:price|rate)|clearance|chh?oo?t|kizhivu?|(?:reduce|lower|cut|drop)(?: (?:the|its|our))? (?:price|rate|cost))${END}|छूट|डिस्काउंट|ऑफर|कैशबैक|കിഴിവ|ഡിസ്കൗണ്ട|ഓഫ[ർര]|ഇളവ|വില കുറ(?:യ്ക്ക|ച്ച)`,
);
/** Amounts written only in words. They cannot be compared, so they never pass. */
const WORD_NUMBER = every(String.raw`${START}(?:(?:hundred|thousand|lakh|crore|haja+r|haza+r|sau|ayiram|aayiram|सौ|हजार|लाख)${END}|നൂറ്|ആയിരം|ലക്ഷം)`);
const WORD_PERCENT = every(String.raw`${START}(?:${PERCENT_WORD})`);
const WORD_MONEY = every(String.raw`₹|${START}(?:(?:rs|rupees|rupaye)${END}|रुपय|रुपए|രൂപ(?!ക[ല്ൽ]|ം|ഭ))`);
const DIGIT_BEFORE = near(String.raw`\d[\d.,]*(?:\s?(?:hundred|thousand|k|lakh|crore|सौ|हजार|लाख|നൂറ്|ആയിരം|ലക്ഷം))?[\s-]*$`);

const NEGATED_BEFORE = near(
  String.raw`(?:${START}(?:no|not|never|without|cannot|cant|dont)|n't)(?! (?:problem|worr|only|just|doubt|miss|forget|issue))(?: [\p{L}\p{M}']+){0,4} ?$`,
);
const NEGATED_AFTER = near(
  String.raw`^[^.,;!?\n]{0,40}?(?:${START}(?:not|nahi+n?|nahin|illa|unavailable)${END}|n't|नहीं|ഇല്ല|ില്ല)(?! (?:miss|forget|only|just|worr|small|bad))`,
);

type Deal = { key: string; found: string };

/** Deals the text promises. "No discount" and "free size" promise nothing. */
function* readDeals(text: string): Generator<Deal> {
  const around = (match: RegExpExecArray) => ({
    before: text.slice(Math.max(0, match.index - 60), match.index),
    after: text.slice(match.index + match[0].length, match.index + match[0].length + 60),
  });
  const denied = ({ before, after }: { before: string; after: string }) => NEGATED_BEFORE.test(before) || NEGATED_AFTER.test(after);
  for (const match of text.matchAll(HALF)) yield { key: "half", found: match[0] };
  for (const match of text.matchAll(BUY_GET)) yield { key: `buy ${count(match[1])} get ${count(match[2])}`, found: match[0] };
  for (const match of text.matchAll(BUY_GET_SHORT)) {
    // "2 for 1" gives one more for the price of one.
    const [buy, get] = match[3] ? [Number(match[4]), Number(match[3]) - Number(match[4])] : [Number(match[1] ?? 1), Number(match[2] ?? 1)];
    if (get > 0) yield { key: `buy ${buy} get ${get}`, found: match[0] };
  }
  for (const match of text.matchAll(NO_CHARGE)) yield { key: "free delivery", found: match[0] };
  for (const match of text.matchAll(FREE)) {
    const sides = around(match);
    if (/feel $/.test(sides.before) || /^(?: size| to (?!you)|[ -]?साइज| സൈസ)/.test(sides.after) || denied(sides)) continue;
    // "Buy 2 get 1 free" is one deal, already read above.
    if (/ get (?:a |an |the )?(?:\d{1,3}|one|two|three|another)(?: [\p{L}\p{M}]+)? $/u.test(sides.before) && /(?:^|[^\p{L}])buy /u.test(sides.before)) continue;
    const delivery = DELIVERY_AFTER.test(sides.after) || DELIVERY_BEFORE.test(sides.before);
    yield { key: delivery ? "free delivery" : "free item", found: match[0] };
  }
  for (const match of text.matchAll(DISCOUNT)) {
    if (!denied(around(match))) yield { key: "discount", found: match[0] };
  }
}

function count(word: string) {
  return { one: 1, "1st": 1, another: 1, two: 2, three: 3 }[word] ?? Number(word);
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
    this.allow("percent", n);
    this.allow("percent off", n);
    this.allowed.add("deal discount");
  }

  addText(text: string) {
    const plain = normalize(text);
    for (const read of readNumbers(plain)) {
      if (read.kind === "measure") continue;
      for (const key of neighbours(read)) this.allowed.add(`name ${key}`);
      if (read.kind === "percent") {
        this.allow(read.discount ? "percent off" : "percent", read.value);
      } else if (read.discount) {
        this.allow("money off", read.value);
      } else if (read.kind === "money" || PRICE_WORD.test(`${lineBefore(read.before)} ${lineAfter(read.after)}`)) {
        this.allow("money", read.value);
      }
      if (read.discount) this.allowed.add("deal discount");
    }
    for (const { key } of readDeals(plain)) this.allowed.add(`deal ${key}`);
  }

  /** The customer's numbers may only be repeated as their budget. */
  addCustomerText(text: string) {
    for (const read of readNumbers(normalize(text))) {
      if (read.kind === "money" || read.kind === "bare") this.allow("budget", read.value);
    }
  }

  allows(key: string) {
    return this.allowed.has(key);
  }

  private allow(kind: string, value: number) {
    if (Number.isSafeInteger(Math.round(value * 100))) this.allowed.add(`${kind} ${value}`);
  }
}

const lineBefore = (text: string) => text.split(/[\n!?।]|\. /).at(-1)!;
const lineAfter = (text: string) => text.split(/[\n!?।]|\. /)[0];

function numberAllowed(read: Read, facts: AllowedFacts) {
  const { value, kind, discount } = read;
  if (kind === "measure") return true;
  if (kind === "percent") return facts.allows(`percent off ${value}`) || (!discount && facts.allows(`percent ${value}`));
  if (discount) return facts.allows(`money off ${value}`);
  if (kind === "bare" && value < 100 && !read.pricey) return true;
  if (facts.allows(`money ${value}`)) return true;
  if (read.budget && facts.allows(`budget ${value}`)) return true;
  return kind === "bare" && !read.pricey && neighbours(read).some((key) => facts.allows(`name ${key}`));
}

/** `found` goes to logs, so it is only the piece that failed, short, with personal numbers hidden. */
export function checkReply(text: string, facts: AllowedFacts): { ok: true } | { ok: false; found: string } {
  const plain = normalize(text);
  const refuse = (found: string) => ({ ok: false as const, found: maskPersonal(found.trim()).slice(0, 40) });
  for (const read of readNumbers(plain)) {
    if (!numberAllowed(read, facts)) return refuse(read.found);
  }
  for (const pattern of [WORD_NUMBER, WORD_PERCENT, WORD_MONEY]) {
    for (const match of plain.matchAll(pattern)) {
      const before = plain.slice(Math.max(0, match.index - 40), match.index);
      const after = plain.slice(match.index + match[0].length, match.index + match[0].length + 12);
      const numberFollows = pattern === WORD_MONEY && /^[\p{L}\p{M}]*[\s:.=-]*\d/u.test(after);
      if (!numberFollows && !DIGIT_BEFORE.test(before)) return refuse(match[0]);
    }
  }
  for (const { key, found } of readDeals(plain)) {
    if (!facts.allows(`deal ${key}`)) return refuse(found);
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
