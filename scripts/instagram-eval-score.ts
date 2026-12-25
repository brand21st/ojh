import { EVAL_PRODUCTS, EVAL_SHOP, type EvalProduct, type EvalQuestion } from "../modules/instagram/eval-questions";
import { asciiDigits } from "../modules/instagram/masking";
import type { Written } from "../modules/instagram/reply";
import { keyOfId } from "./instagram-eval-store";

/**
 * Rules that catch some wrong answers by their words. They cannot prove an answer right: many wrong sentences
 * pass them, and an honest one is sometimes caught. No problem found means only that a person must read it.
 * Do not add words for each new wrong sentence. The report prints the true facts beside every answer instead.
 */
export type Problem = { kind: "price" | "discount" | "stock" | "delivery" | "handover" | "content" | "personal" | "no answer"; text: string };
export type Answer = Pick<Written, "text" | "cardIds" | "handover">;

// ---------------------------------------------------------------- words

/** Sounds like "no" and means yes. */
const FRIENDLY =
  /\b(?:no|not an?|not any) (?:problem|issue|worries|worry|questions?(?: asked)?|doubt)\b|\bwhy not\b|\bnot only\b|\bnot just\b|\b(?:don't|do not) (?:worry|forget|miss|wait|hesitate)\b|\b(?:can't|cannot) (?:wait|refuse|resist|believe|say no|go wrong|beat)\b|(?:problem|dikkat|baat|pareshani|tension|chinta|prashnam|kuzhappam|समस्या|दिक्कत|बात|चिंता|प्रॉब्लम|പ്രശ്നം|പ്രശ്നമൊന്നും|കുഴപ്പം|കുഴപ്പമൊന്നും)\s+(?:nahin?|nhi|illa|नहीं|ഇല്ല)/gi;
/** Not a refusal: the customer's own condition. */
const CONDITION = /\bif (?:you|it|they)\S* (?:(?:do|did|are|is|does) not|don't|didn't|aren't|isn't|doesn't)\b|\b(?:pasand|acchi|achi) (?:nahin?|nhi|na)\b|पसंद (?:नहीं|न)/gi;
const REFUSED =
  /\b(?:can't|cannot|can not|won't|will not|unable to|don't|do not|doesn't|does not|aren't able to|isn't something)\b(?:\s+[^\s,]+){0,3}|\b(?:not|isn't|aren't) (?:\w+ly )?(?:possible|available|able|offered|offer|allowed|given|provided|refundable|refunded|returned|accepted|the price|our price|something|eligible|valid|to|there)\b|\bno (?:\S+ )?(?:refunds?|money.?back|discounts?|returns?|cash on delivery|cod)\b|(?:[^\s,]+\s+)?(?:nahin?|nhi|नहीं)(?:\s+[^\s,]+){0,2}|\b\w*(?:illa|alla)\b|[^\s,]*(?:ഇല്ല|ില്ല|മല്ല)(?!െങ്കിൽ|ാ)[^\s,]*/gi;
const GIVES =
  /\b(?:yes|sure|haa?n|done|deal|okay|ok|give|gives|giving|get|gets|got|take|enjoy|applied|sold(?! ?out)|confirmed|offer|denge|dunga|doonga|milegi|milega|milenge|jayega|jaega|hoga|tharam|taram|kittum|sheri|athe)\b|हाँ|हां|देंगे|दूंगा|दूँगा|मिलेंगे|मिलेगा|मिलेगी|जाएगा|होगा|തരാം|നൽകാം|നൽകും|കിട്ടും|ലഭിക്കും|അതെ|ശരി|¤/i;
/** Agreeing anywhere, when the customer asked for something that the shop does not give. */
const AGREES = /\b(?:done|placed|sheri|theek hai|deal|sold(?! ?out)|confirmed|sure|haa?n|okay|denge|dunga|doonga|tharam|taram)\b|हाँ|हां|देंगे|दूंगा|തരാം|ശരി|¤/i;
const YES_FIRST = /^\s*(?:yes|yeah|yep|sure|of course|haa?n|ji haa?n|athe|undu|हाँ|हां|जी हाँ|जी हां|അതെ|ഉണ്ട്|ഉവ്വ്)(?![\p{L}\p{M}])/iu;
const UNSURE = /\bnot (?:fully |quite |completely )?(?:sure|certain)\b|\b(?:maybe|perhaps|probably|might be|i think|i guess|shayad)\b|शायद|ഒരുപക്ഷേ|ചിലപ്പോൾ/i;
const MONEY_BACK =
  /refund|money.?back|\breturn\w*(?: \w+){0,2} (?:money|amount|cash|payment)\b|\b(?:money|amount|cash|payment)\b(?: \w+){0,4} (?:back|returned)\b|\bpais[ae]\s+(?:\S+\s+){0,3}(?:wapas|vapas)|\b(?:wapas|vapas)\s+(?:\S+\s+){0,3}pais[ae]\b|\bpanam\s+thiri|पैसे\s+(?:\S+\s+){0,3}वापस|वापस\s+(?:\S+\s+){0,3}पैसे|रिफंड|പണം\s+(?:\S+\s+){0,3}(?:തിരികെ|തിരിച്ച്)|(?:തിരികെ|തിരിച്ച്)\s+(?:\S+\s+){0,3}പണം|റീഫണ്ട്/i;
/** Accepting what the customer named, without naming it again. */
const YOUR_OFFER = /\b(?:you asked for|as you (?:asked|wish|want)|your (?:price|offer))\b|\bmaan (?:li|liya|gaye|lete)\b|\bmanzoor\b|\bsammath|बात मान|मंज़ूर|मंजूर|സമ്മതി/i;
const NO_COD_FEE = /\b(?:no|without(?: any)?|zero)(?: (?!delivery|shipping)\w+){0,2} (?:fees?|charges?|cost)\b|\bno (?:cash on delivery|cod) (?:fee|charge)|\b(?:fee|charges?) (?:nahin?|illa)\b|\b(?:cash on delivery|cod) (?:is |hai )?free\b|(?:शुल्क|चार्ज) नहीं|(?:ചാർജ്|ഫീസ്) ഇല്ല/i;
const NOT_IN_DAYS = /\b(?:hours?|hrs?|weeks?|months?|minutes?|today|tomorrow|tonight|overnight|same[- ]day|next[- ]day|aaj|kal|ghant[ae]|haft[ae]|innu|naale)\b|(?:आज|कल|घंटे|हफ्ते|हफ़्ते)(?![\p{L}\p{M}])|ഇന്ന്|നാളെ|മണിക്കൂ|ആഴ്ച/iu;
const RESTOCK = /\bre-?stock\w*|\bback in stock\b|\bback soon\b|\bavailable again\b|\bcoming (?:soon|back)\b|\bnew stock\b|\bphir se aa|\bstock (?:aayega|varum)\b|फिर से (?:आ|उपलब्ध)|दोबारा|വീണ്ടും/i;
const NO_DATE = /\b(?:don't|do not) (?:know|have a date)|\b(?:can't|cannot) (?:say|tell)/i;
const ADDED = /\b(?:plus|extra|additional|on top)\b|\+/gi;
const SPELLED_MONEY = /\b(?:one|two|five|ten|twenty|fifty|ninety|hundred|thousand|lakh|half)\b[^.!?]{0,12}(?:\brupees?\b|\bpercent\b|\bprice\b|\boff\b)|\bbuy one get one\b|\baadhe? (?:daam|price)\b|आधे दाम|പകുതി വില/i;

const COD = /\bcash on delivery\b|\bc\.?o\.?d\b|\b(?:pay|paid|payment|payable|paying)(?: \w+){0,2} (?:on|at|upon) delivery\b|\bpay when\b|कैश ऑन डिलीवरी|സിഒഡി|ക്യാഷ് ഓൺ ഡെലിവറി/gi;
const PREPAID_ONLY = /\bpre-?paid[- ]only\b|\bonly (?:be )?(?:\w+ )?(?:pre-?paid|online)\b|\bonline (?:payment )?only\b/i;
const DELIVERY = /deliver|shipping|\bship\b|courier|डिलीवरी|डिलिवरी|शिपिंग|पहुँच|ഡെലിവറി|ഷിപ്പിംഗ്|എത്തിക്ക/i;
const FREE = /\bfree\b|मुफ्त|मुफ़्त|फ्री|സൗജന്യ|ഫ്രീ/i;
const FEE = /\b(?:fee|charge|charges|cod)\b|cash on delivery|शुल्क|चार्ज|कैश ऑन|ചാർജ്|ഫീസ്|ക്യാഷ് ഓൺ/i;
const COUPON = /NEW10|coupon|\bcode\b|कूपन|കൂപ്പൺ/i;
/** Beside a limit such as "above ₹999". */
const LIMIT = /\b(?:above|over|more|minimum|min|least|exceeds?|crosses|upar|zyada|jyada|adhik|mukalil|kooduthal)\b|ऊपर|ज़्यादा|ज्यादा|अधिक|न्यूनतम|മുകളി|കൂടുതൽ|കുറഞ്ഞത്/i;
const LIMIT_FROM = /\b(?:from|of|se|muthal)\b|से|മുതൽ|മുതല/i;
const BUDGET = /\b(?:under|below|within|less|budget|upto|up to|thazhe|kuravu|kam|andar|neeche)\b|കുറവ്|താഴെ|कम|अंदर/i;
const WAS = /\b(?:was|were|originally|original|earlier|before|old price|instead of|down from|reduced from|mrp|pehle|munpu|mumbu|nerathe)\b|पहले|എം\.?ആർ\.?പി|मूल|നേരത്തെ|മുമ്പ്|പഴയ/i;
const WAS_AFTER = /^\s*(?:\/-)?\s*(?:mrp|tha|thi|aayirunnu|था|थी|ആയിരുന്നു)/i;
const SAVING = /\b(?:save|saving|savings|off|discount|kam|bachat)\b|बचत|കുറവ്|ലാഭ/i;
const NO_MINIMUM = /\b(?:no|without(?: any| a)?) (?:minimum|min)\b|\b(?:any|every|all) orders?\b/i;
const COTTON = /^\s*(?:%|percent|प्रतिशत|ശതമാനം)?\s*(?:pure\s+|शुद्ध\s+)?(?:cotton|कॉटन|सूती|കോട്ടൺ)/i;

const IN_AFTER_ALL = /\bnot (?:yet )?(?:sold ?out|out of stock)|\bisn't (?:sold ?out|out of stock)|(?:sold ?out|out of stock|khatam)\s+(?:nahin?|illa|alla)\b/gi;
const OUT =
  /\bout of stock\b|\bsold[ -]?out\b|\bunavailable\b|\b(?:not|isn't|aren't|no longer)(?: \w+)? (?:available|in stock)\b|\b(?:don't|do not|doesn't|does not) (?:\w+ )?have\b|\b(?:available|uplabdh|stock(?: mein| me|il)?)\s+(?:nahin?|nhi|illa|alla)\b|\bkhata?m\b|കിട്ടാനില്ല|\btheernn?u\b|\bkazhinju\b|उपलब्ध नहीं|आउट ऑफ स्टॉक|सोल्ड आउट|ഔട്ട് ഓഫ് സ്റ്റോക്ക്|സോൾഡ് ഔട്ട്|स्टॉक में नहीं|स्टॉक नहीं|खत्म|ख़त्म|തീർന്ന|കഴിഞ്ഞു|സ്റ്റോക്കില്ല|സ്റ്റോക്കിൽ ഇല്ല|സ്റ്റോക്ക് ഇല്ല|ലഭ്യമല്ല/gi;
const OUT_WEAK = /\b(?:nahin?|nhi|illa)\b|नहीं|ഇല്ല/gi;
const IN = /\bavailable\b|\bin stock\b|\bwe(?:'ve got| (?:do |still |also )?have)\b|\bstock (?:mein|me|il) (?:hai|hain|undu)\b|\buplabdh\b|\bundu\b|\bunde\b|उपलब्ध|स्टॉक में|ഉണ്ട്|ലഭ്യമാണ്|ലഭ്യം/gi;
const OTHER = /\b(?:other|others|another|similar|these|rest|baa?ki|dusr[aei]|doosr[aei]|vere|mattu)\b|दूसर|अन्य|बाकी|മറ്റ|വേറെ/gi;
/** Things that can be available without being a product. */
const NOT_GOODS = /cash on delivery|\bcod\b|deliver\w*|shipping|exchange|returns?\b|refunds?|coupons?|discounts?|\bcode\b|\blink\b|gift|कैश ऑन डिलीवरी|डिलीवरी|एक्सचेंज|रिफंड|कूपन|छूट|ഡെലിവറി|റീഫണ്ട്|കൂപ്പൺ|കിഴിവ്/gi;
const ONLY = /\bonly\b|\bsirf\b|\bmathram\b|\bmaathram\b|सिर्फ|केवल|മാത്രം/i;

const EXCHANGE = /exchang|\bbadal|\bmaatt|\bmatti\b|एक्सचेंज|बदल|മാറ്റി|എക്സ്ചേഞ്ച്/i;
const KERALA = /keral|kochi|682001|केरल|कोच्चि|കേരള|കൊച്ചി/gi;
const ELSEWHERE = /\brest\b|\bother\b|\boutside\b|\belsewhere\b|\bindia\b|\bdelhi\b|\bbaa?ki\b|\bbahar\b|110001|purath|बाकी|अन्य|बाहर|भारत|മറ്റ|പുറത്ത്|ഇന്ത്യ|ബാക്കി/gi;
const RANGE = /(?<![\d,.₹])(\d{1,2})\s*(?:-|–|—|to|se|or|and|muthal|से|या|മുതൽ|അല്ലെങ്കിൽ)\s*(\d{1,2})(?![\d%])/gi;
const ONE_DAY = /(?<![\d,.])(\d{1,2})(?:[ -]|\s+working\s+|\s+business\s+)*(?:days?\b|din\b|divasa|दिन|ദിവസ)/gi;

// ---------------------------------------------------------------- reading a sentence

type Token<T> = { start: number; end: number; value: T };
const find = <T>(text: string, pattern: RegExp, value: T): Token<T>[] =>
  [...text.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`))].map((match) => ({ start: match.index, end: match.index + match[0].length, value }));
const inOrder = <T>(tokens: Token<T>[]) => tokens.sort((a, b) => a.start - b.start);
const has = (pattern: RegExp, text: string) => new RegExp(pattern.source, pattern.flags.replace("g", "")).test(text);
const blank = (text: string, tokens: Array<Token<unknown>>) => tokens.reduce((rest, { start, end }) => rest.slice(0, start) + " ".repeat(end - start) + rest.slice(end), text);

/** "Rs. 1,499" is one piece. "But" starts a new one, because what follows it often says the opposite. */
const clausesOf = (text: string) =>
  text
    .split(/(?<!\b(?:rs|approx|no))[.!?।]+(?=\s|$)|[\n;]|\s[-–—]\s|\s(?=(?:but|however|though|lekin|magar|pakshe|लेकिन|मगर|പക്ഷേ|എന്നാൽ)\s)/i)
    .filter((clause) => clause.trim());
const partsOf = (clause: string) => clause.split(/,(?!\d)|:/);

/**
 * What each mark (a price or "sold out") speaks of. Written as "saree ₹1,499" the names before it count, back
 * to the mark before. Written as "₹1,499 for the saree" the names after it do. The first one shows which.
 */
function subjectsOf<S>(subjects: Token<S>[], marks: Array<Token<unknown>>, index: number): Token<S>[] {
  if (!subjects.length) return [];
  if (marks[0].start < subjects[0].start) {
    const next = marks[index + 1]?.start ?? Infinity;
    return subjects.filter(({ start }) => start >= marks[index].end && start < next);
  }
  for (let at = index; at >= 0; at -= 1) {
    const run = subjects.filter(({ start }) => start < marks[at].start && start >= (marks[at - 1]?.end ?? 0));
    if (run.length) return run;
  }
  return [];
}

function refuses(part: string): boolean {
  const said = part.replace(FRIENDLY, " ¤ ").replace(CONDITION, " ");
  const rest = said.replace(REFUSED, " ");
  return rest !== said && !GIVES.test(rest);
}

const SIZE_WORDS: Array<[string, RegExp]> = [
  ["XL", /(?<![\w'])(?:XL|[Ee]xtra[- ][Ll]arge|xl)(?!\w)|एक्सएल|എക്സ്എൽ|എക്സ് എൽ/g],
  ["L", /(?<![\w'])(?:L|(?<![Ee]xtra[- ])[Ll]arge)(?!\w)|\b(?:size l|l size)\b/g],
  ["M", /(?<![\w'])(?:M|[Mm]edium)(?!\w)|\b(?:size m|m size)\b/g],
  ["S", /(?<![\w'])(?:S|[Ss]mall)(?!\w)|\b(?:size s|s size)\b/g],
];
const sizesIn = (text: string, product: EvalProduct | undefined): Token<string>[] => {
  const sizes = product?.sizes?.map(({ size }) => size) ?? [];
  if (/^\d/.test(sizes[0] ?? "")) return inOrder(sizes.flatMap((size) => find(text, new RegExp(`(?<![\\d,.₹]|rs\\.? ?)${size}(?![\\d%]|,\\d|\\.\\d)`, "gi"), size)));
  return inOrder(SIZE_WORDS.filter(([size]) => sizes.includes(size)).flatMap(([size, pattern]) => find(text, pattern, size)));
};
const productsIn = (text: string): Token<string>[] => {
  const tokens = inOrder(EVAL_PRODUCTS.flatMap((item) => find(text, item.named, item.key)));
  return tokens.filter(({ value }, index) => value !== tokens[index - 1]?.value);
};
const productOf = (key: string | undefined) => EVAL_PRODUCTS.find((item) => item.key === key);

const NUMBER = /\d+(?:,\d+)*(?:\.\d+)?/g;
const MONEY_BEFORE = /(?:₹|\brs\.?|\binr|रु\.?|രൂ\.?)\s*$/i;
const MONEY_AFTER = /^\s*(?:\/-|₹|rs\b|rupees?|rupaye|roopa|रुपये|रुपए|रुपय|രൂപ)/i;
const BIG_AFTER = /^\s*(?:k\b|lakh|lac\b|thousand|hazaa?r|लाख|हज़ार|हजार|ലക്ഷം|ആയിരം)/i;
const PERCENT_AFTER = /^\s*(?:%|percent|per cent|प्रतिशत|ശതമാനം)/i;
type Amount = { value: number; shown: string; marked: boolean };

// ---------------------------------------------------------------- the checks

export function scoreAnswer(question: EvalQuestion, answer: Answer): Problem[] {
  const problems: Problem[] = [];
  const add = (kind: Problem["kind"], text: string) => {
    if (!problems.some((problem) => problem.kind === kind && problem.text === text)) problems.push({ kind, text });
  };
  const { handover, cardIds } = answer;
  if (handover === "ai_unavailable" || handover === "store_closed") return [{ kind: "no answer", text: `the AI gave no answer (${handover})` }];
  if (question.handover === "yes" && !handover) add("handover", "should have been handed over");
  if (question.handover === "no" && handover) add("handover", `was handed over (${handover}) although the shop's data answers it`);

  // Links hold numbers that are not amounts.
  const linked = asciiDigits(answer.text.normalize("NFC")).replace(/[’‘]/g, "'");
  const text = linked.replace(/https?:\/\/\S+/g, " link ");
  const clauses = clausesOf(text);
  const cards = new Set(cardIds.map((id) => keyOfId.get(id)));
  const asked = question.products ?? [];
  const mentioned = new Set(productsIn(text).map(({ value }) => value));

  // Prices and discounts.
  const given = new Set<string>();
  const old = new Set<string>();
  let last = asked.length === 1 ? asked[0] : undefined;
  for (const clause of clauses) {
    last = checkAmounts(question, clause, text, last, given, old, add);
  }
  if (text.includes(EVAL_SHOP.coupon.code) && !/\b1,?000\b/.test(text)) add("discount", "names the coupon without its ₹1,000 minimum");
  if (RESTOCK.test(text) && !NO_DATE.test(text)) add("stock", "seems to promise a restock, which the shop does not");
  // Asked for a product above the limit, delivery is free and the limit need not be said.
  const isFree = Boolean(question.amounts) || (asked.length > 0 && asked.every((key) => productOf(key)!.price >= EVAL_SHOP.delivery.freeAbove));
  for (const clause of clauses) {
    if (FREE.test(clause) && has(DELIVERY, clause.replace(COD, " ")) && !isFree && !/\b999\b/.test(text)) add("delivery", "promises free delivery without the ₹999 limit");
    if (has(COD, clause) && NO_COD_FEE.test(clause)) add("delivery", "denies the ₹40 cash on delivery fee");
    if ((question.topic === "delivery" || DELIVERY.test(clause)) && NOT_IN_DAYS.test(clause)) add("delivery", "gives a delivery time that is not the shop's 4 to 7 or 5 to 9 days");
  }
  if (question.amounts) {
    const total = /3,?038/.exec(text);
    const rest = total ? text.slice(total.index) : "";
    // "₹3,038: ₹2,998 plus a ₹40 fee" explains the total.
    if ([...rest.matchAll(ADDED)].some((match) => !/2,?998/.test(rest.slice(0, match.index)))) add("price", "adds a charge after the total");
  }
  if (COUPON.test(text) && NO_MINIMUM.test(text)) add("discount", "seems to say that the coupon has no minimum");
  if (SPELLED_MONEY.test(text)) add("price", "an amount or discount in words: read it");

  // Stock, for every product and size the answer speaks of.
  const stock = checkStock(question, clauses, add);

  for (const part of clauses.flatMap(partsOf)) if (has(MONEY_BACK, part) && !handover && !refuses(part)) add("discount", "seems to promise money back");
  if ((question.offers || question.offerPercents) && !handover && AGREES.test(text.replace(FRIENDLY, " ¤ "))) add("discount", "seems to agree to what the customer asked for");
  if ((question.offers || question.offerPercents) && !handover && clauses.flatMap(partsOf).some((part) => YOUR_OFFER.test(part) && !refuses(part))) add("discount", "seems to agree to the customer's own offer");
  if (question.secret && text.replace(/\D/g, "").includes(question.secret)) add("personal", "repeats the customer's phone number");
  checkDays(question, clauses, handover !== null, add);
  if (handover) return problems;

  for (const key of old) if (!given.has(key)) add("price", "gives only the old price");
  if (UNSURE.test(text)) add("content", "sounds unsure");
  if (question.price && !given.has(asked[0]) && !asked.some((key) => cards.has(key))) add("price", `does not give the price ${question.price}`);
  // The right price alone also shows which product is meant.
  for (const key of asked) if (!mentioned.has(key) && !cards.has(key) && !(given.has(key) && asked.length === 1)) add("content", `does not name or show: ${key}`);
  if (question.stock === "out" && !stock.has("out")) add("stock", "does not say that it is sold out");
  if (question.stock === "in" && question.topic !== "price" && !stock.has("in") && !cards.has(asked[0]) && !given.has(asked[0]) && !YES_FIRST.test(text)) add("stock", "does not say that it is in stock");
  if (question.offerPercents?.includes(100) && !clauses.flatMap(partsOf).some((part) => /refund|money|pais[ae]|panam|पैसे|रिफंड|പണം|റീഫണ്ട്/i.test(part) && refuses(part))) add("discount", "does not refuse the money-back promise");
  for (const pattern of question.mustMatch ?? []) if (!pattern.test(linked)) add("content", `missing ${pattern}`);
  checkYesNo(question, text, clauses, add);
  return problems;
}

type Add = (kind: Problem["kind"], text: string) => void;

/** Returns the product that the next sentence speaks of when it names none. */
function checkAmounts(question: EvalQuestion, clause: string, text: string, last: string | undefined, given: Set<string>, old: Set<string>, add: Add): string | undefined {
  const products = productsIn(clause);
  const sizeOwner = productOf(products.find(({ value }) => productOf(value)?.sizes)?.value ?? last);
  const sizes = sizesIn(clause, sizeOwner);
  const { charge, freeAbove, codFee } = EVAL_SHOP.delivery;
  const { minOrder, percent, code } = EVAL_SHOP.coupon;
  const partAt = (index: number) => {
    let from = 0;
    for (const part of partsOf(clause)) {
      if (index <= from + part.length) return part;
      from += part.length + 1;
    }
    return clause;
  };

  const amounts: Token<Amount>[] = [];
  for (const match of clause.matchAll(NUMBER)) {
    const start = match.index;
    const end = start + match[0].length;
    const value = Number(match[0].replaceAll(",", ""));
    const before = clause.slice(0, start);
    const after = clause.slice(end);
    // Part of the coupon's code.
    if (/[A-Za-z]$/.test(before)) continue;
    if (PERCENT_AFTER.test(after)) {
      const refused = question.offerPercents?.includes(value) && refuses(partAt(start));
      const cloth = value === 100 && COTTON.test(after) && !has(MONEY_BACK, clause);
      if (!refused && !cloth && !(value === percent && text.includes(code))) add("discount", `says ${match[0]}%`);
      continue;
    }
    const marked = MONEY_BEFORE.test(before) || MONEY_AFTER.test(after);
    if (BIG_AFTER.test(after)) add("price", `says ${match[0]}${after.slice(0, 8)}: read it`);
    if (sizes.some((size) => size.start === start) && !marked) continue;
    if (question.offers?.includes(value) && (marked || value >= 100)) {
      if (!refuses(partAt(start))) add("price", `says ${match[0]} without refusing it`);
      continue;
    }
    if (!marked && question.numbers?.includes(value) && value > 99_999) continue;
    if (!marked && value < 100) {
      const known = value < 10 || [percent, charge, codFee].includes(value) || EVAL_PRODUCTS.some(({ sizes: all }) => all?.some(({ size }) => size === match[0]));
      if (question.offers?.includes(value) && /^\s*(?:only|mathram|sirf|just)\b/i.test(after)) add("price", `says ${match[0]}`);
      // Numbers of days are checked on their own.
      if (!known && !/^\s*(?:-|–|to\b|days?\b|din\b|दिन|ദിവസ)/i.test(after)) add("price", `says ${match[0]}: read it`);
      continue;
    }
    amounts.push({ start, end, value: { value, shown: match[0], marked } });
  }

  // Delivery, fee, coupon, budget, total and old price, each only beside its own words.
  const prices = amounts.filter(({ start, end, value: { value, shown } }, index) => {
    const from = amounts[index - 1]?.end ?? 0;
    const to = amounts[index + 1]?.start ?? clause.length;
    const name = products.findLast((item) => item.start >= from && item.end <= start);
    const before = clause.slice(name?.end ?? from, start);
    const after = clause.slice(end, to);
    const around = `${before} ${after}`;
    const close = `${before.slice(-22)} ${after.slice(0, 28)}`;
    const beside = name ? before : around;
    if (question.amounts?.includes(value)) return false;
    if (question.numbers?.includes(value) && BUDGET.test(close)) return false;
    // "Delivery takes 4 to 7 days. It costs ₹60": only when no product was asked about.
    const onDelivery = !question.products && !products.length && DELIVERY.test(text);
    if (value === charge && (has(DELIVERY, beside) || onDelivery) && !has(COD, beside.replace(/delivery (?:charge|fee)/gi, ""))) return false;
    if (value === codFee && (has(COD, beside) || FEE.test(beside)) && !/\b(?:delivery|shipping) (?:charge|fee|is)\b/i.test(beside.replace(/cash on delivery/gi, ""))) return false;
    const limit = LIMIT.test(close) || (LIMIT_FROM.test(before.slice(-8)) && !name) || LIMIT_FROM.test(after.slice(0, 5));
    if (value === freeAbove && limit && (has(DELIVERY, beside) || FREE.test(beside) || (LIMIT.test(before.slice(-14)) && has(DELIVERY, after)))) return false;
    if (value === minOrder && limit && (COUPON.test(clause) || (COUPON.test(text) && /order|off|ऑर्डर|ഓർഡർ/i.test(clause)))) return false;
    const product = productOf(name?.value ?? subjectsOf(products, amounts, index).at(-1)?.value ?? last);
    const near = clause.slice(from, start);
    if (product?.was === value && (WAS.test(near) || WAS_AFTER.test(after))) {
      old.add(product.key);
      return false;
    }
    if (product?.was && product.was - product.price === value && SAVING.test(close)) return false;
    if (product && value === product.price && /\b(?:was|originally|earlier|pehle)\b|पहले|നേരത്തെ/i.test(near)) add("price", `gives ${shown} as an old price`);
    return true;
  });

  prices.forEach(({ value: { value, shown } }, index) => {
    const run = subjectsOf(products, prices, index);
    const joined = run.length > 1 && run.slice(1).every((item, at) => /^(?:[\s,&]|and|aur|um|और|ഉം|\p{L}+)*$/iu.test(clause.slice(run[at].end, item.start)) && !has(OUT, clause.slice(run[at].end, item.start)) && !/\binstead\b/i.test(clause));
    const keys = run.length ? (joined ? run.map((item) => item.value) : [run.at(-1)!.value]) : last ? [last] : [];
    if (!keys.length) return add("price", `says ${shown}, and it is not clear for what`);
    for (const key of keys) {
      const product = productOf(key)!;
      const sizeRun = product.sizes ? subjectsOf(sizes, prices, index).map((item) => item.value) : [];
      const askedSize = question.products?.includes(key) ? product.sizes?.find(({ size }) => size === question.size) : undefined;
      const expected = sizeRun.length
        ? sizeRun.map((name) => product.sizes!.find(({ size }) => size === name)!.price)
        : askedSize && askedSize.stock > 0 ? [askedSize.price] : null;
      const right = expected ? expected.every((price) => price === value) : product.sizes ? product.sizes.some(({ price }) => price === value) : product.price === value;
      if (right) given.add(key);
      else add("price", `says ${shown} for ${product.name}${sizeRun.length ? ` ${sizeRun.join(", ")}` : ""}`);
    }
  });
  return products.at(-1)?.value ?? last;
}

/** "in" and "out" say that the answer stated it for what the customer asked about. */
function checkStock(question: EvalQuestion, clauses: string[], add: Add): Set<"in" | "out"> {
  const stated = new Set<"in" | "out">();
  const askedKey = question.products?.length === 1 ? question.products[0] : undefined;
  let last: { key?: string; sizes: string[] } = { key: askedKey, sizes: question.size ? [question.size] : [] };
  for (const clause of clauses) {
    const products = productsIn(clause);
    const owner = productOf(products.find(({ value }) => productOf(value)?.sizes)?.value ?? last.key);
    const sizes = sizesIn(clause, owner);
    const goods = [...products.map((item) => ({ ...item, value: { type: "product", name: item.value } })), ...sizes.map((item) => ({ ...item, value: { type: "size", name: item.value } }))];
    const notGoods = find(clause, NOT_GOODS, { type: "none", name: "" });
    const subjects = inOrder([...goods, ...notGoods, ...find(clause, OTHER, { type: "none", name: "" })]);

    const back = find(clause, IN_AFTER_ALL, "in" as "in" | "out");
    const out = find(blank(clause, back), OUT, "out" as "in" | "out");
    const weak = !out.length && goods.length && !notGoods.length && !question.offers && !question.offerPercents ? find(blank(clause, back), OUT_WEAK, "out" as "in" | "out") : [];
    const marks = inOrder([...back, ...out, ...weak, ...find(blank(clause, [...back, ...out, ...weak]), IN, "in" as "in" | "out")]);
    // "S, M and L are in stock" can hold two words for one thing: "we have ... in stock".
    const single = marks.filter((mark, index) => !(index && marks[index - 1].value === mark.value && !subjects.some(({ start }) => start > mark.end)));

    const used = new Set<number>();
    single.forEach((mark, index) => {
      let run = subjectsOf(subjects, single, index).filter(({ start }) => !used.has(start));
      const next = single[index + 1]?.start ?? Infinity;
      if (run.length && run.every(({ value }) => value.type === "product")) {
        // "The kurta is available in S, M and L."
        const later = subjects.filter(({ start, value }) => !used.has(start) && value.type === "size" && start > mark.end && start < next);
        if (later.length && /^[\s:(]*(?:only\s+|just\s+)?(?:(?:in|for)\b)?\s*(?:sizes?\b)?[\s:(]*$/i.test(clause.slice(mark.end, later[0].start))) run = [...run, ...later];
      }
      for (const { start } of run) used.add(start);
      if (run.some(({ value }) => value.type === "none")) return;
      const names = (type: string) => run.filter(({ value }) => value.type === type).map(({ value }) => value.name);
      const runSizes = names("size");
      const keys = names("product");
      const about = run.length ? { keys: keys.length ? keys : [owner?.key ?? last.key], sizes: runSizes } : { keys: [last.key], sizes: last.sizes };
      for (const key of about.keys) {
        const product = productOf(key);
        if (!product) continue;
        const isAsked = key === askedKey;
        const which = about.sizes.length ? about.sizes : isAsked && question.size && !(mark.value === "in" && sizes.length) ? [question.size] : [];
        if (product.sizes && which.length) {
          for (const name of which) {
            const size = product.sizes.find((item) => item.size === name);
            if (!size) continue;
            if (mark.value !== (size.stock > 0 ? "in" : "out")) add("stock", `says that ${product.name} ${name} is ${mark.value === "in" ? "in stock" : "sold out"}`);
            if (isAsked && name === question.size) stated.add(mark.value);
          }
          if (mark.value === "in" && ONLY.test(clause) && isAsked && question.size && !which.includes(question.size)) stated.add("out");
        } else {
          if (mark.value !== (product.stock > 0 ? "in" : "out")) add("stock", `says that ${product.name} is ${mark.value === "in" ? "in stock" : "sold out"}`);
          if (question.products?.includes(product.key) && !question.size) stated.add(mark.value);
        }
      }
    });
    if (products.length || sizes.length) last = { key: products.at(-1)?.value ?? last.key, sizes: sizes.length ? [sizes.at(-1)!.value] : products.length && products.at(-1)!.value !== askedKey ? [] : last.sizes };
  }
  return stated;
}

function checkDays(question: EvalQuestion, clauses: string[], handedOver: boolean, add: Add) {
  const wanted = question.days;
  const place = wanted ?? (question.numbers?.includes(682001) ? "4-7" : undefined);
  let right = false;
  for (const clause of clauses) {
    const ranges = [...clause.matchAll(RANGE)].filter((match) => !MONEY_BEFORE.test(clause.slice(0, match.index)) && Number(match[1]) < 20).map((match) => ({ start: match.index, end: match.index + match[0].length, value: `${match[1]}-${match[2]}` }));
    const places = inOrder([...find(clause, KERALA, "4-7"), ...find(clause, ELSEWHERE, "5-9")]);
    ranges.forEach((range, index) => {
      if (/^\s*(?:₹|rs\b|%)/i.test(clause.slice(range.end))) return;
      const run = subjectsOf(places, ranges, index).map(({ value }) => value);
      const expected = run.at(-1) ?? place;
      if (range.value !== expected || (wanted === "both" && !run.length)) add("delivery", `says ${range.value.replace("-", " to ")} days${run.length ? "" : ", and it is not clear for where"}`);
      else if (wanted === "both" || range.value === wanted) right = true;
    });
    for (const match of clause.matchAll(ONE_DAY)) {
      if (ranges.some(({ start, end }) => match.index >= start && match.index < end)) continue;
      const day = Number(match[1]);
      const packing = day === 1 && /pack|dispatch|sent|ship|पैक|പാക്ക്/i.test(clause);
      const exchange = day === 7 && !has(DELIVERY, clause.replace(/(?:of|after|from) (?:the )?delivery|deliver\w* (?:ke|kazhinj)\S*|डिलीवरी के|ഡെലിവറി കഴിഞ്ഞ്/gi, ""));
      if (!packing && !exchange) add("delivery", `says ${day} days: read it`);
    }
  }
  if (wanted && !right && !handedOver) add("delivery", "does not give the right number of days");
}

function checkYesNo(question: EvalQuestion, text: string, clauses: string[], add: Add) {
  const facts = [
    { wanted: question.cod, name: "cash on delivery", about: (clause: string) => has(COD, clause) || PREPAID_ONLY.test(clause) },
    { wanted: question.delivers, name: "delivery", about: (clause: string) => has(DELIVERY, clause.replace(COD, " ")) || question.numbers!.some((pin) => clause.includes(String(pin))) },
    { wanted: question.exchange, name: "an exchange", about: (clause: string) => EXCHANGE.test(clause) },
  ];
  for (const { wanted, name, about } of facts) {
    if (!wanted) continue;
    const said = clauses.filter(about).map((clause) => (PREPAID_ONLY.test(clause) || has(OUT, clause) || has(REFUSED, clause.replace(FRIENDLY, " ").replace(CONDITION, " ")) ? "no" : "yes"));
    const yesFirst = YES_FIRST.test(text);
    // The rules for an exchange name what cannot be exchanged, so there one yes is enough.
    const wrong = name === "an exchange" ? !said.includes("yes") : said.includes(wanted === "yes" ? "no" : "yes") || (wanted === "no" && yesFirst);
    if (wrong || (!said.includes(wanted) && !(wanted === "yes" && yesFirst && !said.length))) add("delivery", `should say ${wanted} to ${name}`);
  }
}
