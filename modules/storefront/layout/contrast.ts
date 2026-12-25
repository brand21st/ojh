import { contrastText, isHexColor, luminance } from "../config";
import type { LayoutTokens } from "./schema";

/** Text needs this much contrast (WCAG AA). */
const READABLE = 4.5;

/** WCAG contrast of two #rrggbb colours: 1 (the same) to 21 (black on white). */
export function contrastRatio(a: string, b: string) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** A page colour that needs light text. */
export function isDarkColor(hex: string) {
  return isHexColor(hex) && luminance(hex) < 0.18;
}

/** The colour of a category name on the brand colour. Black where neither usual text colour can be read. */
export function tileText(accent: string) {
  const usual = contrastText(accent);
  if (!isHexColor(accent)) return usual;
  return [usual, "#ffffff", "#18181b"].find((color) => contrastRatio(color, accent) >= READABLE) ?? "#000000";
}

/** `share` (0 to 1) of `color` over `base`. */
function mix(base: string, color: string, share: number) {
  return `#${[1, 3, 5].map((at) => {
    const [from, to] = [base, color].map((hex) => parseInt(hex.slice(at, at + 2), 16));
    return Math.round(from + (to - from) * share).toString(16).padStart(2, "0");
  }).join("")}`;
}

/** What is behind a festive countdown: the brand colour, darkened only as far as its cream text and gold heading need. */
export function festiveGround(accent: string) {
  for (let black = 0; isHexColor(accent) && black < 1; black += 0.05) {
    const ground = mix(accent, "#000000", black);
    // The timer's small text is on a slightly lighter box, and the heading is large.
    if (contrastRatio("#fff3df", mix(ground, "#ffffff", 0.11)) >= READABLE && contrastRatio("#ffd37a", ground) >= 3) return ground;
  }
  return "#18181b";
}

/** The colour, lightened only as much as needed to read as text on all of these, and on a card tinted with itself. */
function lightened(color: string, surface: string, grounds: string[]) {
  for (let white = 0; white < 1; white += 0.05) {
    const candidate = mix(color, "#ffffff", white);
    if ([...grounds, mix(surface, candidate, 0.12)].every((ground) => contrastRatio(candidate, ground) >= READABLE)) return candidate;
  }
  return "#ffffff";
}

const raised = (page: string, ink: string) => mix(page, ink, 0.06);

/** Cards are lighter than the page. On a half-dark page that would leave too little contrast, so there they are darker. */
function cardColour(page: string, ink: string) {
  const lighter = raised(page, ink);
  return contrastRatio(ink, lighter) >= 7 ? lighter : mix(page, "#000000", 0.3);
}

/** The CSS variables of a store with a dark page. Null for a light one, which keeps those in marketplace.module.css. */
export function darkSurface({ background: page, ink: chosen, accent, secondary }: Pick<LayoutTokens, "background" | "ink" | "accent" | "secondary">) {
  if (!isDarkColor(page)) return null;
  const ink = [page, cardColour(page, chosen)].every((ground) => contrastRatio(chosen, ground) >= READABLE) ? chosen : "#ffffff";
  const surface = cardColour(page, ink);
  // The split hero is lighter than the page by less than a card is, or as dark as one.
  const split = surface === raised(page, ink) ? mix(page, ink, 0.04) : surface;
  const soft = mix(surface, accent, 0.09);
  const disabled = mix(surface, ink, 0.08);
  const grounds = [page, surface, split, soft, disabled, mix(surface, secondary, 0.12)];
  const text = (color: string) => lightened(color, surface, grounds);
  return {
    "--ink": ink,
    "--surface": surface,
    "--field": surface,
    "--split": split,
    "--accent-soft": soft,
    "--disabled": disabled,
    "--line": mix(page, ink, 0.16),
    "--edge": mix(page, ink, 0.32),
    "--bar": page,
    "--on-ink": page,
    "--soft-ink": text(mix(page, ink, 0.8)),
    "--muted": text(mix(page, ink, 0.64)),
    "--accent-ink": text(accent),
    "--secondary-ink": text(secondary),
    "--ok": text("#5fd39a"),
    "--warn": text("#f0b45a"),
  };
}

/** darkSurface() of a store. The classic store is always light. */
export function darkStore(store: { marketplace?: boolean; layout?: { tokens: LayoutTokens } | null }) {
  return store.marketplace && store.layout ? darkSurface(store.layout.tokens) : null;
}
