"use client";

import { useEffect, useState, type ReactNode } from "react";
import { MIN_STRIP_PHOTOS, MIN_TILES } from "@/components/storefront/premium-photo-sections";
import { festiveWords, MIN_STEPS } from "@/components/storefront/premium-story-sections";
import { Input } from "@/components/ui/input";
import { completeSteps, completeTiles, FESTIVE_TEXT } from "@/modules/storefront/layout/premium";
import { PREMIUM_ROW_LIMITS as ROWS, SECTION_TEXT_LIMITS as LIMIT, type LayoutSection, type SectionType } from "@/modules/storefront/layout/schema";
import { PhotoField, STORE_LINK_HINT, StoreLinkField, type UploadImage } from "./page-section-editors";
import { AreaField, Choice, Field, TextField } from "./parts";
import { OneProductPicker } from "./product-picker";
import { editRow, rowKey } from "./row-identity";
import { RowList } from "./row-list";

/** Settings forms for the premium sections. Shop the look has its own file. */

export type PremiumFormProps<T extends SectionType> = {
  id: string;
  uploadKey: string;
  settings: LayoutSection<T>["settings"];
  /** Gives the change to make to the current settings, because an upload can finish after other edits. */
  change: (edit: (current: LayoutSection<T>["settings"]) => Partial<LayoutSection<T>["settings"]>) => void;
  onUploadImage: UploadImage;
};

/** Why shoppers don't see something yet. */
export const Missing = ({ children }: { children: ReactNode }) => <p className="text-xs text-amber-700 dark:text-amber-300">{children}</p>;
export const Note = ({ children }: { children: ReactNode }) => <p className="text-xs text-muted">{children}</p>;

const ALT_HINT = "Read aloud to shoppers who can’t see the photo.";
const filled = (value: string) => value.trim() !== "";
const more = (count: number, noun: string) => `${count} more ${noun}${count === 1 ? "" : "s"}`;

/** A photo, and once it is there its description. */
export function DescribedPhoto({ id, label = "Photo", hint = "PNG, JPG or WebP.", removable, uploadKey, url, alt, altHint = ALT_HINT, onUploadImage, onUrl, onAlt }: {
  id: string;
  label?: string;
  hint?: string;
  removable?: boolean;
  uploadKey: string;
  url: string;
  alt: string;
  altHint?: string;
  onUploadImage: UploadImage;
  onUrl: (url: string) => void;
  onAlt: (alt: string) => void;
}) {
  return (
    <>
      <PhotoField id={`${id}-photo`} label={label} removable={removable} uploadKey={uploadKey} hint={hint} url={url} alt={alt} onUploadImage={onUploadImage} onChange={onUrl} />
      {url ? <TextField id={`${id}-alt`} label={`${label} description`} value={alt} max={LIMIT.imageAlt} placeholder="Red silk saree with a gold border" hint={altHint} onChange={onAlt} /> : null}
    </>
  );
}

type PhotoRow = { url: string; alt: string };

/** Photos in a row each. `children` are more fields for one of them. */
function PhotoRows<Row extends PhotoRow>({ id, uploadKey, hint, rows, max, blank, onRows, onUploadImage, children }: {
  id: string;
  uploadKey: string;
  hint: string;
  rows: Row[];
  max: number;
  blank: () => Row;
  onRows: (edit: (rows: Row[]) => Row[]) => void;
  onUploadImage: UploadImage;
  children?: (row: Row, index: number, edit: (patch: Partial<Row>) => void) => ReactNode;
}) {
  return (
    <RowList id={id} title="Your photos" noun="photo" hint={hint} rows={rows} max={max} blank={blank} onRows={onRows}>
      {(row, index) => {
        const key = rowKey(row);
        const edit = (patch: Partial<Row>) => onRows((current) => editRow(current, key, patch));
        return (
          <>
            <DescribedPhoto id={`${id}-${index}`} label={`Photo ${index + 1}`} removable={false} uploadKey={`${uploadKey}:${key}`} url={row.url} alt={row.alt} onUploadImage={onUploadImage}
              onUrl={(url) => edit({ url } as Partial<Row>)} onAlt={(alt) => edit({ alt } as Partial<Row>)} />
            {children?.(row, index, edit)}
          </>
        );
      }}
    </RowList>
  );
}

export function HeroPhotosForm({ id, uploadKey, settings: { photos, style }, change, onUploadImage }: PremiumFormProps<"hero">) {
  return (
    <>
      <PhotoRows id={`${id}-photos`} uploadKey={uploadKey} rows={photos} max={ROWS.heroPhotos} blank={() => ({ url: "", alt: "" })} onRows={(edit) => change((now) => ({ photos: edit(now.photos) }))} onUploadImage={onUploadImage}
        hint={style === "duo" ? "The first two show on computers. Phones show the first one." : "They change one after another."} />
      {photos.some((photo) => filled(photo.url)) ? null : <Note>Shoppers see your product photos until you add your own.</Note>}
    </>
  );
}

export function PhotoStripForm({ id, uploadKey, settings: { title, photos }, change, onUploadImage }: PremiumFormProps<"photo_strip">) {
  const count = photos.filter((photo) => filled(photo.url)).length;
  return (
    <>
      <TextField id={`${id}-title`} label="Heading" value={title} max={LIMIT.heading} placeholder="Seen in our shop" hint="Leave empty to hide the heading." onChange={(value) => change(() => ({ title: value }))} />
      <PhotoRows id={`${id}-photos`} uploadKey={uploadKey} rows={photos} max={ROWS.stripPhotos} blank={() => ({ url: "", alt: "", href: "" })} onRows={(edit) => change((now) => ({ photos: edit(now.photos) }))} onUploadImage={onUploadImage}
        hint={`Add ${MIN_STRIP_PHOTOS} or more.`}>
        {(row, index, edit) => <StoreLinkField id={`${id}-photos-${index}-link`} label={`Photo ${index + 1} link (optional)`} value={row.href} placeholder="/category/sarees" onChange={(href) => edit({ href })} />}
      </PhotoRows>
      {!count ? <Note>Shoppers see your product photos until you add your own.</Note>
        : count < MIN_STRIP_PHOTOS ? <Missing>Add {more(MIN_STRIP_PHOTOS - count, "photo")} to show this section.</Missing> : null}
    </>
  );
}

export function ScrollingWordsForm({ id, settings: { words }, change }: PremiumFormProps<"scrolling_words">) {
  return (
    <>
      <RowList id={`${id}-words`} title="Your words" noun="word" hint="Short words or phrases, like Handloom or Made in Kochi." rows={words} max={ROWS.words} blank={() => ""} onRows={(edit) => change((now) => ({ words: edit(now.words) }))}>
        {(word, index) => (
          <TextField id={`${id}-word${index}`} label={`Word or phrase ${index + 1}`} value={word} max={LIMIT.word} onChange={(value) => change((now) => ({ words: now.words.map((one, i) => (i === index ? value : one)) }))} />
        )}
      </RowList>
      {words.some(filled) ? null : <Note>Shoppers see your category names until you add your own words. That needs at least 2 categories.</Note>}
    </>
  );
}

export function TileMosaicForm({ id, uploadKey, settings: { title, tiles }, change, onUploadImage }: PremiumFormProps<"tile_mosaic">) {
  const count = completeTiles(tiles).length;
  return (
    <>
      <TextField id={`${id}-title`} label="Heading" value={title} max={LIMIT.heading} placeholder="Shop by occasion" hint="Leave empty to hide the heading." onChange={(value) => change(() => ({ title: value }))} />
      <RowList id={`${id}-tiles`} title="Your tiles" noun="tile" rows={tiles} max={ROWS.tiles} blank={() => ({ imageUrl: "", imageAlt: "", label: "", href: "" })} onRows={(edit) => change((now) => ({ tiles: edit(now.tiles) }))}>
        {(tile, index) => {
          const [n, key] = [index + 1, rowKey(tile)];
          const edit = (patch: Partial<typeof tile>) => change((now) => ({ tiles: editRow(now.tiles, key, patch) }));
          return (
            <>
              <DescribedPhoto id={`${id}-tile${index}`} label={`Tile ${n} photo`} uploadKey={`${uploadKey}:${key}`} url={tile.imageUrl} alt={tile.imageAlt} onUploadImage={onUploadImage} onUrl={(imageUrl) => edit({ imageUrl })} onAlt={(imageAlt) => edit({ imageAlt })} />
              <TextField id={`${id}-tile${index}-label`} label={`Tile ${n} label`} value={tile.label} max={LIMIT.photoLabel} placeholder="Wedding sarees" onChange={(label) => edit({ label })} />
              <StoreLinkField id={`${id}-tile${index}-link`} label={`Tile ${n} link (optional)`} value={tile.href} placeholder="/category/sarees" hint={index ? undefined : STORE_LINK_HINT} onChange={(href) => edit({ href })} />
              {completeTiles([tile]).length ? null : <Missing>Shoppers will see this tile once it has a photo and a label.</Missing>}
            </>
          );
        }}
      </RowList>
      {!count ? <Note>Shoppers see your categories, or your products, until you add your own tiles.</Note>
        : count < MIN_TILES ? <Missing>Add {more(MIN_TILES - count, "tile")} with a photo and a label to show this section.</Missing> : null}
    </>
  );
}

export function StoryStepsForm({ id, uploadKey, settings: { title, steps }, change, onUploadImage }: PremiumFormProps<"story_steps">) {
  const count = completeSteps(steps).length;
  return (
    <>
      <TextField id={`${id}-title`} label="Heading" value={title} max={LIMIT.heading} placeholder="How we make it" hint="Leave empty to hide the heading." onChange={(value) => change(() => ({ title: value }))} />
      <RowList id={`${id}-steps`} title="Your steps" noun="step" rows={steps} max={ROWS.steps} blank={() => ({ imageUrl: "", imageAlt: "", title: "", body: "" })} onRows={(edit) => change((now) => ({ steps: edit(now.steps) }))}>
        {(step, index) => {
          const [n, key] = [index + 1, rowKey(step)];
          const edit = (patch: Partial<typeof step>) => change((now) => ({ steps: editRow(now.steps, key, patch) }));
          return (
            <>
              <DescribedPhoto id={`${id}-step${index}`} label={`Step ${n} photo`} uploadKey={`${uploadKey}:${key}`} url={step.imageUrl} alt={step.imageAlt} onUploadImage={onUploadImage} onUrl={(imageUrl) => edit({ imageUrl })} onAlt={(imageAlt) => edit({ imageAlt })} />
              <TextField id={`${id}-step${index}-title`} label={`Step ${n} heading`} value={step.title} max={LIMIT.heading} placeholder="Woven by hand" onChange={(value) => edit({ title: value })} />
              <AreaField id={`${id}-step${index}-text`} label={`Step ${n} text (optional)`} value={step.body} max={LIMIT.stepText} onChange={(body) => edit({ body })} />
              {completeSteps([step]).length ? null : <Missing>Shoppers will see this step once it has a photo and a heading.</Missing>}
            </>
          );
        }}
      </RowList>
      {count < MIN_STEPS ? <Missing>{count ? `Add ${more(MIN_STEPS - count, "step")} with a photo and a heading` : `Add ${MIN_STEPS} steps with photos`} to show this section.</Missing> : null}
    </>
  );
}

export function BeforeAfterForm({ id, uploadKey, settings, change, onUploadImage }: PremiumFormProps<"before_after">) {
  const { beforeUrl, afterUrl } = settings;
  const need = [beforeUrl ? "" : "a before photo", afterUrl ? "" : "an after photo"].filter(Boolean).join(" and ");
  return (
    <>
      <Note>Use real photos of your own product.</Note>
      <TextField id={`${id}-title`} label="Heading" value={settings.title} max={LIMIT.heading} hint="Leave empty to hide the heading." onChange={(title) => change(() => ({ title }))} />
      <DescribedPhoto id={`${id}-before`} label="Before photo" uploadKey={`${uploadKey}:before`} url={beforeUrl} alt={settings.beforeAlt} onUploadImage={onUploadImage} onUrl={(url) => change(() => ({ beforeUrl: url }))} onAlt={(beforeAlt) => change(() => ({ beforeAlt }))} />
      <TextField id={`${id}-before-label`} label="Words on the before photo" value={settings.beforeLabel} max={LIMIT.photoLabel} placeholder="Before" onChange={(beforeLabel) => change(() => ({ beforeLabel }))} />
      <DescribedPhoto id={`${id}-after`} label="After photo" uploadKey={`${uploadKey}:after`} url={afterUrl} alt={settings.afterAlt} onUploadImage={onUploadImage} onUrl={(url) => change(() => ({ afterUrl: url }))} onAlt={(afterAlt) => change(() => ({ afterAlt }))} />
      <TextField id={`${id}-after-label`} label="Words on the after photo" value={settings.afterLabel} max={LIMIT.photoLabel} placeholder="After" onChange={(afterLabel) => change(() => ({ afterLabel }))} />
      {need ? <Missing>Add {need} to show this section.</Missing> : null}
    </>
  );
}

export function ProductSpotlightForm({ id, uploadKey, settings, change, onUploadImage }: PremiumFormProps<"product_spotlight">) {
  const { productId, title, body, imageUrl } = settings;
  const gone = !productId && settings.productRemoved;
  /** New words or a new photo are not about the product that is gone. */
  const edit = (patch: Partial<typeof settings>) => change(() => ({ ...patch, productRemoved: false }));
  return (
    <>
      <OneProductPicker id={`${id}-product`} label="Product" productId={productId} onChange={(next) => (next ? edit({ productId: next }) : change(() => ({ productId: null })))}
        goneNote="This product is not in your store now, so shoppers see another product here, without your heading, text and photo." />
      {gone ? (
        <Missing>{[title, body, imageUrl].some(filled) ? "The product you chose is gone, so your heading, text and photo are hidden. Choose a product, or edit the words or photo, to show them again." : "The product you chose is gone. Choose another one."}</Missing>
      ) : null}
      {productId ? null : <Note>Until you choose one, shoppers see your first featured product, or your newest product with a photo.</Note>}
      <TextField id={`${id}-title`} label="Heading" value={title} max={LIMIT.heading} hint="Leave empty to show the product’s name." onChange={(value) => edit({ title: value })} />
      <AreaField id={`${id}-text`} label="Text (optional)" value={body} max={LIMIT.spotlightText} placeholder="What makes this product special?" onChange={(value) => edit({ body: value })} />
      <DescribedPhoto id={id} uploadKey={uploadKey} hint="Without one, shoppers see the product’s own photo." url={imageUrl} alt={settings.imageAlt} onUploadImage={onUploadImage} onUrl={(url) => edit({ imageUrl: url })} onAlt={(imageAlt) => edit({ imageAlt })} />
    </>
  );
}

/** ISO → value for <input type="datetime-local"> in the merchant's timezone. */
function toLocalInput(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function CountdownForm({ id, settings, change }: Pick<PremiumFormProps<"countdown">, "id" | "settings" | "change">) {
  const { style, endsAt, eyebrow, title, ctaLabel } = settings;
  const set = (patch: Partial<typeof settings>) => change(() => patch);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const festive = style === "festive";
  const ended = Boolean(endsAt) && Date.parse(endsAt!) <= now;
  const seen = festiveWords(settings, false);
  /** The words a new countdown starts with promise a deadline or a limited offer, so the festive style leaves them out. */
  const instead = (typed: string, shown: string) => (!festive || ended || typed === shown ? undefined : !typed ? `Shoppers see “${shown}”.` : shown ? `Shoppers see “${shown}” instead of “${typed}”.` : `Shoppers don’t see “${typed}”. Write your own words here if you want a label.`);
  return (
    <>
      <Choice id={`${id}-cstyle`} label="Style" value={style} onChange={(value) => set({ style: value })} options={[{ value: "standard", label: "Standard timer" }, { value: "festive", label: "Festive: glowing colours and falling petals" }]} />
      <TextField id={`${id}-ce`} label="Small label" value={eyebrow} max={40} placeholder={festive ? "Diwali offers" : "Limited drop"} hint={instead(eyebrow, seen.eyebrow)} onChange={(value) => set({ eyebrow: value })} />
      <TextField id={`${id}-ct`} label="Heading" value={title} max={80} hint={instead(title, seen.title)} onChange={(value) => set({ title: value })} />
      <Field id={`${id}-cend`} label={festive ? "Ends at (optional)" : "Ends at"} hint={!festive ? "The section hides itself when the timer reaches zero." : endsAt ? `When it ends, the timer goes and shoppers see “${FESTIVE_TEXT.title}”.` : "Without a date, shoppers see your words and no timer."}>
        <Input id={`${id}-cend`} type="datetime-local" className="mt-1 min-w-0" value={endsAt ? toLocalInput(endsAt) : ""} onChange={(event) => set({ endsAt: event.target.value ? new Date(event.target.value).toISOString() : null, endsAtAuto: false })} />
      </Field>
      {festive && ended ? <Missing>This date has passed, so shoppers see “{FESTIVE_TEXT.title}” and not your words. Choose a new date, or clear it.</Missing> : null}
      <AreaField id={`${id}-cb`} label="Text" value={settings.body} max={160} placeholder={festive ? "Gift boxes packed and posted anywhere in India." : "Reserve the pieces before they disappear."} onChange={(body) => set({ body })} />
      <TextField id={`${id}-cl`} label="Button label" value={ctaLabel} max={30} hint={ctaLabel ? instead(ctaLabel, seen.ctaLabel) : undefined} onChange={(value) => set({ ctaLabel: value })} />
      <StoreLinkField id={`${id}-ch`} label="Button link" value={settings.ctaHref} placeholder="#all-products" onChange={(ctaHref) => set({ ctaHref })} />
      {!festive && !endsAt ? <Missing>Set an end time to show this section.</Missing> : null}
    </>
  );
}
