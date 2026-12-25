"use client";

import { useCallback, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Eye } from "lucide-react";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { LayoutTokens } from "@/modules/storefront/layout/schema";
import g from "./gallery.module.css";
import styles from "./store-builder.module.css";

/** Card with a pointer-following spotlight; `beam` marks the one in the merchant's draft. */
export function GalleryCard({ children, beam, index = 0, className }: { children: ReactNode; beam?: boolean; index?: number; className?: string }) {
  const reduce = useReducedMotion();
  const onPointerMove = useCallback((event: PointerEvent<HTMLLIElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--spot-x", `${event.clientX - box.left}px`);
    event.currentTarget.style.setProperty("--spot-y", `${event.clientY - box.top}px`);
  }, []);
  return (
    <motion.li
      className={cn(g.card, className)}
      onPointerMove={onPointerMove}
      initial={reduce ? false : { opacity: 0, y: 10, filter: "blur(4px)" }}
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      transition={{ duration: 0.35, ease: [0.2, 0.7, 0.2, 1], delay: Math.min(index, 8) * 0.04 }}
    >
      {beam ? <span aria-hidden className={g.beam} /> : null}
      {children}
    </motion.li>
  );
}

/** Thumbnail stage: the mock store inside a small browser frame. Clicking opens the preview. */
export function DeviceStage({ label, onOpen, children, badges }: { label: string; onOpen: () => void; children: ReactNode; badges?: ReactNode }) {
  return (
    <button type="button" className={`${g.stage} ${styles.plays}`} onClick={onOpen} aria-label={label}>
      <div className={g.device}>
        <div className={g.deviceBar} aria-hidden><span /><span /><span /></div>
        {children}
      </div>
      {badges ? <span className="absolute inset-x-4 top-2.5 z-[1] flex flex-wrap gap-1">{badges}</span> : null}
      <span className={g.previewHint} aria-hidden><Eye className="size-3.5" />Preview</span>
    </button>
  );
}

export function StatusBadge({ tone, children }: { tone: "live" | "draft" | "recommended"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold shadow-sm ring-1",
        tone === "live" && "bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-950 dark:text-emerald-300",
        tone === "draft" && "bg-card text-brand ring-brand/25",
        tone === "recommended" && "bg-ink text-card ring-ink/10"
      )}
    >
      {tone === "live" ? <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" /> : null}
      {children}
    </span>
  );
}

const FONT_NAMES: Record<LayoutTokens["font"], string> = {
  geist: "Geist",
  inter: "Inter",
  manrope: "Manrope",
  poppins: "Poppins",
  playfair: "Playfair Display",
  "dm-serif": "DM Serif Display",
};

const fontNames = ({ headingFont, font }: LayoutTokens) => (headingFont === font ? FONT_NAMES[font] : `${FONT_NAMES[headingFont]} and ${FONT_NAMES[font]}`);

function Swatches({ tokens }: { tokens: LayoutTokens }) {
  const colors: Array<[string, string]> = [["Accent", tokens.accent], ["Secondary", tokens.secondary], ["Background", tokens.background], ["Text", tokens.ink]];
  return (
    <span className="flex shrink-0" role="img" aria-label={`Colours: ${colors.map(([name, hex]) => `${name} ${hex}`).join(", ")}`}>
      {colors.map(([name, hex]) => <span key={name} className={g.swatch} style={{ background: hex } as CSSProperties} />)}
    </span>
  );
}

/** The theme's palette and type pairing, so merchants compare looks without opening each one. */
export function TokenSummary({ tokens }: { tokens: LayoutTokens }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Swatches tokens={tokens} />
      <span className="truncate text-[11.5px] text-muted">{fontNames(tokens)}</span>
    </div>
  );
}

/** The store's colours and fonts before and after a change, side by side. */
export function LookChange({ current, next }: { current: LayoutTokens; next: LayoutTokens }) {
  return (
    <dl className={g.lookChange}>
      {[{ label: "Current", tokens: current }, { label: "New", tokens: next }].map(({ label, tokens }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd><Swatches tokens={tokens} /><span>{fontNames(tokens)}</span></dd>
        </div>
      ))}
    </dl>
  );
}

/** Radix tabs list with a sliding pill under the active tab. */
export function SegmentedTabs({ value, items, id }: { value: string; id: string; items: Array<{ value: string; label: string; count?: number }> }) {
  return (
    <TabsList className="relative h-10 gap-0 rounded-full border-border bg-surface-soft p-1">
      {items.map((item) => (
        <TabsTrigger
          key={item.value}
          value={item.value}
          className="relative h-8 rounded-full px-4 text-[13px] data-[state=active]:bg-transparent data-[state=active]:shadow-none"
        >
          {value === item.value ? (
            <motion.span layoutId={`${id}-pill`} aria-hidden className="absolute inset-0 rounded-full bg-card shadow-sm ring-1 ring-black/5" transition={{ type: "spring", stiffness: 420, damping: 34 }} />
          ) : null}
          <span className="relative flex items-center gap-1.5">
            {item.label}
            {item.count !== undefined ? <span className="rounded-full bg-black/5 px-1.5 text-[11px] font-medium tabular-nums text-muted dark:bg-white/10">{item.count}</span> : null}
          </span>
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

/** Single-choice filter chips with the same sliding pill. */
export function PillFilter<T extends string>({ value, onChange, items, id, label }: { value: T; onChange: (value: T) => void; id: string; label: string; items: Array<{ value: T; label: string; count: number }> }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1">
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(item.value)}
            className={cn("relative h-8 rounded-full px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand", active ? "text-card" : "text-muted hover:bg-surface-soft hover:text-ink")}
          >
            {active ? <motion.span layoutId={`${id}-pill`} aria-hidden className="absolute inset-0 rounded-full bg-ink" transition={{ type: "spring", stiffness: 420, damping: 34 }} /> : null}
            <span className="relative">{item.label} <span className={cn("tabular-nums", active ? "text-card/70" : "text-muted/80")}>{item.count}</span></span>
          </button>
        );
      })}
    </div>
  );
}

export const galleryStyles = g;
