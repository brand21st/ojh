import type { CSSProperties } from "react";
import { contrastText } from "@/modules/storefront/config";
import { darkSurface } from "@/modules/storefront/layout/contrast";
import type { LayoutTokens } from "@/modules/storefront/layout/schema";

/** Font stacks and radii for the small theme/layout thumbnails in the marketplace. */
export const FONT_STACK: Record<LayoutTokens["font"], string> = {
  geist: "var(--font-geist-sans), system-ui, sans-serif",
  inter: "Inter, system-ui, sans-serif",
  manrope: "Manrope, system-ui, sans-serif",
  poppins: "Poppins, system-ui, sans-serif",
  playfair: "'Playfair Display', Georgia, serif",
  "dm-serif": "'DM Serif Display', Georgia, serif",
};

export const RADIUS: Record<LayoutTokens["radius"], string> = { sharp: "2px", rounded: "8px", pill: "16px" };

/** `percent` of a colour, see-through. */
const faint = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;

/** The colours a thumbnail needs besides the theme's own, on a light or a dark page. */
export function thumbColors(tokens: LayoutTokens) {
  const dark = darkSurface(tokens);
  const ink = dark?.["--ink"] ?? tokens.ink;
  return {
    ink,
    /** The store's header. In the display type size it takes the page colour, as in the store. */
    bar: dark?.["--bar"] ?? (tokens.scale === "display" ? tokens.background : "rgb(255 255 255 / .7)"),
    card: dark?.["--surface"] ?? "#ffffff",
    /** Photos are this, tinted with the accent. */
    photo: dark?.["--surface"] ?? "#e4e4e7",
    /** A block in the text colour, and what is written on it. */
    block: dark ? dark["--surface"] : tokens.ink,
    edge: faint(ink, dark ? 16 : 6),
    text: faint(ink, 22),
    panel: faint(ink, 6),
    onAccent: contrastText(tokens.accent),
  };
}
export type ThumbColors = ReturnType<typeof thumbColors>;

export function cardStyle(card: LayoutTokens["card"], colors: ThumbColors): CSSProperties {
  if (card === "elevated") return { boxShadow: "0 6px 14px -8px rgb(0 0 0 / .35)", background: colors.card };
  if (card === "plain") return { background: "transparent" };
  return { border: `1px solid ${colors.edge}`, background: colors.card };
}
