"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { StoreImage } from "./store-image";
import type { StoreProduct } from "./store-types";
import { formatStorePrice } from "@/modules/storefront/pricing";
import { cardInStock, cardName, priceLabel, priceRange } from "@/modules/storefront/variants";
import s from "./marketplace.module.css";

export function savingsPercent(product: Pick<StoreProduct, "price" | "compareAtPrice" | "discountPercent">) {
  if (product.discountPercent) return product.discountPercent;
  if (!product.compareAtPrice || product.compareAtPrice <= product.price) return null;
  return Math.round(((product.compareAtPrice - product.price) / product.compareAtPrice) * 100) || null;
}

export function stockNote(product: StoreProduct) {
  if (!product.inStock) return "Out of stock";
  const threshold = product.lowStockThreshold ?? 5;
  if (product.onHand > 0 && product.onHand <= threshold) return `Only ${product.onHand} left`;
  return null;
}

/** For a link to something this page can also show itself. Opening it in a new tab still works. */
export function openHere(open: () => void) {
  return (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) return;
    event.preventDefault();
    open();
  };
}

/** The live price, the old one next to it when there is a saving, and how much is left. */
export function ProductPrice({ product, size }: { product: StoreProduct; size?: "lg" }) {
  const { min, max } = priceRange(product);
  const inStock = cardInStock(product);
  // "Only 3 left" is true of one variant, not of every size and colour on the card.
  const note = product.group && inStock ? null : stockNote(product);
  return (
    <>
      <div className={s.price} data-size={size}>
        {priceLabel(product)}
        {min === max && product.compareAtPrice && product.compareAtPrice > product.price ? <del>{formatStorePrice(product.compareAtPrice)}</del> : null}
      </div>
      <div className={s.saving} data-tone={!inStock ? "muted" : note ? "warn" : undefined}>{note ?? ""}</div>
    </>
  );
}

/** Adds to the cart, changes how many are in it, or opens the options. */
export function ProductBuy({ product, quantity, onAdd, onDecrease, size }: { product: StoreProduct; quantity: number; onAdd: () => void; onDecrease: () => void; size?: "lg" }) {
  if (product.group) {
    const inStock = cardInStock(product);
    return (
      <button type="button" className={s.add} data-size={size} disabled={!inStock} aria-label={inStock ? `Choose options for ${cardName(product)}` : undefined} onClick={onAdd}>
        {inStock ? "Choose options" : "Sold out"}
      </button>
    );
  }
  return quantity > 0 ? (
    <div className={s.stepper} data-size={size}>
      <button type="button" aria-label={`Decrease ${product.name}`} onClick={onDecrease}><Minus size={15} /></button>
      <span aria-live="polite">{quantity} in cart</span>
      <button type="button" disabled={quantity >= product.onHand} aria-label={`Increase ${product.name}`} onClick={onAdd}><Plus size={15} /></button>
    </div>
  ) : (
    <button type="button" className={s.add} data-size={size} disabled={!product.inStock} onClick={onAdd}>
      {product.inStock ? <><Plus size={15} />Add to cart</> : "Sold out"}
    </button>
  );
}

export function ProductTile({
  product,
  quantity,
  onOpen,
  onAdd,
  onDecrease,
  href,
  wide = false,
  tall = false,
  sizes = wide ? "(max-width: 899px) 42vw, 580px" : "(max-width: 599px) 46vw, (max-width: 899px) 30vw, 240px",
  preload,
}: {
  product: StoreProduct;
  quantity: number;
  onOpen: () => void;
  onAdd: () => void;
  onDecrease: () => void;
  href?: string;
  /** The photo beside the details, for a product that has the row to itself. */
  wide?: boolean;
  /** One large photo with the details on it. */
  tall?: boolean;
  /** How wide the photo is drawn, when the tile is not in the usual grid or row. */
  sizes?: string;
  preload?: boolean;
}) {
  const name = cardName(product);
  const { min, max } = priceRange(product);
  // True of one variant, not of every size and colour on the card.
  const off = min < max ? null : savingsPercent(product);
  const open = openHere(onOpen);
  return (
    <article className={s.product} data-soldout={!cardInStock(product) || undefined} data-wide={wide || undefined} data-tall={tall || undefined}>
      <a className={s.productImage} href={href ?? "#"} data-opens-here="" onClick={open} aria-label={`View ${name}`}>
        <StoreImage src={product.imageUrls[0]} alt={name} sizes={sizes} preload={preload} />
        {off ? <span className={s.offTag}>{off}% off</span> : null}
        {product.bestSeller ? <span className={s.label}>Best seller</span> : null}
      </a>
      <div className={s.productBody}>
        <a className={s.productName} href={href ?? "#"} data-opens-here="" onClick={open}>{name}</a>
        <ProductPrice product={product} />
        <ProductBuy product={product} quantity={quantity} onAdd={onAdd} onDecrease={onDecrease} />
      </div>
    </article>
  );
}

const SHORT_ROW_SIZES = {
  2: "(max-width: 599px) 46vw, (max-width: 899px) 48vw, 300px",
  3: "(max-width: 599px) 45vw, (max-width: 899px) 32vw, 460px",
};

/** A row of products that always fills its width: up to 3 share it, more become a rail. */
export function ProductRow({ label, items, card }: { label: string; items: StoreProduct[]; card: (product: StoreProduct, options?: { wide?: boolean; sizes?: string }) => ReactNode }) {
  if (items.length > 3) return <Rail label={label}>{items.map((item) => card(item))}</Rail>;
  return (
    <div className={s.productRow} data-count={items.length}>
      {items.map((item) => card(item, items.length === 1 ? { wide: true } : { sizes: SHORT_ROW_SIZES[items.length as 2 | 3] }))}
    </div>
  );
}

export function Rail({ label, children, wide, tall }: { label: string; children: ReactNode; wide?: boolean; /** Large cards, from edge to edge of the screen. */ tall?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const [left, right] = [el.scrollLeft > 4, el.scrollLeft + el.clientWidth < el.scrollWidth - 4];
    setEdges((current) => (current.left === left && current.right === right ? current : { left, right }));
  }, []);
  // More or fewer cards leave the row itself as wide as it was.
  useEffect(measure, [measure, children]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);
  const scroll = (direction: 1 | -1) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: direction * el.clientWidth * 0.85, behavior: "smooth" });
  };
  return (
    <div className={s.railWrap} data-tall={tall || undefined}>
      <div ref={ref} className={s.rail} data-wide={wide || undefined} role="region" aria-label={label} tabIndex={0} onScroll={measure}>
        {children}
      </div>
      {edges.left ? <button type="button" className={s.railNav} data-side="left" aria-label={`Scroll ${label} left`} onClick={() => scroll(-1)}><ChevronLeft size={18} /></button> : null}
      {edges.right ? <button type="button" className={s.railNav} data-side="right" aria-label={`Scroll ${label} right`} onClick={() => scroll(1)}><ChevronRight size={18} /></button> : null}
    </div>
  );
}

const TALL_SIZES = "(max-width: 705px) 240px, (max-width: 1529px) 34vw, 520px";

/** Featured products as large cards to swipe. One would leave the row half empty, so that one is the wide card. */
export function TallCards({ label, items, card }: { label: string; items: StoreProduct[]; card: (product: StoreProduct, options?: { wide?: boolean; tall?: boolean; sizes?: string }) => ReactNode }) {
  if (items.length < 2) return <ProductRow label={label} items={items} card={card} />;
  return <Rail label={label} tall>{items.map((item) => card(item, { tall: true, sizes: items.length === 2 ? "(max-width: 519px) 240px, 50vw" : TALL_SIZES }))}</Rail>;
}
