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
 *
 * A group row without products means its store product is still being built: live sync adds the row before the
 * products, so a run that stops halfway is finished by the next one. Ungrouping deletes the row. After a day an
 * empty row is taken as left over, so products the merchant has been selling apart are not grouped by a sync.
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
/** Stops a save when the group changed since it was read, so it is read and planned again. */
class ChangedGroup extends Error {}

type GroupRow = { id: string; name: string; options: ProductOption[]; external_product_id: string; created_at: string };
type StoreGroup = NonNullable<RemoteCatalogItem["group"]>;
type StoreItem = RemoteCatalogItem & { group: StoreGroup };

const PRODUCT_COLUMNS = "id, name, sku, price, compare_at_price, group_id, option_values";

function rowsOf<T>(result: { data: unknown; error: { message: string } | null }): T[] {
  if (result.error) throw new Error(result.error.message);
  return (result.data ?? []) as T[];
}

async function productRows(supabase: SupabaseClient, organizationId: string, ids: string[]) {
  const rows = await Promise.all(
    chunks([...new Set(ids)]).map(async (list) =>
      rowsOf<ProductRow>(await supabase.from("products").select(PRODUCT_COLUMNS).eq("organization_id", organizationId).in("id", list))
    )
  );
  return new Map(rows.flat().map((product) => [product.id, product]));
}

async function storeGroups(supabase: SupabaseClient, organizationId: string, source: ImportSource, externalProductIds: string[]) {
  const groups = (
    await Promise.all(
      chunks(externalProductIds).map(async (ids) =>
        rowsOf<GroupRow>(
          await supabase
            .from("product_groups")
            .select("id, name, options, external_product_id, created_at")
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

type StoredGroup = { group: GroupRow; members: ProductRow[] };
const BUILDING_MS = 24 * 60 * 60 * 1000;
const isBuilding = ({ group, members }: StoredGroup) => !members.length && Date.now() - Date.parse(group.created_at) < BUILDING_MS;
type Member = { product: ProductRow; values: Values };
type Linked = { item: StoreItem; product: ProductRow };
/** `leftOut` is how many products could not join because the group already has their options. */
type GroupPlan = { name: string; options: ProductOption[]; members: Member[]; added: number; leftOut: number };

function planNewGroup(linked: Linked[], groupId: string | undefined): GroupPlan {
  if (groupId && linked.some(({ product }) => product.group_id === groupId)) throw new ChangedGroup("The group was filled meanwhile.");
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
    const previousName = item && previousNames?.get(product.id);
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
  /** Names of the group's products before the sync changed them, by product id. */
  previousNames?: ReadonlyMap<string, string>;
  /** Counts store products with several variants that were not grouped, for a reason or because of an error. */
  report?: { notGrouped: number; groupErrors: number };
};

/**
 * Groups the products of these store items and returns how many products joined a group. Never throws: a
 * product that cannot be grouped stays as it is. `productIds` is the PostBus product of each store variant.
 *
 * "import" (the merchant asked for it) groups every product that is not in a group. "sync" only groups a store
 * product that is new or still being built, and adds just-created variants to an existing group.
 */
export async function groupStoreItems(
  supabase: SupabaseClient,
  organizationId: string,
  source: ImportSource,
  items: RemoteCatalogItem[],
  productIds: ReadonlyMap<string, string>,
  mode: "import" | "sync",
  context: GroupStoreItemsContext = {}
): Promise<number> {
  const byProduct = new Map<string, RemoteCatalogItem[]>();
  for (const item of items) byProduct.set(item.externalProductId, [...(byProduct.get(item.externalProductId) ?? []), item]);
  const log = (externalProductId: string, reason: string) =>
    logInfo("products.group.skipped", { organizationId, source, externalProductId, reason });
  const skipped = (externalProductId: string, list: RemoteCatalogItem[], reason: string) => {
    if (context.report && list.length > 1) context.report.notGrouped += 1;
    log(externalProductId, reason);
  };
  const failed = (externalProductId: string, list: RemoteCatalogItem[], error: unknown) => {
    if (context.report && list.length > 1) context.report.groupErrors += 1;
    logError("products.group.failed", {
      organizationId,
      source,
      externalProductId,
      message: error instanceof Error ? error.message : "unknown",
    });
  };

  type Wanted = { externalProductId: string; list: StoreItem[]; linked: Array<{ item: StoreItem; productId: string }> };
  const wanted: Wanted[] = [];
  const unfit: Array<{ externalProductId: string; all: RemoteCatalogItem[]; reason: string }> = [];
  /** Nothing is left to group when the merchant already grouped every product of a store product. */
  const allGrouped = (products: ReadonlyMap<string, ProductRow>, ids: string[]) =>
    ids.length > 0 && ids.every((id) => products.get(id)?.group_id);
  // Two store variants can share a SKU, and so a product; the first one keeps it.
  const claimed = new Set<string>();
  for (const [externalProductId, all] of byProduct) {
    const list = all.filter((item): item is StoreItem => item.group !== null);
    if (!list.length) {
      if (all[0].groupProblem) unfit.push({ externalProductId, all, reason: all[0].groupProblem });
      continue;
    }
    if (all[0].groupProblem) log(externalProductId, all[0].groupProblem);
    const linked = list.flatMap((item) => {
      const productId = productIds.get(item.externalId);
      if (!productId || claimed.has(productId)) return [];
      claimed.add(productId);
      return [{ item, productId }];
    });
    if (linked.length < list.length) log(externalProductId, `${list.length - linked.length} variants have no product of their own in PostBus.`);
    wanted.push({ externalProductId, list, linked });
  }
  if (unfit.length) {
    const idsOf = (all: RemoteCatalogItem[]) => all.flatMap((item) => productIds.get(item.externalId) ?? []);
    const products = context.report
      ? await productRows(supabase, organizationId, unfit.flatMap(({ all }) => idsOf(all))).catch(() => new Map<string, ProductRow>())
      : new Map<string, ProductRow>();
    for (const { externalProductId, all, reason } of unfit) {
      if (allGrouped(products, idsOf(all))) log(externalProductId, reason);
      else skipped(externalProductId, all, reason);
    }
  }
  if (!wanted.length) return 0;

  const read = async (entries: Wanted[]) => {
    const [products, groups] = await Promise.all([
      productRows(supabase, organizationId, entries.flatMap(({ linked }) => linked.map(({ productId }) => productId))),
      storeGroups(supabase, organizationId, source, entries.map(({ externalProductId }) => externalProductId)),
    ]);
    return { products, groups };
  };
  const isNew = ({ item }: Linked) => Boolean(context.created?.has(item.externalId));

  async function groupOne({ externalProductId, list, linked: ids }: Wanted, { products, groups }: Awaited<ReturnType<typeof read>>) {
    const linked = ids.flatMap(({ item, productId }) => {
      const product = products.get(productId);
      return product ? [{ item, product }] : [];
    });
    if (!linked.length) {
      if (list.length > 1) throw new SkippedGroup("None of its variants are in PostBus.");
      return 0;
    }
    let existing = groups.get(externalProductId);
    const linkedIds = new Set(linked.map(({ product }) => product.id));
    // WooCommerce product ids repeat between stores, so a group with none of these products is another item's.
    const other = existing?.members.length && !existing.members.some((product) => linkedIds.has(product.id)) ? existing : undefined;
    if (other) existing = undefined;

    let plan: GroupPlan | null;
    if (existing?.members.length) {
      const canJoin = mode === "import" ? () => true : isNew;
      if (linked.some((entry) => !entry.product.group_id && !canJoin(entry))) {
        log(externalProductId, "Some variants were already in PostBus outside its group. Importing again adds them.");
      }
      plan = planExistingGroup(existing.group, existing.members, linked, canJoin, context.previousNames);
    } else {
      if (list.length < 2) return 0;
      if (mode === "sync" && !(existing && isBuilding(existing)) && !linked.every(isNew)) {
        log(externalProductId, "Its variants were already in PostBus without a group. Importing again groups them.");
        return 0;
      }
      plan = planNewGroup(linked, existing?.group.id);
    }
    if (!plan) return 0;

    if (other) await detachStoreGroup(supabase, organizationId, other.group.id);
    const groupId =
      existing?.group.id ?? (await insertStoreGroup(supabase, organizationId, source, externalProductId, plan.name, plan.options));
    if (!groupId) throw new ChangedGroup("Another run made the group meanwhile.");
    await saveStoreGroup(supabase, organizationId, groupId, plan, existing?.members ?? []);
    if (plan.leftOut) skipped(externalProductId, list, `Its group already has the options of ${plan.leftOut} variants.`);
    return plan.added;
  }

  let grouped = 0;
  let first: Awaited<ReturnType<typeof read>>;
  try {
    first = await read(wanted);
  } catch (error) {
    for (const { externalProductId, list } of wanted) failed(externalProductId, list, error);
    return 0;
  }
  for (const entry of wanted) {
    try {
      try {
        grouped += await groupOne(entry, first);
      } catch (error) {
        if (!(error instanceof ChangedGroup)) throw error;
        grouped += await groupOne(entry, await read([entry]));
      }
    } catch (error) {
      if (error instanceof SkippedGroup || error instanceof ChangedGroup) {
        if (allGrouped(first.products, entry.linked.map(({ productId }) => productId))) log(entry.externalProductId, error.message);
        else skipped(entry.externalProductId, entry.list, error.message);
      } else failed(entry.externalProductId, entry.list, error);
    }
  }
  return grouped;
}

/**
 * Called by live sync before it touches the products of one store product. When none of them is in PostBus yet,
 * adds the empty group row that marks the store product as being built. Returns the names of the products already
 * in its group, by product id. Never throws: products and stock must sync even when grouping cannot.
 */
export async function beginStoreGroup(
  supabase: SupabaseClient,
  organizationId: string,
  source: ImportSource,
  items: RemoteCatalogItem[],
  anyInPostBus: () => Promise<boolean>
): Promise<Map<string, string>> {
  const [first] = items;
  if (!first?.group) return new Map();
  const { externalProductId, group } = first;
  try {
    const stored: StoredGroup | undefined = (await storeGroups(supabase, organizationId, source, [externalProductId])).get(externalProductId);
    if (items.length > 1 && !(stored && isBuilding(stored)) && !(await anyInPostBus())) {
      if (stored && !stored.members.length) {
        await restartStoreGroup(supabase, organizationId, stored.group.id, group.name, group.options);
        return new Map();
      }
      if (stored) await detachStoreGroup(supabase, organizationId, stored.group.id);
      await insertStoreGroup(supabase, organizationId, source, externalProductId, group.name, group.options);
      return new Map();
    }
    return new Map((stored?.members ?? []).map((product) => [product.id, product.name]));
  } catch (error) {
    logError("products.group.begin_failed", {
      organizationId,
      source,
      externalProductId,
      message: error instanceof Error ? error.message : "unknown",
    });
    return new Map();
  }
}

/** Forgets which store product a group came from. Its products and options stay as they are. */
async function detachStoreGroup(supabase: SupabaseClient, organizationId: string, groupId: string) {
  const { error } = await supabase
    .from("product_groups")
    .update({ source: null, external_product_id: null })
    .eq("organization_id", organizationId)
    .eq("id", groupId);
  if (error) throw new Error(error.message);
}

/** Marks a left over empty group as being built from now. */
async function restartStoreGroup(supabase: SupabaseClient, organizationId: string, groupId: string, name: string, options: ProductOption[]) {
  const { error } = await supabase
    .from("product_groups")
    .update({ name, options, created_at: new Date().toISOString() })
    .eq("organization_id", organizationId)
    .eq("id", groupId);
  if (error) throw new Error(error.message);
}

/** Adds an empty group row, or returns null when another run has just added it. */
async function insertStoreGroup(
  supabase: SupabaseClient,
  organizationId: string,
  source: ImportSource,
  externalProductId: string,
  name: string,
  options: ProductOption[]
): Promise<string | null> {
  const { data, error } = await supabase
    .from("product_groups")
    .insert({ organization_id: organizationId, name, options, source, external_product_id: externalProductId })
    .select("id")
    .single();
  if (error?.code === "23505") return null;
  if (error || !data) throw new Error(error?.message ?? "The group was not created.");
  return String(data.id);
}

async function saveStoreGroup(
  supabase: SupabaseClient,
  organizationId: string,
  groupId: string,
  plan: GroupPlan,
  current: ProductRow[]
) {
  const saved = (product: ProductRow) => ({
    productId: product.id,
    sku: product.sku,
    price: Number(product.price),
    compareAtPrice: product.compare_at_price == null ? null : Number(product.compare_at_price),
  });
  const { error } = await supabase.rpc("save_product_group", {
    p_organization_id: organizationId,
    p_group_id: groupId,
    p_base_product_id: plan.members[0].product.id,
    p_name: plan.name,
    p_options: plan.options,
    p_members: plan.members.map(({ product, values }) => ({ ...saved(product), values })),
    // Empty for a group that was just added, so the save also stops when another run filled it meanwhile.
    p_expected: current.map(saved),
  });
  if (!error) return;
  if (/^These variants were changed by someone else|^This group of variants was not found/.test(error.message)) {
    throw new ChangedGroup(error.message);
  }
  throw new Error(error.message);
}
