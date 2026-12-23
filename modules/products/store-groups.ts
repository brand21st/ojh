import type { SupabaseClient } from "@supabase/supabase-js";
import { logError, logInfo } from "@/lib/logger";
import type { ImportSource, RemoteCatalogItem } from "@/modules/products/store-import";
import type { ProductOption } from "@/modules/products/variant-options";

/**
 * Joins the products of one store product into a product group, so the store shows one card with sizes
 * and colours. Everything here is safe to repeat: a group is found again by the store's product id.
 *
 * A group the merchant changed by hand keeps their names, values and other products. Products are only
 * ever added to it, and never taken out of another group.
 */

const MAX_OPTIONS = 3;
const MAX_VALUES = 30;
const MAX_VARIANTS = 100;
const MAX_OPTION_NAME = 30;
const MAX_OPTION_VALUE = 60;
/** Keeps `in` filters well inside URL limits, and their rows inside the API's 1,000 row limit. */
const READ_CHUNK = 100;
const GROUP_READ_CHUNK = 10;

type Values = Record<string, string>;

/**
 * Checks a store product's options against the group limits. `options` gives the display order; only values
 * that a variant uses are kept. `total` is the store's variant count, when it is more than the ones we read.
 */
export function planStoreGroup(
  options: ProductOption[],
  variants: Values[],
  total = variants.length
): { options: ProductOption[] } | { problem: string } {
  if (Math.max(total, variants.length) > MAX_VARIANTS) return { problem: `It has more than ${MAX_VARIANTS} variants.` };
  if (!options.length) return { problem: "The store did not send its options." };
  if (options.length > MAX_OPTIONS) return { problem: `It has more than ${MAX_OPTIONS} options.` };
  if (options.some((option) => !option.name || option.name.length > MAX_OPTION_NAME)) {
    return { problem: `An option name is empty or longer than ${MAX_OPTION_NAME} characters.` };
  }
  if (new Set(options.map((option) => option.name.toLowerCase())).size !== options.length) {
    return { problem: "Two options have the same name." };
  }
  if (variants.some((values) => options.some((option) => !values[option.name]))) {
    return { problem: "A variant allows any value for an option, or has no value for it." };
  }
  const used = options.map((option) => {
    const values = new Set(variants.map((variant) => variant[option.name]));
    return { name: option.name, values: [...new Set([...option.values.filter((value) => values.has(value)), ...values])] };
  });
  if (used.some((option) => option.values.length > MAX_VALUES)) return { problem: `An option has more than ${MAX_VALUES} values.` };
  if (used.some((option) => option.values.some((value) => value.length > MAX_OPTION_VALUE))) {
    return { problem: `An option value is longer than ${MAX_OPTION_VALUE} characters.` };
  }
  if (new Set(variants.map((values) => combination(used, values))).size !== variants.length) {
    return { problem: "Two variants have the same options." };
  }
  return { options: used };
}

function combination(options: ProductOption[], values: Values) {
  return JSON.stringify(options.map((option) => values[option.name]));
}

export function chunks<T>(values: T[], size = READ_CHUNK) {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size));
}

type ProductRow = {
  id: string;
  name: string;
  sku: string;
  price: number | string;
  compare_at_price: number | string | null;
  group_id: string | null;
  option_values: Values | null;
};
type GroupRow = { id: string; name: string; options: ProductOption[]; external_product_id: string };
type StoreGroup = NonNullable<RemoteCatalogItem["group"]>;
type StoreItem = RemoteCatalogItem & { group: StoreGroup };

const PRODUCT_COLUMNS = "id, name, sku, price, compare_at_price, group_id, option_values";

function rowsOf<T>(result: { data: unknown; error: { message: string } | null }): T[] {
  if (result.error) throw new Error(result.error.message);
  return (result.data ?? []) as T[];
}

/** The PostBus product behind each store variant, by the store's variant id. */
export async function productsByStoreVariant(
  supabase: SupabaseClient,
  organizationId: string,
  source: ImportSource,
  externalIds: string[]
): Promise<Map<string, ProductRow>> {
  const links = (
    await Promise.all(
      chunks([...new Set(externalIds)]).map(async (ids) =>
        rowsOf<{ product_id: string; external_variant_id: string }>(
          await supabase
            .from("product_store_links")
            .select("product_id, external_variant_id")
            .eq("organization_id", organizationId)
            .eq("source", source)
            .in("external_variant_id", ids)
        )
      )
    )
  ).flat();
  const products = (
    await Promise.all(
      chunks(links.map((link) => link.product_id)).map(async (ids) =>
        rowsOf<ProductRow>(
          await supabase.from("products").select(PRODUCT_COLUMNS).eq("organization_id", organizationId).in("id", ids)
        )
      )
    )
  ).flat();
  const byId = new Map(products.map((product) => [product.id, product]));
  return new Map(
    links.flatMap((link) => {
      const product = byId.get(link.product_id);
      return product ? [[link.external_variant_id, product] as const] : [];
    })
  );
}

async function storeGroups(supabase: SupabaseClient, organizationId: string, source: ImportSource, externalProductIds: string[]) {
  const groups = (
    await Promise.all(
      chunks(externalProductIds).map(async (ids) =>
        rowsOf<GroupRow>(
          await supabase
            .from("product_groups")
            .select("id, name, options, external_product_id")
            .eq("organization_id", organizationId)
            .eq("source", source)
            .in("external_product_id", ids)
        )
      )
    )
  ).flat();
  const members = (
    await Promise.all(
      chunks(groups.map((group) => group.id), GROUP_READ_CHUNK).map(async (ids) =>
        rowsOf<ProductRow>(
          await supabase
            .from("products")
            .select(PRODUCT_COLUMNS)
            .eq("organization_id", organizationId)
            .in("group_id", ids)
            .order("variant_position")
            .order("id")
        )
      )
    )
  ).flat();
  return new Map(
    groups.map((group) => [
      group.external_product_id,
      { group, members: members.filter((product) => product.group_id === group.id) },
    ])
  );
}

type Member = { product: ProductRow; values: Values };
type Linked = { item: StoreItem; product: ProductRow };
/** `leftOut` is how many products could not join because the group already has their options. */
type GroupPlan = { name: string; options: ProductOption[]; members: Member[]; added: number; leftOut: number };

function planNewGroup(linked: Linked[]): GroupPlan {
  if (linked.some(({ product }) => product.group_id)) throw new SkippedGroup("Some of its products are already in another group.");
  if (linked.length < 2) throw new SkippedGroup("Fewer than two of its variants are in PostBus.");
  const { name, options } = linked[0].item.group;
  const members = linked.map(({ item, product }) => ({ product, values: item.group.values }));
  const planned = planStoreGroup(options, members.map((member) => member.values));
  if ("problem" in planned) throw new SkippedGroup(planned.problem);
  return { name, options: planned.options, members, added: members.length, leftOut: 0 };
}

/**
 * Adds variants to an existing group and follows renames made in the store. There is no record of the values
 * the store sent last, but the product name before this sync ends with them ("Tee - S / Red"). A value or group
 * name that no longer matches it was changed by the merchant and is kept.
 */
function planExistingGroup(
  group: GroupRow,
  current: ProductRow[],
  linked: Linked[],
  canJoin: (entry: Linked) => boolean,
  previousNames: ReadonlyMap<string, string> | undefined
): GroupPlan | null {
  const joining = linked.filter((entry) => !entry.product.group_id && canJoin(entry));
  const storeOptions = linked[0]?.item.group.options ?? [];
  const pairs = storeOptions.flatMap((option) => {
    const match = group.options.find((entry) => entry.name.toLowerCase() === option.name.toLowerCase());
    return match ? [{ store: option, name: match.name }] : [];
  });
  if (!pairs.length || pairs.length !== storeOptions.length || pairs.length !== group.options.length) {
    if (joining.length) throw new SkippedGroup("Its group has different options from the store.");
    return null;
  }

  const itemOf = new Map(linked.map((entry) => [entry.product.id, entry.item]));
  let name = group.name;
  const renamed = new Map<string, Map<string, string>>(pairs.map((pair) => [pair.name, new Map()]));
  const members: Member[] = current.map((product) => {
    const values = { ...product.option_values };
    const item = itemOf.get(product.id);
    const previousName = item && previousNames?.get(item.externalId);
    const label = ` - ${pairs.map((pair) => values[pair.name]).join(" / ")}`;
    if (!item || !previousName?.endsWith(label)) return { product, values };
    if (previousName === `${group.name}${label}`) name = item.group.name;
    for (const pair of pairs) {
      const next = item.group.values[pair.store.name];
      if (values[pair.name] !== next) renamed.get(pair.name)?.set(values[pair.name], next);
      values[pair.name] = next;
    }
    return { product, values };
  });

  // The group's own word for a store value ("Small" for "S"), so a new variant does not add a second one.
  const words = pairs.map((pair) => {
    const map = new Map<string, string>();
    for (const member of members) {
      const value = itemOf.get(member.product.id)?.group.values[pair.store.name];
      if (value && (!map.has(value) || member.values[pair.name] === value)) map.set(value, member.values[pair.name]);
    }
    return map;
  });
  const word = (index: number, value: string) => words[index].get(value) ?? value;

  const taken = new Set(members.map((member) => combination(group.options, member.values)));
  if (taken.size !== members.length) throw new SkippedGroup("Two variants have the same options.");
  let added = 0;
  for (const { item, product } of joining) {
    const values = Object.fromEntries(pairs.map((pair, index) => [pair.name, word(index, item.group.values[pair.store.name])]));
    const key = combination(group.options, values);
    if (taken.has(key)) continue;
    taken.add(key);
    members.push({ product, values });
    added += 1;
  }
  const leftOut = joining.length - added;
  if (!added && name === group.name && [...renamed.values()].every((changes) => !changes.size)) {
    if (leftOut) throw new SkippedGroup("Its group already has these options.");
    return null;
  }

  const options = group.options.map((option) => {
    const index = pairs.findIndex((pair) => pair.name === option.name);
    const used = new Set(members.map((member) => member.values[option.name]));
    const values = [
      ...new Set(
        option.values.flatMap((value) => {
          const next = renamed.get(option.name)?.get(value);
          return next === undefined || used.has(value) ? [value] : [next];
        })
      ),
    ];
    const order = pairs[index].store.values.map((value) => word(index, value));
    for (const value of used) {
      if (values.includes(value)) continue;
      const before = order.slice(0, Math.max(0, order.indexOf(value))).reverse().find((entry) => values.includes(entry));
      values.splice(before === undefined ? (order.includes(value) ? 0 : values.length) : values.indexOf(before) + 1, 0, value);
    }
    return { name: option.name, values };
  });
  if (options.some((option) => option.values.length > MAX_VALUES)) throw new SkippedGroup(`An option has more than ${MAX_VALUES} values.`);
  if (members.length > MAX_VARIANTS) throw new SkippedGroup(`It has more than ${MAX_VARIANTS} variants.`);
  return { name, options, members, added, leftOut };
}

/** A store product that stays as it is, for a reason that is not a failure. */
class SkippedGroup extends Error {}

export type GroupStoreItemsContext = {
  /** Store variant ids of the products this run created. Live sync groups nothing else. */
  created?: ReadonlySet<string>;
  /** Product names before the sync changed them, by store variant id. */
  previousNames?: ReadonlyMap<string, string>;
  /** Counts store products with several variants that could not be grouped. */
  report?: { notGrouped: number };
};

/**
 * Groups the products of these store items and returns how many products joined a group. Never throws: a
 * product that cannot be grouped stays listed on its own.
 *
 * "import" (the merchant asked for it) groups every linked product that is not in a group. "sync" only groups
 * a store product whose variants were all just created, or adds just-created ones to its existing group.
 */
export async function groupStoreItems(
  supabase: SupabaseClient,
  organizationId: string,
  source: ImportSource,
  items: RemoteCatalogItem[],
  mode: "import" | "sync",
  context: GroupStoreItemsContext = {}
): Promise<number> {
  const byProduct = new Map<string, RemoteCatalogItem[]>();
  for (const item of items) byProduct.set(item.externalProductId, [...(byProduct.get(item.externalProductId) ?? []), item]);
  const skipped = (externalProductId: string, reason: string) =>
    logInfo("products.group.skipped", { organizationId, source, externalProductId, reason });
  const count = (list: RemoteCatalogItem[]) => {
    if (context.report && list.length > 1) context.report.notGrouped += 1;
  };
  const failed = (externalProductId: string, list: RemoteCatalogItem[], error: unknown) => {
    count(list);
    logError("products.group.failed", {
      organizationId,
      source,
      externalProductId,
      message: error instanceof Error ? error.message : "unknown",
    });
  };

  const wanted: Array<[string, StoreItem[]]> = [];
  for (const [externalProductId, list] of byProduct) {
    if (list[0].groupProblem) skipped(externalProductId, list[0].groupProblem);
    const storeItems = list.filter((item): item is StoreItem => item.group !== null);
    if (storeItems.length) wanted.push([externalProductId, storeItems]);
    else count(list);
  }
  if (!wanted.length) return 0;

  let products: Awaited<ReturnType<typeof productsByStoreVariant>>;
  let groups: Awaited<ReturnType<typeof storeGroups>>;
  try {
    [products, groups] = await Promise.all([
      productsByStoreVariant(supabase, organizationId, source, wanted.flatMap(([, list]) => list.map((item) => item.externalId))),
      storeGroups(supabase, organizationId, source, wanted.map(([externalProductId]) => externalProductId)),
    ]);
  } catch (error) {
    for (const [externalProductId, list] of wanted) failed(externalProductId, list, error);
    return 0;
  }

  let grouped = 0;
  for (const [externalProductId, list] of wanted) {
    try {
      const linked = list.flatMap((item) => {
        const product = products.get(item.externalId);
        return product ? [{ item, product }] : [];
      });
      if (linked.length < list.length) skipped(externalProductId, `${list.length - linked.length} variants are not in PostBus.`);
      const existing = groups.get(externalProductId);
      const isNew = ({ item }: Linked) => Boolean(context.created?.has(item.externalId));
      let plan: GroupPlan | null;
      if (existing?.members.length) {
        plan = planExistingGroup(existing.group, existing.members, linked, mode === "import" ? () => true : isNew, context.previousNames);
      } else {
        // An empty group is what an interrupted run left behind; it counts as no group.
        if (list.length < 2 || (mode === "sync" && !linked.every(isNew))) continue;
        plan = planNewGroup(linked);
      }
      if (!plan) continue;
      const groupId = existing?.group.id ?? (await createStoreGroup(supabase, organizationId, source, externalProductId, plan));
      const { error } = await supabase.rpc("save_product_group", {
        p_organization_id: organizationId,
        p_group_id: groupId,
        p_base_product_id: plan.members[0].product.id,
        p_name: plan.name,
        p_options: plan.options,
        p_members: plan.members.map(({ product, values }) => ({
          productId: product.id,
          values,
          sku: product.sku,
          price: Number(product.price),
          compareAtPrice: product.compare_at_price == null ? null : Number(product.compare_at_price),
        })),
      });
      if (error) throw new Error(error.message);
      grouped += plan.added;
      if (plan.leftOut) {
        count(list);
        skipped(externalProductId, `Its group already has the options of ${plan.leftOut} variants.`);
      }
    } catch (error) {
      if (error instanceof SkippedGroup) {
        count(list);
        skipped(externalProductId, error.message);
      } else {
        failed(externalProductId, list, error);
      }
    }
  }
  return grouped;
}

/**
 * The row comes first and empty: the unique store product id then lets only one run create it, and a run that
 * stops before the save leaves nothing a shopper can see.
 */
async function createStoreGroup(
  supabase: SupabaseClient,
  organizationId: string,
  source: ImportSource,
  externalProductId: string,
  plan: GroupPlan
) {
  const [row] = rowsOf<{ id: string }>(
    await supabase
      .from("product_groups")
      .insert({
        organization_id: organizationId,
        name: plan.name,
        options: plan.options,
        source,
        external_product_id: externalProductId,
      })
      .select("id")
  );
  if (!row) throw new Error("The group was not created.");
  return row.id;
}
