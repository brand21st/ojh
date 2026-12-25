/**
 * Hides phones, emails, long numbers and postal addresses before the AI reads a chat. Customers control this text, so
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
  return maskAddresses(out + source.slice(from));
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

// ---------------------------------------------------------------- postal addresses

/*
 * Best effort, and careful with shop questions: a road, an area or a PIN code alone is where someone asks us to
 * deliver, so it stays. Only a home makes an address: one with its number ("Flat 4B"), a named one ("Rose Villa")
 * with a second sign beside it, or a list after "my address is".
 */

const word = (list: string) => String.raw`(?<![\p{L}\p{M}\p{N}])(?:${list})(?![\p{L}\p{M}])`;
const NUMBER_WORD = String.raw`(?:number|num|no|नंबर|नम्बर|नं|നമ്പർ|നമ്പര്‍)`;
const SOLD_THINGS = String.raw`(?:plates?|stickers?|signs?|boards?|stands?|pcs|pieces?|sets?|pairs?|off|discount|mats?|bells?|locks?|keys?)`;
/** "House No 12", "H.No. 23/4", "Flat 4B", "TC 12/345" and "ഫ്ലാറ്റ് 4B". Enough on its own. */
const HOME = new RegExp(
  String.raw`(?:${word(String.raw`flat|apartment|apt|door|house|villa|plot|room|shop|building|bldg|h|d|makan|ghar|मकान|घर|फ्लैट|प्लॉट|വീട്|വീട്ടു|ഫ്ലാറ്റ്|വില്ല|ഡോർ`)}[\s.:-]{0,3}${NUMBER_WORD}[\s.:#-]{0,3}\p{Nd}{1,5}(?:[/-]\p{Nd}{1,5})?\p{L}?(?![\p{L}\p{Nd}])|(?<![\p{L}\p{M}])വീട്ടുനമ്പർ[\s.:#-]{0,3}\p{Nd}{1,5}|${word(String.raw`flat|apartment|apt|door|फ्लैट|ഫ്ലാറ്റ്`)}[\s.:#-]{1,3}(?:\p{Nd}{1,4}-?[A-Za-z]|[A-Za-z]-?\p{Nd}{1,4}|\p{Nd}{1,4}/\p{Nd}{1,4})(?![\p{L}\p{Nd}%])|(?<![\p{L}\p{M}])tc[\s.:-]{0,2}\p{Nd}{1,3}/\p{Nd}{1,5})(?!\s{0,2}${SOLD_THINGS}(?!\p{L}))`,
  "iu",
);
/** "House 12" and "Plot 45". Needs a second sign, because "flat 499" is a price. */
const NUMBERED = new RegExp(
  String.raw`${word("flat|apartment|apt|door|house|villa|plot|room|building|bldg|makan|मकान|फ्लैट|प्लॉट|വീട്|ഫ്ലാറ്റ്|വില്ല")}[\s.:#-]{1,3}(?!\p{Nd}*(?:49|50|99)(?!\p{Nd}))\p{Nd}{1,4}(?![\p{Nd}%])\s*$`,
  "iu",
);
const HOUSE_WORDS = String.raw`house|villa|apartments?|residency|residence|enclave|towers?|flats|bhavan|bhawan|nivas|niwas|nilayam|illam|veedu|mandiram|building|heights|manor|sadan|हाउस|सदन|भवन|निवास|विला|अपार्टमेंट|बिल्डिंग|വീട്|വീട്ടിൽ|വില്ല|ഭവൻ|ഭവനം|നിവാസ്|നിലയം|ഇല്ലം|ഹൗസ്|അപ്പാർട്ട്മെന്റ്|ബിൽഡിംഗ്|മന്ദിരം`;
/** One or two words of a name and a house word. "4B" may stand before them. */
const NAMED = new RegExp(String.raw`((?:[\p{Nd}/-]{1,8}\p{L}? )?(?:[\p{L}\p{M}.]{1,24} ){1,2})(?:${HOUSE_WORDS})(?![\p{L}\p{M}])`, "giu");
/** Never part of a home's name: small words, and the houses that shops sell. */
const NOT_A_NAME =
  /^(?:a|an|the|my|your|our|this|that|is|in|at|to|for|from|of|on|and|or|it|me|send|ship|deliver|delivery|address|house|name|new|big|small|full|whole|in|like|doll|dolls|toy|toys|play|bird|dog|cat|pet|tree|wooden|wood|paper|light|open|print|printed|coffee|fashion|ware|green|glass|मेरा|मेरी|आपका|यह|का|की|के|में|गुड़िया|എന്റെ|ഈ|ഒരു|നിങ്ങളുടെ|പാവ|mera|meri|ente)$/iu;
const PLACE_WORDS = String.raw`road|rd|street|nagar|colony|layout|lane|marg|avenue|post office|p\.? ?o\.?|mohalla|सड़क|रोड|मार्ग|नगर|कॉलोनी|मोहल्ला|डाकघर|पोस्ट ऑफिस|റോഡ്|സ്ട്രീറ്റ്|നഗർ|പോസ്റ്റ് ഓഫീസ്|പി\.? ?ഒ\.?|തപാൽ`;
/** Signs beside a home, never an address by themselves: "MG Road", "near SBI Bank", "Sector 12", "Dist Patna". */
const PLACE = new RegExp(String.raw`(?<=[\p{L}\p{M}\p{N}.] )(?:${PLACE_WORDS})(?=[\s.]*(?:[-–]?\s*\p{Nd}{1,6}\p{L}?)?[\s.]*$)`, "iu");
const PLACE_INSIDE = new RegExp(word(PLACE_WORDS), "iu");
const LANDMARK = new RegExp(String.raw`^\s*(?:near|opp|opposite|behind|beside|next to)[\s.]+(?!me(?!\p{L})|my(?!\p{L}))[\p{L}\p{M}]|(?:ke paas|के पास|के सामने|സമീപം|എതിർവശം)\s*$`, "iu");
const AREA = /^\s*(?:(?:village|vill|gaon|dist|district|tehsil|taluk|गांव|गाँव|जिला|ജില്ല)[\s.:-]+[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)?|(?:sector|ward|phase|block|sec|gali no|गली नंबर)[\s.:-]+\p{Nd}{1,4}\p{L}?)\s*$/iu;
const PIN = /(?<!\p{Nd})[1-9]\p{Nd}{2} ?\p{Nd}{3}(?!\p{Nd})/u;
const HOUSE_NUMBER = /^\s*#?\s*\p{Nd}{1,5}(?:[/-]\p{Nd}{1,5})?\p{L}?\s*$/u;
/** The list after a PIN code goes on with these only. */
const AFTER_PIN = /^\s*(?:india|bharat|kerala|tamil ?nadu|karnataka|maharashtra|delhi|gujarat|rajasthan|punjab|bihar|goa|telangana|andhra pradesh|uttar pradesh|madhya pradesh|west bengal|भारत|केरल|दिल्ली|महाराष्ट्र|ഇന്ത്യ|കേരളം|ഭാരതം)?\s*$/iu;
const NOT_IN_ADDRESS = new RegExp(
  String.raw`[?₹]|(?<!\p{L})(?:rs|price|rate|cod|size|pcs|pieces?|sets?|colou?rs?|red|blue|black|white|pink|yellow|deliver\w*|want|need|have|order\w*|please|pls|send|buy|when|how|what|which|where|is|are|can|will|do|does|and|sarees?|saris?|kurt(?:a|i|as|is)|shirts?|dress(?:es)?|blouses?|tops?|bags?|chahiye|kitn\w*|kab|kya|hai|bhejo|bhej\w*|milega|hoga|venam|undo|ethra|etra|eppol|vila|ayakk\w*)(?!\p{L})|(?<![\p{L}\p{M}])(?:चाहिए|कितन[\p{L}\p{M}]*|कब|क्या|है|हैं|पर|में|भेज[\p{L}\p{M}]*|मिलेगा|दाम|कीमत|डिलीवरी|साड़ी|कुर्ता|नीली|लाल)(?![\p{L}\p{M}])|വേണം|എത്ര|എപ്പോ|ഉണ്ടോ|വില(?![\p{L}\p{M}])|ഡെലിവറി|അയക്ക|അയയ്ക്ക|സാരി|കുർത്ത|ആണോ`,
  "iu",
);
/** Words of NOT_IN_ADDRESS that are also in names: "Blue Heaven Apartments", "लाल चौक". */
const ALSO_A_NAME = /^(?:red|blue|black|white|pink|yellow|green|order|price|top|नीली|लाल)$/iu;
/** What follows such a word in a name. "Blue one" is a wish. */
const NAME_GOES_ON = /^ (?!(?:one|ones|wala|wali|colou?r|in|for|to|with|या|वाला|वाली)(?![\p{L}\p{M}]))[\p{L}\p{M}]{2,}/iu;
const HOUSE_INSIDE = new RegExp(word(`${HOUSE_WORDS}|flat|apartment|plot|फ्लैट|मकान|ഫ്ലാറ്റ്`), "iu");
const THINGS = `sarees?|saris?|kurt(?:a|i|as|is)|shirts?|dress(?:es)?|blouses?|tops|bags?|pcs|pieces?|sets|items?|orders|times|sizes?|days?|weeks?|months?|years?|साड़ी|साड़ियां|साड़ियाँ|कुर्ता|कुर्ते|पीस|ऑर्डर|बार|സാരി|കുർത്ത|പീസ്|എണ്ണം|ഓർഡർ|തവണ`;
/** "2 sarees", "last 2 orders", "3 times" and "size 38" count things. "14 Saree Street" does not. */
const COUNTED = new RegExp(
  String.raw`(?<![\p{L}\p{M}\p{N}/-])(?:(?:size|rs\.?|price) ?\p{Nd}{1,5}(?![\p{L}\p{N}])|\p{Nd}{1,5} (?:(?:red|blue|black|white|pink|yellow|green|cotton|silk|लाल|नीली) ){0,3}(?:${THINGS})(?![\p{L}\p{M}])(?! \p{Nd}{1,2}(?!\p{Nd}))(?! (?:${PLACE_WORDS}|${HOUSE_WORDS})(?![\p{L}\p{M}])))`,
  "giu",
);
/** "2 km from Kochi" is a distance. */
const STREET_NUMBER = /(?<![\p{Nd}/])\p{Nd}{1,5}(?:[/-]\p{Nd}{1,5})?\p{L}?(?![\p{L}\p{M}\p{Nd}])(?!\s*(?:kms?|kilomet\p{L}*|m|met\p{L}*|min\p{L}*|hours?|hrs?|days?|किमी|कि\.मी|മിനിറ്റ്|കിലോമീറ്റർ|കി\.മീ)(?![\p{L}\p{M}]))/iu;
/** "My address is not showing house number" and "white house saree" give no address. */
const NO_HOME = new RegExp(word(String.raw`same|last|previous|show\p{L}*|wrong|not|page|list|number|name|(?:${HOUSE_WORDS}) (?:${THINGS})(?! \p{Nd})`), "iu");
/** The customer's own address. "Your address" and "shop address" are ours. */
const LABEL =
  /(?:(?<!\p{L})(?:(?:my|mera|ente|delivery|shipping|full|home|postal)(?: (?:full|new|home|delivery|shipping|postal))? (?:address|adress|addr|pata|vilasam)|^\s*(?:address|addr|vilasam))(?!\p{L})(?: (?:is|hai|aanu|anu)(?!\p{L}))?|(?<![\p{L}\p{M}])(?:(?:मेरा|डिलीवरी का) (?:पूरा )?(?:पता|एड्रेस)|^\s*पता)(?![\p{L}\p{M}])(?: है(?![\p{L}\p{M}]))?|(?:എന്റെ (?:വിലാസം|അഡ്രസ്|മേൽവിലാസം)|^\s*(?:വിലാസം|അഡ്രസ്))(?![\p{L}\p{M}])(?: ആണ്)?)[ \t]*[:=-]*[ \t]*/iu;
/** Ends a part: a comma, a new line, or the end of a sentence. The dot in "H.No. 12" does not. */
const PART_END = /[,;\n]|[?!।]|(?<!(?:^|[^\p{L}])(?:no|h|d|rd|st|opp|nr|apt|bldg|dr|mr|mrs|po|p\.o|പി\.ഒ|jn))\.(?=\s|$)/giu;
const LONG = 160;

/** `at`: where a home or the text after a label starts, or -1. `sure`: needs no second sign. */
type Part = { start: number; end: number; text: string; stop: string; at: number; sure: boolean; labelled: boolean; sign: boolean; pin: RegExpExecArray | null; listed: boolean };

function readPart(source: string, start: number, end: number, stop: string): Part {
  const text = source.slice(start, end);
  // Only prose is this long. A home in it is still found, but not names or signs.
  const short = text.length <= LONG ? text : "";
  const label = LABEL.exec(short);
  const home = HOME.exec(text);
  const numbered = home ? null : NUMBERED.exec(short);
  const at = label ? label.index + label[0].length : (home ?? numbered)?.index ?? namedHome(short);
  return {
    start, end, text, stop, at,
    sure: home !== null,
    labelled: label !== null,
    sign: PLACE.test(short) || LANDMARK.test(short) || AREA.test(short),
    pin: PIN.exec(short),
    listed: false,
  };
}

/** Where a named home starts, when its part ends there or goes on to a road or a PIN code. `loose`: or to anything. Else -1. */
function namedHome(text: string, loose = false) {
  for (const match of text.matchAll(NAMED)) {
    const rest = text.slice(match.index + match[0].length);
    const more = PLACE_INSIDE.test(rest) || PIN.test(rest);
    if (!loose && rest.trim() && (!more || NOT_IN_ADDRESS.test(rest.slice(0, PIN.exec(rest)?.index ?? rest.length)))) continue;
    const words = match[1].trimEnd().split(" ");
    let first = words.length;
    // "White House": a colour may be the name, but "price" and "order" are not.
    const inName = (part: string) => !NOT_A_NAME.test(part) && (!NOT_IN_ADDRESS.test(part) || (ALSO_A_NAME.test(part) && !/^(?:order|price|top)$/i.test(part)));
    while (first > 0 && inName(words[first - 1])) first -= 1;
    if (first === words.length || !/[\p{L}\p{M}]{2}/u.test(words.slice(first).join(""))) continue;
    return match.index + words.slice(0, first).join(" ").length + (first ? 1 : 0);
  }
  return -1;
}

function maskAddresses(source: string): string {
  if (source.length < 6) return source;
  const parts: Part[] = [];
  let from = 0;
  for (const { index, 0: stop } of source.matchAll(PART_END)) {
    parts.push(readPart(source, from, index, stop));
    from = index + stop.length;
  }
  parts.push(readPart(source, from, source.length, ""));

  // From the end, so that long text stays quick: whether a list of address parts follows.
  for (let index = parts.length - 2; index >= 0; index -= 1) {
    const { text, sign, pin, listed } = parts[index + 1];
    if (!/[,;\n]/.test(parts[index].stop) || text.length > LONG) continue;
    const ends = notAddress(text, 0, listed);
    const plain = ends < 0 && !/\p{Nd}/u.test(text) && /[\p{L}\p{M}]{3}/u.test(text) && text.trim().split(/\s+/).length <= 3;
    parts[index].listed = (ends < 0 || (pin !== null && pin.index < ends)) && (sign || pin !== null || plain || (!text.trim() && listed));
  }

  let out = "";
  let kept = 0;
  for (let first = 0; first < parts.length; first += 1) {
    if (parts[first].at < 0) continue;
    let last = first;
    while (last + 1 < parts.length && goesOn(parts[last]) && belongs(parts[last + 1], parts[last])) last += 1;
    // "MG Road, Flat 4B" and "12/3, Rose Villa".
    let begin = first;
    const joins = (part: Part | undefined) => part && part.start >= kept && /[,;\n]/.test(part.stop) && !NOT_IN_ADDRESS.test(part.text) && (part.sign || HOUSE_NUMBER.test(part.text));
    while (!parts[first].labelled && !parts[first].text.slice(0, parts[first].at).trim() && joins(parts[begin - 1])) begin -= 1;
    const found = parts.slice(begin, last + 1);
    if (isAddress(found)) {
      const start = begin === first ? startOf(parts[first]) : parts[begin].start + parts[begin].text.search(/\S/);
      const end = parts[last].start + lengthOf(parts[last], Math.max(0, start - parts[last].start));
      if (end > start) {
        out += source.slice(kept, start) + "[address]";
        kept = end;
      }
    }
    first = last;
  }
  return out + source.slice(kept);
}

const goesOn = (part: Part) => /[,;\n]/.test(part.stop) && lengthOf(part, Math.max(0, part.at)) === part.text.trimEnd().length;

/** Short, and not a question or an order line. An empty part is a second comma or an empty line. */
function belongs(part: Part, before: Part) {
  if (before.pin) return AFTER_PIN.test(part.text);
  if (part.at >= 0 && !part.text.slice(0, part.at).trim()) return true;
  const words = part.text.trim();
  const next = notAddress(words, 0, part.listed);
  if (part.pin && part.pin.index <= 60) return next < 0 || next + part.text.search(/\S/) > part.pin.index;
  // "MG Road how many days": the road belongs to the address, the question does not.
  if (next > 0 && next <= 60 && PLACE_INSIDE.test(words.slice(0, next))) return true;
  return words.length <= 60 && words.split(/\s+/).length <= 5 && next < 0 && part.stop !== "?";
}

function isAddress(parts: Part[]) {
  if (parts.some(({ sure }) => sure)) return true;
  const filled = parts.filter((part) => part.text.slice(part.labelled ? part.at : 0).trim());
  const homes = filled.filter(({ at, labelled }) => at >= 0 && !labelled);
  const second = filled.some(({ sign, pin }) => sign || pin) || homes.length > 1;
  // "My address is" says it already, so one part without commas is enough.
  if (parts.some((part) => part.labelled && namesHome(part))) return true;
  if (parts.some(({ labelled }) => labelled)) return filled.length > 1 && (second || filled.length > 2 || homes.length > 0 || filled.some(({ text }) => /\p{Nd}/u.test(text)));
  const inside = homes.some(({ text, at }) => PLACE_INSIDE.test(text.slice(at)));
  return second || inside || filled.length > 2;
}

/** After a label: a named home, or a house number with a road, a building or a PIN code. Only up to where the address ends. */
function namesHome(part: Part) {
  const { text, at, pin } = part;
  const end = lengthOf(part, at);
  const named = namedHome(text.slice(at));
  if (named >= 0 && at + named < end) return true;
  const counted = text.replace(COUNTED, (match) => " ".repeat(match.length));
  const hasPin = pin !== null && pin.index >= at;
  const address = counted.slice(at, hasPin ? pin.index : end);
  if (!NO_HOME.test(text) && namedHome(address, true) >= 0) return true;
  return STREET_NUMBER.test(address) && (hasPin || HOUSE_INSIDE.test(address) || PLACE_INSIDE.test(address));
}

/** Where words start that are not part of an address, from `from` on, or -1. */
function notAddress(text: string, from: number, listed: boolean) {
  const rest = text.slice(from);
  let at = 0;
  for (;;) {
    const match = NOT_IN_ADDRESS.exec(rest.slice(at));
    if (!match) return -1;
    const start = at + match.index;
    const after = rest.slice(start + match[0].length);
    // Prose is not a name, and reading on in it would be slow.
    if (rest.length > 2 * LONG || !ALSO_A_NAME.test(match[0]) || !NAME_GOES_ON.test(after)) return from + start;
    // Only where the address clearly goes on: in a list, or before a road, a building or a PIN code.
    const more = [PIN, PLACE_INSIDE, HOUSE_INSIDE].flatMap((sign) => sign.exec(after)?.index ?? []);
    const next = NOT_IN_ADDRESS.exec(after);
    const blocked = next && !ALSO_A_NAME.test(next[0]) ? next.index : Infinity;
    if (!more.some((index) => index < blocked) && !(listed && blocked === Infinity)) return from + start;
    at = start + match[0].length;
  }
}

/** The road before a home in the same part belongs to it: "12 MG Road Flat 4B". */
function startOf({ start, text, at, labelled }: Part) {
  const before = text.slice(0, at);
  if (labelled || !PLACE_INSIDE.test(before)) return start + at;
  const number = before.search(/\p{Nd}/u);
  return start + (number >= 0 ? number : before.search(/\S/));
}

/** Without spaces at the end, and without what the customer says straight after the address. */
function lengthOf({ text, pin, listed }: Part, from: number) {
  const all = text.trimEnd().length;
  const read = pin && pin.index >= from ? pin.index + pin[0].length : from;
  // "Kochi 682001 2 sarees": the PIN code was the end.
  const counted = read > from ? text.slice(read).search(COUNTED) : -1;
  if (counted >= 0 && !text.slice(read, read + counted).trim()) return read;
  const next = notAddress(text, read, listed);
  return next < 0 ? all : text.slice(0, next).trimEnd().length;
}
