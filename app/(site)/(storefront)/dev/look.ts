import { layoutTokensSchema, type StoreLayout } from "@/modules/storefront/layout/schema";

export type LookParams = { look?: string; bg?: string; ink?: string; accent?: string; card?: string; scale?: string };

const MAISON = { background: "#14110f", ink: "#f3e9dc", accent: "#d9b36c", font: "manrope", headingFont: "playfair", radius: "sharp", header: "inline", card: "plain", scale: "display" };

const LOOKS: Record<string, object> = {
  maison: MAISON,
  cinema: { background: "#fbf7f4", ink: "#2a1018", accent: "#8f1239", font: "manrope", headingFont: "playfair", radius: "sharp", header: "inline", card: "plain", scale: "display" },
  living: { background: "#f3f1ea", ink: "#23291f", accent: "#4b5d3a", font: "manrope", headingFont: "manrope", radius: "pill", header: "inline", card: "plain", scale: "display" },
};

/** Dev-only. `&look=maison|cinema|living` puts a mockup's look on a fixture; `&bg=`, `&ink=`, `&accent=` (hex without #), `&card=` and `&scale=` change one part of it. */
export function withLook<T extends StoreLayout | null>(layout: T, { look, bg, ink, accent, card, scale }: LookParams): T {
  if (!layout) return layout;
  const chosen = { background: bg && `#${bg}`, ink: ink && `#${ink}`, accent: accent && `#${accent}`, card, scale };
  const changes = Object.fromEntries(Object.entries(chosen).filter(([, value]) => value));
  return { ...layout, tokens: layoutTokensSchema.parse({ ...layout.tokens, ...LOOKS[look ?? ""], ...changes }) };
}
