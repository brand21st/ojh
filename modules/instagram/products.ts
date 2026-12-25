import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { publicAppOrigin } from "@/lib/auth/urls";
import { logError } from "@/lib/logger";
import { shorten, type Card } from "@/modules/instagram/client";
import { unwrap } from "@/modules/instagram/db";
import { storePublicUrl } from "@/modules/storefront/host";
import { formatStorePrice } from "@/modules/storefront/pricing";
import { QUESTION_WORDS } from "@/modules/instagram/search-words";
import { hasPublicProducts, loadPublicProductDetails, organizationFromLink } from "@/modules/storefront/public";
import { storefrontPublicPath } from "@/modules/storefront/service";
import { cardIds, cardInStock, cardName, priceLabel, priceRange, variantLabel } from "@/modules/storefront/variants";

export type StoreReady = { ok: true; workspace: string; storeName: string } | { ok: false; reason: "unpublished" | "no_products" };

/** A store address without an active link opens "not found" for shoppers, even when the store is published. */
async function opensForShoppers(admin: SupabaseClient, organizationId: string, workspace: string) {
  try {
    return (await organizationFromLink(admin, { kind: "path", workspace })) === organizationId;
  } catch (error) {
    if (error instanceof AppError && error.code === ERROR_CODES.RESOURCE_NOT_FOUND) return false;
    throw error;
  }
}

/** Whether customers can open the Mini Store and find something in it. Out-of-stock products count. */
export async function storeReady(admin: SupabaseClient, organizationId: string): Promise<StoreReady> {
  const [settings, organization, { workspace }] = await Promise.all([
    admin.from("storefront_settings").select("published, store_name").eq("organization_id", organizationId).maybeSingle(),
    admin.from("organizations").select("name").eq("id", organizationId).maybeSingle(),
    storefrontPublicPath(admin, organizationId),
  ]);
  const error = settings.error ?? organization.error;
  if (error) throw new Error(`The store could not be read: ${error.message}`);
  // No settings row means the store was never changed, and stores start published.
  if (settings.data?.published === false || !(await opensForShoppers(admin, organizationId, workspace))) {
    return { ok: false, reason: "unpublished" };
  }
  if (!(await hasPublicProducts(admin, organizationId))) return { ok: false, reason: "no_products" };
  return { ok: true, workspace, storeName: settings.data?.store_name || organization.data?.name || "Store" };
}

// ---------------------------------------------------------------- facts for the AI

export type ProductFact = {
  id: string;
  name: string;
  /** As on the store's card: "₹499", "From ₹499" or "₹499 (was ₹999)". */
  price: string;
  /** Every rupee amount the store shows for it, including old prices. */
  amounts: number[];
  inStock: boolean;
  /** "M: ₹599, in stock". Empty when there is nothing to choose. */
  options: string[];
};

type Detail = Awaited<ReturnType<typeof loadPublicProductDetails>>[number];

const withOldPrice = (price: string, old: number | null) => (old ? `${price} (was ${formatStorePrice(old)})` : price);

/** The store's cards show an old price only when every option costs the same. */
function shownPrice(card: Detail) {
  const { min, max } = priceRange(card);
  return withOldPrice(priceLabel(card), min === max ? card.compareAtPrice : null);
}

function toFact(card: Detail): ProductFact {
  const { group } = card;
  const amounts = (group?.variants ?? [card]).flatMap(({ price, compareAtPrice }) => (compareAtPrice ? [price, compareAtPrice] : [price]));
  return {
    id: card.id,
    name: cardName(card),
    price: shownPrice(card),
    amounts: [...new Set(amounts)].sort((a, b) => a - b),
    inStock: cardInStock(card),
    options: group
      ? group.variants.map((variant) => {
          const price = withOldPrice(formatStorePrice(variant.price), variant.compareAtPrice);
          return `${variantLabel(group, variant) || variant.name}: ${price}, ${variant.inStock ? "in stock" : "out of stock"}`;
        })
      : [],
  };
}

/** These products as they are now, in the order given. Sold-out ones are marked, and those the store does not show are left out. */
export async function productFacts(admin: SupabaseClient, organizationId: string, productIds: string[]): Promise<ProductFact[]> {
  return productIds.length ? (await loadPublicProductDetails(admin, organizationId, productIds)).map(toFact) : [];
}

// ---------------------------------------------------------------- search

const MAX_FACTS = 8;
const MAX_QUERY_CHARS = 100;
const MAX_WORDS = 6;
const MAX_CATEGORIES = 3;

export type ProductSearch = { query?: string; category?: string; priceMin?: number; priceMax?: number };

/** Letters and digits only, without question words. One letter alone would match nearly every name. */
function wordsIn(text = "") {
  const words = text.slice(0, MAX_QUERY_CHARS).toLowerCase().match(/[\p{L}\p{M}\p{N}\u200c\u200d]+/gu) ?? [];
  const longer = [...new Set(words)].filter((word) => [...word].length > 1);
  const named = longer.filter((word) => !QUESTION_WORDS.has(word));
  return (named.length ? named : longer).slice(0, MAX_WORDS);
}

/** The shop's categories that fit best: "saree" finds "Sarees", but "men" does not find "Women". */
async function categoriesFor(admin: SupabaseClient, organizationId: string, words: string[]) {
  if (!words.length) return [];
  const rows = unwrap<Array<{ id: string; name: string }>>(
    "read the categories",
    await admin.from("product_categories").select("id, name").eq("organization_id", organizationId).eq("active", true)
  );
  const scored = rows.map(({ id, name }) => {
    const own = wordsIn(name);
    const shared = words.filter((word) => own.some((part) => part.startsWith(word) || word.startsWith(part))).length;
    return { id, score: shared && own.length === shared && words.length === shared ? shared + 1 : shared };
  });
  const best = Math.max(0, ...scored.map(({ score }) => score));
  return best ? scored.filter(({ score }) => score === best).slice(0, MAX_CATEGORIES).map(({ id }) => id) : [];
}

/** At most 8 products. Any word may match, anywhere in the name or category; more matching words rank higher. */
export async function searchProducts(admin: SupabaseClient, organizationId: string, search: ProductSearch): Promise<ProductFact[]> {
  if (!(await storeReady(admin, organizationId)).ok) return [];
  const categoryWords = wordsIn(search.category);
  const categoryIds = await categoriesFor(admin, organizationId, categoryWords);
  // A category the shop does not have is often a kind of product, so it is searched as words.
  const words = [...new Set([...wordsIn(search.query), ...(categoryIds.length ? [] : categoryWords)])];
  // Something was asked for, but only in signs or emoji.
  if (!words.length && !categoryIds.length && `${search.query ?? ""}${search.category ?? ""}`.trim()) return [];

  const found = unwrap<Array<{ product_id: string }>>(
    "search the products",
    await admin.rpc("instagram_product_search", {
      p_organization_id: organizationId,
      p_words: words,
      p_category_ids: categoryIds,
      p_price_min: search.priceMin ?? null,
      p_price_max: search.priceMax ?? null,
    })
  );
  // The best 8 are chosen first, so an exact match that is sold out is still named as sold out.
  const best = found.slice(0, MAX_FACTS).map((row) => String(row.product_id));
  return (await loadPublicProductDetails(admin, organizationId, best))
    .sort((a, b) => Number(cardInStock(b)) - Number(cardInStock(a)))
    .map(toFact);
}

// ---------------------------------------------------------------- cards

const MAX_CARDS = 5;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** A name can be made of invisible characters only. */
function visibleName(card: Detail) {
  const name = cardName(card);
  return /[^\s\p{C}]/u.test(name) ? name.trim() : "View product";
}

/** Instagram fetches the photo itself, so only a full https address works. */
function cardImage(url: string | undefined) {
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  return parsed?.protocol === "https:" ? parsed.href : null;
}

/** One insert for the whole set: either every code is saved or none is. */
async function saveClicks(
  admin: SupabaseClient,
  input: { organizationId: string; chatId: string | null; productIds: string[]; campaignSendId?: string | null }
) {
  const clicks = input.productIds.map((productId) => ({
    code: randomBytes(12).toString("base64url"),
    organization_id: input.organizationId,
    chat_id: input.chatId,
    product_id: productId,
    ...(input.campaignSendId ? { campaign_send_id: input.campaignSendId } : {}),
  }));
  unwrap("save the clicks", await admin.from("instagram_clicks").insert(clicks));
  return clicks.map(({ code }) => code);
}

/** The code for `/ig/{code}`. The chat, product and campaign send must be this workspace's. */
export async function createClick(
  admin: SupabaseClient,
  input: { organizationId: string; chatId: string | null; productId: string; campaignSendId?: string | null }
): Promise<string> {
  const { productId, ...rest } = input;
  return (await saveClicks(admin, { ...rest, productIds: [productId] }))[0];
}

/** Products customers can buy now, in the order given, with the price as the store's cards show it. None while the store is closed. */
export async function buyableProducts(
  admin: SupabaseClient,
  organizationId: string,
  productIds: string[]
): Promise<Array<{ id: string; name: string; price: string }>> {
  if (!productIds.length || !(await storeReady(admin, organizationId)).ok) return [];
  return (await loadPublicProductDetails(admin, organizationId, productIds))
    .filter(cardInStock)
    .map((card) => ({ id: card.id, name: visibleName(card), price: priceLabel(card) }));
}

export type ChosenProduct = {
  id: string;
  /** The same for two sizes of one product: customers see them as one. Null when the store does not show it. */
  cardId: string | null;
  /** As customers see it. For one that the store does not show, the name in the inventory. Null when it was deleted. */
  name: string | null;
  price: string | null;
  state: "for_sale" | "sold_out" | "hidden" | "deleted";
};

/** A list of cards is cut off at 24. */
const CHOSEN_AT_ONCE = 24;

/** These products as a DM would name them now, whether or not it would. In the order given. */
export async function chosenProducts(admin: SupabaseClient, organizationId: string, productIds: string[]): Promise<ChosenProduct[]> {
  try {
    return await readChosenProducts(admin, organizationId, productIds);
  } catch (error) {
    // The store's own errors carry the database's message: it is not logged, and an AppError would show it to the seller.
    const code = error instanceof AppError ? error.code : error instanceof Error ? error.name : "unknown";
    logError("instagram.chosen_products_not_read", { organizationId, code });
    throw new Error("Instagram: could not read the chosen products.");
  }
}

async function readChosenProducts(admin: SupabaseClient, organizationId: string, productIds: string[]): Promise<ChosenProduct[]> {
  const ids = [...new Set(productIds)];
  if (!ids.length) return [];
  const parts = Array.from({ length: Math.ceil(ids.length / CHOSEN_AT_ONCE) }, (_, index) => ids.slice(index * CHOSEN_AT_ONCE, (index + 1) * CHOSEN_AT_ONCE));
  const [cards, saved] = await Promise.all([
    Promise.all(parts.map((part) => loadPublicProductDetails(admin, organizationId, part))),
    admin.from("products").select("id, name").eq("organization_id", organizationId).in("id", ids),
  ]);
  const shown = new Map(cards.flat().flatMap((card) => cardIds(card).map((id) => [id, card] as const)));
  const names = new Map(unwrap<Array<{ id: string; name: string }>>("read the chosen products", saved).map(({ id, name }) => [id, name]));
  return ids.map((id) => {
    const card = shown.get(id);
    if (card) {
      return { id, cardId: card.group?.id ?? card.id, name: visibleName(card), price: priceLabel(card), state: cardInStock(card) ? "for_sale" : "sold_out" };
    }
    const name = names.get(id) ?? null;
    return { id, cardId: null, name, price: null, state: name === null ? "deleted" : "hidden" };
  });
}

/** Cards for products customers can buy now, in the order given. Any other id is left out. */
export async function buildCards(
  admin: SupabaseClient,
  input: { organizationId: string; chatId: string | null; productIds: string[]; campaignSendId?: string | null; max?: number }
): Promise<Card[]> {
  const { organizationId, chatId, campaignSendId } = input;
  const ids = input.productIds.map((id) => id.toLowerCase()).filter((id) => UUID.test(id));
  if (!ids.length) return [];
  const store = await storeReady(admin, organizationId);
  if (!store.ok) return [];
  const products = (await loadPublicProductDetails(admin, organizationId, ids))
    .filter(cardInStock)
    .slice(0, Math.max(0, Math.min(input.max ?? MAX_CARDS, MAX_CARDS)));
  if (!products.length) return [];

  let codes: string[] = [];
  if (chatId) {
    try {
      codes = await saveClicks(admin, { organizationId, chatId, campaignSendId, productIds: products.map(({ id }) => id) });
    } catch (error) {
      // The customer can still buy. Only the counting is lost.
      logError("instagram.clicks_not_saved", { organizationId, message: error instanceof Error ? error.message : "unknown" });
    }
  }
  return products.map((product, index) => {
    const page = product.slug ? `/products/${encodeURIComponent(product.slug)}` : "";
    return {
      title: shorten(visibleName(product)),
      subtitle: `${shownPrice(product)} · In stock`,
      imageUrl: cardImage(product.imageUrls[0]),
      url: codes[index] ? `${publicAppOrigin()}/ig/${codes[index]}` : storePublicUrl(store.workspace, page, publicAppOrigin()),
    };
  });
}
