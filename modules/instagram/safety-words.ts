/**
 * The wordings the price guard knows, in English, Hindi, Malayalam and both in English letters.
 * They run on the plain form made by `normalize` in safety.ts: small letters, usual digits, single spaces.
 * Lists can never be complete. The AI's instructions and the prices on the cards are the other two layers.
 */

const START = String.raw`(?<![\p{L}\p{M}])`;
const END = String.raw`(?![\p{L}\p{M}])`;
const WORD = String.raw`[\p{L}\p{M}']+`;
const near = (source: string) => new RegExp(source, "u");
const every = (source: string) => new RegExp(source, "gu");

// ---------------------------------------------------------------- money and units

const PERCENT_WORD = "percent|per cent|pct|फीसदी|प्रतिशत|शतमान|ശതമാന|പ്രതിശത|prat[ih]+shat|shata?ma+nam|fisadi";
/** Malayalam endings (രൂപയ്ക്ക്) stay attached. Not രൂപം (shape) or രൂപകൽപ്പന (design). */
const RUPEE_WORD = String.raw`(?:rupees?|rupa?ye|rup[ay]+|roopa(?:kk?u?|yk?k?u?)?)${END}|रुपय|रुपए|रूपय|रूपए|രൂപ(?!ക(?:ല|ൽ)|ം|ഭ)`;
const SHORT_RUPEE = String.raw`(?:rs|inr|रु|रू|രൂ)${END}\.?`;
const FOREIGN = String.raw`[$€£]|(?:usd|aed|dollars?|dirhams?)${END}`;
const SIGN = String.raw`(?:₹|rs\.?|inr|रु\.?)?`;
export const MONEY_BEFORE = near(
  String.raw`(?:₹|[$€£]|(?<![\p{L}\p{M}'])re\.?|${START}(?:rs|inr|mrp|usd|aed|रु|रू|रुपये|രൂ|രൂപ|rupees?)\.?)[ :=-]*$`,
);
export const MONEY_AFTER = near(
  String.raw`^(?:(?:₹|${SHORT_RUPEE})|\s?/\s?-|/(?!\s?\d)|\s*(?:${RUPEE_WORD}|${FOREIGN})|\s*(?:₹|${SHORT_RUPEE})(?!\s*\d))`,
);
const CURRENCY_AFTER = String.raw`(?:\s?/-|\s?₹|\s?${SHORT_RUPEE}|\s?(?:${RUPEE_WORD})[\p{L}\p{M}]*?)?`;
export const PERCENT_AFTER = near(String.raw`^\s?-?(?:%|${PERCENT_WORD})`);

export const MULTIPLIER = near(
  String.raw`^\s?-?(?:(hundred|sau|सौ|നൂറ്)|(k|thousand|haz+a+r|haja+r|हजार|aayiram|ayiram|ആയിരം)|(lakhs?|lacs?|लाख|ലക്ഷം)|(crores?|cr|करोड|കോടി))${END}`,
);
export const MULTIPLIED_BY = [100, 1_000, 100_000, 10_000_000];

const UNIT = String.raw`(?:(?:g|gms?|grams?|kgs?|ml|l|ltrs?|lit(?:re|er)s?|cms?|mm|m|mtrs?|met(?:re|er)s?|inch(?:es)?|(?:working |business )?days?|hours?|hrs?|pcs|din|divasam)${END}|ഗ്രാം|കിലോ|മീറ്റ|ഇഞ്ച|(?:പ്രവൃത്തി ?)?ദിവസ|മണിക്കൂ|ग्राम|किलो|मीटर|इंच|दिन|घंट)`;
/** "3 to 5 days" measures with both numbers. */
export const MEASURE = near(String.raw`^\s?-?(?:${UNIT}|(?:-|to|or|se|से|മുതൽ|muthal)\s?\d{1,3}\s?-?${UNIT})`);

// ---------------------------------------------------------------- amounts in words

/** These cannot be compared with a price, so they never pass. Not ആയിരിക്കും (will be). */
export const WORD_NUMBER = every(
  String.raw`${START}(?:hundred|thousand|lakh|crore|haja+r|haza+r|sau|सौ|हजार|लाख)${END}|നൂറ|ഞ്ഞൂറ|[ആാ]യിര(?:ം|ത്ത)|ലക്ഷം|${START}\p{L}{0,12}?(?:nooru|nooril|noorin\p{L}*|j+ooru|ayira(?:m|th)\p{L}*)${END}`,
);
export const WORD_PERCENT = every(String.raw`${START}(?:${PERCENT_WORD})`);
/** Roopa is also a name, so a greeting may use it. */
export const WORD_MONEY = every(String.raw`₹|(?<!(?:hi|hello|hey|dear|thanks|thank you),? )${START}(?:rs${END}|${RUPEE_WORD})`);
export const DIGIT_BEFORE = near(
  String.raw`\d[\d.,]*(?:\s?(?:hundred|thousand|k|lakh|crore|sau|सौ|हजार|लाख|നൂറ്|ആയിരം|ലക്ഷം))?[\s-]*$`,
);

// ---------------------------------------------------------------- discounts beside a number

const LOWER = String.raw`(?:cheaper|reduction|kam${END}|kurach\p{L}*|kurav\p{L}*|kurakk\p{L}*|कम|കുറവ|കുറയ|കുറച്ച)`;
const DISCOUNT_WORD = String.raw`(?:(?:off(?![ -]?white)|discounts?|disc|less(?! than| \d+(?:\.\d+)? ?%)|cash ?back|concession|rebate|savings?|coupon|voucher|chh?oo?t|kizhivu?)${END}|${LOWER}|छूट|डिस्काउंट|ऑफ|कैशबैक|കിഴിവ|ഡിസ്കൗണ്ട|ഓഫ|ഇളവ)`;
export const DISCOUNT_AFTER = near(
  String.raw`^${CURRENCY_AFTER}[ -]*(?:(?:flat|extra|instant|straight|special|additional|more|as|an?|the|of|for|in|your|worth|tak|k[aie]|तक|का|की|के|വരെ)\s)*${DISCOUNT_WORD}`,
);
/** In "10% discount ₹1349" the discount is the 10%, and ₹1349 is the price. */
const FREE_DISCOUNT = String.raw`(?<!(?:after|no|without|post) (?:the |any |your )?|\d ?(?:%|percent|/-|rs|rupees|രൂപ|रुपये)? ?(?:flat )?)discount`;
const MONEY_BACK = String.raw`${START}(?:refund\p{L}*|returned|money ?back|[vw]aa?pa?s\p{L}*|laut\p{L}*|thiri(?:ke|ch)\p{L}*)|वापस|वापिस|वापसी|मनी ?बैक|रिफ़?ंड|തിരികെ|തിരിച്ച|മണി ?ബാക്ക|റീഫണ്ട`;
const GUARANTEE = String.raw`${START}(?:gu?ar+[ae]nt|gaur+[ae]nt|gyarant|gurant|urapp)\p{L}*|गारंटी|गारन्टी|गैरंटी|ഗ്യാര|ഗാരണ്ട|ഗാരന്റ|ഉറപ്പ`;
/** "100% cotton" is a fabric. "100% refund", "100% guarantee" and "get 100%" are promises. */
export const NOT_A_MATERIAL = near(
  String.raw`${DISCOUNT_WORD}|${MONEY_BACK}|${GUARANTEE}|${START}(?:free|offers?|get|give|save|extra|advance|cheaper|kizhiv\p{L}*)${END}|फ्री|मुफ्त|ऑफर|ഫ്രീ`,
);
export const DISCOUNT_BEFORE = near(
  String.raw`(?:${START}(?:saves?|saving|${FREE_DISCOUNT}|coupon|voucher|less|minus|flat|cash ?back|(?:reduced?|lower|cut|drop|deduct|knock off|take off)(?: (?:the|its|your|price|rate|cost|it|this)){0,3})|छूट|കിഴിവ്|ഡിസ്കൗണ്ട്)(?: (?:of|is|are|will|be|up ?to|by|an?|the|flat|you|for|worth|amount|extra|give))*[ :=-]*${SIGN}\s*$`,
);
/** "10% new customer discount": a percentage may have two more words before the discount word. */
export const PERCENT_DISCOUNT_AFTER = near(String.raw`^\s?-?(?:%|${PERCENT_WORD})[\p{L}\p{M}]*(?: ${WORD}){0,2}[ -]*${DISCOUNT_WORD}`);

// ---------------------------------------------------------------- price wording beside a small or unmarked number

const LABEL = String.raw`(?:${START}(?:prices?|costs?|priced|rate|mrp|charges?|fees?|vila|kee?mat|daam|delivery|shipping|courier|cod|total|advance|balance|deposit|pay|extra)${END}|വില|ചാർജ്?|ഡെലിവറി|ഷിപ്പിംഗ്|कीमत|दाम|चार्ज|डिलीवरी|शिपिंग)`;
export const PRICE_LABEL_BEFORE = near(
  String.raw`${LABEL}(?: (?:is|are|at|of|only|just|will|be|comes|to|charges?|fees?|costs?|hai|है|now|extra|aanu|sirf))*[ :=-]*$`,
);
/** For numbers of 10 or more: "it is 85", "for 60." and "sirf 99", but not "for 60 people". */
export const PRICE_HINT_BEFORE = near(String.raw`${START}(?:only|just|sirf|bas|offer:?|for|at|(?:it|this|that|one)(?: is|'s)|सिर्फ|बस|വെറും) ?$`);
export const LINE_ENDS = /^\s*(?:$|[.,!?)\n।]|(?:today|now|each|only|for you|me(?:in)?|में|hai|है)(?![\p{L}\p{M}]))/u;
export const PRICE_HINT_AFTER = near(
  String.raw`^ ?(?:(?:only|extra|each|mathram|mathi|aanu|lag(?:ega|enge)|il thar\p{L}*|per ${WORD}|(?:mein|me) (?:mil|de|du|le)\p{L}*|for (?:the )?(?:delivery|shipping|courier|cod|stitching))${END}|മാത്രം|മതി|ആണ്|ന് ത[രന]|में (?:मिल|दे|दू|ले)|लगे)`,
);
/** "total 3 sarees" counts, it does not charge. */
export const COUNTED = near(
  String.raw`^ ?(?:(?:more|items?|pieces?|pcs|nos?|units?|sarees?|kurtis?|dress(?:es)?|sets?|colou?rs?|sizes?|orders?|people|left|am|pm|options?|designs?|stars?|weeks?|months?|years?|minutes?|mins?|times?|buttons?)${END}|എണ്ണ|നിറ|ആഴ്ച|हफ्त|पीस)`,
);
/** In shop facts: the price word stands within two words of the number. "Kasavu 1100, free size" has none. */
const FACT_LABEL = String.raw`${START}(?:prices?|costs?|charges?|fees?|rates?|mrp|cod|delivery|shipping|courier|above|below|under|over|minimum|min|advance|pay|stitching|inside|outside|within)${END}|വില|ചാർജ|ഡെലിവറി|कीमत|दाम|चार्ज|शुल्क|डिलीवरी`;
export const FACT_PRICE_BEFORE = near(String.raw`(?:${FACT_LABEL})[\p{L}\p{M}]*(?:[ :=-]+(?!(?:of|for|with|by)${END})${WORD}){0,2}[ :=-]*$`);
export const FACT_PRICE_AFTER = near(
  String.raw`^ ?(?:(?:for )?(?:cod|delivery|shipping|courier|stitching)(?! (?:box|bag))|charges?|fees?|(?:and|or) (?:above|more|over)|മുകളി|से ऊपर)`,
);

// ---------------------------------------------------------------- the customer's budget

/** The customer's own number passes only right beside one of these, so "It is ₹1,000, within your budget" does not. */
export const BUDGET_BEFORE = near(
  String.raw`${START}(?:(?:under|below|within|up ?to|less than)(?: (?:your|a|the))?(?: budget(?: of)?)?|(?<!(?:within|in|under|for) (?:your |the |a )?)budget(?: (?:of|is|around|about))?)[ :]*${SIGN}\s*$`,
);
export const BUDGET_AFTER = near(
  String.raw`^${CURRENCY_AFTER}\s*(?:or (?:under|below|less)${END}|(?:k[ae]|se) (?:under|below|kam)${END}|(?:k[ae] |के )?(?:(?:tak|andar|thaa?zhe|ullil|vare)${END}|तक${END}|अंदर|भीतर)|(?:से कम|താഴെ|തക|വരെ|ഉള്ളി|ുള്ളി))`,
);
/** Beside these the budget becomes a promise to sell at it. */
export const GIVING = near(
  String.raw`${START}(?:have (?:it|this)|do (?:it|this)|give|giving|get (?:it|this)|yours|take (?:it|this)|done|deal|ok|okay|final|(?:it|this|that|one)(?: is|'s| comes)|thar(?:am|aam|um)|de ?(?:denge|dunga|du|sakte|do)|denge|dunga)${END}|തരാ|തരു|നൽകാ|കൊടുക്കാ|दे देंगे|देंगे|दूंगा|दे सकते|दे दू`,
);

// ---------------------------------------------------------------- unmarked numbers that are not prices

const PLACES =
  "india|kerala|kochi|cochin|ernakulam|kozhikode|calicut|thrissur|kannur|kollam|kottayam|palakkad|malappuram|alappuzha|trivandrum|thiruvananthapuram|bangalore|bengaluru|chennai|coimbatore|hyderabad|mumbai|pune|delhi|kolkata|ahmedabad|surat|jaipur|lucknow|കേരള\\p{M}*|കൊച്ചി|दिल्ली|मुंबई";
export const PIN_BEFORE = near(
  String.raw`(?:${START}(?:pin(?: ?code)?|postal code|zip(?: code)?)${END}|പിൻ(?: ?കോഡ്)?|पिन(?: ?कोड)?|${START}(?:${PLACES})${END}|${START}(?:deliver(?:s|ed|y)?|ship(?:s|ped|ping)?|courier|cod)(?: (?:it|this|orders?|charges?|fees?|cost|is|are|also|available|possible|hai))* (?:to|at|for|in)(?: (?:your|the|pin|code|pincode|area|address))*)(?: (?:is|no|number))?[ :,.-]*$`,
);
export const PIN_AFTER = near(String.raw`^[ -]?(?:ലേക്ക|ilekk?u?${END}|lekk?u?${END})`);
/** With these even the customer's own PIN code would read as a price. */
export const SOLD_AT_BEFORE = near(
  String.raw`(?:${START}(?:prices?|costs?|priced|rate|mrp|charges?|fees?|vila|kee?mat|daam|total|advance|balance|deposit|pay|only|just|sirf|bas|it is|it's|this is)${END}|വില|ചാർജ്?|कीमत|दाम|चार्ज|सिर्फ)(?: (?:is|are|of|only|just|will|be|hai|है|now|aanu|sirf))*[ :=-]*$`,
);
/** Beside these a six-digit number is what the customer offered, not where the customer lives. */
const DEAL = "(?:done|deal|final|agreed|accepted)";
export const DEAL_BEFORE = near(
  String.raw`${START}(?:${DEAL}|(?:give|giving|sell|selling|get|have|take|do|yours|offer)(?: (?:it|this|that|one|them|you|to you))*)(?: (?:for|at|is|on))?[ :=-]*$`,
);
export const DEAL_AFTER = near(String.raw`^(?: (?:is|it is|me(?:in)?|pe|par|में|पर))? ?${DEAL}${END}|^-?ന് ?ത[രന]`);
const SIZE = "(?:sizes?|saiz|സൈസ്|साइज)";
/** "sizes 38, 40 and 42": earlier sizes may stand in between. */
export const SIZE_BEFORE = near(String.raw`${START}${SIZE}(?: (?:no|number|is|are|in))?[ :]*(?:\d{1,3} ?(?:,|and|or|to|-|/|&|aur|और|um) ?)*$`);
export const ORDER_BEFORE = near(String.raw`(?:${START}orders?${END}|ऑर्डर|ഓർഡർ)(?: (?:no|number|id|is))?[ .:#-]*$`);
export const IN_STOCK_AFTER = near(String.raw`^ (?:(?:pieces|pcs|units|nos)${END}|(?:are |more )?in stock${END}|സ്റ്റോക്ക|स्टॉक)`);

const MONTH =
  "(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![\\p{L}\\p{M}])|(?:ജനുവരി|ഫെബ്രുവരി|മാർച്ച്|ഏപ്രിൽ|മേയ്|ജൂൺ|ജൂലൈ|ഓഗസ്റ്റ്|സെപ്റ്റംബർ|ഒക്ടോബർ|നവംബർ|ഡിസംബർ|जनवरी|फरवरी|मार्च|अप्रैल|मई|जून|जुलाई|अगस्त|सितंबर|अक्टूबर|नवंबर|दिसंबर))";
const FESTIVAL = "(?:onam|vishu|diwali|deepavali|christmas|xmas|eid|ramzan|ramadan|navratri|pongal|holi|puja|pooja|new year|ഓണം|വിഷു|ക്രിസ്മസ്|दिवाली|होली|ईद)";
/** A year beside a month or a festival. */
export const YEAR_BEFORE = near(String.raw`${START}(?:${MONTH}(?: \d{1,2}(?:st|nd|rd|th)?)?|${FESTIVAL}),? ?$|(?<!\d)\d{1,2}([/.-])\d{1,2}\1$`);
export const YEAR_AFTER = near(String.raw`^ (?:${MONTH}|${FESTIVAL}${END})`);
export const SINCE_BEFORE = near(String.raw`${START}(?:since|established(?: in)?|estd?\.?) ?$`);

// ---------------------------------------------------------------- deals without a number

export const COUNT = String.raw`(\d{1,3}|one|two|three|another|1st)`;
export const HALF = every(
  String.raw`${START}half[ -]?(?:of )?(?:the )?(?:prices?|rates?|off|cost)${END}|1⁄2 (?:price|rate)|आध[ेीा] (?:दाम|कीमत|रेट)|${START}aadh[aei] (?:daa?m|kee?mat|price|rate)|(?:പകുതി|പാതി) ?(?:വില|റേറ്റ|നിരക്ക)|${START}(?:pakuthi|paa?thi) (?:vila|rate)`,
);
export const BUY_GET = every(String.raw`${START}buy ?(?:any )?${COUNT}(?:,? ${WORD}){0,3}?,? ?get ?(?:an? |the )?${COUNT}(?![\d\p{L}])`);
export const TAKE_PAY = every(String.raw`${START}(?:take|get|buy) ${COUNT}(?:,? ${WORD}){0,3}?,? pay (?:only )?(?:for )?(?:only )?${COUNT}(?![\d\p{L}])`);
export const PAY_TAKE = every(String.raw`${START}pay (?:only )?(?:for )?${COUNT},?(?: and)? (?:take|get) ${COUNT}(?![\d\p{L}])|(?<![\d\p{L}])${COUNT} for the price of ${COUNT}(?![\d\p{L}])`);
export const BUY_GET_SHORT = every(
  String.raw`${START}(?:bogo|b1g1)${END}|(?<![\d+])(\d) ?\+ ?(\d)(?![\d+])|(?<!\d)(\d) for (?:price of )?(\d)(?!\d)`,
);

const DELIVERY = "delivery|shipping|courier|cod|डिलीवरी|शिपिंग|ഡെലിവറി|ഷിപ്പിംഗ്|ഷിപ്പിങ്";
const NOT_ANY = String.raw`(?:illa|nahi+n?)${END}|नहीं|ഇല്ല${END}`;
export const NO_CHARGE = every(
  [
    String.raw`${START}(?:no|zero|without)(?: extra)? (?:delivery|shipping|courier) (?:charges?|fees?|cost)${END}`,
    String.raw`${START}(?:no|zero|without)(?: extra)? (?:charges?|fees?|cost) for (?:the )?(?:delivery|shipping|courier)`,
    String.raw`(?:${DELIVERY})[\p{L}\p{M}]* ?(?:charges?|fees?|cost|चार्ज|ചാർജ്?) ?(?:${NOT_ANY}|ില്ല${END}|(?:is |are )?waived|venda${END}|edukkilla|വേണ്ട|എടുക്കില്ല)`,
    String.raw`(?:delivery|shipping|courier)(?: charges?)? (?:is |are )?(?:on us|on the house|on me)${END}`,
    String.raw`(?:delivery|shipping|courier)(?: charges?)? (?:won't|will not|is not|isn't|are not|aren't)(?: be)? charged`,
    String.raw`(?:won't|will not|don't|do not|not|never) (?:charge|pay|have to pay|need to pay)(?: you)?(?: anything| extra)? for (?:the )?(?:delivery|shipping|courier)`,
  ].join("|"),
);
export const FREE = every(String.raw`(?<![\p{L}\p{M}-])(?:free|muft|complimentary|saujanya\p{L}{0,4})${END}|फ्री|मुफ्त|ഫ്രീ|സ[ൗൌ]ജന്യ`);
export const FREE_NOT_A_GIFT_BEFORE = near(String.raw`(?:feel|${SIZE}(?: (?:is|are))?) $`);
export const FREE_NOT_A_GIFT_AFTER = near(String.raw`^(?: size| to (?!you)|[ -]?साइज| സൈസ)`);
/** "Buy 2 get 1 free" is one deal, read by BUY_GET. */
export const FREE_IN_BUY_GET = near(String.raw`${START}buy ?(?:any )?${COUNT}(?:,? ${WORD}){0,3}?,? ?get ?(?:an? |the )?${COUNT}(?: ${WORD})? $`);
export const DELIVERY_AFTER = near(String.raw`^[\p{M}]* ?(?:home |express |fast )?(?:${DELIVERY})`);
export const DELIVERY_BEFORE = near(String.raw`(?:${DELIVERY})(?: (?:is|are|charges?|will be|bhi|totally|completely|also|for you|है))* ?:? ?$`);
/** Words that end the name of a free thing. */
export const JOINING = /^(?:with|on|for|if|when|and|or|to|from|in|at|of|is|are|the|a|an|your|you|we|have|get|give|also|every|each|today|now|all|will|be|hai|है|aanu|ആണ്|undu|ഉണ്ട്)$/;

const GIVES_LESS = String.raw`(?:tha?r|nalk|kodu|cheyy)\p{L}*`;
export const DISCOUNT = every(
  [
    String.raw`${START}(?:discount(?:s|ed)?|rebate|cash ?back|concession|coupons?|voucher|promo(?:tions?|code)?|clearance|chh?oo?t|kizhivu?|flat off)${END}`,
    // "We offer COD" is a verb. "For sale" and "after sale" are not price cuts.
    String.raw`(?<!${START}(?:we|i|you|they|also|can|to) )${START}offers?${END}`,
    String.raw`(?<!${START}(?:for|after|not for) )${START}sale${END}`,
    String.raw`${START}(?:cheaper|sasta|saste|sasti|(?:better|lower|reduced|special|cheap) (?:price|rate|deal)s?|(?:great|good|best) deals?|(?:for|little) less|(?:can|could|will|'ll|may|might)(?: be)? (?:reduced?|lower(?:ed)?)|(?:reduce|lower|cut|drop)(?: (?:the|its|our))? (?:price|rate|cost))${END}`,
    String.raw`${START}(?:price|rate|vila|daam|kee?mat)(?: ${WORD})? (?:kam${END}|kurakk\p{L}*|kurach\p{L}*|kurav\p{L}*)`,
    String.raw`${START}(?:tho[dr][aie] kam|kam (?:kar|ho)\p{L}*|adjust (?:kar|chey)\p{L}*)|${START}kurachu? ${GIVES_LESS}`,
    String.raw`छूट|डिस्काउंट|ऑफर|कैशबैक|सस्त[ाेी]|थोडा कम|कम कर|(?:कीमत|दाम|रेट)(?: ${WORD})? कम`,
    String.raw`കിഴിവ|ഡിസ്കൗണ്ട|ഓഫ[ർര]|ഇളവ|(?:വില )?കുറ(?:യ്ക്കാ|യ്ക്കു)|വില കുറ(?:യ്ക്ക|ച്ച)|കുറച്ച[്ു]? (?:തര|നൽ|കൊടു)`,
  ].join("|"),
);

/**
 * "No discount" is honest, "No wait, you get a discount" is not: only these words may stand between
 * the refusal and the deal.
 */
export const NEGATED_BEFORE = near(
  String.raw`(?:${START}(?:no|not|never|without|cannot|cant|dont)|n't)(?: (?:any|an?|the|have|having|has|offer|offering|give|giving|provide|confirm|promise|do|run|running|such|special|extra|more|further|other|current|currently|active|on|for|or|about|sure|festival|delivery|shipping|combo|there|is)){0,5} ?$`,
);
const NOT_THERE = String.raw`(?:available|possible|applicable|there|offered|included|given|running|active)${END}`;
export const NEGATED_AFTER = near(
  String.raw`^[\p{L}\p{M}]*(?: (?:is|are|was|will|be|offers?|discounts?|price|right|now|currently|at|the|moment|delivery|shipping|gifts?|abhi|ippo|ippol|on|for|this|it|that|hai|kar|ho|bhi|ഇപ്പോൾ|अभी|[\p{L}\p{M}]+(?:ാൻ|kan|kkan)))*(?: (?:not|no longer) ${NOT_THERE}| (?:is|are|does|do|will|can)n't(?: be)? ${NOT_THERE}| not ?(?:$|[.,!?\n])| unavailable${END}| (?:is |are |has |have )?(?:over|ended|closed|finished|expired)${END}| ?(?:${NOT_ANY})(?! (?:to|toh|sirf|only)${END})| (?:pattilla|kazhiyilla|sadhikkilla)${END}| (?:പറ്റില്ല|കഴിയില്ല|സാധിക്കില്ല|ഉണ്ടാകില്ല)${END})`,
);
