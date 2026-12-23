"use client";

import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { StoreGroup, StoreProduct, StoreVariant } from "./store-types";
import { readableAccent } from "@/modules/storefront/config";
import { choiceNote, hasVariants, nearestVariant, optionState, variantLabel } from "@/modules/storefront/variants";
import s from "./marketplace.module.css";

/** Native radios, so the browser handles arrow keys and gives each option one tab stop. */
export function VariantPicker({ group, value, onChange }: { group: StoreGroup; value: Record<string, string>; onChange: (variant: StoreVariant) => void }) {
  const id = useId();
  const [note, setNote] = useState("");
  const picks = group.options.map((option, index) => {
    const labelId = `${id}-${index}`;
    return (
      <div key={option.name} className={s.variantOption} role="radiogroup" aria-labelledby={labelId}>
        <p id={labelId} className={s.variantName}>{option.name}: <strong>{value[option.name]}</strong></p>
        <div className={s.variantValues}>
          {optionState(group, value, option.name).map((state) => {
            const next = nearestVariant(group, { ...value, [option.name]: state.value }, option.name);
            const hint = !next ? "not available" : !state.exists ? "changes your other choices" : !state.inStock ? "sold out" : null;
            return (
              <label key={state.value} className={s.variantValue} data-state={!state.exists ? "other" : !state.inStock ? "soldout" : undefined}>
                <input type="radio" name={labelId} value={state.value} checked={value[option.name] === state.value} disabled={!next} onChange={() => {
                  if (!next) return;
                  setNote(choiceNote(group, value, next, option.name));
                  onChange(next);
                }} />
                <span>{state.value}</span>
                {hint ? <span className="sr-only">, {hint}</span> : null}
              </label>
            );
          })}
        </div>
      </div>
    );
  });
  return <>{picks}{group.options.length > 1 ? <p role="status" className={s.variantNote}>{note}</p> : null}</>;
}

/** "missing": the store no longer has the product, so trying again would not help. */
export type OptionsFailure = "missing" | "error";

export function chosenVariant(product: StoreProduct) {
  return hasVariants(product) ? product.group.variants.find((variant) => variant.id === product.id) : undefined;
}

/** "M / Red" for the variant on the page; empty for a product without options. */
export function chosenLabel(product: StoreProduct) {
  const variant = chosenVariant(product);
  return variant && hasVariants(product) ? variantLabel(product.group, variant) : "";
}

/** The picker on a product page. A card from a list has no options yet, so this also covers loading them. */
export function ProductOptions({ product, accent, failure, onRetry, onChange }: {
  product: StoreProduct;
  accent: string;
  failure: OptionsFailure | null;
  onRetry: () => void;
  onChange: (variant: StoreVariant) => void;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const loaded = hasVariants(product);
  // "Try again" goes away while it works, so focus waits here and then moves on to what replaced it.
  useEffect(() => {
    const element = slot.current;
    if (!element || document.activeElement !== element) return;
    element.querySelector<HTMLElement>(loaded ? "input:checked" : "button")?.focus({ preventScroll: true });
  }, [loaded, failure]);
  if (!product.group) return null;
  const rows = product.group.optionCount;
  const held = { minHeight: rows * 72 + (rows - 1) * 14 };
  return (
    <div ref={slot} tabIndex={-1} className={s.variants} style={{ "--variant-ink": readableAccent(accent) } as CSSProperties}>
      {hasVariants(product) ? (
        <VariantPicker group={product.group} value={chosenVariant(product)?.values ?? {}} onChange={onChange} />
      ) : failure === "missing" ? (
        <div role="alert" className={s.variantError} style={held}><p>This product is no longer available.</p></div>
      ) : failure ? (
        <div role="alert" className={s.variantError} style={held}>
          <p>Couldn&apos;t load the options. Check your connection and try again.</p>
          <button type="button" onClick={() => { slot.current?.focus({ preventScroll: true }); onRetry(); }}>Try again</button>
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
      {!loaded && rows > 1 ? <span className={s.variantNote} aria-hidden /> : null}
    </div>
  );
}
