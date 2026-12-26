import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** The colours in accountant.css. */
export type Tone = "rose" | "violet" | "blue" | "indigo" | "teal" | "orange" | "fuchsia" | "amber" | "cyan" | "emerald" | "slate";

/** A white icon on a coloured square. Without a tone it takes the colour of what it is in. */
export function Tile({ icon: Icon, tone, className }: { icon: LucideIcon; tone?: Tone; className?: string }) {
  return (
    <span aria-hidden data-tone={tone} className={cn("acct-tile acct-pop inline-flex size-8 shrink-0 items-center justify-center rounded-lg shadow-sm", className)}>
      <Icon className="size-[55%]" />
    </span>
  );
}

/** A share of a whole, 0 to 1. The words next to it say the same, so it is not read out. */
export function Meter({ share, tone, className }: { share: number; tone?: Tone; className?: string }) {
  const width = Math.min(100, Math.max(0, share * 100));
  return (
    <span aria-hidden data-tone={tone} className={cn("acct-track block h-1.5 overflow-hidden rounded-full", className)}>
      <span className="acct-fill acct-grow block h-full rounded-full" style={{ width: `${width}%` }} />
    </span>
  );
}

/** A few choices side by side, one of them on. */
export function Segmented<Key extends string>({ label, value, options, onChange }: { label: string; value: Key; options: ReadonlyArray<{ key: Key; label: string }>; onChange: (key: Key) => void }) {
  return (
    <div role="group" aria-label={label} className="flex max-w-full gap-1 overflow-x-auto rounded-xl border border-border p-1">
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          aria-pressed={value === option.key}
          onClick={() => onChange(option.key)}
          className={cn("min-h-10 shrink-0 rounded-lg px-3 text-sm transition-colors sm:min-h-9", value === option.key ? "acct-active font-medium" : "text-muted hover:text-ink")}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
