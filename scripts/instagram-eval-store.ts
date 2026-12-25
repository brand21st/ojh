import type { SupabaseClient } from "@supabase/supabase-js";
import type { Connection } from "../modules/instagram/connection";
import { EVAL_PRODUCTS, EVAL_SHOP } from "../modules/instagram/eval-questions";

/** The sample shop, held in memory, behind the few database calls that writing a reply makes. */

type Row = Record<string, unknown>;
const uuid = (kind: number, n: number) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = uuid(4, 1);
const COUPON = uuid(7, 1);
const CREATED = "2026-12-01T00:00:00Z";

/** Which product of the answer key an id belongs to. */
export const keyOfId = new Map<string, string>();
const products: Row[] = [];
const groups: Row[] = [];

for (const [index, item] of EVAL_PRODUCTS.entries()) {
  const options = item.sizes ? [{ name: "Size", values: item.sizes.map(({ size }) => size) }] : null;
  const groupId = options ? uuid(5, index + 1) : null;
  const members = (item.sizes ?? [{ size: "", price: item.price, stock: item.stock }]).map(({ size, price, stock }, position): Row => {
    const id = uuid(6, (index + 1) * 100 + position);
    keyOfId.set(id, item.key);
    return {
      id, organization_id: ORG, name: item.name, sku: `${item.key}-${size || 1}`, public_slug: `${item.key}${size ? `-${size.toLowerCase()}` : ""}`,
      price, compare_at_price: item.was ?? null, description: item.description, weight_grams: 300, active: true, store_visible: true,
      prepaid_enabled: true, cod_enabled: item.cod, cod_advance_percent: 0, return_available: item.key !== "jhumka", low_stock_threshold: 1,
      image_urls: [], created_at: CREATED, group_id: groupId, option_values: size ? { Size: size } : {}, variant_position: position,
      product_groups: options ? { name: item.name, options } : null, inventory_balances: { on_hand: stock },
    };
  });
  products.push(...members);
  if (groupId) groups.push({ id: groupId, organization_id: ORG, name: item.name, options, products: members });
}

const categoryNames = [...new Set(EVAL_PRODUCTS.map(({ category }) => category))];
const categories = categoryNames.map((name, index): Row => ({ id: uuid(8, index + 1), organization_id: ORG, name, active: true }));
const categoryOf = (row: Row) => EVAL_PRODUCTS.find(({ key }) => key === keyOfId.get(String(row.id)))!.category;

export const TABLES: Record<string, Row[]> = {
  products,
  product_groups: groups,
  product_categories: categories,
  organizations: [{ id: ORG, name: EVAL_SHOP.name, slug: EVAL_SHOP.workspace }],
  storefront_settings: [{ organization_id: ORG, published: true, store_name: EVAL_SHOP.name, delivery: { version: 1, ...EVAL_SHOP.delivery } }],
  customer_order_links: [{ id: uuid(9, 1), organization_id: ORG, status: "ACTIVE", public_workspace: EVAL_SHOP.workspace, public_code: null, expires_at: null, created_at: CREATED }],
  storefront_coupons: [{ id: COUPON, organization_id: ORG, code: EVAL_SHOP.coupon.code, discount_type: "PERCENT", value: EVAL_SHOP.coupon.percent, min_order_amount: EVAL_SHOP.coupon.minOrder, applies_to: "ALL", status: "ACTIVE" }],
  organization_policies: [{ organization_id: ORG, shipping_policy_body: EVAL_SHOP.shippingPolicy, returns_body: EVAL_SHOP.returnsPolicy }],
  tracking_pages: [],
};

type Report = (gap: string) => void;
function gap(report: Report, what: string): never {
  const message = `The sample shop has no ${what}.`;
  // The tools catch errors and tell the AI, so throwing alone would hide it.
  report(message);
  throw new Error(message);
}

/** Whole rows come back whatever was selected. An unknown table or call is an error, so a new need shows at once. */
function from(table: string, report: Report) {
  let rows = TABLES[table] ?? gap(report, `table ${table}`);
  const value = (row: Row, column: string) => {
    if (!(column in row)) gap(report, `column ${table}.${column}`);
    return row[column];
  };
  const query = {
    select: () => query,
    eq(column: string, wanted: unknown) {
      // A condition on an embedded row. Every sample product is active and visible.
      if (!column.includes(".")) rows = rows.filter((row) => value(row, column) === wanted);
      return query;
    },
    in(column: string, wanted: unknown[]) {
      rows = rows.filter((row) => wanted.includes(value(row, column)));
      return query;
    },
    order: () => query,
    limit(count: number) {
      rows = rows.slice(0, count);
      return query;
    },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: <T>(done: (result: { data: Row[]; error: null }) => T) => Promise.resolve({ data: rows, error: null }).then(done),
  };
  return query;
}

type Search = { p_words: string[]; p_category_ids: string[]; p_price_min: number | null; p_price_max: number | null };

/** The rules of instagram_product_search: most matching words, then in stock. A word nobody has is tried by its first, then last, 4 letters. */
function search({ p_words, p_category_ids, p_price_min, p_price_max }: Search) {
  const wanted = new Set(categories.filter(({ id }) => p_category_ids.includes(String(id))).map(({ name }) => name));
  const visible = products
    .filter((row) => (p_price_min === null || Number(row.price) >= p_price_min) && (p_price_max === null || Number(row.price) <= p_price_max))
    .filter((row) => !wanted.size || wanted.has(categoryOf(row)))
    .map((row) => ({
      id: String(row.id),
      card: String(row.group_id ?? row.id),
      inStock: Number((row.inventory_balances as Row).on_hand) > 0,
      words: `${row.name}\n${row.sku}\n${categoryOf(row)}`.toLowerCase(),
      points: 0,
    }));
  for (const word of p_words.map((text) => text.toLowerCase())) {
    const short = [...word].length >= 4 && !/\d/.test(word);
    const part = [word, ...(short ? [word.slice(0, Math.min(4, word.length - 1)), word.slice(-Math.min(4, word.length - 1))] : [])].find((text) => visible.some(({ words }) => words.includes(text)));
    for (const row of visible) if (part && row.words.includes(part)) row.points += part === word ? 1 : 0.5;
  }
  const best = visible.filter(({ points }) => points > 0 || !p_words.length).sort((a, b) => b.points - a.points || Number(b.inStock) - Number(a.inStock));
  const cards = new Map<string, string>();
  for (const { card, id } of best) if (!cards.has(card)) cards.set(card, id);
  return [...cards.values()].slice(0, 24).map((product_id) => ({ product_id }));
}

/** `report` hears of everything the code asked for that this shop does not have. */
export const sampleShop = (report: Report) =>
  ({
    from: (table: string) => from(table, report),
    rpc: async (name: string, args: Search) => (name === "instagram_product_search" ? { data: search(args), error: null } : gap(report, `function ${name}`)),
  }) as unknown as SupabaseClient;

export const evalConnection: Connection = {
  id: uuid(3, 1), organizationId: ORG, igUserId: "1", username: "kasavucorner", status: "CONNECTED", aiOn: true, commentsOn: false, storiesOn: false,
  tone: "friendly", shopFacts: EVAL_SHOP.facts, couponIds: [COUPON], pauseReason: null, sendAfter: null,
};
