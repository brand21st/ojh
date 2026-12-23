import {
  optionCombinations,
  suggestSku,
  variantGroupInputSchema,
  type VariantGroupInput,
  type VariantGroupRecord,
} from "@/modules/products/variant-options";
import type { ProductRecord } from "@/types/api";

/**
 * Everything the "Sizes and colours" editor does to its data. Rows point at options and values by id,
 * so renaming either never moves a row.
 *
 * A saved product that has to move takes the place of an unsaved row there. That row stays in `rows` under
 * the same choice, hidden by the product, and shows again when the product goes back.
 */

export const MAX_OPTIONS = 3;
export const MAX_VALUES = 30;
export const MAX_VARIANTS = 100;

type EditorValue = { id: string; text: string };
export type EditorOption = {
  id: string;
  name: string;
  /** Typed into "add a value" but not added yet. */
  draft: string;
  /** Part of the group before this edit. */
  saved: boolean;
  values: EditorValue[];
  /** Values taken off in this edit. Adding one again brings its rows back. */
  removed: EditorValue[];
};
export type EditorRow = {
  id: string;
  /** Option id to value id. An option without values yet has no entry. */
  choice: Record<string, string>;
  /** False once the merchant takes this combination off the list. */
  included: boolean;
  /** Option id to the values this product was moved away from, oldest first. */
  movedFrom: Record<string, string[]>;
  productId: string | null;
  sku: string;
  /** The SKU is still our suggestion. */
  autoSku: boolean;
  /** The merchant typed in this row. */
  typed: boolean;
  price: string;
  compareAtPrice: string;
  stock: string;
};
/** A product as it was loaded. */
export type SavedProduct = { productId: string; name: string; sku: string; price: number; compareAtPrice: number | null };
export type EditorState = {
  nextId: number;
  groupId: string | null;
  baseProductId: string;
  baseSku: string;
  name: string;
  saved: SavedProduct[];
  options: EditorOption[];
  rows: EditorRow[];
};
export type EditorErrors = {
  name?: string;
  general?: string;
  options: Record<string, { name?: string; values?: string; valueIds: string[]; draft?: string }>;
  rows: Record<string, { sku?: string; price?: string; compareAtPrice?: string; stock?: string }>;
};

const amountText = (amount: number | null | undefined) => (amount == null ? "" : String(amount));
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const inUse = (option: EditorOption) => option.values.length + option.removed.length > 0;
const usedOptions = (state: EditorState) => state.options.filter(inUse);

export function editorFromProduct(
  product: Pick<ProductRecord, "id" | "name" | "sku" | "price" | "compareAtPrice" | "onHand">
): EditorState {
  return {
    nextId: 3,
    groupId: null,
    baseProductId: product.id,
    baseSku: product.sku,
    name: product.name,
    saved: [
      {
        productId: product.id,
        name: product.name,
        sku: product.sku,
        price: product.price,
        compareAtPrice: product.compareAtPrice ?? null,
      },
    ],
    options: [{ id: "n1", name: "Size", draft: "", saved: false, values: [], removed: [] }],
    rows: [
      {
        id: "n2",
        choice: {},
        included: true,
        movedFrom: {},
        productId: product.id,
        sku: product.sku,
        autoSku: false,
        typed: false,
        price: amountText(product.price),
        compareAtPrice: amountText(product.compareAtPrice),
        stock: String(product.onHand),
      },
    ],
  };
}

/** The part of the group's SKUs before the option values, so new SKUs do not repeat them. */
function groupBaseSku(group: VariantGroupRecord, baseProductId: string) {
  for (const variant of group.variants) {
    const ending = suggestSku("X", variant.values, new Set()).slice(1).toLowerCase();
    if (variant.sku.length > ending.length && variant.sku.toLowerCase().endsWith(ending)) {
      return variant.sku.slice(0, -ending.length);
    }
  }
  return (group.variants.find((variant) => variant.productId === baseProductId) ?? group.variants[0])?.sku ?? "";
}

export function editorFromGroup(group: VariantGroupRecord, baseProductId: string): EditorState {
  let nextId = 1;
  const options = group.options.map((option) => ({
    id: `n${nextId++}`,
    name: option.name,
    draft: "",
    saved: true,
    values: option.values.map((text) => ({ id: `n${nextId++}`, text })),
    removed: [],
  }));
  const rows = group.variants.map((variant) => ({
    id: `n${nextId++}`,
    choice: Object.fromEntries(
      options.map((option) => [option.id, option.values.find((value) => value.text === variant.values[option.name])?.id ?? ""])
    ),
    included: true,
    movedFrom: {},
    productId: variant.productId,
    sku: variant.sku,
    autoSku: false,
    typed: false,
    price: amountText(variant.price),
    compareAtPrice: amountText(variant.compareAtPrice),
    stock: String(variant.stock),
  }));
  return {
    nextId,
    groupId: group.id,
    baseProductId,
    baseSku: groupBaseSku(group, baseProductId),
    name: group.name,
    saved: group.variants.map(({ productId, name, sku, price, compareAtPrice }) => ({ productId, name, sku, price, compareAtPrice })),
    options,
    rows,
  };
}

/** The rows that will be saved, with the first option changing slowest. */
export function listedRows(state: EditorState): EditorRow[] {
  const positions = usedOptions(state).map(
    (option) => [option.id, new Map(option.values.map((value, index) => [value.id, index]))] as const
  );
  const shown = new Map<string, EditorRow>();
  for (const row of state.rows) {
    if (!row.included || !positions.every(([id, values]) => values.has(row.choice[id]))) continue;
    const key = choiceKey(state, row.choice);
    if (!shown.has(key) || row.productId) shown.set(key, row);
  }
  return [...shown.values()]
    .map((row) => ({ row, order: positions.map(([id, values]) => values.get(row.choice[id])!) }))
    .sort((a, b) => {
      const first = a.order.findIndex((position, index) => position !== b.order[index]);
      return first < 0 ? 0 : a.order[first] - b.order[first];
    })
    .map(({ row }) => row);
}

function chosenValues(state: EditorState, choice: Record<string, string>) {
  return usedOptions(state).map((option) => option.values.find((value) => value.id === choice[option.id])?.text.trim() ?? "");
}

/** Such as "S / Red". Empty while the options have no values. */
export function rowLabel(state: EditorState, row: Pick<EditorRow, "choice">) {
  return chosenValues(state, row.choice).join(" / ");
}

const choiceKey = (state: EditorState, choice: Record<string, string>) =>
  usedOptions(state).map((option) => choice[option.id]).join("|");

/** Every combination of the listed values, optionally with one value fixed. */
function choices(state: EditorState, fixed?: { optionId: string; valueId: string }) {
  return optionCombinations(
    usedOptions(state).map((option) => ({
      name: option.id,
      values: fixed?.optionId === option.id ? [fixed.valueId] : option.values.map((value) => value.id),
    }))
  );
}

/** Suggested SKUs of new products follow their options; typed and saved SKUs stay. */
function suggestAgain(state: EditorState): EditorState {
  const automatic = (row: EditorRow) => row.autoSku && !row.productId;
  const taken = new Set([...state.saved, ...state.rows.filter((row) => !automatic(row))].map((row) => row.sku));
  const skus = new Map<string, string>();
  for (const row of [...listedRows(state), ...state.rows]) {
    if (!automatic(row) || skus.has(row.id)) continue;
    const sku = suggestSku(state.baseSku, chosenOnly(state, row.choice), taken);
    taken.add(sku);
    skus.set(row.id, sku);
  }
  return { ...state, rows: state.rows.map((row) => (skus.has(row.id) ? { ...row, sku: skus.get(row.id)! } : row)) };
}

const chosenOnly = (state: EditorState, choice: Record<string, string>) =>
  Object.fromEntries(chosenValues(state, choice).map((text, index) => [String(index), text]));

/** New rows start with the price and MRP of the product the editor was opened from, and no stock. */
function withNewRows(state: EditorState, added: Array<Record<string, string>>): EditorState {
  const template = state.rows.find((row) => row.productId === state.baseProductId) ?? state.rows[0];
  const taken = new Set([...state.saved, ...state.rows].map((row) => row.sku));
  const rows = added.map((choice, index) => {
    const sku = suggestSku(state.baseSku, chosenOnly(state, choice), taken);
    taken.add(sku);
    return {
      id: `n${state.nextId + index}`,
      choice,
      included: true,
      movedFrom: {},
      productId: null,
      sku,
      autoSku: true,
      typed: false,
      price: template?.price ?? "",
      compareAtPrice: template?.compareAtPrice ?? "",
      stock: "0",
    };
  });
  return { ...state, nextId: state.nextId + rows.length, rows: [...state.rows, ...rows] };
}

const withOption = (state: EditorState, optionId: string, patch: Partial<EditorOption>): EditorState => ({
  ...state,
  options: state.options.map((option) => (option.id === optionId ? { ...option, ...patch } : option)),
});

export function addOption(state: EditorState): EditorState {
  if (state.options.length >= MAX_OPTIONS) return state;
  const name = ["Size", "Colour"].find((item) => !state.options.some((option) => same(option.name, item) || (item === "Colour" && same(option.name, "Color")))) ?? "";
  return {
    ...state,
    nextId: state.nextId + 1,
    options: [...state.options, { id: `n${state.nextId}`, name, draft: "", saved: false, values: [], removed: [] }],
  };
}

export const renameOption = (state: EditorState, optionId: string, name: string) => withOption(state, optionId, { name });
export const setDraft = (state: EditorState, optionId: string, draft: string) => withOption(state, optionId, { draft });
export function renameValue(state: EditorState, optionId: string, valueId: string, text: string) {
  const option = state.options.find((item) => item.id === optionId);
  if (!option) return state;
  return suggestAgain(
    withOption(state, optionId, { values: option.values.map((value) => (value.id === valueId ? { ...value, text } : value)) })
  );
}

/** Moves products that lived at this value back, and returns the places they leave without a row. */
function moveBack(state: EditorState, optionId: string, valueId: string) {
  const left: Array<Record<string, string>> = [];
  const rows = state.rows.map((row) => {
    const from = row.movedFrom[optionId] ?? [];
    const index = from.indexOf(valueId);
    if (index < 0) return row;
    left.push(row.choice);
    return {
      ...row,
      included: true,
      choice: { ...row.choice, [optionId]: valueId },
      movedFrom: { ...row.movedFrom, [optionId]: from.slice(0, index) },
    };
  });
  const known = new Set(rows.map((row) => choiceKey(state, row.choice)));
  return { state: { ...state, rows }, empty: left.filter((choice) => !known.has(choiceKey(state, choice))) };
}

const without = (choice: Record<string, string>, optionId: string) =>
  Object.fromEntries(Object.entries(choice).filter(([id]) => id !== optionId));

function addValue(state: EditorState, option: EditorOption, text: string): { state: EditorState; error?: string } {
  const back = option.removed.find((value) => value.text === text);
  const value = back ?? { id: `n${state.nextId}`, text };
  const { state: next, empty } = moveBack(
    withOption({ ...state, nextId: state.nextId + 1 }, option.id, {
      values: [...option.values, value],
      removed: option.removed.filter((item) => item !== back),
    }),
    option.id,
    value.id
  );
  if (!inUse(option)) {
    // The option starts to count: everything there already gets its first value.
    return { state: suggestAgain({ ...next, rows: next.rows.map((row) => ({ ...row, choice: { ...row.choice, [option.id]: value.id } })) }) };
  }
  const known = new Set(next.rows.map((row) => choiceKey(next, row.choice)));
  // Skip what is not sold in any value of this option, such as M / Blue when adding a fit.
  const rest = (choice: Record<string, string>) => choiceKey(next, without(choice, option.id));
  const sold = new Set(listedRows(state).map((row) => rest(row.choice)));
  const added = [
    ...empty,
    ...choices(next, { optionId: option.id, valueId: value.id }).filter(
      (choice) => !known.has(choiceKey(next, choice)) && (!sold.size || sold.has(rest(choice)))
    ),
  ];
  const total = listedRows(next).length + added.length;
  if (added.length && total > MAX_VARIANTS) {
    return {
      state: next,
      error: `${text} would make ${total} variants and the most is ${MAX_VARIANTS}, so its combinations were not added. Add the ones you sell from the list below.`,
    };
  }
  return { state: withNewRows(next, added) };
}

/** Adds what it can. `rejected` holds the texts that were not added, and `error` says why. */
export function addValues(state: EditorState, optionId: string, texts: string[]) {
  const rejected: string[] = [];
  let error: string | undefined;
  for (const text of texts.map((item) => item.trim()).filter(Boolean)) {
    const option = state.options.find((item) => item.id === optionId)!;
    const repeated = option.values.find((value) => same(value.text, text));
    const problem = repeated
      ? `${repeated.text.trim()} is already listed.`
      : text.length > 60
        ? "Option values must be 1 to 60 characters."
        : option.values.length >= MAX_VALUES
          ? `Each option needs between 1 and ${MAX_VALUES} values.`
          : undefined;
    if (problem) {
      rejected.push(text);
      error ??= problem;
      continue;
    }
    const added = addValue(state, option, text);
    state = added.state;
    error ??= added.error;
  }
  return { state, rejected, error };
}

/** Drops unsaved rows that a saved product covers, for changes that cannot be undone by adding a value back. */
function withoutHidden(state: EditorState, rows: EditorRow[]) {
  const covered = new Set(rows.filter((row) => row.productId && row.included).map((row) => choiceKey(state, row.choice)));
  return rows.filter((row) => row.productId || !covered.has(choiceKey(state, row.choice)));
}

export function removeValue(state: EditorState, optionId: string, valueId: string): EditorState {
  const option = state.options.find((item) => item.id === optionId)!;
  const removed = option.values.find((value) => value.id === valueId)!;
  const values = option.values.filter((value) => value !== removed);
  let rows = state.rows;
  if (!option.saved && !values.length) {
    // An option added in this edit goes back to not counting, and its rows stay.
    rows = withoutHidden(
      state,
      rows
        .filter((row) => row.productId || row.choice[optionId] === valueId)
        .map((row) => ({ ...row, choice: without(row.choice, optionId), movedFrom: { ...row.movedFrom, [optionId]: [] } }))
    );
    return suggestAgain({ ...withOption(state, optionId, { values: [], removed: [] }), rows });
  }
  if (!option.saved) {
    // Saved products got this value from the editor, so they move to another one instead of leaving. That
    // includes products hidden by a value removed earlier, which can come back.
    for (const row of rows.filter((item) => item.productId && item.included && item.choice[optionId] === valueId)) {
      const places = values.map((value) => {
        const choice = { ...row.choice, [optionId]: value.id };
        const there = rows.filter((item) => item.included && choiceKey(state, item.choice) === choiceKey(state, choice));
        return { choice, there };
      });
      const free = places.filter(({ there }) => !there.some((item) => item.productId));
      const place = free.find(({ there }) => there.length) ?? free[0];
      if (!place) continue;
      const movedFrom = { ...row.movedFrom, [optionId]: [...(row.movedFrom[optionId] ?? []), valueId] };
      rows = rows.map((item) => (item.id === row.id ? { ...item, choice: place.choice, movedFrom } : item));
    }
  }
  return { ...withOption(state, optionId, { values, removed: [...option.removed, removed] }), rows };
}

/** Rows that only differed by this option become one: the opened product first, then other products, then typed rows. */
export function removeOption(state: EditorState, optionId: string): EditorState {
  if (state.options.length <= 1) return state;
  const listed = new Set(listedRows(state).map((row) => row.id));
  const rank = (row: EditorRow) =>
    (listed.has(row.id) ? 0 : 10) + (row.productId === state.baseProductId ? 0 : row.productId ? 1 : row.typed ? 2 : 3);
  const next = { ...state, options: state.options.filter((option) => option.id !== optionId) };
  const kept = new Map<string, EditorRow>();
  for (const row of [...state.rows].sort((a, b) => rank(a) - rank(b))) {
    const choice = without(row.choice, optionId);
    const key = choiceKey(next, choice);
    if (!kept.has(key)) kept.set(key, { ...row, choice, movedFrom: { ...row.movedFrom, [optionId]: [] } });
  }
  return suggestAgain({ ...next, rows: [...kept.values()] });
}

/** The product a new group starts from has to stay in it. */
export const canRemoveRow = (state: EditorState, row: EditorRow) =>
  state.groupId !== null || row.productId !== state.baseProductId;

export function removeRow(state: EditorState, rowId: string): EditorState {
  const row = state.rows.find((item) => item.id === rowId);
  if (!row || !canRemoveRow(state, row)) return state;
  const key = choiceKey(state, row.choice);
  return { ...state, rows: state.rows.map((item) => (choiceKey(state, item.choice) === key ? { ...item, included: false } : item)) };
}

/** Combinations of the listed values that have no row. */
export function missingCombinations(state: EditorState): Array<{ key: string; label: string }> {
  const listed = new Set(listedRows(state).map((row) => choiceKey(state, row.choice)));
  return choices(state).flatMap((choice) => {
    const key = choiceKey(state, choice);
    return listed.has(key) ? [] : [{ key, label: rowLabel(state, { choice }) }];
  });
}

export function addMissing(state: EditorState, key: string): EditorState {
  if (listedRows(state).length >= MAX_VARIANTS) return state;
  if (state.rows.some((row) => choiceKey(state, row.choice) === key)) {
    return { ...state, rows: state.rows.map((row) => (choiceKey(state, row.choice) === key ? { ...row, included: true } : row)) };
  }
  const choice = choices(state).find((item) => choiceKey(state, item) === key);
  return choice ? withNewRows(state, [choice]) : state;
}

/** Swaps two rows' options; the product keeps its own SKU, price and stock. */
export function moveProduct(state: EditorState, productId: string, rowId: string): EditorState {
  const from = state.rows.find((row) => row.productId === productId);
  const to = state.rows.find((row) => row.id === rowId);
  if (!from || !to || from === to) return state;
  // A place chosen by hand is final, so nothing is left to put back.
  const places = new Set([from, to].map((row) => choiceKey(state, row.choice)));
  const rows = state.rows.filter((row) => row === from || row === to || row.productId || !places.has(choiceKey(state, row.choice)));
  return suggestAgain({
    ...state,
    rows: rows.map((row) =>
      row === from
        ? { ...row, choice: to.choice, movedFrom: {} }
        : row === to
          ? { ...row, choice: from.choice, movedFrom: {} }
          : row
    ),
  });
}

export type RowField = "sku" | "price" | "compareAtPrice" | "stock";

export function updateRow(state: EditorState, rowId: string, patch: Partial<Pick<EditorRow, RowField>>): EditorState {
  return {
    ...state,
    rows: state.rows.map((row) => (row.id === rowId ? { ...row, ...patch, typed: true, autoSku: row.autoSku && patch.sku === undefined } : row)),
  };
}

export function applyFirstPrice(state: EditorState): EditorState {
  const listed = listedRows(state);
  const ids = new Set(listed.map((row) => row.id));
  return { ...state, rows: state.rows.map((row) => (ids.has(row.id) ? { ...row, price: listed[0].price } : row)) };
}

/** Saved products that would no longer be in the group. They stay in Inventory. */
export function leavingProducts(state: EditorState): SavedProduct[] {
  const kept = new Set(listedRows(state).map((row) => row.productId));
  return state.saved.filter((product) => !kept.has(product.productId));
}

export function newlyLeaving(before: EditorState, after: EditorState) {
  const already = new Set(leavingProducts(before).map((product) => product.productId));
  return leavingProducts(after).filter((product) => !already.has(product.productId));
}

export type RemovalEffects = {
  leaving: SavedProduct[];
  moving: Array<{ productId: string; name: string; label: string }>;
  /** Labels of rows whose typed text is replaced by another row. */
  lost: string[];
};

/** What the merchant should agree to before a value, option or row goes. */
export function removalEffects(before: EditorState, after: EditorState): RemovalEffects {
  const now = listedRows(before);
  const next = listedRows(after);
  const usedNext = usedOptions(after);
  const moving = next.flatMap((row) => {
    const old = row.productId ? now.find((item) => item.id === row.id) : undefined;
    const moved = old && usedNext.some(({ id }) => old.choice[id] !== undefined && old.choice[id] !== row.choice[id]);
    const product = moved && after.saved.find((item) => item.productId === row.productId);
    return product ? [{ productId: product.productId, name: product.name, label: rowLabel(after, row) }] : [];
  });
  const shown = new Set(next.map((row) => row.id));
  const taken = new Set(next.map((row) => choiceKey(after, row.choice)));
  const present = new Map(after.rows.map((row) => [row.id, row]));
  const lost = now.filter((row) => {
    if (!row.typed || row.productId || shown.has(row.id)) return false;
    const still = present.get(row.id);
    return !still || taken.has(choiceKey(after, still.choice));
  });
  return { leaving: newlyLeaving(before, after), moving, lost: lost.map((row) => rowLabel(before, row)) };
}

/** NaN for anything but a plain number, so the schema rejects it. */
const readNumber = (text: string) => (/^(\d+(\.\d*)?|\.\d+)$/.test(text.trim()) ? Number(text) : Number.NaN);

export function buildPayload(state: EditorState): VariantGroupInput {
  const options = usedOptions(state);
  return {
    baseProductId: state.baseProductId,
    name: state.name.trim(),
    options: state.options.map((option) => ({ name: option.name.trim(), values: option.values.map((value) => value.text.trim()) })),
    variants: listedRows(state).map((row) => {
      const texts = chosenValues(state, row.choice);
      return {
        productId: row.productId,
        values: Object.fromEntries(options.map((option, index) => [option.name.trim(), texts[index]])),
        sku: row.sku.trim(),
        price: readNumber(row.price),
        compareAtPrice: row.compareAtPrice.trim() ? readNumber(row.compareAtPrice) : null,
        // The server ignores the stock of saved products, which can be below zero.
        stock: row.productId ? Math.max(0, Number(row.stock)) : readNumber(row.stock),
      };
    }),
    expected: state.saved.map(({ productId, sku, price, compareAtPrice }) => ({ productId, sku, price, compareAtPrice })),
  };
}

/** Checks everything the API checks, and says which field each problem belongs to. */
export function validateEditor(state: EditorState): EditorErrors | null {
  const errors: EditorErrors = { options: {}, rows: {} };
  const rows = listedRows(state);
  const atOption = (id: string) => (errors.options[id] ??= { valueIds: [] });
  const unplaced: string[] = [];

  const result = variantGroupInputSchema.safeParse(buildPayload(state));
  for (const { path, message } of result.success ? [] : result.error.issues) {
    const [part, index, field, position] = path as [string, number, string, number];
    if (part === "name") errors.name = message;
    else if (part === "options" && index !== undefined) {
      const option = state.options[index];
      if (field === "name") atOption(option.id).name ??= message;
      else {
        atOption(option.id).values ??= message;
        if (position !== undefined) atOption(option.id).valueIds.push(option.values[position].id);
      }
    } else if (part === "variants" && ["sku", "price", "compareAtPrice", "stock"].includes(field)) {
      (errors.rows[rows[index].id] ??= {})[field as RowField] ??= message;
    } else unplaced.push(message);
  }

  // The schema looks for repeats only once the rest is right, and not at which field.
  for (const [index, option] of state.options.entries()) {
    if (option.name.trim() && state.options.slice(0, index).some((other) => same(other.name, option.name))) {
      atOption(option.id).name ??= "Two options have the same name.";
    }
    const texts = option.values.map((value) => value.text.trim());
    const repeated = option.values.filter((_, position) => texts[position] && texts.indexOf(texts[position]) < position);
    if (repeated.length) {
      atOption(option.id).values ??= "An option has the same value twice.";
      atOption(option.id).valueIds.push(...repeated.map((value) => value.id).filter((id) => !atOption(option.id).valueIds.includes(id)));
    }
    if (option.draft.trim()) atOption(option.id).draft = "Add this value or clear it before saving.";
  }
  const skuCounts = new Map<string, number>();
  for (const row of rows) {
    const sku = row.sku.trim().toLowerCase();
    skuCounts.set(sku, (skuCounts.get(sku) ?? 0) + 1);
  }
  for (const row of rows) {
    const sku = row.sku.trim().toLowerCase();
    if (sku && skuCounts.get(sku)! > 1) (errors.rows[row.id] ??= {}).sku ??= "Two variants have the same SKU.";
  }

  const placed = Boolean(errors.name) || Object.keys(errors.options).length > 0 || Object.keys(errors.rows).length > 0;
  // Repeats are also reported for the whole list; say so only when no field shows them.
  if (unplaced.length && (!placed || !rows.length || rows.length > MAX_VARIANTS)) errors.general = unplaced[0];
  return placed || errors.general ? errors : null;
}

function snapshot(state: EditorState) {
  return JSON.stringify([
    state.name,
    state.options.map((option) => [option.name, option.values.map((value) => value.text), option.draft]),
    listedRows(state).map((row) => [rowLabel(state, row), row.productId, row.sku, row.price, row.compareAtPrice, row.stock]),
  ]);
}

export const isChanged = (initial: EditorState, state: EditorState) => snapshot(initial) !== snapshot(state);
