import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError } from "@/lib/api/errors";
import { publicAppOrigin } from "@/lib/auth/urls";
import { logError } from "@/lib/logger";
import { defineTool, type AgentTools } from "@/modules/agent-core/tools";
import type { CampaignSend } from "@/modules/instagram/chats";
import { unwrap } from "@/modules/instagram/db";
import type { ReplyContext } from "@/modules/instagram/prompt";
import { productFacts, searchProducts, type ProductFact } from "@/modules/instagram/products";
import { maskPersonal, type AllowedFacts } from "@/modules/instagram/safety";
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

// ---------------------------------------------------------------- the campaign a chat came from

const CAPTION_CHARS = 1000;

/** Null too when it cannot be read: the products are what the answer needs. */
async function readCaption({ admin, organizationId }: ReplyCtx, connectionId: string, mediaId: string): Promise<string | null> {
  try {
    const post = unwrap<{ caption: string | null } | null>(
      "read a caption",
      await admin.from("instagram_posts").select("caption").eq("organization_id", organizationId).eq("connection_id", connectionId).eq("media_id", mediaId).maybeSingle()
    );
    return post?.caption?.trim() || null;
  } catch (error) {
    logError("instagram.caption_not_read", { organizationId, connectionId, message: error instanceof Error ? error.message : "unknown" });
    return null;
  }
}

/**
 * What the AI should know about a campaign's DM: its products as they are now, and what the post says. The answer may repeat
 * the products' prices, as after a search. The caption is not learned, so a price, offer or code in it stays refused.
 */
export async function campaignContext(ctx: ReplyCtx, connectionId: string, { mediaId, productIds }: CampaignSend): Promise<ReplyContext> {
  const [products, caption] = await Promise.all([productFacts(ctx.admin, ctx.organizationId, productIds), readCaption(ctx, connectionId, mediaId)]);
  return {
    // First, because a long context is cut at its end.
    ...(products.length ? { products: products.map((product) => searchResult(ctx, product)) } : {}),
    // Masked before it is cut, or half a phone number could stay.
    ...(caption ? { postCaption: maskPersonal(caption).slice(0, CAPTION_CHARS) } : {}),
  };
}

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
/** After "use code" or "coupon code:" any word is a code, also in small letters or on the next line. */
const APPLY_CODE =
  /\b(?:(?:use|using|apply|enter|try|add|type|redeem|with)\s+(?:(?:the|our|this|my|your|a)\s+)?(?:(?:coupon|promo|voucher|discount)\s+)?code|(?:coupon|promo|voucher|discount)\s+code\s*:)[\s:=>"'“(–—-]{1,8}([A-Za-z0-9_-]{2,32})/giu;
/** The small words that go on after "use the code". */
const GRAMMAR =
  /^(?:a|an|at|and|or|but|for|from|in|on|to|of|by|as|with|when|while|before|after|during|if|is|it|that|this|the|you|your|we|our|us|me|my|now|here|only|also|so|then|not|no|none|please|pls)$/i;
/** A PIN code has nothing to do with coupons. */
const PIN_CODE = /(?<![\p{L}\p{M}])(?:pin[\s-]?code|पिन ?कोड|(?:പിൻ|പിന്\u200d?) ?കോഡ്)/giu;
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
/**
 * Fabrics and shop words, and SPF50 or USB3. Only where nothing hints at a code: not in a sentence with the
 * word "code" or "coupon", and not right beside "use", "checkout" or "active".
 */
const ORDINARY = new RegExp(
  `^(?:${"cotton silk linen wool rayon nylon polyester georgette chiffon crepe velvet satin denim khadi leather premium original handmade pure best quality good free-size bestseller bestsellers trending combo gift gifts hurry sorry hello limited".replaceAll(" ", "|")}|(?:spf|uv|covid|iso|mp|usb)[_-]?\\d+)$`,
  "i"
);
/** 3XL, 500ML, 10am, 2nd, 24x7, Rs1499 and size42. */
const NOT_A_MIXED_CODE =
  /^(?:\d+(?:x{0,4}[sl]|m|g|gm|gms|kg|mg|ml|l|ltr|cm|mm|in|inch|ft|mtr|pc|pcs|w|v|gb|tb|mah|gsm|am|pm|d|k|h|hr|hrs|min|mins|yr|yrs|st|nd|rd|th|x\d+)|(?:rs|inr|no|size|pin|cod|upi)[_-]?\d+)$/i;
const isMixed = (word: string) => word.length >= 4 && /[A-Z]/i.test(word) && /\d/.test(word) && !NOT_A_MIXED_CODE.test(word);
const isCapitals = (word: string) => /^[A-Z][A-Z_-]{2,}$/.test(word);
/** Coupons are saved in these letters. Scripts without spaces before an ending still split here. */
const WORD = /[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*/g;
/** Telling someone to enter something. Counts for the whole sentence. */
const USE_CUE =
  /(?<![\p{L}\p{M}])(?:use|using|apply|applied|enter|type|try|redeem|checkout|check out|lag(?:a|ao|aye|ega|ana)|daal\w*|dal(?:o|ein|na)|istemal|upayog\w*|nalk\w*|when you pay|while paying)(?!\p{L})|कूपन|कोड|लगा|डाल|इस्तेमाल|उपयोग|चेकआउट|ഉപയോഗ|നൽക|നല്‍ക|ചേർക്ക|ടൈപ്പ്|അടിക്ക|ചെക്കൗട്ട|ചെക്ക്ഔട്ട|കൂപ്പ|കോഡ/iu;
/** Said of many things, so it counts only for a word in the same clause. */
const WORKS_CUE = /(?<![\p{L}\p{M}])(?:active|valid|works?|working|chal(?:ega|ta|egi))(?!\p{L})|चलेगा|एक्टिव|मान्य|ആക്ടീവ്|പ്രവർത്തിക്ക|സാധു/iu;

/** Whether a sentence is about a code. "A 10% discount" is not, unless something is to be entered. */
const ANY_CODE_WORD = new RegExp(CODE_WORD.replace("discount|", ""), "iu");
const CUE_BEFORE = new RegExp(String.raw`(?:${USE_CUE.source}|${WORKS_CUE.source})[\p{L}\p{M}]*\s+["“]?$`, "iu");
const CUE_AFTER = new RegExp(String.raw`^["”]?\s+(?:(?:is|at|will|on|can|to)\s+(?:\p{L}+\s+to\s+)?)?(?:gives?(?!\p{L})|${USE_CUE.source}|${WORKS_CUE.source})`, "iu");
/** "DIWALI is fine", said beside a denied code. */
const FINE_AFTER = /^["”]?\s+(?:is|are)\s+(?:also\s+)?(?:fine|ok|okay|accepted|live|running)(?!\p{L})/iu;

const word = (list: string) => String.raw`(?<![\p{L}\p{M}])(?:${list})(?![\p{L}\p{M}])`;
/** Where one statement ends and another starts. */
const CLAUSE_END =
  /[,;()–—&+…]|(?<!\p{Nd})\/|\/(?!\p{Nd})|\.{2,}|\s-+\s|(?<![\p{L}\p{M}])(?:but|however|instead|and|or|so|then|while|whereas|though|although|because|plus|lekin|magar|par|aur|ya|phir|pakshe|pinne|और|लेकिन|मगर|पर|या|फिर|പക്ഷേ|പക്ഷെ|എന്നാൽ|പകരം|പിന്നെ|അല്ലെങ്കിൽ)(?![\p{L}\p{M}])/giu;
/** In a clause, § stands for the one code that is looked at, so a denial must be about that code. */
const DENIALS = [
  String.raw`§(?: (?:code|coupon|offer))? (?:(?:is|was)(?: (?:currently|now|sadly|unfortunately))?(?: not|n't)|not)(?: (?:a|an|our|one of our|currently|now))* (?:valid|active|working|available|applicable|accepted|(?:in )?(?:our |the )?(?:coupons?|codes?|offers?)|ours)(?: (?:code|coupon|offer))?`,
  String.raw`§(?: (?:code|coupon|offer))? (?:does not|doesn't|will not|won't|did not|didn't|no longer) works?`,
  String.raw`§(?: (?:code|coupon|offer))? (?:is|has) (?:invalid|expired|ended|no longer (?:valid|active|available))`,
  String.raw`(?:cannot|can't|can not|could not|couldn't|do not|don't|did not|didn't) (?:have|see|find|offer|accept|apply|use|know)(?: (?:the|a|an|any|our))?(?: (?:valid|active))?(?: (?:code|coupon|offer))?(?: (?:called|named))? §`,
  String.raw`(?:there is|there's|we have|have) no(?: (?:code|coupon|offer))?(?: (?:called|named))? §`,
  String.raw`§(?: (?:naam|ka|koi|code|coupon|offer|ab|abhi|valid|active|available|sahi|kaam|chal\w*|kar\w*))* (?:nahi|nahin|nhi)(?: (?:hai|hain|chal\w*|karta|karega|milega))*`,
  String.raw`§(?: (?:नाम|का|कोई|एक|हमारा|अब|अभी|मान्य|वैध|वैलिड|एक्टिव|सही|उपलब्ध|काम|लागू|कोड|कूपन|ऑफर|कर|करता|चल))* नहीं(?: (?:है|हैं|चलेगा|चलता|करता|करेगा|मिलेगा))*`,
  String.raw`§ ?(?:(?:എന്ന|പേരിൽ|ഒരു|കോഡ്|കൂപ്പൺ|ഓഫർ|ഇപ്പോൾ|സാധുവായ|വാലിഡ്|ആക്ടീവ്|valid|active|ഉപയോഗിക്കാൻ) )*(?:സാധുവല്ല|സാധുതയില്ല|(?:കോഡ|കൂപ്പണ)ല്ല|നിലവിലില്ല|ലഭ്യമല്ല|പ്രവർത്തിക്കില്ല|പ്രവർത്തിക്കുന്നില്ല|ഇല്ല|അല്ല|illa|alla|കഴിയില്ല|പറ്റില്ല|ആവില്ല)`,
].map((pattern) => new RegExp(String.raw`(?<![\p{L}\p{M}])(?:${pattern})(?![\p{L}\p{M}])`, "iu"));
/** "Not valid without a login" says how it does work. Only for the statement with the denial itself. */
const CONDITION =
  /(?<![\p{L}\p{M}])(?:before|after|except|only|without|if|still|yet|once|gives?|sirf|सिर्फ|केवल)(?![\p{L}\p{M}])|മാത്രം/iu;
const MONTHS = "january|february|april|june|july|august|september|october|november|december";
/** "1 January", "May 5" and "the 5th". "You may order" is no date. */
const DATE = String.raw`(?:${MONTHS})|\p{Nd}{1,2}(?:st|nd|rd|th)? (?:of )?(?:jan|feb|mar|march|apr|may|jun|jul|aug|sept?|oct|nov|dec)|(?:mar|march|may) \p{Nd}{1,2}(?:st|nd|rd|th)?|(?:on|from) (?:the )?\p{Nd}{1,2}(?:(?:st|nd|rd|th)|[/.-]\p{Nd}{1,2}(?:[/.-]\p{Nd}{2,4})?(?! (?:working )?(?:days?|hours?|weeks?)))`;
/** "10% off" and "₹100 off", not "2 offers". Fine for a picked code, so it is looked at apart (R45, R46). */
const AMOUNT_OFF = /\p{Nd} ?(?:%|\/-|rs|rupees|रुपये|രൂപ)? ?(?:off(?!\p{L})|discount|chh?oot|छूट|കിഴിവ്|ഡിസ്കൗണ്ട്)/iu;
/** Words that offer a denied code again, or for later (R39). Not wanted anywhere else in an answer that denies a code. */
const OFFERS_AGAIN = new RegExp(
  [
    // That it works, or to use it. "Only 2 left" is stock, "only for new customers" is not.
    word("works?|working(?! days?)|valid|active|live|redeem|appl(?:y|ies|icable)|(?:use|using|enter|try|type) (?:it|them|again|(?:this|that)(?! (?:link|page))|the (?:other|old|first|second|last|same|code|coupon))|unless|except"),
    word(String.raw`chal(?:ega|egi|ta|ti)|laga(?:o|iye|ye|yen|na)?|da+l(?:o|iye|na|en|ein)|kaam kar\w*|upayogik\w*|pravarthik\w*`),
    word(String.raw`only(?! (?:have|rs|\p{Nd}|one|two|a few))|sirf(?! (?:rs|\p{Nd}|ek|do))|(?:सिर्फ|केवल)(?! \p{Nd})`),
    String.raw`चलेग|चलता|(?<![\p{L}\p{M}])(?:लगा|डाल|मान्य|वैध|वैलिड|एक्टिव)|इस्तेमाल|उपयोग|പ്രവർത്തിക്ക|ഉപയോഗിക്ക|സാധു|ആക്ടീവ്|(?<!\p{Nd}(?: \S{1,12})? )മാത്രം`,
    // Later.
    word(String.raw`${DATE}|from (?:the |this )?(?:now|today|then|morning|noon|evening|midnight|week|month|onam|diwali|christmas|new year|(?:19|20)\p{Nd}{2}|\p{Nd}{1,2}(?::\p{Nd}{2})? ?(?:am|pm))|until|till|tomorrow|tmrw|later|soon|tonight|next (?:week|month|year|time|sale)|weekend|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|(?:be|comes?|coming) back|(?:runs?|comes?|back) again|starts?(?! at)|begins?|saves`),
    word(String.raw`kal|parso|baad|jald\w*|tak|se (?:milega|milegi)|dobara|phir se|agl[ei]|(?:som|mangal|budh|guru|shukra|shani|ravi)va+r|itva+r|na+le|muthal|vare|pinneed\w*|udane|\w*azhcha`),
    word("कल|परसों|बाद|जल्द|जल्दी|तक|दोबारा|फिर से|अगले|अगली|(?:सोम|मंगल|बुध|गुरु|शुक्र|शनि|रवि|इत)वार"),
    word("जनवरी|फरवरी|मार्च|अप्रैल|मई|जून|जुलाई|अगस्त|सितंबर|सितम्बर|अक्टूबर|नवंबर|नवम्बर|दिसंबर|दिसम्बर"),
    "ജനുവരി|ഫെബ്രുവരി|മാർച്ച്|ഏപ്രിൽ|മേയ് \\p{Nd}|ജൂൺ|ജൂലൈ|ഓഗസ്റ്റ്|സെപ്റ്റംബർ|ഒക്ടോബർ|നവംബർ|ഡിസംബർ",
    "നാളെ|മറ്റന്നാൾ|മുതൽ|മുതല്\u200d|വരെ|പിന്നീട്|ഉടൻ|വീണ്ടും|ാഴ്ച|അടുത്ത (?:ആഴ്ച|മാസ)|(?<!\\p{L})(?:തിങ്കൾ|ഞായർ|ശനി)",
    // "But is on prepaid" and "the other one is".
    String.raw`^[^\p{L}\p{N}]*(?:(?:it|that|this|one)(?: code| coupon)?(?: is|'s)|is)(?: available)? (?:on|for|with|when|if)(?!\p{L})|(?<!\p{L})is(?: too| also)?[^\p{L}\p{N}]*$`,
  ].join("|"),
  "iu"
);
/** A colon or an emoji ends a statement, but a code after it still belongs to the words before: "Active: DIWALI". */
const PART_END = /:|[\p{Extended_Pictographic}\p{RI}]/u;
const SENTENCE_END = /[!?।]|\.(?=\s|$)/;
/** Codes in one answer. More is not an answer, and each is looked at on its own. */
const MAX_CODES = 20;

/** The ending is in small letters, so "It is blue.In stock" is not read as a link. */
const LINK = /(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/|[Ww]{3}\.)[^\s<>"')\]]+|(?<![@\p{L}\p{N}.-])(?:[A-Za-z0-9-]+\.)+(?:com|in|net|org|shop|store|co|me|link|app|io|ly|xyz|site|online)(?![\p{L}\p{N}])[^\s<>"')\]]*/gu;

/** Words of the customer that may be a coupon. In a message all in capitals, capitals mean nothing. */
function customerCodes(asked: string[]) {
  return new Set(
    asked.flatMap((text) => (text.match(WORD) ?? []).filter((word) => isMixed(word) || (isCapitals(word) && /[a-z]{2}/.test(text)))).map((word) => word.toUpperCase())
  );
}

type Found = { word: string; start: number; end: number };

/** The clause with § for the words that say this code does not work, or null when it does not say so. */
function withoutDenial(clause: string, { start, end }: Found): string | null {
  const about = `${clause.slice(0, start)}§${clause.slice(end)}`.replace(/["“”]/g, "");
  const match = DENIALS.map((pattern) => pattern.exec(about)).find(Boolean);
  return match ? about.replace(match[0], "§") : null;
}

function hasUnknownCode(text: string, { offers, known, asked = [] }: CodeFacts): boolean {
  const picked = new Set(offers.map(({ code }) => code.toUpperCase()));
  const names = new Set(known.flatMap((name) => name.match(WORD) ?? []));
  const mixedNames = new Set([...names].filter((name) => /\d/.test(name)).map((name) => name.toUpperCase()));
  const theirs = customerCodes(asked);
  const isPicked = (word: string) => picked.has(word.toUpperCase());
  // Bold marks and curly quotes may stand between a verb and its code.
  const plain = text
    .normalize("NFKC")
    .replace(/[*`’‘]/g, (mark) => (mark === "*" || mark === "`" ? "" : "'"))
    .replace(LINK, " ")
    .replace(PIN_CODE, "PIN");
  // Small words in capitals may still be a code: "Use code NOW".
  const applied = [...plain.matchAll(APPLY_CODE)]
    .filter(([all, word]) => !isPicked(word) && (!GRAMMAR.test(word) || (word === word.toUpperCase() && all !== all.toUpperCase())))
    .map(([, word]) => word);
  const namesPicked = (part: string) => (part.match(WORD) ?? []).some(isPicked);
  let seen = 0;
  let denied = false;
  let offersAgain = false;
  let pickedBefore = false;
  /** Looks for an offer that is not about a picked code. An amount off may follow the clause or line that names one. */
  const readOffers = (clause: string) => {
    for (const part of clause.split(PART_END)) {
      if (!/[§\p{L}\p{N}]/u.test(part)) continue;
      const picks = namesPicked(part);
      offersAgain ||= ((part.includes("§") || !picks) && OFFERS_AGAIN.test(part)) || (!picks && !pickedBefore && AMOUNT_OFF.test(part));
      pickedBefore = picks;
    }
  };
  const sentences = plain
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line, index, lines) => line.split(SENTENCE_END).map((sentence, at) => ({ sentence, underPicked: at === 0 && index > 0 && namesPicked(lines[index - 1]) })));
  for (const { sentence, underPicked } of sentences) {
    pickedBefore ||= underPicked;
    // Wordings with "code" or "coupon" in them count for any word in capitals or with a digit.
    const named = new Set([
      ...applied,
      ...[CODE_AFTER, CODE_BEFORE]
        .flatMap((pattern) => [...sentence.matchAll(pattern)].map(([, word]) => word))
        .filter((word) => looksLikeCode(word) && !NOT_A_CODE.test(word) && !isPicked(word)),
    ]);
    const useCue = USE_CUE.test(sentence);
    const namesCode = ANY_CODE_WORD.test(sentence) || (useCue && /discount/i.test(sentence));
    let from = 0;
    for (const stop of [...sentence.matchAll(CLAUSE_END), null]) {
      const clause = sentence.slice(from, stop?.index);
      from = stop ? stop.index + stop[0].length : from;
      const cue = useCue || WORKS_CUE.test(clause);
      const words = [...clause.matchAll(WORD)];
      const hasPicked = words.some(([word]) => isPicked(word));
      const suspects: Found[] = [];
      for (const match of clause.matchAll(/[\p{L}\p{M}\p{N}_-]+/gu)) {
        if (named.has(match[0])) suspects.push({ word: match[0], start: match.index, end: match.index + match[0].length });
      }
      for (const { 0: word, index: start } of words) {
        const found = { word, start, end: start + word.length };
        if (!isPicked(word) && !suspects.some((other) => other.start <= start && other.end >= found.end) && isSuspect(found, clause, cue, namesCode && !hasPicked)) suspects.push(found);
        if (suspects.length > MAX_CODES) return true;
      }
      seen += suspects.length;
      if (seen > MAX_CODES || suspects.length > 1) return true;
      if (suspects.length) {
        const rest = withoutDenial(clause, suspects[0]);
        if (rest === null || rest.split(PART_END).some((part) => part.includes("§") && CONDITION.test(part))) return true;
        denied = true;
        readOffers(rest);
      } else readOffers(clause);
    }
  }
  return denied && offersAgain;

  function isSuspect({ word, start, end }: Found, clause: string, cue: boolean, namesCode: boolean) {
    const upper = word.toUpperCase();
    const before = clause.slice(Math.max(0, start - 30), start);
    if (ORDINARY.test(word) && !namesCode && !(cue && theirs.has(upper)) && !CUE_BEFORE.test(before) && !CUE_AFTER.test(clause.slice(end, end + 40))) return false;
    if (NOT_A_CODE.test(word) || names.has(word) || mixedNames.has(upper)) return false;
    // Beside a denied code this offers another one. Elsewhere it may be anything.
    offersAgain ||= isMixed(word) ? word !== upper : isCapitals(word) && FINE_AFTER.test(clause.slice(end, end + 40));
    if (!isMixed(word)) return cue && ((isCapitals(word) && word.length >= 4) || (theirs.has(upper) && word.length >= 4));
    if (cue) return true;
    return (word === upper || theirs.has(upper)) && !/(?:order|parcel|tracking|awb)(?: (?:number|no\.?|id))?[ :#-]*$/i.test(before);
  }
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
