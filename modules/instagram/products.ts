import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { publicAppOrigin } from "@/lib/auth/urls";
import { logError } from "@/lib/logger";
import { shorten, type Card } from "@/modules/instagram/client";
import { unwrap } from "@/modules/instagram/db";
import { storePublicUrl } from "@/modules/storefront/host";
import { formatStorePrice } from "@/modules/storefront/pricing";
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

// ---------------------------------------------------------------- search

const MAX_FACTS = 8;
const MAX_QUERY_CHARS = 100;
const MAX_WORDS = 6;
const MAX_CATEGORIES = 3;
/** The most the catalog search returns at once. */
const PAGE = 48;
/** The most cards loadPublicProductDetails returns. */
const MAX_CANDIDATES = 24;

export type ProductSearch = { query?: string; category?: string; priceMin?: number; priceMax?: number };

/** Only letters and digits reach the database. One letter alone would match nearly every name. */
function wordsIn(text = "") {
  const words = text.slice(0, MAX_QUERY_CHARS).toLowerCase().match(/[\p{L}\p{M}\p{N}\u200c\u200d]+/gu) ?? [];
  return [...new Set(words)].filter((word) => [...word].length > 1).slice(0, MAX_WORDS);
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

/** Visible products from the store's own search, one id per card. Without a word it lists the newest. */
async function matchingIds(
  admin: SupabaseClient,
  organizationId: string,
  search: ProductSearch,
  filter: { word: string | null; categoryId: string | null; inStock: boolean; pages: number }
) {
  const read = async (page: number) =>
    unwrap<Array<{ product_id: string; total_count: number | string }>>(
      "search the products",
      await admin.rpc("public_store_catalog_page", {
        p_organization_id: organizationId,
        p_query: filter.word,
        p_category_query: filter.word,
        p_category_id: filter.categoryId,
        p_price_min: search.priceMin ?? null,
        p_price_max: search.priceMax ?? null,
        p_in_stock: filter.inStock,
        p_sort: "newest",
        p_limit: PAGE,
        p_offset: page * PAGE,
      })
    );
  const first = await read(0);
  const pages = Math.min(filter.pages, Math.ceil(Number(first[0]?.total_count ?? 0) / PAGE));
  const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, index) => read(index + 1)));
  return [first, ...rest].flat().map((row) => String(row.product_id));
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

  // Several words need more pages: the product that has them all may be far down each word's list.
  const pages = words.length > 1 ? 4 : 1;
  const idsFor = async (word: string | null, inStock: boolean) => {
    const scopes = categoryIds.length ? categoryIds : [null];
    return new Set((await Promise.all(scopes.map((categoryId) => matchingIds(admin, organizationId, search, { word, categoryId, inStock, pages })))).flat());
  };
  const hits = await Promise.all(
    (words.length ? words : [null]).map(async (word) => {
      const ids = await idsFor(word, false);
      const letters = [...(word ?? "")];
      if (ids.size || letters.length < 4 || /\p{N}/u.test(word!)) return { word, ids, weight: 1 };
      // Misspelt or in another form: "mugs" and "kurthis" start like "Mug" and "Kurti", and "tshirt" ends like "T-Shirt".
      const length = Math.min(4, letters.length - 1);
      for (const part of [letters.slice(0, length).join(""), letters.slice(-length).join("")]) {
        const close = await idsFor(part, false);
        if (close.size) return { word: part, ids: close, weight: 0.5 };
      }
      return { word, ids, weight: 0 };
    })
  );
  const score = (ids: string[]) => hits.reduce((sum, hit) => sum + (ids.some((id) => hit.ids.has(id)) ? hit.weight : 0), 0);

  const found = () => [...new Set(hits.flatMap((hit) => [...hit.ids]))];
  const available = new Set<string>();
  if (found().length > MAX_CANDIDATES) {
    // Only some can be loaded, so those in stock go first among equals.
    await Promise.all(
      hits.filter((hit) => hit.weight).map(async (hit) => {
        for (const id of await idsFor(hit.word, true)) {
          available.add(id);
          hit.ids.add(id);
        }
      })
    );
  }
  const candidates = found()
    .map((id) => ({ id, score: score([id]) }))
    .sort((a, b) => b.score - a.score || Number(available.has(b.id)) - Number(available.has(a.id)));
  const cards = await loadPublicProductDetails(admin, organizationId, candidates.map(({ id }) => id));
  // One size can match a word that another size does not, so cards are scored again as a whole.
  const inStockFirst = (a: Detail, b: Detail) => Number(cardInStock(b)) - Number(cardInStock(a));
  const scores = new Map(cards.map((card) => [card, score(cardIds(card))]));
  // The best 8 are chosen first, so an exact match that is sold out is still named as sold out.
  return cards
    .sort((a, b) => scores.get(b)! - scores.get(a)! || inStockFirst(a, b))
    .slice(0, MAX_FACTS)
    .sort(inStockFirst)
    .map(toFact);
}

// ---------------------------------------------------------------- cards

const MAX_CARDS = 5;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Instagram fetches the photo itself, so only a full https address works. */
function cardImage(url: string | undefined) {
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  return parsed?.protocol === "https:" ? parsed.href : null;
}

/** One insert for the whole set: either every code is saved or none is. */
async function saveClicks(admin: SupabaseClient, input: { organizationId: string; chatId: string | null; productIds: string[] }) {
  const clicks = input.productIds.map((productId) => ({
    code: randomBytes(12).toString("base64url"),
    organization_id: input.organizationId,
    chat_id: input.chatId,
    product_id: productId,
  }));
  unwrap("save the clicks", await admin.from("instagram_clicks").insert(clicks));
  return clicks.map(({ code }) => code);
}

/** The code for `/ig/{code}`. The chat and product must be this workspace's. */
export async function createClick(admin: SupabaseClient, input: { organizationId: string; chatId: string | null; productId: string }): Promise<string> {
  const { organizationId, chatId, productId } = input;
  return (await saveClicks(admin, { organizationId, chatId, productIds: [productId] }))[0];
}

/** Cards for products customers can buy now, in the order given. Any other id is left out. */
export async function buildCards(
  admin: SupabaseClient,
  input: { organizationId: string; chatId: string | null; productIds: string[]; max?: number }
): Promise<Card[]> {
  const { organizationId, chatId } = input;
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
      codes = await saveClicks(admin, { organizationId, chatId, productIds: products.map(({ id }) => id) });
    } catch (error) {
      // The customer can still buy. Only the counting is lost.
      logError("instagram.clicks_not_saved", { organizationId, message: error instanceof Error ? error.message : "unknown" });
    }
  }
  return products.map((product, index) => {
    const name = cardName(product);
    const page = product.slug ? `/products/${encodeURIComponent(product.slug)}` : "";
    return {
      // A name can be made of invisible characters only.
      title: /[^\s\p{C}]/u.test(name) ? shorten(name.trim()) : "View product",
      subtitle: `${shownPrice(product)} · In stock`,
      imageUrl: cardImage(product.imageUrls[0]),
      url: codes[index] ? `${publicAppOrigin()}/ig/${codes[index]}` : storePublicUrl(store.workspace, page, publicAppOrigin()),
    };
  });
}
