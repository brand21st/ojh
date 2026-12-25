"use client";

import { Play } from "lucide-react";
import { useMotionLevel } from "@/components/storefront/store-motion";
import { Button } from "@/components/ui/button";
import { STORE_MOTION, type StoreMotion } from "@/modules/storefront/layout/schema";

const LEVELS: Record<StoreMotion, { label: string; about: string }> = {
  off: { label: "Off", about: "Sections stay still as shoppers scroll." },
  gentle: { label: "Gentle", about: "Sections fade in softly as shoppers scroll." },
  lively: { label: "Lively", about: "Sections slide in and photos open up as shoppers scroll." },
};

/** How much the store moves, and a way to see it again in the preview. */
export function MotionControl({ value, onChange, onPlay }: { value: StoreMotion; onChange: (value: StoreMotion) => void; onPlay: () => void }) {
  const seen = useMotionLevel(value);
  return (
    <div>
      <h3 id="motion-title" className="text-sm font-semibold">Motion</h3>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-labelledby="motion-title" aria-describedby="motion-about" className="flex rounded-lg border border-border bg-surface-soft p-1">
          {STORE_MOTION.map((level) => (
            <label key={level} className="flex h-8 cursor-pointer items-center rounded-md px-3 font-medium text-muted hover:text-ink has-checked:bg-card has-checked:text-ink has-checked:shadow-sm has-focus-visible:outline-2 has-focus-visible:outline-brand max-sm:h-11">
              <input type="radio" name="store-motion" value={level} checked={level === value} onChange={() => onChange(level)} className="sr-only" />
              {LEVELS[level].label}
            </label>
          ))}
        </div>
        <Button type="button" size="xs" variant="secondary" className="max-sm:h-11" disabled={seen === "off"} onClick={onPlay}><Play aria-hidden />Play</Button>
      </div>
      <p id="motion-about" className="mt-2 text-xs text-muted">
        {LEVELS[value].about}{value !== "off" && seen === "off" ? " Your device asks for less motion, so the preview stays still." : ""}
      </p>
    </div>
  );
}
