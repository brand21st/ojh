import { layoutTokensSchema, type StoreLayout } from "@/modules/storefront/layout/schema";
import { STORE_THEMES } from "@/modules/storefront/layout/themes";

export type LookParams = { look?: string; bg?: string; ink?: string; accent?: string; card?: string; scale?: string };

/** Dev-only. `&look=<theme id>` puts a theme's colours, fonts and header on a fixture, without its sections; `&bg=`, `&ink=`, `&accent=` (hex without #), `&card=` and `&scale=` change one part of it. */
export function withLook<T extends StoreLayout | null>(layout: T, { look, bg, ink, accent, card, scale }: LookParams): T {
  if (!layout) return layout;
  const chosen = { background: bg && `#${bg}`, ink: ink && `#${ink}`, accent: accent && `#${accent}`, card, scale };
  const changes = Object.fromEntries(Object.entries(chosen).filter(([, value]) => value));
  return { ...layout, tokens: layoutTokensSchema.parse({ ...layout.tokens, ...STORE_THEMES.find((theme) => theme.id === look)?.tokens, ...changes }) };
}
