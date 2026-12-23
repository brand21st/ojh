import type { StoreGroup, StoreProduct, StoreProductDetail, StoreVariant } from "@/components/storefront/store-types";
import { itemTitle } from "@/modules/products/variant-options";
import { formatStorePrice } from "@/modules/storefront/pricing";

/** Shared by the server, the dashboard preview and the store pages. Keep it free of server imports. */

type GroupInfo = Pick<StoreGroup, "id" | "name" | "options">;

function toVariant(product: StoreProduct, values: Record<string, string>): StoreVariant {
  return {
    id: product.id,
    slug: product.slug,
    name: product.name,
    sku: product.sku,
    price: product.price,
    compareAtPrice: product.compareAtPrice,
    discountPercent: product.discountPercent,
    weightGrams: product.weightGrams,
    imageUrls: product.imageUrls,
    onHand: product.onHand,
    inStock: product.inStock,
    prepaidEnabled: product.prepaidEnabled,
    codEnabled: product.codEnabled,
    codAdvancePercent: product.codAdvancePercent,
    returnAvailable: product.returnAvailable,
    lowStockThreshold: product.lowStockThreshold,
    values,
  };
}

/** Pass only variants the store shows, in the merchant's order. One variant leaves nothing to choose, so no group. */
export function storeGroup(
  { id, name, options }: GroupInfo,
  members: Array<{ product: StoreProduct; values: Record<string, string> }>
): StoreGroup | null {
  if (members.length < 2) return null;
  const variants = members.map(({ product, values }) =>
    toVariant(
      product,
      Object.fromEntries(options.filter((option) => Object.hasOwn(values, option.name)).map((option) => [option.name, values[option.name]]))
    )
  );
  const used = options
    .map((option) => ({
      name: option.name,
      values: option.values.filter((value) => variants.some((variant) => variant.values[option.name] === value)),
    }))
    .filter((option) => option.values.length);
  const prices = variants.map((variant) => variant.price);
  return {
    id,
    name,
    minPrice: Math.min(...prices),
    maxPrice: Math.max(...prices),
    variantIds: variants.map((variant) => variant.id),
    inStock: variants.some((variant) => variant.inStock),
    optionCount: used.length,
    options: used,
    variants,
  };
}

/** Photos stay out of variants that have none, so a list does not repeat the same ones for every variant. */
function photosFor(group: StoreGroup | undefined, own: string[]) {
  return own.length ? own : group?.variants.find((variant) => variant.imageUrls.length)?.imageUrls ?? own;
}

export function withGroup<T extends StoreProduct>(product: T, group: StoreGroup | null | undefined): T & { group?: StoreGroup } {
  return group ? { ...product, imageUrls: photosFor(group, product.imageUrls), group } : (product as T & { group?: StoreGroup });
}

/** False for a card from a list: load the product by id to get its options and variants. */
export function hasVariants<T extends StoreProduct>(product: T): product is T & { group: StoreGroup } {
  return Boolean(product.group && "variants" in product.group);
}

/** The same product with only the group summary, for lists. */
export function summaryCard<T extends StoreProduct>(product: T): T {
  if (!product.group) return product;
  const { id, name, minPrice, maxPrice, variantIds, inStock, optionCount } = product.group;
  return { ...product, group: { id, name, minPrice, maxPrice, variantIds, inStock, optionCount } };
}

export function selectVariant<T extends StoreProduct & { group: StoreGroup }>(product: T, variant: StoreVariant): T {
  const chosen: T & Partial<StoreVariant> = { ...product, ...variant, imageUrls: photosFor(product.group, variant.imageUrls) };
  delete chosen.values;
  return chosen;
}

/** Cart lines hold one exact product, never a choice, under the same name the order will have. */
export function cartProduct<T extends StoreProduct>(product: T): T {
  if (!product.group) return product;
  const line = { ...product };
  if (hasVariants(product)) {
    const { group, id } = product;
    line.name = itemTitle({ name: product.name, group, optionValues: group.variants.find((variant) => variant.id === id)?.values });
  }
  delete line.group;
  return line;
}

export function cardName(product: StoreProduct) {
  return product.group?.name ?? product.name;
}

/** Every product this card stands for. */
export function cardIds(product: StoreProduct) {
  return product.group?.variantIds ?? [product.id];
}

/** Whether a card has anything to sell, whichever variant it shows. */
export function cardInStock(product: StoreProduct) {
  return product.group?.inStock ?? product.inStock;
}

export function priceRange(product: StoreProduct) {
  return { min: product.group?.minPrice ?? product.price, max: product.group?.maxPrice ?? product.price };
}

/** What a card shows: "From ₹499" when its variants have different prices. */
export function priceLabel(product: StoreProduct) {
  const { min, max } = priceRange(product);
  return min < max ? `From ${formatStorePrice(min)}` : formatStorePrice(product.price);
}

export function collapseGroups<T extends StoreProduct>(products: T[]): T[] {
  const seen = new Set<string>();
  return products.filter(({ group }) => {
    if (!group) return true;
    if (seen.has(group.id)) return false;
    seen.add(group.id);
    return true;
  });
}

/** The variant public_store_catalog_page shows: the first in stock, or the first when all are sold out. */
export function catalogCard<T extends StoreProductDetail>(product: T): T {
  if (!hasVariants(product)) return product;
  const { variants } = product.group;
  const shown = variants.find((variant) => variant.inStock) ?? variants[0];
  return shown.id === product.id ? product : selectVariant(product, shown);
}

/** Keeps a variant someone chose, unless it is sold out and another one is not. */
export function inStockCard<T extends StoreProductDetail>(product: T): T {
  return !product.inStock && product.group?.variants.some((variant) => variant.inStock) ? catalogCard(product) : product;
}

export function findVariant(group: StoreGroup, values: Record<string, string>): StoreVariant | null {
  return group.variants.find((variant) => group.options.every(({ name }) => variant.values[name] === values[name])) ?? null;
}

/** The exact combination, or the closest one that keeps `optionName` as just chosen. A tie goes to one in stock. */
export function nearestVariant(group: StoreGroup, values: Record<string, string>, optionName: string): StoreVariant | null {
  const closeness = (variant: StoreVariant) =>
    group.options.filter(({ name }) => variant.values[name] === values[name]).length + (variant.inStock ? 0.5 : 0);
  return group.variants
    .filter((variant) => variant.values[optionName] === values[optionName])
    .reduce<StoreVariant | null>((best, variant) => (best && closeness(best) >= closeness(variant) ? best : variant), null);
}

/** "Red isn't available in L. Changed to Blue." Empty when only `optionName` changed. */
export function choiceNote(group: StoreGroup, previous: Record<string, string>, next: StoreVariant, optionName: string) {
  const others = group.options.map(({ name }) => name).filter((name) => name !== optionName);
  const changed = others.filter((name) => previous[name] !== undefined && next.values[name] !== previous[name]);
  if (!changed.length) return "";
  const chosen = next.values[optionName];
  const comes = group.variants.some(({ values }) => values[optionName] === chosen && changed.every((name) => values[name] === previous[name]));
  // The old choice can still come in the new size, just not together with a third option.
  const kept = comes ? others.flatMap((name) => (changed.includes(name) ? [] : next.values[name] ?? [])) : [];
  const moved = changed.flatMap((name) => next.values[name] ?? []);
  return `${changed.map((name) => previous[name]).join(" and ")} ${changed.length > 1 ? "aren't" : "isn't"} available in ${[chosen, ...kept].join(" / ")}.${moved.length ? ` Changed to ${moved.join(" and ")}.` : ""}`;
}

/** "M / Red" */
export function variantLabel(group: StoreGroup, variant: StoreVariant) {
  return group.options.flatMap(({ name }) => variant.values[name] ?? []).join(" / ");
}

/** What each value of one option leads to, given the other options chosen so far. */
export function optionState(group: StoreGroup, selected: Record<string, string>, optionName: string) {
  const option = group.options.find(({ name }) => name === optionName);
  return (option?.values ?? []).map((value) => {
    const matches = group.variants.filter((variant) =>
      group.options.every(({ name }) => {
        const wanted = name === optionName ? value : selected[name];
        return wanted === undefined || variant.values[name] === wanted;
      })
    );
    return { value, exists: matches.length > 0, inStock: matches.some((variant) => variant.inStock) };
  });
}
