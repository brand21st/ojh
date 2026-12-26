"use client";

import Link from "next/link";
import { Plus, Star, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  MAX_MENU_LABEL,
  MAX_MENU_LINKS,
  MAX_PAGE_FEATURED,
  SECTION_LABELS,
  SECTION_TEXT_LIMITS,
  STORE_FONTS,
  type LayoutSection,
  type LayoutTokens,
  type MenuLink,
  type SectionType,
  type StoreLayout,
} from "@/modules/storefront/layout/schema";
import { isSampleReview } from "@/modules/storefront/layout/premium";
import { sectionDescription, type SectionContext } from "@/modules/storefront/layout/section-picks";
import { videoEmbed } from "@/modules/storefront/layout/video";
import { STORE_POLICY_SLUGS, STORE_POLICY_TITLES } from "@/modules/storefront/footer";
import { pagePath, pageSlugFromHref, type StorePageLink } from "@/modules/storefront/pages/content";
import { ContactDetailsForm, FaqForm, ImageTextForm, PhotoField, STORE_LINK_HINT, StoreLinkField, SwitchRow, type UploadImage } from "./page-section-editors";
import { ShopLookForm } from "./look-editor";
import { ACCENT_PRESETS, AreaField, Choice, Field, HEX_COLOR, TextField, selectClass, useHeldText } from "./parts";
import { BeforeAfterForm, CountdownForm, HeroPhotosForm, PhotoStripForm, ProductSpotlightForm, ScrollingWordsForm, StoryStepsForm, TileMosaicForm } from "./premium-section-editors";
import { ProductPicker, type PickedProduct } from "./product-picker";
import { editRow, rowKey } from "./row-identity";
import styles from "./store-builder.module.css";

export type EditorCategory = { id: string; name: string };

type Patch<T> = (next: T) => void;

/** Sections whose settings are easy to press on a phone. On a page all are. */
const LARGE_TARGETS: SectionType[] = ["hero", "featured_products", "countdown", "contact_details", "faq", "image_text", "photo_strip", "scrolling_words", "product_spotlight", "before_after", "shop_look", "tile_mosaic", "story_steps"];

export function SectionSettingsForm({
  section,
  context = "home",
  categories,
  featuredIds,
  featuredKnown,
  onSettings,
  onFeatured,
  onUploadImage,
  uploadScope = "home",
}: {
  section: LayoutSection;
  /** Pages have their own featured list and hero photo, and no covers or profile card. */
  context?: SectionContext;
  categories: EditorCategory[];
  featuredIds: string[];
  featuredKnown?: PickedProduct[];
  /** Gives a change to apply to the section's current settings, because an upload can finish after other edits. */
  onSettings: (change: (current: LayoutSection["settings"]) => LayoutSection["settings"]) => void;
  /** The store-wide list. Never called on a page. */
  onFeatured: (ids: string[]) => void;
  onUploadImage: UploadImage;
  /** The page being edited. Sections on different pages can share an id, and their uploads must stay apart. */
  uploadScope?: string;
}) {
  const key = `sec-${section.id}`;
  const uploadKey = `${uploadScope}:${section.id}`;
  const meta = SECTION_LABELS[section.type];
  const settings = section.settings as Record<string, unknown>;
  const set = (patch: Record<string, unknown>) => onSettings((current) => ({ ...current, ...patch }) as LayoutSection["settings"]);
  const change = (edit: (current: never) => object) => onSettings((current) => ({ ...current, ...edit(current as never) }) as LayoutSection["settings"]);
  const premium = { id: key, uploadKey, change, onUploadImage };
  const onPage = context === "page";
  const titleField = (fallback: string) => (
    <TextField id={`${key}-title`} label="Heading" value={String(settings.title ?? "")} max={SECTION_TEXT_LIMITS.heading} placeholder={fallback} onChange={(title) => set({ title })} hint="Leave empty to hide the heading." />
  );

  const displayField = (more: Array<{ value: string; label: string }> = []) => (
    <Choice id={`${key}-display`} label="Show as" value={String(settings.display ?? "rail")} onChange={(display) => set({ display })} options={[
      { value: "rail", label: "One swipeable row" },
      { value: "grid", label: "Grid (up to 6 products)" },
      ...more,
    ]} />
  );

  let body: React.ReactNode = null;
  switch (section.type) {
    case "profile_tabs":
      body = <p className="text-xs text-muted">Home, Shop, Categories and Contact tabs. Shop jumps to your products, Categories to your category section and Contact to your footer. Nothing to set up.</p>;
      break;
    case "hero": {
      const s = section.settings as LayoutSection<"hero">["settings"];
      const ownPhotos = !onPage && (s.style === "moving" || s.style === "duo");
      const styles = [
        { value: "covers" as const, label: "Covers (falls back to intro)" },
        { value: "intro" as const, label: "Branded intro with product photos" },
        { value: "split" as const, label: "Split: photo and text side by side" },
        { value: "statement" as const, label: "Statement: giant headline with photo" },
        { value: "profile" as const, label: "Profile: round logo, counts and bio, like Instagram" },
        { value: "moving" as const, label: "Moving photos: large photos that change" },
        { value: "duo" as const, label: "Two photos beside the text" },
      ].filter(({ value }) => !onPage || value === "intro" || value === "split" || value === "statement");
      body = (
        <>
          <Choice id={`${key}-style`} label="Style" value={styles.some(({ value }) => value === s.style) ? s.style : "intro"} onChange={(style) => set({ style })} options={styles} />
          {onPage ? (
            <PhotoField key={section.id} id={`${key}-photo`} uploadKey={uploadKey} hint="Without a photo, shoppers see your product photos." url={s.imageUrl} alt="Banner photo" onUploadImage={onUploadImage} onChange={(imageUrl) => set({ imageUrl })} />
          ) : ownPhotos ? <HeroPhotosForm {...premium} settings={s} /> : <p className="text-xs text-muted">Covers come from Cover Studio and keep their own schedule. <Link className="text-brand underline" href="/dashboard/store-builder/marketing?tab=covers">Manage covers</Link></p>}
          <TextField id={`${key}-ht`} label={ownPhotos ? "Headline" : "Intro headline"} value={s.title} max={SECTION_TEXT_LIMITS.heading} placeholder={onPage ? "Your page title" : "Your store name"} onChange={(title) => set({ title })} />
          <AreaField id={`${key}-hs`} label={ownPhotos ? "Text" : "Intro text"} value={s.subtitle} max={SECTION_TEXT_LIMITS.heroText} placeholder="Your SEO description" onChange={(subtitle) => set({ subtitle })} />
          <TextField id={`${key}-hc`} label="Button label" value={s.ctaLabel} max={SECTION_TEXT_LIMITS.buttonLabel} placeholder="Shop all products" onChange={(ctaLabel) => set({ ctaLabel })} />
        </>
      );
      break;
    }
    case "trust_badges": {
      const items = (section.settings as LayoutSection<"trust_badges">["settings"]).items;
      body = (
        <>
          <p className="text-xs text-muted">Leave empty to show automatic badges based on your catalog (India Post delivery, COD, prepaid, returns).</p>
          {items.map((item, index) => (
            <div key={index} className="grid gap-2 rounded-lg border border-border p-2">
              <div className="flex items-center justify-between"><span className="text-xs font-medium">Badge {index + 1}</span>
                <Button type="button" size="icon-xs" variant="ghost" aria-label={`Remove badge ${index + 1}`} onClick={() => set({ items: items.filter((_, i) => i !== index) })}><Trash2 /></Button></div>
              <TextField id={`${key}-b${index}t`} label="Title" value={item.title} max={40} onChange={(title) => set({ items: items.map((it, i) => (i === index ? { ...it, title } : it)) })} />
              <TextField id={`${key}-b${index}b`} label="Detail" value={item.body} max={80} onChange={(text) => set({ items: items.map((it, i) => (i === index ? { ...it, body: text } : it)) })} />
            </div>
          ))}
          {items.length < 4 ? <Button type="button" size="xs" variant="secondary" onClick={() => set({ items: [...items, { title: "Secure payments", body: "UPI, cards and COD" }] })}><Plus />Add badge</Button> : null}
        </>
      );
      break;
    }
    case "category_grid": {
      const s = section.settings as LayoutSection<"category_grid">["settings"];
      body = (
        <>
          <Choice id={`${key}-cstyle`} label="Layout" value={s.style} onChange={(style) => set({ style })} options={[
            { value: "tiles", label: "Tiles" },
            { value: "round", label: "Round circles (swipeable)" },
            { value: "mosaic", label: "Photo mosaic" },
            { value: "photo", label: "Photo grid with captions" },
            { value: "rows", label: "Product row per category" },
          ]} />
          <TextField id={`${key}-eyebrow`} label="Small label above the heading" value={s.eyebrow} max={40} placeholder="Curated for you" onChange={(eyebrow) => set({ eyebrow })} />
          {titleField("Shop by category")}
          {s.style === "rows" ? <p className="text-xs text-muted">Shows up to 4 categories, each with a banner tile and its products.</p> : null}
          <fieldset className="min-w-0">
            <legend className="text-xs font-medium">Categories</legend>
            <p className="text-xs text-muted">None selected shows all active categories (needs at least two).</p>
            <div className="mt-2 max-h-48 space-y-0.5 overflow-y-auto">
              {categories.map((category) => (
                <label key={category.id} className="flex min-h-9 items-center gap-2 rounded-md px-2 text-xs hover:bg-surface-soft">
                  <input type="checkbox" className="size-4 accent-brand" checked={s.categoryIds.includes(category.id)} disabled={!s.categoryIds.includes(category.id) && s.categoryIds.length >= 12}
                    onChange={(event) => set({ categoryIds: event.target.checked ? [...s.categoryIds, category.id] : s.categoryIds.filter((id) => id !== category.id) })} />
                  {category.name}
                </label>
              ))}
              {!categories.length ? <p className="text-xs text-muted">No categories yet. <Link className="text-brand underline" href="/dashboard/store-builder/products">Create collections</Link></p> : null}
            </div>
          </fieldset>
        </>
      );
      break;
    }
    case "featured_products": {
      const { productIds, autoFill } = (section as LayoutSection<"featured_products">).settings;
      body = (
        <>
          {titleField("Featured picks")}
          {displayField([{ value: "tall", label: "Tall cards to swipe" }])}
          {onPage ? (
            <>
              <p className="text-xs text-muted">Only this page uses this list. Your home page has its own.</p>
              <ProductPicker id={`${key}-picker`} label="Featured products" ids={productIds} max={MAX_PAGE_FEATURED} onChange={(ids) => set({ productIds: ids })} />
              {productIds.length >= MAX_PAGE_FEATURED ? <p role="status" className="text-xs text-muted">A page can show up to {MAX_PAGE_FEATURED} products. Remove one to add another.</p> : null}
            </>
          ) : <ProductPicker id={`${key}-picker`} label="Featured products (first 10 shown)" ids={featuredIds} max={24} known={featuredKnown} onChange={onFeatured} highlightFirst={10} />}
          <SwitchRow label="Show my newest products when I haven't picked any" checked={autoFill} onChange={(value) => set({ autoFill: value })} />
        </>
      );
      break;
    }
    case "collection": {
      const s = section.settings as LayoutSection<"collection">["settings"];
      body = (
        <>
          {titleField("Collection name")}
          <Field id={`${key}-cat`} label="Category">
            <select id={`${key}-cat`} className={selectClass} value={s.categoryId ?? ""} onChange={(event) => set({ categoryId: event.target.value || null })}>
              <option value="">Choose a category…</option>
              {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
            </select>
          </Field>
          <Field id={`${key}-limit`} label={`Products shown: ${s.limit}`}>
            <input id={`${key}-limit`} type="range" min={2} max={12} value={s.limit} className="mt-2 w-full accent-brand" onChange={(event) => set({ limit: Number(event.target.value) })} />
          </Field>
        </>
      );
      break;
    }
    case "promo_banner": {
      const s = section.settings as LayoutSection<"promo_banner">["settings"];
      body = (
        <>
          <TextField id={`${key}-pt`} label="Headline" value={s.title} max={80} onChange={(title) => set({ title })} />
          <AreaField id={`${key}-pb`} label="Text" value={s.body} max={200} placeholder="Flat 20% off on prepaid orders this week." onChange={(text) => set({ body: text })} />
          <TextField id={`${key}-pl`} label="Button label" value={s.ctaLabel} max={30} placeholder="Shop the sale" onChange={(ctaLabel) => set({ ctaLabel })} />
          <StoreLinkField id={`${key}-ph`} label="Button link" value={s.ctaHref} placeholder="#all-products or https://…" hint={STORE_LINK_HINT} onChange={(ctaHref) => set({ ctaHref })} />
          <StoreLinkField id={`${key}-pi`} label="Image URL (optional)" value={s.imageUrl} placeholder="https://…" onChange={(imageUrl) => set({ imageUrl })} />
          <Choice id={`${key}-tone`} label="Colour" value={s.tone} onChange={(tone) => set({ tone })} options={[{ value: "accent", label: "Accent" }, { value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} />
        </>
      );
      break;
    }
    case "video_shopping": {
      const s = section.settings as LayoutSection<"video_shopping">["settings"];
      body = (
        <>
          {titleField("Watch and shop")}
          <Choice id={`${key}-vlayout`} label="Layout" value={s.layout} onChange={(layout) => set({ layout })} options={[
            { value: "reels", label: "Reels: vertical videos with the product pinned below" },
            { value: "grid", label: "Grid: wide videos with product cards" },
          ]} />
          {s.layout === "reels" ? <p className="text-xs text-muted">YouTube Shorts links look best here. The first product you pick is pinned under each video.</p> : null}
          {s.videos.map((video, index) => {
            const invalid = Boolean(video.url) && !videoEmbed(video.url);
            const update = (patch: Partial<typeof video>) => set({ videos: s.videos.map((v, i) => (i === index ? { ...v, ...patch } : v)) });
            return (
              <div key={index} className="grid gap-2 rounded-lg border border-border p-2">
                <div className="flex items-center justify-between"><span className="text-xs font-medium">Video {index + 1}</span>
                  <Button type="button" size="icon-xs" variant="ghost" aria-label={`Remove video ${index + 1}`} onClick={() => set({ videos: s.videos.filter((_, i) => i !== index) })}><Trash2 /></Button></div>
                <div className="min-w-0">
                  <Label htmlFor={`${key}-v${index}`}>YouTube or Vimeo link</Label>
                  <Input id={`${key}-v${index}`} className="mt-1 min-w-0" type="url" value={video.url} maxLength={SECTION_TEXT_LIMITS.link} placeholder="https://youtu.be/…" aria-invalid={invalid || undefined} onChange={(event) => update({ url: event.target.value })} />
                  {invalid ? <p className="mt-1 text-xs text-red-600">Use a YouTube or Vimeo link.</p> : null}
                </div>
                <TextField id={`${key}-vc${index}`} label="Caption" value={video.caption} max={120} onChange={(caption) => update({ caption })} />
                <ProductPicker id={`${key}-vp${index}`} label="Shoppable products" ids={video.productIds} max={4} onChange={(productIds) => update({ productIds })} />
              </div>
            );
          })}
          {s.videos.length < 8 ? <Button type="button" size="xs" variant="secondary" onClick={() => set({ videos: [...s.videos, { url: "", caption: "", productIds: [] }] })}><Plus />Add video</Button> : null}
          <p className="text-xs text-muted">Videos load only when a shopper taps play, so they don’t slow your store down.</p>
        </>
      );
      break;
    }
    case "bundles":
      body = <>{titleField("Better together")}<p className="text-xs text-muted">Shows your published bundles. <Link className="text-brand underline" href="/dashboard/store-builder/products#bundles">Manage bundles</Link></p></>;
      break;
    case "upsell":
      body = <>{titleField("You may also like")}<p className="text-xs text-muted">Uses the upsell and cross-sell products you link on each product in Inventory.</p></>;
      break;
    case "best_sellers":
      body = <>{titleField("Best sellers")}{displayField()}<p className="text-xs text-muted">Filled automatically from your orders.</p></>;
      break;
    case "testimonials": {
      const s = section.settings as LayoutSection<"testimonials">["settings"];
      body = (
        <>
          {titleField("What customers say")}
          {s.items.map((item, index) => {
            const update = (patch: Partial<typeof item>) => set({ items: s.items.map((it, i) => (i === index ? { ...it, ...patch } : it)) });
            return (
              <div key={index} className="grid gap-2 rounded-lg border border-border p-2">
                <div className="flex items-center justify-between"><span className="text-xs font-medium">Review {index + 1}</span>
                  <Button type="button" size="icon-xs" variant="ghost" aria-label={`Remove review ${index + 1}`} onClick={() => set({ items: s.items.filter((_, i) => i !== index) })}><Trash2 /></Button></div>
                {isSampleReview(item) ? <p className="text-xs text-amber-700 dark:text-amber-300">This is sample text, so shoppers can&apos;t see it. Replace it with a real review.</p> : null}
                <TextField id={`${key}-tn${index}`} label="Customer name" value={item.name} max={60} onChange={(name) => update({ name })} />
                <TextField id={`${key}-tl${index}`} label="City (optional)" value={item.location} max={60} onChange={(location) => update({ location })} />
                <AreaField id={`${key}-tq${index}`} label="Review" value={item.quote} max={400} onChange={(quote) => update({ quote })} />
                <div role="radiogroup" aria-label="Rating" className="flex gap-1">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} type="button" role="radio" aria-checked={item.rating === n} aria-label={`${n} star${n === 1 ? "" : "s"}`} className="rounded p-0.5 text-amber-500 focus-visible:outline-2 focus-visible:outline-brand" onClick={() => update({ rating: n })}>
                      <Star className="size-4" fill={n <= item.rating ? "currentColor" : "none"} />
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
          {s.items.length < 12 ? <Button type="button" size="xs" variant="secondary" onClick={() => set({ items: [...s.items, { name: "", quote: "", rating: 5, location: "" }] })}><Plus />Add review</Button> : null}
          <p className="text-xs text-muted">Only publish genuine reviews from your customers.</p>
        </>
      );
      break;
    }
    case "rich_text": {
      const s = section.settings as LayoutSection<"rich_text">["settings"];
      body = (
        <>
          <TextField id={`${key}-rt`} label="Heading" value={s.title} max={80} placeholder="Our story" onChange={(title) => set({ title })} />
          <AreaField id={`${key}-rb`} label="Text" value={s.body} max={1500} rows={6} placeholder="Tell shoppers who you are and why they can trust you. Leave a blank line between paragraphs." onChange={(text) => set({ body: text })} />
        </>
      );
      break;
    }
    case "countdown":
      body = <CountdownForm {...premium} settings={(section as LayoutSection<"countdown">).settings} />;
      break;
    case "contact_details":
      body = <ContactDetailsForm id={key} settings={(section as LayoutSection<"contact_details">).settings} set={set} />;
      break;
    case "faq":
      body = <FaqForm id={key} settings={(section as LayoutSection<"faq">).settings} set={set} />;
      break;
    case "image_text":
      body = <ImageTextForm key={section.id} id={key} uploadKey={uploadKey} settings={(section as LayoutSection<"image_text">).settings} set={set} onUploadImage={onUploadImage} />;
      break;
    case "photo_strip":
      body = <PhotoStripForm {...premium} settings={(section as LayoutSection<"photo_strip">).settings} />;
      break;
    case "scrolling_words":
      body = <ScrollingWordsForm {...premium} settings={(section as LayoutSection<"scrolling_words">).settings} />;
      break;
    case "product_spotlight":
      body = <ProductSpotlightForm {...premium} settings={(section as LayoutSection<"product_spotlight">).settings} />;
      break;
    case "before_after":
      body = <BeforeAfterForm {...premium} settings={(section as LayoutSection<"before_after">).settings} />;
      break;
    case "shop_look":
      body = <ShopLookForm {...premium} settings={(section as LayoutSection<"shop_look">).settings} />;
      break;
    case "tile_mosaic":
      body = <TileMosaicForm {...premium} settings={(section as LayoutSection<"tile_mosaic">).settings} />;
      break;
    case "story_steps":
      body = <StoryStepsForm {...premium} settings={(section as LayoutSection<"story_steps">).settings} />;
      break;
    case "catalog":
      body = <>{titleField("All products")}<p className="text-xs text-muted">Always shown so shoppers can search, filter and browse everything.</p></>;
      break;
  }

  const largeTargets = onPage || LARGE_TARGETS.includes(section.type);
  return (
    <div className={cn("grid gap-3", largeTargets && styles.touch)}>
      <div>
        <p className="text-sm font-semibold">{meta.label}</p>
        <p className="text-xs text-muted">{sectionDescription(section.type, context, section)}</p>
      </div>
      {body}
    </div>
  );
}

const FONT_LABELS: Record<(typeof STORE_FONTS)[number], string> = {
  geist: "Geist", inter: "Inter", manrope: "Manrope", poppins: "Poppins", playfair: "Playfair Display", "dm-serif": "DM Serif Display",
};

function ColorField({ id, label, value, onChange, presets }: { id: string; label: string; value: string; onChange: (value: string) => void; presets?: string[] }) {
  const hex = useHeldText(value, (text) => HEX_COLOR.test(text), onChange);
  const valid = HEX_COLOR.test(hex.text);
  return (
    <div className="min-w-0">
      <Label htmlFor={`${id}-hex`}>{label}</Label>
      {presets ? (
        <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={`${label} presets`}>
          {presets.map((preset) => (
            <button key={preset} type="button" aria-label={`Use ${preset}`} aria-pressed={value.toLowerCase() === preset.toLowerCase()} title={preset} onClick={() => hex.change(preset)}
              className={cn("size-7 rounded-full border border-black/10 transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand", value.toLowerCase() === preset.toLowerCase() && "ring-2 ring-offset-2 ring-offset-card")}
              style={{ backgroundColor: preset, ["--tw-ring-color" as string]: preset }} />
          ))}
        </div>
      ) : null}
      <div className="mt-2 flex min-w-0 items-center gap-2">
        <Input id={id} aria-label={`Pick ${label.toLowerCase()}`} type="color" className="shrink-0 cursor-pointer" value={value} onChange={(event) => hex.change(event.target.value)} />
        <Input id={`${id}-hex`} className="min-w-0 font-mono uppercase" maxLength={7} value={hex.text} aria-invalid={!valid || undefined} onChange={(event) => hex.change(event.target.value.startsWith("#") ? event.target.value : `#${event.target.value}`)} />
      </div>
      {!valid ? <p className="mt-1 text-xs text-red-600">Use a hex colour like #E11D48.</p> : null}
    </div>
  );
}

export function ThemeTokensForm({ tokens, onChange }: { tokens: LayoutTokens; onChange: Patch<LayoutTokens> }) {
  const set = (patch: Partial<LayoutTokens>) => onChange({ ...tokens, ...patch });
  const fonts = STORE_FONTS.map((value) => ({ value, label: FONT_LABELS[value] }));
  return (
    <div className="grid gap-4">
      <ColorField id="tok-accent" label="Accent colour" value={tokens.accent} presets={ACCENT_PRESETS} onChange={(accent) => set({ accent })} />
      <div className="grid gap-3 sm:grid-cols-2">
        <ColorField id="tok-secondary" label="Secondary" value={tokens.secondary} onChange={(secondary) => set({ secondary })} />
        <ColorField id="tok-bg" label="Page background" value={tokens.background} onChange={(background) => set({ background })} />
        <ColorField id="tok-ink" label="Text colour" value={tokens.ink} onChange={(ink) => set({ ink })} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Choice id="tok-font" label="Body font" value={tokens.font} options={fonts} onChange={(font) => set({ font })} />
        <Choice id="tok-hfont" label="Heading font" value={tokens.headingFont} options={fonts} onChange={(headingFont) => set({ headingFont })} />
        <Choice id="tok-radius" label="Corners" value={tokens.radius} onChange={(radius) => set({ radius })} options={[{ value: "sharp", label: "Sharp" }, { value: "rounded", label: "Rounded" }, { value: "pill", label: "Extra round" }]} />
        <Choice id="tok-card" label="Product cards" value={tokens.card} onChange={(card) => set({ card })} options={[{ value: "bordered", label: "Bordered" }, { value: "elevated", label: "Shadow" }, { value: "plain", label: "Plain" }]} />
        <Choice id="tok-header" label="Header style" value={tokens.header} onChange={(header) => set({ header })} options={[
          { value: "classic", label: "Logo left, big search" },
          { value: "inline", label: "Logo left, menu in the bar" },
          { value: "split", label: "Menu left, logo centred" },
          { value: "centered", label: "Logo centred" },
          { value: "minimal", label: "Minimal" },
        ]} />
        <Choice id="tok-density" label="Spacing" value={tokens.density} onChange={(density) => set({ density })} options={[{ value: "comfortable", label: "Comfortable" }, { value: "compact", label: "Compact" }]} />
      </div>
      <label className="flex min-h-9 items-center justify-between gap-3 text-xs">
        <span>Bottom tab bar on phones <span className="text-muted">(Home, Shop, Categories, Cart)</span></span>
        <Switch checked={tokens.mobileNav} onCheckedChange={(mobileNav) => set({ mobileNav })} aria-label="Bottom tab bar on phones" />
      </label>
      {tokens.header === "inline" || tokens.header === "split" ? <p className="text-xs text-muted">Add menu links under Header so they show in the bar.</p> : null}
    </div>
  );
}

const linkedPage = (link: MenuLink) => {
  const slug = link.kind === "url" ? pageSlugFromHref(link.value) : null;
  return slug && link.value === pagePath(slug) ? slug : null;
};
const notBlank = (text: string) => Boolean(text.trim());
/** A name cut to fit a menu label, without leaving half an emoji at the end. */
const menuLabel = (name: string) => name.trim().slice(0, MAX_MENU_LABEL).replace(/[\uD800-\uDBFF]$/, "").trim();
const SHIPPING_LINK: MenuLink = { label: "Shipping", kind: "policy", value: "shipping" };

type LinkKind = MenuLink["kind"] | "page";
type LinkOption = { value: string; label: string };

function MenuLinkRow({ link, index, targets, categories, pages, onChange, onRemove }: {
  link: MenuLink;
  index: number;
  targets: Record<LinkKind, LinkOption[]>;
  categories: EditorCategory[];
  pages: StorePageLink[] | undefined;
  onChange: (patch: Partial<MenuLink>) => void;
  onRemove: () => void;
}) {
  const label = useHeldText(link.label, notBlank, (value) => onChange({ label: value }));
  const url = useHeldText(link.value, notBlank, (value) => onChange({ value }));
  /** The web link is being typed, so "/pages/a" must not turn into a page choice halfway through. */
  const [typing, setTyping] = useState(false);
  /** The label PostBus gave this link, until the merchant types another. Only that label follows the page title. */
  const [autoLabel, setAutoLabel] = useState(() => {
    const page = linkedPage(link);
    const name = page ? pages?.find((live) => live.slug === page)?.title
      : link.kind === "category" ? categories.find((category) => category.id === link.value)?.name
        : link.kind === "policy" && link.value === SHIPPING_LINK.value ? SHIPPING_LINK.label : undefined;
    return name && menuLabel(name) === link.label ? link.label : null;
  });

  const page = typing ? null : linkedPage(link);
  const kind: LinkKind = page ? "page" : link.kind;
  const listed = page === null || Boolean(pages?.some((live) => live.slug === page));
  const hidden = !listed && pages !== undefined;
  const options = listed ? targets[kind] : [{ value: link.value, label: hidden ? `${link.value} (not live)` : link.value }, ...targets.page];
  const choice = (value: LinkKind, name: string, reason: string) => (targets[value].length || kind === value ? { value, label: name } : { value, label: `${name} (${reason})`, disabled: true });

  function open(nextKind: LinkKind, value: string | undefined) {
    if (!value) return;
    const title = nextKind === "page" ? pages?.find((live) => pagePath(live.slug) === value)?.title : undefined;
    const nextLabel = title && link.label === autoLabel ? menuLabel(title) : "";
    if (nextLabel) setAutoLabel(nextLabel);
    setTyping(false);
    onChange({ kind: nextKind === "page" ? "url" : nextKind, value, ...(nextLabel ? { label: nextLabel } : {}) });
  }

  return (
    <div className="grid gap-2 rounded-lg border border-border p-2">
      <div className="flex items-center justify-between"><span className="text-xs font-medium">Link {index + 1}</span>
        <Button type="button" size="icon-xs" variant="ghost" aria-label={`Remove link ${index + 1}`} onClick={onRemove}><Trash2 /></Button></div>
      <TextField id={`menu-${index}-label`} label="Label" value={label.text} max={MAX_MENU_LABEL} onChange={label.change} onFocus={label.focus} onBlur={() => { if (label.settle() !== autoLabel) setAutoLabel(null); }} />
      <Choice id={`menu-${index}-kind`} label="Opens" value={kind} onChange={(next) => open(next, next === "url" ? "https://" : targets[next][0]?.value)} options={[
        choice("category", "A category", "Add a category first"),
        choice("section", "A home page section", "Show a section first"),
        { value: "policy", label: "A policy page" },
        choice("page", "A page", pages ? "Publish a page first" : "Your pages could not be loaded"),
        { value: "url", label: "A web link" },
      ]} />
      {kind === "url" ? (
        <TextField id={`menu-${index}-url`} label="URL" type="url" value={url.text} max={SECTION_TEXT_LIMITS.link} onChange={url.change} onFocus={() => { url.focus(); setTyping(true); }} onBlur={() => { url.settle(); setTyping(false); }} />
      ) : (
        <Field id={`menu-${index}-value`} label="Target" hint={hidden ? "This page is not live, so this link is hidden from shoppers." : undefined}>
          <select id={`menu-${index}-value`} className={selectClass} value={link.value} onChange={(event) => open(kind, event.target.value)}>
            {!options.length ? <option value="">Nothing to link yet</option> : null}
            {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </Field>
      )}
    </div>
  );
}

const freshKeys = (used: number[], count: number) => Array.from({ length: count }, (_, i) => Math.max(-1, ...used) + 1 + i);

export function HeaderForm({ header, sections, categories, pages, onChange }: { header: StoreLayout["header"]; sections: LayoutSection[]; categories: EditorCategory[]; /** Live pages. Undefined while they are not known. */ pages: StorePageLink[] | undefined; onChange: Patch<StoreLayout["header"]> }) {
  const set = (patch: Partial<StoreLayout["header"]>) => onChange({ ...header, ...patch });
  const menu = header.menu;
  /** Saved links have no id. These keep each row's half-typed text with its own link. */
  const [keys, setKeys] = useState(() => freshKeys([], menu.length));
  if (keys.length !== menu.length) setKeys(freshKeys(keys, menu.length));
  const targets: Record<LinkKind, LinkOption[]> = {
    category: categories.map((c) => ({ value: c.id, label: c.name })),
    policy: STORE_POLICY_SLUGS.map((slug) => ({ value: slug, label: STORE_POLICY_TITLES[slug] })),
    section: sections.filter((s) => s.visible && s.type !== "catalog").map((s) => ({ value: s.id, label: (s.settings as { title?: string }).title || SECTION_LABELS[s.type].label })),
    page: (pages ?? []).map((page) => ({ value: pagePath(page.slug), label: pages!.some((other) => other !== page && other.title === page.title) ? `${page.title} (${pagePath(page.slug)})` : page.title })),
    url: [],
  };
  const updateLink = (index: number, patch: Partial<MenuLink>) => set({ menu: menu.map((link, i) => (i === index ? { ...link, ...patch } : link)) });
  function addLink() {
    const label = categories[0] ? menuLabel(categories[0].name) : "";
    setKeys([...keys, ...freshKeys(keys, 1)]);
    set({ menu: [...menu, label ? { label, kind: "category", value: categories[0].id } : SHIPPING_LINK] });
  }
  function removeLink(index: number) {
    setKeys(keys.filter((_, i) => i !== index));
    set({ menu: menu.filter((_, i) => i !== index) });
  }
  return (
    <div className="grid gap-4">
      <section aria-labelledby="hdr-ann" className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <h4 id="hdr-ann" className="text-xs font-semibold">Announcement bar</h4>
          <Switch aria-label="Show announcement bar" checked={header.announcement.enabled} onCheckedChange={(enabled) => set({ announcement: { ...header.announcement, enabled } })} />
        </div>
        {header.announcement.enabled ? (
          <>
            <TextField id="hdr-ann-text" label="Message" value={header.announcement.text} max={120} placeholder="Free shipping on prepaid orders above ₹999" onChange={(text) => set({ announcement: { ...header.announcement, text } })} />
            <StoreLinkField id="hdr-ann-href" label="Link (optional)" value={header.announcement.href} placeholder="#all-products" onChange={(href) => set({ announcement: { ...header.announcement, href } })} />
            <Choice id="hdr-ann-style" label="Style" value={header.announcement.style} onChange={(style) => set({ announcement: { ...header.announcement, style } })} options={[{ value: "static", label: "Static" }, { value: "marquee", label: "Scrolling ticker" }]} />
          </>
        ) : null}
      </section>
      <label className="flex min-h-9 items-center justify-between gap-3 text-xs">
        <span>Category chips under the header</span>
        <Switch checked={header.showCategoryBar} onCheckedChange={(showCategoryBar) => set({ showCategoryBar })} aria-label="Show category chips" />
      </label>
      <section aria-labelledby="hdr-menu" className="grid gap-2">
        <div className="flex items-baseline justify-between"><h4 id="hdr-menu" className="text-xs font-semibold">Menu links</h4><span className="text-[11px] text-muted">{menu.length}/{MAX_MENU_LINKS}</span></div>
        {menu.map((link, index) => (
          <MenuLinkRow key={keys[index]} link={link} index={index} targets={targets} categories={categories} pages={pages} onChange={(patch) => updateLink(index, patch)} onRemove={() => removeLink(index)} />
        ))}
        {menu.length < MAX_MENU_LINKS ? (
          <Button type="button" size="xs" variant="secondary" className="justify-self-start" onClick={addLink}>
            <Plus />Add link
          </Button>
        ) : null}
      </section>
    </div>
  );
}

type SellingPoint = StoreLayout["productPage"]["highlights"][number];

function SellingPointRow({ item, index, onChange, onRemove }: { item: SellingPoint; index: number; onChange: (patch: Partial<SellingPoint>) => void; onRemove: () => void }) {
  /** One without a title would take all of them out of the saved draft. */
  const title = useHeldText(item.title, notBlank, (value) => onChange({ title: value }));
  return (
    <div className="grid gap-2 rounded-lg border border-border p-2">
      <div className="flex items-center justify-between"><span className="text-xs font-medium">Selling point {index + 1}</span>
        <Button type="button" size="icon-xs" variant="ghost" aria-label={`Remove selling point ${index + 1}`} onClick={onRemove}><Trash2 /></Button></div>
      <TextField id={`pp-h${index}t`} label="Title" value={title.text} max={40} onChange={title.change} onFocus={title.focus} onBlur={title.settle} />
      <TextField id={`pp-h${index}b`} label="Detail" value={item.body} max={90} onChange={(body) => onChange({ body })} />
    </div>
  );
}

export function ProductPageForm({ value, onChange }: { value: StoreLayout["productPage"]; onChange: Patch<StoreLayout["productPage"]> }) {
  const set = (patch: Partial<StoreLayout["productPage"]>) => onChange({ ...value, ...patch });
  return (
    <div className="grid gap-3">
      <p className="text-xs text-muted">Shown on every product page, under delivery, payment and returns.</p>
      {value.highlights.map((item, index) => (
        <SellingPointRow key={rowKey(item)} item={item} index={index} onChange={(patch) => set({ highlights: editRow(value.highlights, rowKey(item), patch) })} onRemove={() => set({ highlights: value.highlights.filter((_, i) => i !== index) })} />
      ))}
      {value.highlights.length < 4 ? <Button type="button" size="xs" variant="secondary" className="justify-self-start" onClick={() => set({ highlights: [...value.highlights, { title: "Handpicked quality", body: "Checked before it ships" }] })}><Plus />Add selling point</Button> : null}
      <AreaField id="pp-guarantee" label="Reassurance line" value={value.guarantee} max={160} placeholder="Packed with care and shipped within 24 hours." onChange={(guarantee) => set({ guarantee })} />
      <TextField id="pp-related" label="Related products heading" value={value.relatedTitle} max={80} onChange={(relatedTitle) => set({ relatedTitle })} />
    </div>
  );
}

export function WhatsAppButtonForm({ value, phone, onChange }: { value: StoreLayout["whatsappButton"]; phone: string | null | undefined; onChange: Patch<StoreLayout["whatsappButton"]> }) {
  const set = (patch: Partial<StoreLayout["whatsappButton"]>) => onChange({ ...value, ...patch });
  return (
    <div className="grid gap-3">
      <label className="flex min-h-9 items-center justify-between gap-3 text-xs">
        <span>Floating WhatsApp chat button</span>
        <Switch checked={value.enabled} onCheckedChange={(enabled) => set({ enabled })} aria-label="Show WhatsApp button" />
      </label>
      {phone ? (
        <p className="text-xs text-muted">Opens a chat with +91 {phone}, from your business profile. <Link className="text-brand underline" href="/dashboard/settings">Change number</Link></p>
      ) : (
        <p className="rounded-md bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 dark:text-amber-200">Add a business phone number in <Link className="underline" href="/dashboard/settings">Settings</Link> to show this button.</p>
      )}
      {value.enabled ? (
        <>
          <AreaField id="wa-message" label="Pre-filled message" value={value.message} max={200} onChange={(message) => set({ message })} />
          <Choice id="wa-position" label="Position" value={value.position} onChange={(position) => set({ position })} options={[{ value: "right", label: "Bottom right" }, { value: "left", label: "Bottom left" }]} />
        </>
      ) : null}
    </div>
  );
}
