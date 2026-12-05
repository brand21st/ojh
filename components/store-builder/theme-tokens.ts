import type { CSSProperties } from "react";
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

export function cardStyle(card: LayoutTokens["card"]): CSSProperties {
  if (card === "elevated") return { boxShadow: "0 6px 14px -8px rgb(0 0 0 / .35)", background: "#fff" };
  if (card === "plain") return { background: "transparent" };
  return { border: "1px solid rgb(0 0 0 / .1)", background: "#fff" };
}
