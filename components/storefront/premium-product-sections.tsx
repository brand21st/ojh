"use client";

import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SECTION_LABELS } from "@/modules/storefront/layout/schema";
import { cardName, priceLabel } from "@/modules/storefront/variants";
import market from "./marketplace.module.css";
import { ProductBuy, ProductPrice } from "./marketplace-tile";
import type { LookPoint, Photo, ProductActions, Spotlight } from "./premium-content";
import { EmptySection, titleFit, useWorking } from "./premium-pieces";
import s from "./premium.module.css";
import { StoreImage } from "./store-image";
import { useLoop } from "./store-motion";
import { Action, SectionHead } from "./store-sections";

/** The premium sections that sell products. */

/* ---------- Spotlight ---------- */

export function ProductSpotlight({ id, spotlight, actions, first = false }: { id: string; spotlight: Spotlight | null; actions: ProductActions; /** Nothing above it has photos, so this one loads first. */ first?: boolean }) {
  const { working: [photo], fail } = useWorking(spotlight?.photos ?? []);
  if (!spotlight) return <EmptySection label={SECTION_LABELS.product_spotlight.label} hint="Choose a product and this will show in your store." />;
  const { product, title, body } = spotlight;
  const name = cardName(product);
  const link = actions.link(product);
  return (
    <section id={`section-${id}`} className={`${market.section} ${s.photos}`} aria-labelledby={`spotlight-${id}`}>
      <div className={s.spotlight} data-plain={photo ? undefined : ""}>
        {photo ? (
          <Action to={link} className={s.spotlightPhoto} data-reveal="photo" aria-label={`View ${name}`}>
            <StoreImage key={photo.url} src={photo.url} alt={photo.alt} sizes="(max-width: 759px) 94vw, 50vw" preload={first} onFail={() => fail(photo.url)} />
          </Action>
        ) : null}
        <div className={s.spotlightCopy}>
          <h2 id={`spotlight-${id}`} className={s.heroTitle} data-reveal="" {...titleFit(title || name)}>{title || name}</h2>
          {body ? <p className={s.spotlightText} data-reveal="">{body}</p> : null}
          <div className={s.sale}>
            <Action to={link} className={s.saleName}>{title ? name : "View details"}</Action>
            <ProductPrice product={product} size="lg" />
          </div>
          <div className={s.spotlightBuy}><ProductBuy product={product} quantity={actions.quantity(product)} onAdd={() => actions.onAdd(product)} onDecrease={() => actions.onDecrease(product)} size="lg" /></div>
        </div>
      </div>
    </section>
  );
}

/* ---------- Shop the look ---------- */

/** Where a point goes on the photo. Its button stays whole at the edges. */
export function lookPointStyle({ x, y }: { x: number; y: number }): CSSProperties {
  return { left: `clamp(22px, ${x}%, 100% - 22px)`, top: `clamp(22px, ${y}%, 100% - 22px)` };
}

/**
 * The photo in the one shape and crop it has on every screen, which points are a percentage of.
 * For the store and for the editor, which gives points `lookPointClass` and lookPointStyle().
 */
export function LookPhoto({ photo, sizes, preload, onFail, pulse = false, reveal = false, children }: { photo: Photo; sizes: string; preload?: boolean; onFail?: () => void; /** The points send out a ring, twice. */ pulse?: boolean; reveal?: boolean; children: ReactNode }) {
  return (
    <div className={s.look} data-pulse={pulse ? "" : undefined} data-reveal={reveal ? "photo" : undefined}>
      <StoreImage src={photo.url} alt={photo.alt} sizes={sizes} preload={preload} onFail={onFail} />
      {children}
    </div>
  );
}
export const lookPointClass = s.lookPoint;

type LookProps = { id: string; title: string; photo: Photo; points: LookPoint[]; actions: ProductActions; /** Nothing above it has photos, so this one loads first. */ first?: boolean };

export function ShopLook(props: LookProps) {
  const { working, fail } = useWorking([props.photo]);
  if (!props.points.length || !working.length) return <EmptySection label={SECTION_LABELS.shop_look.label} hint="Add a photo, and a point with a product on it." />;
  return <Look {...props} onPhotoFail={() => fail(props.photo.url)} />;
}

/** On its own, because useLoop needs the section to be there from the start. */
function Look({ id, title, photo, points, actions, first = false, onPhotoFail }: LookProps & { onPhotoFail: () => void }) {
  const section = useRef<HTMLElement>(null);
  // Two short pulses each time it comes on screen, so there is nothing to pause.
  const { moving } = useLoop(section);
  const [opened, setOpened] = useState<number | null>(null);
  const chosen = opened !== null && opened < points.length;
  const open = chosen ? opened : 0;
  const { product } = points[open];
  const name = cardName(product);
  const link = actions.link(product);
  return (
    <section ref={section} id={`section-${id}`} className={`${market.section} ${s.photos}`} aria-label={title ? undefined : "Shop the look"} aria-labelledby={title ? `look-${id}` : undefined}>
      <SectionHead id={`look-${id}`} title={title} />
      <div className={s.lookRow}>
        <LookPhoto photo={photo} sizes="(max-width: 759px) 94vw, 60vw" preload={first} onFail={onPhotoFail} pulse={moving} reveal>
          {points.map((point, index) => (
            <button key={index} type="button" className={lookPointClass} style={lookPointStyle(point)} aria-label={cardName(point.product)} aria-pressed={index === open} onClick={() => setOpened(index)} />
          ))}
        </LookPhoto>
        <p className="sr-only" role="status">{chosen ? `${name}, ${priceLabel(product)}` : ""}</p>
        <div className={s.lookCard}>
          <Action key={open} to={link} className={s.lookThumb} data-opened={opened === null ? undefined : ""} aria-label={`View ${name}`}><StoreImage src={product.imageUrls[0]} alt="" sizes="104px" /></Action>
          <div className={s.sale}>
            <Action to={link} className={s.saleName}>{name}</Action>
            <ProductPrice product={product} />
            <ProductBuy product={product} quantity={actions.quantity(product)} onAdd={() => actions.onAdd(product)} onDecrease={() => actions.onDecrease(product)} />
          </div>
        </div>
      </div>
    </section>
  );
}
