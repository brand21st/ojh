import { z } from "zod";

/** Shared by the dashboard editor and the API. Keep it free of server imports. */

const SKU_MAX = 64;
/** The same limit as a product name. */
const TITLE_MAX = 200;
/** Room kept for the option values when the base SKU is long. */
const SKU_VALUES_MAX = 40;

const LISTED_VALUE_MESSAGE = "Choose one of the listed values for every option of each variant.";
const VARIANT_COUNT_MESSAGE = "Add between 1 and 100 variants.";
const OPTION_COUNT_MESSAGE = "Add between 1 and 3 options, such as Size or Colour.";
const VALUE_COUNT_MESSAGE = "Each option needs between 1 and 30 values.";
const OPTION_NAME_MESSAGE = "Option names must be 1 to 30 characters.";
const OPTION_VALUE_MESSAGE = "Option values must be 1 to 60 characters.";
const NAME_MESSAGE = "Enter a name between 1 and 200 characters.";
const SKU_MESSAGE = "Enter a SKU of 1 to 64 characters for every variant.";
const PRICE_MESSAGE = "Enter a price of 0 or more for every variant.";
const COMPARE_MESSAGE = "The compare-at price must be 0 or more.";
const STOCK_MESSAGE = "Stock must be a whole number, 0 or more.";

const LOADED_MESSAGE = "Refresh the page and try again.";

const text = (max: number, message: string) => z.string(message).trim().min(1, message).max(max, message);
const amount = (message: string) => z.number(message).min(0, message).max(9_999_999_999.99, message);

const productOptionSchema = z.object({
  name: text(30, OPTION_NAME_MESSAGE),
  values: z.array(text(60, OPTION_VALUE_MESSAGE)).min(1, VALUE_COUNT_MESSAGE).max(30, VALUE_COUNT_MESSAGE),
});

const variantSchema = z.object({
  productId: z.string().uuid().nullable(),
  values: z.record(z.string().trim(), z.string().trim()),
  sku: text(SKU_MAX, SKU_MESSAGE),
  price: amount(PRICE_MESSAGE),
  // Required, so a request that leaves it out cannot clear a saved compare-at price.
  compareAtPrice: amount(COMPARE_MESSAGE).nullable(),
  stock: z.number(STOCK_MESSAGE).int(STOCK_MESSAGE).min(0, STOCK_MESSAGE).max(2_147_483_647, STOCK_MESSAGE),
});

/** A saved product as the editor read it, so a save can tell when someone changed it meanwhile. */
const loadedProductSchema = z.object(
  {
    productId: z.string(LOADED_MESSAGE).uuid(LOADED_MESSAGE),
    sku: z.string(LOADED_MESSAGE),
    price: z.number(LOADED_MESSAGE),
    compareAtPrice: z.number(LOADED_MESSAGE).nullable(),
  },
  LOADED_MESSAGE
);

const hasRepeats = (items: string[]) => new Set(items).size !== items.length;

/** The same rules as save_product_group, which has the final say. */
export const variantGroupInputSchema = z
  .object({
    baseProductId: z.string().uuid(),
    name: text(200, NAME_MESSAGE),
    options: z.array(productOptionSchema).min(1, OPTION_COUNT_MESSAGE).max(3, OPTION_COUNT_MESSAGE),
    variants: z.array(variantSchema).min(1, VARIANT_COUNT_MESSAGE).max(100, VARIANT_COUNT_MESSAGE),
    /** Every product in the group when it was loaded, or the base product for a new group. */
    expected: z.array(loadedProductSchema, LOADED_MESSAGE),
  })
  .superRefine(({ options, variants }, ctx) => {
    if (hasRepeats(options.map((option) => option.name.toLowerCase()))) {
      ctx.addIssue({ code: "custom", path: ["options"], message: "Two options have the same name." });
    }
    options.forEach((option, index) => {
      if (hasRepeats(option.values)) {
        ctx.addIssue({ code: "custom", path: ["options", index, "values"], message: "An option has the same value twice." });
      }
    });
    variants.forEach((variant, index) => {
      if (
        Object.keys(variant.values).length !== options.length ||
        options.some((option) => !option.values.includes(variant.values[option.name]))
      ) {
        ctx.addIssue({ code: "custom", path: ["variants", index, "values"], message: LISTED_VALUE_MESSAGE });
      }
    });
    if (hasRepeats(variants.map((variant) => JSON.stringify(options.map((option) => variant.values[option.name]))))) {
      ctx.addIssue({ code: "custom", path: ["variants"], message: "Two variants have the same options." });
    }
    if (hasRepeats(variants.map((variant) => variant.sku.toLowerCase()))) {
      ctx.addIssue({ code: "custom", path: ["variants"], message: "Two variants have the same SKU." });
    }
    if (hasRepeats(variants.flatMap((variant) => (variant.productId ? [variant.productId.toLowerCase()] : [])))) {
      ctx.addIssue({ code: "custom", path: ["variants"], message: "The same product is listed twice." });
    }
  });

export type ProductOption = z.infer<typeof productOptionSchema>;
export type VariantGroupInput = z.infer<typeof variantGroupInputSchema>;

/** What the variant group API returns. `variants` has the same fields as the input, plus the product name. */
export type VariantGroupRecord = {
  id: string;
  name: string;
  options: ProductOption[];
  variants: Array<VariantGroupInput["variants"][number] & { productId: string; name: string }>;
};

/** Every combination, with the first option changing slowest. */
export function optionCombinations(options: ProductOption[]): Array<Record<string, string>> {
  if (!options.length) return [];
  return options.reduce<Array<Record<string, string>>>(
    (rows, option) => rows.flatMap((row) => option.values.map((value) => ({ ...row, [option.name]: value }))),
    [{}]
  );
}

function skuPart(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function shorten(value: string, max: number) {
  // The first replace drops half of a character that the cut went through.
  return value.slice(0, Math.max(0, max)).replace(/[\uD800-\uDBFF]$/, "").replace(/[-\s]+$/, "");
}

/**
 * Suggests a SKU that is not in `taken` (compared without case). Values without Latin letters or digits,
 * such as Malayalam, are left out; the number at the end then keeps the SKU unique.
 */
export function suggestSku(baseSku: string, values: Record<string, string>, taken: Set<string>): string {
  const base = baseSku.trim() || "ITEM";
  const used = new Set([base, ...taken].map((sku) => sku.trim().toLowerCase()));
  const tail = shorten(Object.values(values).map(skuPart).filter(Boolean).join("-"), SKU_VALUES_MAX);
  for (let attempt = 1; ; attempt += 1) {
    const number = attempt === 1 ? "" : `-${attempt}`;
    const room = SKU_MAX - number.length - (tail ? tail.length + 1 : 0);
    const sku = [shorten(base, room) || "ITEM", tail].filter(Boolean).join("-") + number;
    if (!used.has(sku.toLowerCase())) return sku;
  }
}

type TitledItem = { name: string; group?: { name: string; options: ProductOption[] } | null; optionValues?: Record<string, string> };

/**
 * What a product is called in carts and orders: "Cotton Tee - M / Red" for a size or colour. A variant's own name can
 * be from before it was grouped, or before its choice was changed, so it is not used.
 */
export function itemTitle({ name, group, optionValues = {} }: TitledItem): string {
  const chosen = group?.options.flatMap((option) => (Object.hasOwn(optionValues, option.name) ? optionValues[option.name] : []));
  if (!group || !chosen?.length) return name;
  const suffix = ` - ${chosen.join(" / ")}`;
  const room = TITLE_MAX - suffix.length;
  return (group.name.length > room ? shorten(group.name, room) : group.name) + suffix;
}

/** `itemTitle` for a products row read with `group_id, option_values, product_groups!products_group_fk(name, options)`. */
export function catalogTitle(row: { name?: unknown; group_id?: unknown; option_values?: unknown; product_groups?: unknown }): string {
  const embedded = Array.isArray(row.product_groups) ? row.product_groups[0] : row.product_groups;
  return itemTitle({
    name: String(row.name),
    group: row.group_id ? (embedded as TitledItem["group"]) : null,
    optionValues: (row.option_values ?? {}) as Record<string, string>,
  });
}
