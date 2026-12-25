"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/hooks/use-api";
import { optimizeImageFile } from "@/lib/images/optimize-client";
import { MAX_FAQ_ITEMS, SECTION_TEXT_LIMITS as LIMIT, isStoreLink, type LayoutSection, type SectionType } from "@/modules/storefront/layout/schema";
import { AreaField, AssetField, Choice, TextField, useHeldText } from "./parts";

/** Settings forms for the sections made for website pages. They work on the home page too. */

/** Stores a photo and returns its web address. */
export type UploadImage = (file: File) => Promise<string>;

type FormProps<T extends SectionType> = {
  id: string;
  settings: LayoutSection<T>["settings"];
  set: (patch: Partial<LayoutSection<T>["settings"]>) => void;
};

/** The latest upload per field. It outlives the field, so an older upload can't replace a newer photo. */
const latestUpload = new Map<string, File>();

async function preparePhoto(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("Choose a PNG, JPG or WebP photo.");
  if (file.size > 15 * 1024 * 1024) throw new Error("Choose a photo smaller than 15 MB.");
  return optimizeImageFile(file, { maxWidth: 1600, maxHeight: 1600 }).catch(() => {
    throw new Error("This photo could not be opened. Try another one.");
  });
}

export function PhotoField({ id, label = "Photo", removable = true, uploadKey, url, alt, hint, onUploadImage, onChange }: { id: string; label?: string; /** Off for a row that is only this photo: the row is removed instead. */ removable?: boolean; /** Tells this field apart from the same field on another page or row. */ uploadKey: string; url: string; alt: string; hint: string; onUploadImage: UploadImage; onChange: (url: string) => void }) {
  const [uploading, setUploading] = useState(false);

  async function upload(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file || uploading) return;
    setUploading(true);
    latestUpload.set(uploadKey, file);
    try {
      const ready = await preparePhoto(file);
      const next = await onUploadImage(ready).catch((error) => {
        throw new Error(error instanceof ApiError ? error.message : "Could not upload the photo. Check your connection and try again.");
      });
      if (latestUpload.get(uploadKey) === file) onChange(next);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      if (latestUpload.get(uploadKey) === file) latestUpload.delete(uploadKey);
      input.value = "";
      setUploading(false);
    }
  }

  return (
    <AssetField id={id} label={label} hint={hint} imageUrl={url || null} imageAlt={alt} canWrite uploading={uploading} busy={uploading}
      onPick={(input) => void upload(input)} onRemove={removable ? () => { latestUpload.delete(uploadKey); onChange(""); } : undefined} />
  );
}

export function SwitchRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex min-h-9 items-center justify-between gap-3 text-xs">
      <span>{label}{hint ? <span className="block text-muted">{hint}</span> : null}</span>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </label>
  );
}

export function ContactDetailsForm({ id, settings, set }: FormProps<"contact_details">) {
  const { showWhatsapp, showPhone, showEmail, showAddress } = settings;
  return (
    <>
      <TextField id={`${id}-title`} label="Heading" value={settings.title} max={LIMIT.heading} placeholder="Get in touch" hint="Leave empty to hide the heading." onChange={(title) => set({ title })} />
      <AreaField id={`${id}-text`} label="Text (optional)" value={settings.body} max={LIMIT.contactText} placeholder="We reply Monday to Saturday, 10 am to 6 pm." onChange={(body) => set({ body })} />
      <fieldset className="min-w-0">
        <legend className="text-xs font-medium">Show these details</legend>
        <SwitchRow label="WhatsApp" checked={showWhatsapp} onChange={(value) => set({ showWhatsapp: value })} />
        <SwitchRow label="Phone" checked={showPhone} onChange={(value) => set({ showPhone: value })} />
        <SwitchRow label="Email" checked={showEmail} onChange={(value) => set({ showEmail: value })} />
        <SwitchRow label="Address" checked={showAddress} onChange={(value) => set({ showAddress: value })} />
      </fieldset>
      {!showWhatsapp && !showPhone && !showEmail && !showAddress ? <p className="text-xs text-amber-700 dark:text-amber-300">Turn on at least one detail to show this section.</p> : null}
      <p className="text-xs text-muted">Change your phone and address in <Link className="text-brand underline" href="/dashboard/settings">Settings</Link>, and your email in <Link className="text-brand underline" href="/dashboard/invoices/customize">Invoice design</Link>.</p>
    </>
  );
}

export function FaqForm({ id, settings, set }: FormProps<"faq">) {
  const { items } = settings;
  const update = (index: number, patch: Partial<(typeof items)[number]>) => set({ items: items.map((item, i) => (i === index ? { ...item, ...patch } : item)) });
  const focusNext = useRef("");
  useEffect(() => {
    if (focusNext.current) document.getElementById(focusNext.current)?.focus();
    focusNext.current = "";
  }, [items.length]);
  function add() {
    focusNext.current = `${id}-q${items.length}`;
    set({ items: [...items, { question: "", answer: "" }] });
  }
  function remove(index: number) {
    focusNext.current = items.length > 1 ? `${id}-q${Math.min(index, items.length - 2)}` : `${id}-add`;
    set({ items: items.filter((_, i) => i !== index) });
  }
  function move(index: number, to: number) {
    const next = [...items];
    const [moved] = next.splice(index, 1);
    next.splice(to, 0, moved);
    set({ items: next });
    // Keep the keyboard on the question that moved. At either end only the other arrow works.
    const direction = to < index ? (to > 0 ? "up" : "down") : to < items.length - 1 ? "down" : "up";
    document.getElementById(`${id}-${direction}${to}`)?.focus();
  }
  return (
    <>
      <TextField id={`${id}-title`} label="Heading" value={settings.title} max={LIMIT.heading} placeholder="Questions and answers" hint="Leave empty to hide the heading." onChange={(title) => set({ title })} />
      <section aria-labelledby={`${id}-own`} className="grid gap-2">
        <div className="flex items-baseline justify-between gap-2">
          <h4 id={`${id}-own`} className="text-xs font-semibold">Your questions</h4>
          <span className="text-[11px] tabular-nums text-muted">{items.length}/{MAX_FAQ_ITEMS}</span>
        </div>
        {items.map((item, index) => {
          const n = index + 1;
          return (
            <div key={index} className="grid gap-2 rounded-lg border border-border p-2">
              <div className="flex items-center justify-end">
                <Button type="button" id={`${id}-up${index}`} size="icon-xs" variant="ghost" aria-label={`Move question ${n} up`} disabled={index === 0} onClick={() => move(index, index - 1)}><ArrowUp /></Button>
                <Button type="button" id={`${id}-down${index}`} size="icon-xs" variant="ghost" aria-label={`Move question ${n} down`} disabled={index === items.length - 1} onClick={() => move(index, index + 1)}><ArrowDown /></Button>
                <Button type="button" size="icon-xs" variant="ghost" aria-label={`Remove question ${n}`} onClick={() => remove(index)}><Trash2 /></Button>
              </div>
              <TextField id={`${id}-q${index}`} label={`Question ${n}`} value={item.question} max={LIMIT.question} placeholder="Do you offer gift wrapping?" onChange={(question) => update(index, { question })} />
              <AreaField id={`${id}-a${index}`} label={`Answer ${n}`} value={item.answer} max={LIMIT.answer} onChange={(answer) => update(index, { answer })} />
              {Boolean(item.question.trim()) !== Boolean(item.answer.trim()) ? <p className="text-xs text-amber-700 dark:text-amber-300">Shoppers will see this once you fill in both the question and the answer.</p> : null}
            </div>
          );
        })}
        {items.length < MAX_FAQ_ITEMS ? (
          <Button type="button" id={`${id}-add`} size="xs" variant="secondary" className="justify-self-start" onClick={add}><Plus />Add question</Button>
        ) : <p className="text-xs text-muted">That is the most questions one section can hold.</p>}
      </section>
      <fieldset className="min-w-0">
        <legend className="text-xs font-semibold">Automatic answers</legend>
        <p className="text-xs text-muted">Written from your store settings, so they stay up to date.</p>
        <SwitchRow label="Delivery charges" checked={settings.autoDelivery} onChange={(autoDelivery) => set({ autoDelivery })} />
        <SwitchRow label="Ways to pay" checked={settings.autoPayment} onChange={(autoPayment) => set({ autoPayment })} />
        <SwitchRow label="How to track an order" checked={settings.autoTracking} onChange={(autoTracking) => set({ autoTracking })} />
        <SwitchRow label="Returns" hint="Shows once you publish a returns policy." checked={settings.autoReturns} onChange={(autoReturns) => set({ autoReturns })} />
      </fieldset>
    </>
  );
}

export const STORE_LINK_HINT = "Use #all-products, a path like /category/sarees, or a full https:// link.";

/** A web address shoppers follow. Half-typed text stays in the field, because the schema would empty it. `children` show while the text works. */
export function StoreLinkField({ value, onChange, children, ...field }: { id: string; label: string; value: string; placeholder?: string; hint?: string; onChange: (value: string) => void; children?: ReactNode }) {
  const link = useHeldText(value, (text) => isStoreLink(text.trim()), onChange);
  return (
    <>
      <TextField {...field} value={link.text} max={LIMIT.link} onChange={link.change} />
      {isStoreLink(link.text.trim()) ? children : <p role="alert" className="text-xs text-red-600">Start the link with https://, / or #.</p>}
    </>
  );
}

export function ImageTextForm({ id, uploadKey, settings, set, onUploadImage }: FormProps<"image_text"> & { uploadKey: string; onUploadImage: UploadImage }) {
  const { imageUrl, imageAlt, ctaLabel, ctaHref } = settings;
  return (
    <>
      <PhotoField id={`${id}-photo`} uploadKey={uploadKey} hint="PNG, JPG or WebP." url={imageUrl} alt={imageAlt} onUploadImage={onUploadImage} onChange={(url) => set({ imageUrl: url })} />
      <TextField id={`${id}-alt`} label="Photo description" value={imageAlt} max={LIMIT.imageAlt} placeholder="Our workshop in Kochi" hint="Read aloud to shoppers who can’t see the photo." onChange={(value) => set({ imageAlt: value })} />
      <Choice id={`${id}-side`} label="Photo position" value={settings.side} options={[{ value: "left", label: "Left of the text" }, { value: "right", label: "Right of the text" }]} onChange={(side) => set({ side })} />
      <TextField id={`${id}-title`} label="Heading" value={settings.title} max={LIMIT.heading} placeholder="Our story" onChange={(title) => set({ title })} />
      <AreaField id={`${id}-text`} label="Text" value={settings.body} max={LIMIT.longText} rows={6} placeholder="Leave a blank line between paragraphs." onChange={(body) => set({ body })} />
      <TextField id={`${id}-button`} label="Button label" value={ctaLabel} max={LIMIT.buttonLabel} placeholder="Shop now" onChange={(value) => set({ ctaLabel: value })} />
      <StoreLinkField id={`${id}-link`} label="Button link" value={ctaHref} placeholder="#all-products or https://…" hint={STORE_LINK_HINT} onChange={(value) => set({ ctaHref: value })}>
        {Boolean(ctaLabel.trim()) !== Boolean(ctaHref.trim()) ? <p className="text-xs text-amber-700 dark:text-amber-300">Add both a label and a link to show the button.</p> : null}
      </StoreLinkField>
    </>
  );
}
