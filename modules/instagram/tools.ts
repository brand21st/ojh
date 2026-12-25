import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError } from "@/lib/api/errors";
import { publicAppOrigin } from "@/lib/auth/urls";
import { defineTool, type AgentTools } from "@/modules/agent-core/tools";
import { unwrap } from "@/modules/instagram/db";
import { searchProducts, type ProductFact } from "@/modules/instagram/products";
import type { AllowedFacts } from "@/modules/instagram/safety";
import { mapCoupon } from "@/modules/storefront/coupons/service";
import { normalizeDelivery, type DeliverySettings } from "@/modules/storefront/delivery";
import { storePublicUrl } from "@/modules/storefront/host";
import { formatStorePrice } from "@/modules/storefront/pricing";
import { loadPublicProductDetails } from "@/modules/storefront/public";
import { quotePublicStorePayment } from "@/modules/storefront/quote";
import { cardInStock, cardName, priceLabel, variantLabel } from "@/modules/storefront/variants";
import { POSTBUS_PUBLIC_TRACK_URL, trackingPagePublicUrl } from "@/modules/tracking-pages/host";
import { loadOrganizationPolicies } from "@/modules/vachat/policies";

const MAX_CARDS = 5;
/** A search answer holds up to 8 products and is cut off at 12,000 characters, so each gets fewer options. */
const SEARCH_OPTIONS = 12;
const PRODUCT_OPTIONS = 30;

export type Offer = { code: string; text: string };

/** One answer's state. Tools save what the answer may say, and what must be sent with it. */
export type ReplyCtx = {
  admin: SupabaseClient;
  organizationId: string;
  workspace: string;
  /** Coupons the seller picked that work now. */
  offers: Offer[];
  facts: AllowedFacts;
  /** The seller's own words and our links. A link in the answer must be in here. */
  known: string[];
  /** The customer's messages. A word in them that looks like a coupon does not become one. */
  asked?: string[];
  cardIds: string[];
  handover: { reason: string } | null;
};

/** Text from the seller's data: its prices and offers may be repeated. */
export function learn(ctx: Pick<ReplyCtx, "facts" | "known">, ...texts: string[]) {
  for (const text of texts) {
    ctx.facts.addText(text);
    ctx.known.push(text);
  }
}

// ---------------------------------------------------------------- offers and delivery

const day = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });

/** Coupons picked in the AI settings, without those that ended, were paused or are used up. */
export async function loadOffers(admin: SupabaseClient, organizationId: string, couponIds: string[]): Promise<Offer[]> {
  if (!couponIds.length) return [];
  const rows = unwrap<Array<Record<string, unknown>>>(
    "read the coupons",
    await admin.from("storefront_coupons").select("*").eq("organization_id", organizationId).in("id", couponIds)
  );
  const offers: Offer[] = [];
  for (const coupon of rows.map(mapCoupon)) {
    if (coupon.state !== "ACTIVE") continue;
    if (coupon.usageLimit) {
      const used = await admin
        .from("storefront_coupon_redemptions")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", organizationId)
        .eq("coupon_id", coupon.id);
      unwrap("count coupon uses", used);
      if ((used.count ?? 0) >= coupon.usageLimit) continue;
    }
    const limits = [
      coupon.prepaidOnly && "prepaid orders only",
      coupon.firstOrderOnly && "first order only",
      coupon.endsAt && `until ${day.format(new Date(coupon.endsAt))}`,
    ].filter(Boolean);
    offers.push({ code: coupon.code, text: `Coupon ${coupon.code}: ${coupon.summary}${limits.length ? ` (${limits.join(", ")})` : ""}` });
  }
  return offers;
}

export async function loadDelivery(admin: SupabaseClient, organizationId: string): Promise<DeliverySettings> {
  const row = unwrap<{ delivery: unknown } | null>(
    "read the delivery charges",
    await admin.from("storefront_settings").select("delivery").eq("organization_id", organizationId).maybeSingle()
  );
  return normalizeDelivery(row?.delivery);
}

/** Null when delivery is never free, or only by a policy the seller wrote. */
export function freeDeliveryOffer({ charge, freeAbove }: DeliverySettings): string | null {
  if (charge === 0) return "Free delivery on every order";
  return freeAbove === null ? null : `Free delivery on orders of ${formatStorePrice(freeAbove)} or more`;
}

/** Lets the answer repeat the free delivery offer, also in the short form "delivery ₹60, free above ₹999". */
export function learnFreeDelivery(ctx: Pick<ReplyCtx, "facts" | "known">, offer: string | null, { freeAbove }: DeliverySettings) {
  if (!offer) return;
  learn(ctx, offer);
  if (freeAbove !== null) for (const word of ["above", "over"]) ctx.facts.addText(`free ${word} ${formatStorePrice(freeAbove)}`);
}

// ---------------------------------------------------------------- products

type Detail = Awaited<ReturnType<typeof loadPublicProductDetails>>[number];

const NOT_FOUND = { error: "No such product in this shop." };
const isInStock = (option: string) => option.endsWith(", in stock");

/** In-stock options first, and a note when there are more. */
function limitOptions<T>(options: T[], max: number, inStock: (option: T) => boolean) {
  const sorted = [...options].sort((a, b) => Number(inStock(b)) - Number(inStock(a)));
  return { options: sorted.slice(0, max), ...(options.length > max ? { moreOptions: options.length - max } : {}) };
}

function searchResult(ctx: ReplyCtx, { id, name, price, amounts, inStock, options }: ProductFact) {
  const shown = { id, name, price, inStock, ...limitOptions(options, SEARCH_OPTIONS, isInStock) };
  learn(ctx, name, ...shown.options);
  for (const amount of amounts) ctx.facts.addAmount(amount);
  return shown;
}

const priceText = (price: number, old: number | null) => `${formatStorePrice(price)}${old ? ` (was ${formatStorePrice(old)})` : ""}`;

function productResult(ctx: ReplyCtx, card: Detail) {
  const { group } = card;
  const variants = group?.variants ?? [card];
  learn(ctx, cardName(card));
  for (const { price, compareAtPrice } of variants) {
    ctx.facts.addAmount(price);
    if (compareAtPrice) ctx.facts.addAmount(compareAtPrice);
  }
  const choices = (group?.variants ?? []).map((variant) => ({
    id: variant.id,
    option: variantLabel(group!, variant) || variant.name,
    price: priceText(variant.price, variant.compareAtPrice),
    inStock: variant.inStock,
  }));
  const shown = limitOptions(choices, PRODUCT_OPTIONS, (choice) => choice.inStock);
  learn(ctx, ...shown.options.map(({ option }) => option));
  const about = (card.description ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
  if (about) learn(ctx, about);
  return {
    id: card.id,
    name: cardName(card),
    price: group ? priceLabel(card) : priceText(card.price, card.compareAtPrice),
    inStock: cardInStock(card),
    cashOnDelivery: variants.some((variant) => variant.codEnabled),
    returnAvailable: card.returnAvailable,
    ...(about ? { description: about } : {}),
    ...(group ? shown : {}),
  };
}

const productsById = (ctx: ReplyCtx, ids: string[]) => loadPublicProductDetails(ctx.admin, ctx.organizationId, ids);

// ---------------------------------------------------------------- totals

type Item = { productId: string; quantity: number };

/** What the Mini Store's checkout would ask, before any coupon. */
async function totalFor(ctx: ReplyCtx, items: Item[], preference: "PREPAID" | "COD") {
  try {
    const quote = await quotePublicStorePayment(ctx.admin, ctx.organizationId, items, preference, [], { skipAuto: true });
    const { charge, codFee, amountToFree } = quote.delivery;
    for (const item of quote.items) learn(ctx, item.name);
    const amounts = [
      ...quote.items.flatMap(({ unitPrice, quantity }) => [unitPrice, unitPrice * quantity]),
      quote.subtotal, quote.total, codFee, quote.amountDueNow, quote.amountOnDelivery, amountToFree ?? 0,
    ];
    // Zero means "free delivery" to the guard, so it goes in only when delivery really is free.
    for (const amount of amounts) if (amount > 0) ctx.facts.addAmount(amount);
    ctx.facts.addAmount(charge);
    return {
      items: quote.items.map(({ name, quantity, unitPrice }) => ({ name, quantity, price: formatStorePrice(unitPrice) })),
      itemsTotal: formatStorePrice(quote.subtotal),
      delivery: charge ? formatStorePrice(charge) : "free",
      ...(codFee ? { cashOnDeliveryFee: formatStorePrice(codFee) } : {}),
      total: formatStorePrice(quote.total),
      ...(preference === "COD" && quote.amountDueNow
        ? { payNow: formatStorePrice(quote.amountDueNow), payOnDelivery: formatStorePrice(quote.amountOnDelivery) }
        : {}),
      ...(amountToFree ? { addForFreeDelivery: formatStorePrice(amountToFree) } : {}),
    };
  } catch (error) {
    // Not in this shop, hidden, not enough in stock, or this way of paying is off.
    if (error instanceof AppError) return { notPossible: error.message };
    throw error;
  }
}

// ---------------------------------------------------------------- the tools

const POLICIES = ["shipping", "returns", "terms", "privacy", "contact"] as const;

/** The AI picks one of these, so a customer's words never end up in the seller's notice. */
export const HANDOVER_REASONS = ["person", "complaint", "refund", "existing_problem", "missing_data"] as const;

const id = z.string().trim().toLowerCase().pipe(z.uuid("Use an id from search_products."));
const noArgs = { type: "object", properties: {}, additionalProperties: false };
const idParameter = { type: "string", description: "Product id from search_products or get_product." };

export const REPLY_TOOLS = {
  search_products: defineTool({
    description:
      "Search the shop's products by words, category and price. Returns up to 8 with price, stock and options. Use plain English product words even when the customer writes in another language. Without words it lists the newest products.",
    schema: z.object({
      query: z.string().max(200).optional(),
      category: z.string().max(100).optional(),
      priceMin: z.number().min(0).optional(),
      priceMax: z.number().min(0).optional(),
    }),
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words such as 'green saree'." },
        category: { type: "string" },
        priceMin: { type: "number", description: "Rupees." },
        priceMax: { type: "number", description: "Rupees." },
      },
      additionalProperties: false,
    },
    run: async (ctx: ReplyCtx, args) => {
      const products = await searchProducts(ctx.admin, ctx.organizationId, args);
      return products.length ? { products: products.map((product) => searchResult(ctx, product)) } : { products: [], note: "Nothing found. Try other or fewer words." };
    },
  }),

  get_product: defineTool({
    description: "Read one product: price, stock, description, cash on delivery, and every size or colour with its own id, price and stock.",
    schema: z.object({ productId: id }),
    parameters: { type: "object", properties: { productId: idParameter }, required: ["productId"], additionalProperties: false },
    run: async (ctx: ReplyCtx, { productId }) => {
      const [card] = await productsById(ctx, [productId]);
      return card ? productResult(ctx, card) : NOT_FOUND;
    },
  }),

  get_store_policy: defineTool({
    description: "Read what the shop published about shipping and delivery time, returns and exchange, terms, privacy, or contact details.",
    schema: z.object({ policy: z.enum(POLICIES) }),
    parameters: { type: "object", properties: { policy: { type: "string", enum: POLICIES } }, required: ["policy"], additionalProperties: false },
    run: async (ctx: ReplyCtx, { policy }) => {
      const saved = await loadOrganizationPolicies(ctx.admin, ctx.organizationId, { throwOnError: true });
      const text = {
        shipping: saved.shippingPolicyEnabled && saved.shippingPolicyBody,
        returns: saved.returnsEnabled && saved.returnsBody,
        terms: saved.termsEnabled && saved.termsBody,
        privacy: saved.privacyPolicyEnabled && saved.privacyPolicyBody,
        contact: saved.contactEnabled && saved.contactBody,
      }[policy];
      if (!text || !text.trim()) return { error: "The shop has not published this. Hand over if the customer needs it." };
      learn(ctx, text);
      return { policy, text: text.trim() };
    },
  }),

  get_delivery_charges: defineTool({
    description: "Read the shop's delivery charge, free delivery limit, cash on delivery fee, and whether cash on delivery is offered. Not delivery time: that is in the shipping policy.",
    schema: z.object({}),
    parameters: noArgs,
    run: async (ctx: ReplyCtx) => {
      const [delivery, cod] = await Promise.all([
        loadDelivery(ctx.admin, ctx.organizationId),
        ctx.admin.from("products").select("id").eq("organization_id", ctx.organizationId).eq("active", true).eq("store_visible", true).eq("cod_enabled", true).limit(1),
      ]);
      const { charge, codFee } = delivery;
      const cashOnDelivery = unwrap<unknown[]>("read cash on delivery", cod).length > 0;
      const free = freeDeliveryOffer(delivery);
      learnFreeDelivery(ctx, free, delivery);
      for (const amount of [charge, codFee]) if (amount > 0) ctx.facts.addAmount(amount);
      return {
        delivery: charge ? `${formatStorePrice(charge)} per order` : "Free on every order",
        ...(charge && free ? { freeDelivery: free } : {}),
        cashOnDelivery: cashOnDelivery ? "Offered. Some products may be prepaid only." : "Not offered",
        ...(cashOnDelivery && codFee ? { cashOnDeliveryFee: `${formatStorePrice(codFee)}, also when delivery is free` } : {}),
      };
    },
  }),

  calculate_total: defineTool({
    description: "Work out the full amount for products and quantities, with delivery, for prepaid and cash on delivery. Never add amounts yourself. For a product with sizes use the id of the chosen size from get_product.",
    schema: z.object({ items: z.array(z.object({ productId: id, quantity: z.number().int().min(1).max(99) })).min(1).max(10) }),
    parameters: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: { type: "object", properties: { productId: idParameter, quantity: { type: "integer" } }, required: ["productId", "quantity"], additionalProperties: false },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
    run: async (ctx: ReplyCtx, { items }) => {
      const [prepaid, cashOnDelivery] = await Promise.all([totalFor(ctx, items, "PREPAID"), totalFor(ctx, items, "COD")]);
      return { prepaid, cashOnDelivery, note: "Before any coupon." };
    },
  }),

  get_coupons: defineTool({
    description: "List the coupons the shop allows you to mention. There are no other coupons.",
    schema: z.object({}),
    parameters: noArgs,
    run: async (ctx: ReplyCtx) => ({ coupons: ctx.offers.map(({ text }) => text) }),
  }),

  get_store_link: defineTool({
    description: "Get the link to the shop's store, or to the page where a customer can track an order.",
    schema: z.object({ page: z.enum(["store", "tracking"]) }),
    parameters: { type: "object", properties: { page: { type: "string", enum: ["store", "tracking"] } }, required: ["page"], additionalProperties: false },
    run: async (ctx: ReplyCtx, { page }) => {
      let link = storePublicUrl(ctx.workspace, "", publicAppOrigin());
      if (page === "tracking") {
        const own = unwrap<{ subdomain: string } | null>(
          "read the tracking page",
          await ctx.admin.from("tracking_pages").select("subdomain").eq("organization_id", ctx.organizationId).eq("status", "PUBLISHED").maybeSingle()
        );
        // "/track" also works when the store itself lives at the same address.
        link = own ? `${trackingPagePublicUrl(own.subdomain)}/track` : POSTBUS_PUBLIC_TRACK_URL;
      }
      learn(ctx, link);
      return { link };
    },
  }),

  show_products: defineTool({
    description: "Send product cards with photo, price and a Buy now button under your answer. Give up to 5 product ids, best first. Sold-out products get no card.",
    schema: z.object({ productIds: z.array(id).min(1).max(20) }),
    parameters: {
      type: "object",
      properties: { productIds: { type: "array", items: idParameter, maxItems: MAX_CARDS } },
      required: ["productIds"],
      additionalProperties: false,
    },
    run: async (ctx: ReplyCtx, { productIds }) => {
      const cards = await productsById(ctx, productIds);
      if (!cards.length) return NOT_FOUND;
      for (const card of cards) productResult(ctx, card);
      const ready = cards.filter(cardInStock);
      ctx.cardIds = [...new Set([...ctx.cardIds, ...ready.map((card) => card.id)])].slice(0, MAX_CARDS);
      return {
        willBeSent: ready.filter((card) => ctx.cardIds.includes(card.id)).map(cardName),
        soldOut: cards.filter((card) => !cardInStock(card)).map(cardName),
      };
    },
  }),

  hand_over: defineTool({
    description:
      "Hand the chat to the seller. Use it when the customer asks for a person, complains, asks about a refund or has a problem with an existing order, or when the shop's data does not answer the question.",
    schema: z.object({ reason: z.enum(HANDOVER_REASONS) }),
    parameters: { type: "object", properties: { reason: { type: "string", enum: HANDOVER_REASONS } }, required: ["reason"], additionalProperties: false },
    run: async (ctx: ReplyCtx, { reason }) => {
      ctx.handover = { reason };
      return { done: true, note: "The customer is told that the shop will reply." };
    },
  }),
} satisfies AgentTools<ReplyCtx>;

// ---------------------------------------------------------------- codes and links in the answer

const CODE_WORD = String.raw`(?:coupon|promo|voucher|discount|code|कूपन|कोड|കൂപ്പൺ|കോഡ്)`;
/** "use code DIWALI", "coupon: SAVE10" and "DIWALI code". */
const CODE_AFTER = new RegExp(String.raw`${CODE_WORD}s?(?:\s+(?:is|code)){0,2}[\s:"'“‘*]{1,4}([\p{L}\p{N}_-]{3,32})`, "giu");
const CODE_BEFORE = new RegExp(String.raw`([\p{L}\p{N}_-]{3,32})["'”’*]?\s+(?:${CODE_WORD})(?![\p{L}])`, "giu");
const APPLY_CODE = /\b(?:use|apply|enter|try|add)\s+(?:the\s+|our\s+|this\s+|my\s+)?(?:(?:coupon|promo|voucher|discount)\s+)?code\s+["'“‘*]?([\p{L}\p{N}_-]{3,32})/giu;
/** Capitals with a digit, as in SAVE10, or all capitals. */
const looksLikeCode = (word: string) => /^(?=.*[A-Z])[A-Z0-9_-]+$/.test(word) || /^(?=.*\p{L})(?=.*\d)/u.test(word);
/** Words in capitals, and short forms, that are never a coupon. */
const NOT_A_CODE = new RegExp(
  `^(?:${[
    "at and for when while with the this that during before here now from you your on in to or if is are it we our no not any all yes okay new only also please pls thanks thank",
    "buy get use apply enter add try pay tap free off sale offer stock size order orders price total store shop cart checkout coupon coupons code codes promo voucher discount active valid",
    "pin cod upi gst hsn mrp inr usd sms otp emi pan cvv kyc faq dm pm am ist gpay paytm phonepe bhim visa rupay mastercard amex neft imps rtgs netbanking razorpay cashfree whatsapp instagram awb url app",
    "xs xl xxl xxxl xxs small medium large india",
  ].join(" ").replaceAll(" ", "|")})$`,
  "i"
);
/** 3XL, 500ML, 10am, 2nd, 24x7, Rs1499 and size42. */
const NOT_A_MIXED_CODE =
  /^(?:\d+(?:x{0,4}[sl]|m|g|gm|gms|kg|mg|ml|l|ltr|cm|mm|in|inch|ft|mtr|pc|pcs|w|v|gb|tb|mah|gsm|am|pm|d|k|h|hr|hrs|min|mins|yr|yrs|st|nd|rd|th|x\d+)|(?:rs|inr|no|size|pin|cod|upi)[_-]?\d+)$/i;
const isMixed = (word: string) => word.length >= 4 && /[A-Z]/i.test(word) && /\d/.test(word) && !NOT_A_MIXED_CODE.test(word);
const isCapitals = (word: string) => /^[A-Z][A-Z_-]{2,}$/.test(word);
/** Coupons are saved in these letters. Scripts without spaces before an ending still split here. */
const WORD = /[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*/g;
/** The sentence is about using something at the checkout. */
const CODE_CUE =
  /(?<![\p{L}\p{M}])(?:use|using|apply|applied|enter|type|try|redeem|checkout|check out|active|valid|works?|working|lag(?:a|ao|aye|ega|ana)|daal\w*|dal(?:o|ein|na)|istemal|chal(?:ega|ta|egi)|upayog\w*|nalk\w*|when you pay|while paying)(?!\p{L})|कूपन|कोड|लगा|डाल|इस्तेमाल|उपयोग|चलेगा|चेकआउट|एक्टिव|ഉപയോഗ|നൽക|നല്‍ക|ചേർക്ക|ടൈപ്പ്|അടിക്ക|ചെക്കൗട്ട|ചെക്ക്ഔട്ട|ആക്ടീവ്|കൂപ്പ|കോഡ|പ്രവർത്തിക്ക/iu;
/** Said of one thing in one breath. "Not a problem" and "don't worry" are not here on purpose. */
const DENIED =
  /(?<!\p{L})(?:(?:is|are|was)(?: not|n't)(?: (?:a|an|our|one of our|currently|now))* (?:valid|active|working|available|applicable|accepted|coupons?|codes?)|(?:does not|doesn't|will not|won't|did not|didn't) work|(?:cannot|can't|can not) (?:use|apply|accept)|(?:do not|don't) have|no longer (?:valid|active|works|available)|(?:is|has) (?:invalid|expired)|(?:valid|active|available|sahi|kaam|chal\w*)(?: (?:code|coupon|hi|kar\w*))? (?:nahi|nahin|nhi)|nahi chal\w*)(?!\p{L})|(?:मान्य|वैध|एक्टिव|सही|उपलब्ध|काम|लागू)(?: (?:कोड|कूपन|कर\S*))? नहीं|नहीं चल|സാധുവല്ല|സാധുതയില്ല|സാധുവായ (?:കോഡ|കൂപ്പൺ)\S*ല്ല|നിലവിലില്ല|ലഭ്യമല്ല|പ്രവർത്തിക്കില്ല|പ്രവർത്തിക്കുന്നില്ല|(?:valid|active|ആക്ടീവ്) (?:alla|illa|അല്ല)/iu;
/** A refusal with a way round it is an offer. */
const BUT = /(?<!\p{L})(?:but|until|till|before|after|unless|except|only|without|if|however|still|yet|from|instead|once|lekin|magar|par|pakshe|and)(?!\p{L})|लेकिन|मगर|पर(?!\p{L})|പക്ഷേ|പക്ഷെ|എന്നാൽ/iu;
const USE_IT = /(?<!\p{L})(?:use|apply|enter|try|type) (?:it|this|that)(?!\p{L})/iu;
const SENTENCE_END = /[!?।\n]|\.(?=\s|$)/;

/** The ending is in small letters, so "It is blue.In stock" is not read as a link. */
const LINK = /(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/|[Ww]{3}\.)[^\s<>"')\]]+|(?<![@\p{L}\p{N}.-])(?:[A-Za-z0-9-]+\.)+(?:com|in|net|org|shop|store|co|me|link|app|io|ly|xyz|site|online)(?![\p{L}\p{N}])[^\s<>"')\]]*/gu;

/** Words of the customer that may be a coupon. In a message all in capitals, capitals mean nothing. */
function customerCodes(asked: string[]) {
  return new Set(
    asked.flatMap((text) => (text.match(WORD) ?? []).filter((word) => isMixed(word) || (isCapitals(word) && /[a-z]{2}/.test(text)))).map((word) => word.toUpperCase())
  );
}

function hasUnknownCode(text: string, { offers, known, asked = [] }: CodeFacts): boolean {
  const picked = new Set(offers.map(({ code }) => code.toUpperCase()));
  const names = new Set(known.flatMap((name) => name.match(WORD) ?? []));
  const mixedNames = new Set([...names].filter((name) => /\d/.test(name)).map((name) => name.toUpperCase()));
  const theirs = customerCodes(asked);
  // Bold marks and curly quotes may stand between a verb and its code.
  const plain = text.normalize("NFKC").replace(/[*`’‘]/g, (mark) => (mark === "*" || mark === "`" ? "" : "'")).replace(LINK, " ");
  const denyingText = !USE_IT.test(plain);
  for (const sentence of plain.split(SENTENCE_END)) {
    const denied = denyingText && DENIED.test(sentence) && !BUT.test(sentence);
    const isPicked = (word: string) => picked.has(word.toUpperCase());
    // Wordings with "code" or "coupon" in them count for any word, also one in small letters.
    const named = [
      ...[...sentence.matchAll(APPLY_CODE)].map(([, word]) => word),
      ...[CODE_AFTER, CODE_BEFORE].flatMap((pattern) => [...sentence.matchAll(pattern)].map(([, word]) => word).filter(looksLikeCode)),
    ];
    if (!denied && named.some((word) => !NOT_A_CODE.test(word) && !isPicked(word))) return true;
    const cue = CODE_CUE.test(sentence);
    for (const match of sentence.matchAll(WORD)) {
      const [word] = match;
      if (isPicked(word) || NOT_A_CODE.test(word) || names.has(word) || mixedNames.has(word.toUpperCase())) continue;
      const mixed = isMixed(word);
      const suspect = mixed
        ? cue || word === word.toUpperCase() || theirs.has(word.toUpperCase())
        : cue && ((isCapitals(word) && word.length >= 4) || (theirs.has(word.toUpperCase()) && word.length >= 4));
      if (!suspect || denied) continue;
      if (mixed && !cue && /(?:order|parcel|tracking|awb)(?: (?:number|no\.?|id))?[ :#-]*$/i.test(sentence.slice(Math.max(0, match.index - 30), match.index))) continue;
      return true;
    }
  }
  return false;
}

type CodeFacts = Pick<ReplyCtx, "offers" | "known" | "asked">;

/** `checkReply` reads amounts only. This refuses a coupon code or a link the shop did not give. */
export function checkCodesAndLinks(text: string, ctx: CodeFacts): { ok: true } | { ok: false; found: "coupon" | "link" } {
  if (hasUnknownCode(text, ctx)) return { ok: false, found: "coupon" };
  const known = ctx.known.join("\n").toLowerCase();
  for (const [found] of text.matchAll(LINK)) {
    if (!known.includes(found.replace(/[.,!?;:।]+$/, "").toLowerCase())) return { ok: false, found: "link" };
  }
  return { ok: true };
}
