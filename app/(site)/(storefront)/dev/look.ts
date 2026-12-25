import { layoutTokensSchema, type StoreLayout } from "@/modules/storefront/layout/schema";

export type LookParams = { look?: string; bg?: string; ink?: string; accent?: string; card?: string; scale?: string };

const MAISON = { background: "#14110f", ink: "#f3e9dc", accent: "#d9b36c", font: "manrope", headingFont: "playfair", radius: "sharp", header: "inline", card: "plain", scale: "display" };

const LOOKS: Record<string, object> = {
  maison: MAISON,
  cinema: { background: "#fbf7f4", ink: "#2a1018", accent: "#8f1239", font: "manrope", headingFont: "playfair", radius: "sharp", header: "inline", card: "plain", scale: "display" },
  living: { background: "#f3f1ea", ink: "#23291f", accent: "#4b5d3a", font: "manrope", headingFont: "manrope", radius: "pill", header: "inline", card: "plain", scale: "display" },
  spotlight: { background: "#ece9e2", ink: "#22190f", accent: "#8a4b12", font: "manrope", headingFont: "dm-serif", radius: "pill", header: "inline", card: "plain", scale: "display" },
  utsav: { background: "#fff8ec", ink: "#3d0a22", accent: "#c2185b", font: "poppins", headingFont: "poppins", radius: "pill", header: "inline", card: "plain", scale: "display" },
  runway: { background: "#f4f4f2", ink: "#0b0b0b", accent: "#0b0b0b", font: "inter", headingFont: "inter", radius: "sharp", header: "inline", card: "plain", scale: "display" },
};

/** Dev-only. `&look=maison|cinema|living|spotlight|utsav|runway` puts a mockup's look on a fixture; `&bg=`, `&ink=`, `&accent=` (hex without #), `&card=` and `&scale=` change one part of it. */
export function withLook<T extends StoreLayout | null>(layout: T, { look, bg, ink, accent, card, scale }: LookParams): T {
  if (!layout) return layout;
  const chosen = { background: bg && `#${bg}`, ink: ink && `#${ink}`, accent: accent && `#${accent}`, card, scale };
  const changes = Object.fromEntries(Object.entries(chosen).filter(([, value]) => value));
  return { ...layout, tokens: layoutTokensSchema.parse({ ...layout.tokens, ...LOOKS[look ?? ""], ...changes }) };
}
