"use client";

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { EyeOff, ImagePlus, Loader2, Monitor, MousePointerClick, Pencil, RotateCcw, Smartphone, Trash2 } from "lucide-react";
import styles from "./store-builder.module.css";
import { isPreviewSelectMessage, STORE_PREVIEW_MESSAGE, STORE_PREVIEW_MODE, STORE_PREVIEW_PLAY, STORE_PREVIEW_READY, type PreviewTarget } from "@/modules/storefront/preview";
import type { StorePayload } from "@/components/storefront/store-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/** Shared Store Builder building blocks, moved out of the old Inventory → Storefront tab. */

export type PreviewMode = "iphone" | "android" | "desktop";
export const PREVIEW_MODES: Record<PreviewMode, { label: string; size: string; frame: string; height: string }> = {
  iphone: { label: "iPhone", size: "390 × 844", frame: "w-[410px] rounded-[2.75rem] border-[10px] border-zinc-900", height: "h-[min(72vh,844px)]" },
  android: { label: "Android", size: "412 × 915", frame: "w-[432px] rounded-[2rem] border-[10px] border-zinc-900", height: "h-[min(72vh,915px)]" },
  desktop: { label: "Desktop", size: "Full width", frame: "w-full rounded-lg border border-border", height: "h-[min(72vh,760px)]" },
};
export const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
export const ACCENT_PRESETS = ["#E11D48", "#EA580C", "#D97706", "#059669", "#0891B2", "#2563EB", "#7C3AED", "#18181B"];

export function Collapsible({ id, title, meta, children }: { id: string; title: string; meta?: string; children: ReactNode }) {
  return (
    <details id={id} className="scroll-mt-4">
      <summary>
        <span className="inline-flex w-[calc(100%-1.25rem)] items-center justify-between gap-2 align-middle">
          <span>{title}</span>
          {meta ? <span className="text-xs font-normal text-muted">{meta}</span> : null}
        </span>
      </summary>
      <div>{children}</div>
    </details>
  );
}

export function CharCount({ value, max }: { value: string; max: number }) {
  const near = value.length > max * 0.9;
  return <span className={cn("text-[11px] tabular-nums", near ? "text-amber-600" : "text-muted")}>{value.length}/{max}</span>;
}

/** Keep the notice while `retrying`, so its button doesn't disappear under the keyboard. */
export function useRetry(retry: () => Promise<unknown>) {
  const [retrying, setRetrying] = useState(false);
  async function run() {
    if (retrying) return;
    setRetrying(true);
    try {
      await retry();
    } finally {
      setRetrying(false);
    }
  }
  return { retrying, retry: () => void run() };
}

/** Moves the keyboard to the first of these that can take it. For dialogs without a trigger, which give focus back to nothing. */
export function focusFirst(...ids: Array<string | null>) {
  const elements = ids.flatMap((id) => (id ? document.getElementById(id) : null) ?? []);
  const target = elements.find((element) => !element.matches(":disabled"));
  if (target && target.tabIndex < 0) target.tabIndex = -1;
  target?.focus();
}

/** After something was opened from the preview: brings it into view, as on a phone it is above the preview, and moves the keyboard there. */
export function showOpened(tabsId: string, focusId?: string) {
  const tabs = document.getElementById(tabsId);
  tabs?.scrollIntoView({ block: "nearest" });
  // It is right at the tabs. Scrolling to it as well would stop the scroll above and leave it behind the bars that stick.
  (focusId ? document.getElementById(focusId) : tabs?.querySelector<HTMLElement>("[aria-selected=true]"))?.focus({ preventScroll: true });
}

/** Asks the preview to play its motion. `upToDate` is false while the preview still shows an older draft, and then the request waits. */
export function usePreviewPlay(upToDate: boolean) {
  const [asked, setAsked] = useState<{ id: number; sectionId: string | null }>();
  return {
    playRequest: upToDate ? asked : undefined,
    /** One section, or with null everything from the top of the screen down. */
    play: (sectionId: string | null) => setAsked((last) => ({ id: (last?.id ?? 0) + 1, sectionId })),
  };
}

/** Stays focusable while busy: a disabled button loses the keyboard's place. */
export function RetryButton({ retry: { retrying, retry }, label = "Retry", className, ...props }: { retry: ReturnType<typeof useRetry>; label?: string; className?: string; size?: "xs" | "sm"; variant?: "primary" | "secondary" }) {
  return (
    <Button type="button" {...props} className={cn("max-sm:min-h-11 max-sm:min-w-11 aria-disabled:opacity-50", className)} aria-busy={retrying} aria-disabled={retrying || undefined} onClick={retry}>
      {retrying ? <Loader2 className="animate-spin" aria-hidden /> : null}{label}
    </Button>
  );
}

export const selectClass = "mt-1 h-9 w-full min-w-0 rounded-md border border-border bg-card px-2 text-xs";

export function Field({ id, label, hint, children, count }: { id: string; label: string; hint?: string; children: ReactNode; count?: string }) {
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        {count ? <span className="text-[11px] tabular-nums text-muted">{count}</span> : null}
      </div>
      {children}
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

export function TextField({ id, label, value, max, placeholder, hint, error, onChange, onFocus, onBlur, type = "text" }: { id: string; label: string; value: string; max: number; placeholder?: string; hint?: string; error?: string | null; onChange: (value: string) => void; onFocus?: () => void; onBlur?: () => void; type?: string }) {
  return (
    <Field id={id} label={label} hint={hint} count={`${value.length}/${max}`}>
      <Input id={id} type={type} className="mt-1 min-w-0" value={value} maxLength={max} placeholder={placeholder} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} onChange={(event) => onChange(event.target.value)} onFocus={onFocus} onBlur={onBlur} />
      {error ? <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p> : null}
    </Field>
  );
}

/** Text that is passed on only while `accepts` allows it, so a half-typed value stays in the field instead of being saved. */
export function useHeldText(value: string, accepts: (text: string) => boolean, onChange: (value: string) => void) {
  const [held, setHeld] = useState<{ text: string; over: string } | null>(null);
  const [before, setBefore] = useState(value);
  const holding = held !== null && held.over === value;
  return {
    text: holding ? held.text : value,
    change(next: string) {
      setHeld(accepts(next) ? null : { text: next, over: value });
      if (accepts(next)) onChange(next);
    },
    focus: () => setBefore(value),
    /** Puts back the text from before editing when the current text can't be saved. Returns the text that stays. */
    settle() {
      if (!holding) return value;
      setHeld(null);
      if (before !== value) onChange(before);
      return before;
    },
  };
}

export function AreaField({ id, label, value, max, placeholder, onChange, rows = 3 }: { id: string; label: string; value: string; max: number; placeholder?: string; onChange: (value: string) => void; rows?: number }) {
  return (
    <Field id={id} label={label} count={`${value.length}/${max}`}>
      <Textarea id={id} className="mt-1 min-h-20 min-w-0 resize-y text-xs" rows={rows} value={value} maxLength={max} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}

export function Choice<T extends string>({ id, label, value, options, onChange }: { id: string; label: string; value: T; options: Array<{ value: T; label: string; disabled?: boolean }>; onChange: (value: T) => void }) {
  return (
    <Field id={id} label={label}>
      <select id={id} className={selectClass} value={value} onChange={(event) => onChange(event.target.value as T)}>
        {options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
      </select>
    </Field>
  );
}

/** Image slot with upload / replace / remove, used for the logo, the payment QR and section photos. */
export function AssetField({
  id,
  label,
  hint,
  imageUrl,
  imageAlt,
  canWrite,
  uploading,
  busy,
  onPick,
  onRemove,
}: {
  id: string;
  label: string;
  hint: string;
  imageUrl: string | null;
  imageAlt: string;
  canWrite: boolean;
  uploading: boolean;
  busy: boolean;
  onPick: (input: HTMLInputElement) => void;
  /** Without it the image can only be replaced. */
  onRemove?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="min-w-0">
      <p className="text-xs font-medium">{label}</p>
      <div className="mt-1 flex min-w-0 items-center gap-3">
        <div className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-lg border border-dashed border-border bg-white">
          {uploading ? (
            <Loader2 className="size-4 animate-spin text-zinc-400" aria-label="Uploading" />
          ) : imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={imageUrl} alt={imageAlt} className="size-full object-contain" />
          ) : (
            <ImagePlus className="size-5 text-zinc-400" aria-hidden />
          )}
        </div>
        <div className="min-w-0 flex-1">
          {canWrite ? (
            <div className="flex flex-wrap gap-1.5">
              <input
                ref={input}
                id={id}
                type="file"
                aria-label={label}
                className="sr-only"
                accept="image/png,image/jpeg,image/webp"
                disabled={busy}
                onChange={(event) => onPick(event.currentTarget)}
              />
              <Button type="button" size="xs" variant="secondary" disabled={busy} aria-label={`${imageUrl ? "Replace" : "Upload"} ${label.toLowerCase()}`} onClick={() => input.current?.click()}>
                {imageUrl ? "Replace" : "Upload"}
              </Button>
              {imageUrl && onRemove ? (
                <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onRemove} aria-label={`Remove ${label.toLowerCase()}`}>
                  <Trash2 />Remove
                </Button>
              ) : null}
            </div>
          ) : null}
          <p className="mt-1 text-xs text-muted">{hint}</p>
        </div>
      </div>
    </div>
  );
}

/**
 * Renders the draft store in a same-origin iframe so device widths, media queries, fixed sheets,
 * scroll locks and store fonts behave as they do on the live store without leaking into the dashboard.
 */
export function StorefrontPreviewPane({ store, published, label = "Live preview", note = "updates as you edit · orders can’t be placed here", initialMode = "iphone", onSelect, selectedId = null, playRequest }: {
  store: StorePayload;
  published: boolean;
  label?: string;
  note?: string;
  initialMode?: PreviewMode;
  /** Makes the preview clickable to edit. Without it the preview is only for looking around. */
  onSelect?: (target: PreviewTarget) => void;
  /** The section whose settings are open. */
  selectedId?: string | null;
  /** Replays the motion of a section, or with null everything from the top of the screen down. Each new id plays once. */
  playRequest?: { id: number; sectionId: string | null };
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const selectable = Boolean(onSelect);
  const [editing, setEditing] = useState(true);
  const [mode, setMode] = useState<PreviewMode>(initialMode);
  const [ready, setReady] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const device = PREVIEW_MODES[mode];

  useEffect(() => {
    if (ready && selectable) frame.current?.contentWindow?.postMessage({ type: STORE_PREVIEW_MODE, edit: editing, selectedId }, window.location.origin);
  }, [editing, ready, selectable, selectedId]);

  useEffect(() => {
    if (ready) frame.current?.contentWindow?.postMessage({ type: STORE_PREVIEW_MESSAGE, store }, window.location.origin);
  }, [ready, store]);

  const playedId = useRef<number | null>(null);
  // After the store is sent, so a section that was just added can play.
  useEffect(() => {
    if (!ready || !playRequest || playRequest.id === playedId.current) return;
    playedId.current = playRequest.id;
    frame.current?.contentWindow?.postMessage({ type: STORE_PREVIEW_PLAY, sectionId: playRequest.sectionId }, window.location.origin);
  }, [playRequest, ready]);

  const onMessage = useEffectEvent((event: MessageEvent) => {
    const content = frame.current?.contentWindow;
    if (event.origin !== window.location.origin || !content || event.source !== content) return;
    if ((event.data as { type?: unknown } | null)?.type === STORE_PREVIEW_READY) {
      setReady(true);
      if (selectable) content.postMessage({ type: STORE_PREVIEW_MODE, edit: editing, selectedId }, window.location.origin);
      content.postMessage({ type: STORE_PREVIEW_MESSAGE, store }, window.location.origin);
    } else if (onSelect && editing && isPreviewSelectMessage(event.data)) {
      // A press in the frame leaves the focus here. Fields finish or put back half-typed text when they lose it.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      onSelect(event.data.target);
    }
  });
  useEffect(() => {
    const listen = (event: MessageEvent) => onMessage(event);
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, []);

  return (
    <div className={styles.preview}>
      <div className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold">{label}</p>
          <p className="text-xs text-muted">{device.size} · {note}</p>
          {selectable ? <p className="text-xs text-muted">{editing ? "Click a section to edit it." : "Links, products and the cart work here."}</p> : null}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {selectable ? (
            <div role="group" aria-label="Preview mode" className="flex min-w-0 rounded-xl border border-border bg-surface-soft p-1">
              {[{ label: "Edit", title: "Click a section to edit it", value: true, icon: <Pencil className="size-3.5" aria-hidden /> }, { label: "Browse", title: "Use the store like a customer", value: false, icon: <MousePointerClick className="size-3.5" aria-hidden /> }].map((item) => (
                <button
                  key={item.label}
                  type="button"
                  aria-pressed={editing === item.value}
                  title={item.title}
                  className={cn("inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-brand", editing === item.value ? "bg-card text-ink shadow-sm" : "text-muted hover:text-ink")}
                  onClick={() => setEditing(item.value)}
                >
                  {item.icon}{item.label}
                </button>
              ))}
            </div>
          ) : null}
          <div role="group" aria-label="Preview device" className="flex min-w-0 rounded-xl border border-border bg-surface-soft p-1">
            {(Object.keys(PREVIEW_MODES) as PreviewMode[]).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={mode === key}
                title={`${PREVIEW_MODES[key].label} preview`}
                className={`inline-flex h-8 min-w-0 flex-1 items-center gap-1 rounded-md px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-brand ${mode === key ? "bg-card text-ink shadow-sm" : "text-muted hover:text-ink"}`}
                onClick={() => setMode(key)}
              >
                {key === "desktop" ? <Monitor className="size-3.5" /> : <Smartphone className="size-3.5" />}
                <span className="hidden sm:inline">{PREVIEW_MODES[key].label}</span>
              </button>
            ))}
          </div>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Restart preview"
            title="Restart preview (clears the preview cart and search)"
            onClick={() => {
              setReady(false);
              setFrameKey((key) => key + 1);
            }}
          >
            <RotateCcw />
          </Button>
        </div>
      </div>
      {!published ? (
        <p className="mb-2 flex items-center gap-1.5 rounded-md bg-amber-500/10 px-2 py-1.5 text-xs text-amber-700 dark:text-amber-300">
          <EyeOff className="size-3.5 shrink-0" />Store is hidden. Customers can’t open it until you turn on Store visible.
        </p>
      ) : null}
      <div className={cn("relative mx-auto max-w-full overflow-hidden bg-white shadow-sm", device.frame)}>
        <iframe
          key={frameKey}
          ref={frame}
          src="/store-preview"
          title="Storefront preview"
          className={cn("block w-full border-0 bg-white", device.height)}
        />
        {!ready ? (
          <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 bg-white text-xs text-zinc-500">
            <Loader2 className="size-4 animate-spin" />Loading preview…
          </div>
        ) : null}
      </div>
    </div>
  );
}
