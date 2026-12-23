"use client";

import { useId, type CSSProperties } from "react";
import type { StoreGroup, StoreProduct, StoreVariant } from "./store-types";
import { readableAccent } from "@/modules/storefront/config";
import { hasVariants, nearestVariant, optionState, variantLabel } from "@/modules/storefront/variants";
import s from "./marketplace.module.css";

/** Native radios, so the browser handles arrow keys and gives each option one tab stop. */
export function VariantPicker({ group, value, onChange }: { group: StoreGroup; value: Record<string, string>; onChange: (variant: StoreVariant) => void }) {
  const id = useId();
  return group.options.map((option, index) => {
    const labelId = `${id}-${index}`;
    return (
      <div key={option.name} className={s.variantOption} role="radiogroup" aria-labelledby={labelId}>
        <p id={labelId} className={s.variantName}>{option.name}: <strong>{value[option.name]}</strong></p>
        <div className={s.variantValues}>
          {optionState(group, value, option.name).map((state) => {
            const next = nearestVariant(group, { ...value, [option.name]: state.value }, option.name);
            const note = !next ? "not available" : !state.exists ? "changes your other choices" : !state.inStock ? "sold out" : null;
            return (
              <label key={state.value} className={s.variantValue} data-state={!state.exists ? "other" : !state.inStock ? "soldout" : undefined}>
                <input type="radio" name={labelId} value={state.value} checked={value[option.name] === state.value} disabled={!next} onChange={() => next && onChange(next)} />
                <span>{state.value}</span>
                {note ? <span className="sr-only">, {note}</span> : null}
              </label>
            );
          })}
        </div>
      </div>
    );
  });
}

/** Rows to hold open while the options load. New variants are named "Tee - M / Red", which gives the count away. */
function expectedRows(product: StoreProduct) {
  const prefix = `${product.group?.name} - `;
  return product.name.startsWith(prefix) ? Math.min(3, product.name.slice(prefix.length).split(" / ").length) : 1;
}

export function chosenVariant(product: StoreProduct) {
  return hasVariants(product) ? product.group.variants.find((variant) => variant.id === product.id) : undefined;
}

/** "M / Red" for the variant on the page; empty for a product without options. */
export function chosenLabel(product: StoreProduct) {
  const variant = chosenVariant(product);
  return variant && hasVariants(product) ? variantLabel(product.group, variant) : "";
}

/** The picker on a product page. A card from a list has no options yet, so this also covers loading them. */
export function ProductOptions({ product, accent, failed, onRetry, onChange }: {
  product: StoreProduct;
  accent: string;
  failed: boolean;
  onRetry: () => void;
  onChange: (variant: StoreVariant) => void;
}) {
  if (!product.group) return null;
  const rows = expectedRows(product);
  return (
    <div className={s.variants} style={{ "--variant-ink": readableAccent(accent) } as CSSProperties}>
      {hasVariants(product) ? (
        <VariantPicker group={product.group} value={chosenVariant(product)?.values ?? {}} onChange={onChange} />
      ) : failed ? (
        <div role="alert" className={s.variantError} style={{ minHeight: rows * 72 + (rows - 1) * 14 }}>
          <p>Couldn&apos;t load the options. Check your connection and try again.</p>
          <button type="button" onClick={onRetry}>Try again</button>
        </div>
      ) : (
        <div role="status" className={s.variantRows}>
          <span className="sr-only">Loading options</span>
          {Array.from({ length: rows }, (_, row) => (
            <div key={row} className={s.variantOption} aria-hidden>
              <p className={s.variantName}><span className={s.variantBlank} /></p>
              <div className={s.variantValues}><span className={s.variantBlank} /><span className={s.variantBlank} /><span className={s.variantBlank} /></div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
