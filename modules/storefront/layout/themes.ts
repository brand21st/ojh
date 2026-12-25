import { FESTIVE_TEXT, isSampleReview, PREMIUM_TITLES } from "./premium";
import {
  MAX_SECTIONS,
  SECTION_SETTINGS,
  defaultSections,
  layoutTokensSchema,
  makeSection,
  normalizeSections,
  sectionPhotoUrls,
  type LayoutSection,
  type LayoutTokens,
  type SectionType,
  type StoreLayout,
  storeLayoutSchema,
} from "./schema";

/** The 20 business categories merchants pick from; drive theme recommendations. */
export const BUSINESS_CATEGORIES = [
  { id: "fashion", label: "Fashion & Apparel" },
  { id: "ethnic", label: "Sarees & Ethnic Wear" },
  { id: "jewellery", label: "Jewellery & Accessories" },
  { id: "beauty", label: "Beauty & Cosmetics" },
  { id: "ayurveda", label: "Skincare & Ayurveda" },
  { id: "wellness", label: "Health & Wellness" },
  { id: "food", label: "Food & Snacks" },
  { id: "grocery", label: "Spices & Groceries" },
  { id: "home-decor", label: "Home Decor" },
  { id: "kitchen", label: "Kitchen & Dining" },
  { id: "furniture", label: "Furniture" },
  { id: "electronics", label: "Electronics & Gadgets" },
  { id: "mobile", label: "Mobile Accessories" },
  { id: "books", label: "Books & Stationery" },
  { id: "kids", label: "Toys & Kids" },
  { id: "baby", label: "Baby Care" },
  { id: "handicrafts", label: "Handicrafts & Art" },
  { id: "gifts", label: "Gifts & Festive" },
  { id: "pets", label: "Pet Supplies" },
  { id: "sports", label: "Sports & Fitness" },
] as const;
export type BusinessCategory = (typeof BUSINESS_CATEGORIES)[number]["id"];
export const BUSINESS_CATEGORY_IDS = BUSINESS_CATEGORIES.map((c) => c.id) as BusinessCategory[];

export type StoreThemeDefinition = {
  id: string;
  /** One of the animated looks. */
  premium?: true;
  name: string;
  tagline: string;
  description: string;
  recommendedFor: BusinessCategory[];
  tokens: LayoutTokens;
  /** Section types in order; existing merchant content is reused by type on install. */
  sections: SectionType[];
  /** Conversion features the theme leans on, shown in the marketplace card. */
  highlights: string[];
  /** Presentation settings (never content) the theme applies to its sections, e.g. hero or category layout. */
  presentation?: {
    hero?: LayoutSection<"hero">["settings"]["style"];
    categories?: LayoutSection<"category_grid">["settings"]["style"];
    categoriesEyebrow?: string;
    announcement?: "static" | "marquee";
    featured?: LayoutSection<"featured_products">["settings"]["display"];
    /** Featured products show the newest ones when none are picked. */
    autoFill?: true;
    countdown?: "festive";
  };
  /** Seed a starter header menu when the merchant has none (inline / split headers show links in the bar). */
  starterMenu?: boolean;
};

const t = (tokens: Partial<LayoutTokens>) => layoutTokensSchema.parse(tokens);

export const STORE_THEMES: StoreThemeDefinition[] = [
  {
    id: "classic",
    name: "Classic",
    tagline: "Clean and familiar",
    description: "The PostBus default. A bright, fast catalog-first store that works for any product.",
    recommendedFor: [...BUSINESS_CATEGORY_IDS],
    tokens: t({}),
    sections: ["hero", "trust_badges", "category_grid", "featured_products", "bundles", "best_sellers", "catalog"],
    highlights: ["Search-first header", "COD and delivery badges", "Bundles row"],
  },
  {
    id: "couture",
    name: "Couture",
    tagline: "Editorial fashion",
    description: "Serif headlines, sharp edges and big imagery for apparel and ethnic wear brands.",
    recommendedFor: ["fashion", "ethnic", "jewellery"],
    tokens: t({ accent: "#18181b", secondary: "#9f1239", background: "#ffffff", ink: "#111111", font: "inter", headingFont: "playfair", radius: "sharp", card: "plain", header: "centered" }),
    sections: ["hero", "collection", "featured_products", "video_shopping", "testimonials", "catalog"],
    highlights: ["Centered logo header", "Collection rows", "Lookbook videos"],
  },
  {
    id: "lumiere",
    name: "Lumière",
    tagline: "Quiet luxury",
    description: "Ivory and gold with refined serif type. Built for jewellery, fragrance and premium gifting.",
    recommendedFor: ["jewellery", "beauty", "gifts"],
    tokens: t({ accent: "#a16207", secondary: "#1e293b", background: "#faf7f0", ink: "#1c1917", font: "manrope", headingFont: "dm-serif", radius: "sharp", card: "elevated", header: "centered" }),
    sections: ["hero", "trust_badges", "featured_products", "rich_text", "testimonials", "catalog"],
    highlights: ["Brand story block", "Elevated product cards", "Reviews"],
  },
  {
    id: "glow",
    name: "Glow",
    tagline: "Soft and bright beauty",
    description: "Blush tones and rounded pills that make skincare and cosmetics feel friendly.",
    recommendedFor: ["beauty", "ayurveda", "baby"],
    tokens: t({ accent: "#db2777", secondary: "#7c3aed", background: "#fff7f9", ink: "#1f1720", font: "poppins", headingFont: "poppins", radius: "pill", card: "elevated", header: "classic" }),
    sections: ["hero", "trust_badges", "best_sellers", "video_shopping", "bundles", "testimonials", "catalog"],
    highlights: ["Routine bundles", "Tutorial videos", "Ratings"],
  },
  {
    id: "ayur",
    name: "Ayur",
    tagline: "Natural and herbal",
    description: "Earthy greens and calm spacing for Ayurveda, wellness and natural products.",
    recommendedFor: ["ayurveda", "wellness", "grocery", "food"],
    tokens: t({ accent: "#3f6212", secondary: "#a16207", background: "#f7f7f0", ink: "#1a2e05", font: "manrope", headingFont: "dm-serif", radius: "rounded", card: "bordered", header: "classic" }),
    sections: ["hero", "trust_badges", "category_grid", "featured_products", "rich_text", "testimonials", "catalog"],
    highlights: ["Ingredients story", "Trust badges", "Category tiles"],
  },
  {
    id: "fresh-mart",
    name: "Fresh Mart",
    tagline: "Quick grocery shopping",
    description: "Dense, scannable grids and best sellers up top so repeat buyers check out fast.",
    recommendedFor: ["food", "grocery", "kitchen", "pets"],
    tokens: t({ accent: "#16a34a", secondary: "#ea580c", background: "#f6f8f5", ink: "#14231a", font: "inter", headingFont: "inter", radius: "rounded", card: "bordered", header: "classic", density: "compact" }),
    sections: ["hero", "category_grid", "best_sellers", "promo_banner", "bundles", "catalog"],
    highlights: ["Compact grid", "Offer banner", "Combo packs"],
  },
  {
    id: "volt",
    name: "Volt",
    tagline: "Tech and gadgets",
    description: "Crisp blue on slate with sharp cards and spec-friendly product rows.",
    recommendedFor: ["electronics", "mobile", "sports"],
    tokens: t({ accent: "#2563eb", secondary: "#0f172a", background: "#f4f6fa", ink: "#0b1220", font: "inter", headingFont: "inter", radius: "sharp", card: "bordered", header: "minimal", density: "compact" }),
    sections: ["hero", "trust_badges", "featured_products", "video_shopping", "upsell", "best_sellers", "catalog"],
    highlights: ["Product demo videos", "Upsell accessories", "Minimal header"],
  },
  {
    id: "nest",
    name: "Nest",
    tagline: "Warm home living",
    description: "Warm sand tones and serif headings for decor, furniture and kitchenware.",
    recommendedFor: ["home-decor", "furniture", "kitchen", "handicrafts"],
    tokens: t({ accent: "#b45309", secondary: "#365314", background: "#faf6f0", ink: "#292524", font: "manrope", headingFont: "playfair", radius: "rounded", card: "elevated", header: "centered" }),
    sections: ["hero", "category_grid", "collection", "featured_products", "testimonials", "catalog"],
    highlights: ["Room-by-room collections", "Large imagery", "Reviews"],
  },
  {
    id: "bazaar",
    name: "Bazaar",
    tagline: "Festive and vibrant",
    description: "Saffron and magenta energy for festive drops, handicrafts and gifting seasons.",
    recommendedFor: ["gifts", "handicrafts", "ethnic", "food"],
    tokens: t({ accent: "#ea580c", secondary: "#be185d", background: "#fff8f0", ink: "#2a1606", font: "poppins", headingFont: "poppins", radius: "pill", card: "elevated", header: "classic" }),
    sections: ["hero", "promo_banner", "category_grid", "featured_products", "bundles", "testimonials", "catalog"],
    highlights: ["Festival offer banner", "Gift bundles", "Bright CTAs"],
  },
  {
    id: "playtime",
    name: "Playtime",
    tagline: "Fun for families",
    description: "Cheerful colour and chunky rounded shapes for toys, kids, books and pets.",
    recommendedFor: ["kids", "baby", "books", "pets"],
    tokens: t({ accent: "#f59e0b", secondary: "#7c3aed", background: "#fffdf5", ink: "#1e1b4b", font: "poppins", headingFont: "poppins", radius: "pill", card: "elevated", header: "classic" }),
    sections: ["hero", "category_grid", "best_sellers", "bundles", "testimonials", "catalog"],
    highlights: ["Age/category tiles", "Gift sets", "Parent reviews"],
  },
  {
    id: "verdant",
    name: "Verdant",
    tagline: "Lush and immersive",
    description: "Deep greens, a full-bleed hero, a photo mosaic of categories and a floating tab bar on phones. Made for plants, organic and outdoor brands.",
    recommendedFor: ["home-decor", "ayurveda", "wellness", "gifts"],
    tokens: t({ accent: "#166534", secondary: "#a3b18a", background: "#f5f7f2", ink: "#0f2417", font: "inter", headingFont: "playfair", radius: "pill", card: "plain", header: "inline", mobileNav: true }),
    sections: ["hero", "category_grid", "featured_products", "best_sellers", "testimonials", "catalog"],
    highlights: ["Category mosaic", "Bottom tab bar on phones", "Scrolling offers bar"],
    presentation: { hero: "covers", categories: "mosaic", announcement: "marquee" },
    starterMenu: true,
  },
  {
    id: "aurum",
    name: "Aurum",
    tagline: "Gallery-clean luxury",
    description: "Generous white space, serif headings, edge-to-edge banners and captioned square photos. Lets jewellery and premium products shine.",
    recommendedFor: ["jewellery", "beauty", "handicrafts", "ethnic"],
    tokens: t({ accent: "#1f6f5c", secondary: "#b08d57", background: "#ffffff", ink: "#1c1917", font: "manrope", headingFont: "playfair", radius: "sharp", card: "plain", header: "inline" }),
    sections: ["hero", "category_grid", "featured_products", "rich_text", "best_sellers", "catalog"],
    highlights: ["Menu in the header", "Captioned category photos", "Brand story"],
    presentation: { hero: "covers", categories: "photo" },
    starterMenu: true,
  },
  {
    id: "mono",
    name: "Mono",
    tagline: "Bold fashion statement",
    description: "Black and white with an oversized headline hero and a row of products for every category. Built for apparel and lifestyle drops.",
    recommendedFor: ["fashion", "ethnic", "sports", "mobile"],
    tokens: t({ accent: "#111111", secondary: "#dc2626", background: "#ffffff", ink: "#0a0a0a", font: "inter", headingFont: "inter", radius: "pill", card: "plain", header: "inline" }),
    sections: ["hero", "category_grid", "featured_products", "promo_banner", "catalog"],
    highlights: ["Statement headline hero", "Products by category rows", "Black pill buttons"],
    presentation: { hero: "statement", categories: "rows", categoriesEyebrow: "Curated for you" },
    starterMenu: true,
  },
  {
    id: "atelier",
    name: "Atelier",
    tagline: "Refined boutique",
    description: "Split hero, a centred logo with menu on the left, a scrolling offers bar and a countdown for limited drops. For bags, shoes and designer goods.",
    recommendedFor: ["fashion", "jewellery", "furniture", "gifts"],
    tokens: t({ accent: "#4a2c21", secondary: "#b45309", background: "#f7f5f2", ink: "#1c1917", font: "inter", headingFont: "manrope", radius: "sharp", card: "plain", header: "split" }),
    sections: ["hero", "countdown", "featured_products", "category_grid", "testimonials", "catalog"],
    highlights: ["Split hero", "Limited-drop countdown", "Centred logo header"],
    presentation: { hero: "split", categories: "photo", announcement: "marquee" },
    starterMenu: true,
  },
  {
    id: "pulse",
    name: "Pulse",
    tagline: "Bold performance",
    description: "High-contrast red and black with strong type for sports, fitness and supplements.",
    recommendedFor: ["sports", "wellness", "fashion"],
    tokens: t({ accent: "#dc2626", secondary: "#18181b", background: "#f7f7f7", ink: "#0a0a0a", font: "inter", headingFont: "inter", radius: "sharp", card: "plain", header: "minimal" }),
    sections: ["hero", "promo_banner", "featured_products", "video_shopping", "best_sellers", "catalog"],
    highlights: ["Launch banner", "Training videos", "Best sellers"],
  },
  {
    id: "cinema",
    premium: true,
    name: "Cinema",
    tagline: "Photos that fill the screen",
    description: "Full-screen photos that slowly move and change, on warm ivory with deep wine. For sarees, ethnic wear and fashion.",
    recommendedFor: ["ethnic", "fashion"],
    tokens: t({ accent: "#8f1239", secondary: "#b08d57", background: "#fbf7f4", ink: "#2a1018", font: "manrope", headingFont: "playfair", radius: "sharp", card: "plain", header: "inline", scale: "display" }),
    sections: ["hero", "scrolling_words", "featured_products", "tile_mosaic", "photo_strip", "catalog"],
    highlights: ["Moving photo hero", "Big scrolling words", "Photo tiles"],
    presentation: { hero: "moving", featured: "grid", autoFill: true },
    starterMenu: true,
  },
  {
    id: "runway",
    premium: true,
    name: "Runway",
    tagline: "Oversized and sharp",
    description: "Tall photo cards you swipe sideways, with oversized black type. For clothing drops.",
    recommendedFor: ["fashion", "sports"],
    tokens: t({ accent: "#0b0b0b", secondary: "#6b7280", background: "#f4f4f2", ink: "#0b0b0b", font: "inter", headingFont: "inter", radius: "sharp", card: "plain", header: "inline", scale: "display" }),
    sections: ["scrolling_words", "featured_products", "shop_look", "photo_strip", "catalog"],
    highlights: ["Tall swipe cards", "Shop the look", "Scrolling photo strip"],
    presentation: { featured: "tall", autoFill: true },
    starterMenu: true,
  },
  {
    id: "maison",
    premium: true,
    name: "Maison",
    tagline: "Quiet, dark luxury",
    description: "Cream and gold on near-black, with a story that changes as you scroll. For jewellery and gifting.",
    recommendedFor: ["jewellery", "gifts"],
    tokens: t({ accent: "#d9b36c", secondary: "#8c6a3f", background: "#14110f", ink: "#f3e9dc", font: "manrope", headingFont: "playfair", radius: "sharp", card: "plain", header: "inline", scale: "display" }),
    sections: ["hero", "story_steps", "featured_products", "product_spotlight", "catalog"],
    highlights: ["Hero with two photos", "Your story in steps", "Product spotlight"],
    presentation: { hero: "duo", featured: "grid", autoFill: true },
    starterMenu: true,
  },
  {
    id: "spotlight",
    premium: true,
    name: "Spotlight",
    tagline: "One star product",
    description: "One product gets the whole stage, on warm stone with amber. For stores with a few products.",
    recommendedFor: ["beauty", "wellness", "ayurveda"],
    tokens: t({ accent: "#8a4b12", secondary: "#4b5d3a", background: "#ece9e2", ink: "#22190f", font: "manrope", headingFont: "dm-serif", radius: "pill", card: "plain", header: "inline", scale: "display" }),
    sections: ["product_spotlight", "scrolling_words", "story_steps", "featured_products", "catalog"],
    highlights: ["Large product spotlight", "How it works in steps", "Big scrolling words"],
    presentation: { featured: "rail", autoFill: true },
    starterMenu: true,
  },
  {
    id: "living",
    premium: true,
    name: "Living",
    tagline: "Shop the room",
    description: "Tap the dots in a room photo to shop it, on soft linen with olive. For decor, furniture and kitchen.",
    recommendedFor: ["home-decor", "furniture", "kitchen"],
    tokens: t({ accent: "#4b5d3a", secondary: "#b45309", background: "#f3f1ea", ink: "#23291f", font: "manrope", headingFont: "manrope", radius: "pill", card: "plain", header: "inline", scale: "display" }),
    sections: ["tile_mosaic", "shop_look", "before_after", "featured_products", "catalog"],
    highlights: ["Photo tiles", "Shop from a room photo", "Before and after"],
    presentation: { featured: "grid", autoFill: true },
    starterMenu: true,
  },
  {
    id: "utsav",
    premium: true,
    name: "Utsav",
    tagline: "Made for festivals",
    description: "Falling petals, a live countdown and gift ideas, on cream with bright pink. For festivals and sale weeks.",
    recommendedFor: ["gifts", "food", "handicrafts"],
    tokens: t({ accent: "#c2185b", secondary: "#b45309", background: "#fff8ec", ink: "#3d0a22", font: "poppins", headingFont: "poppins", radius: "pill", card: "plain", header: "inline", scale: "display" }),
    sections: ["countdown", "tile_mosaic", "featured_products", "photo_strip", "catalog"],
    highlights: ["Festive countdown", "Gift tiles", "Scrolling photo strip"],
    presentation: { countdown: "festive", featured: "grid", autoFill: true },
    starterMenu: true,
  },
];

/** The AI Website Builder does not know the premium sections, so it neither picks nor is offered the looks made for them. */
export const AI_THEMES = STORE_THEMES.filter((theme) => !theme.premium);

/** A premium theme or layout. Each layout has the id of its look. */
const isPremium = (id: string) => STORE_THEMES.some((theme) => theme.id === id && theme.premium);

export function findTheme(id: string | null | undefined) {
  return STORE_THEMES.find((theme) => theme.id === id) ?? STORE_THEMES[0];
}

/** Themes made for the category first (most specific first), then the rest. Classic is always offered. */
export function recommendThemes(category: string | null | undefined): StoreThemeDefinition[] {
  if (!category || !BUSINESS_CATEGORY_IDS.includes(category as BusinessCategory)) return STORE_THEMES;
  const score = (theme: StoreThemeDefinition) => {
    if (theme.id === "classic") return 50;
    const index = theme.recommendedFor.indexOf(category as BusinessCategory);
    return index === -1 ? 100 : index;
  };
  return [...STORE_THEMES].sort((a, b) => score(a) - score(b));
}

export function isRecommended(theme: StoreThemeDefinition, category: string | null | undefined) {
  return Boolean(category) && theme.id !== "classic" && theme.recommendedFor.includes(category as BusinessCategory);
}

/** The built-in labels and titles, which nobody wrote. */
const BEFORE_AFTER = SECTION_SETTINGS.before_after.parse({});
const COUNTDOWN_TITLES: string[] = ["", SECTION_SETTINGS.countdown.parse({}).title, FESTIVE_TEXT.title];

/**
 * Sections a merchant filled in themselves; installing a theme must never drop them. A title or end date alone does not
 * count where a layout can supply it, or empty sections would pile up.
 */
export function hasMerchantContent(section: LayoutSection): boolean {
  if (sectionPhotoUrls(section).length) return true;
  const settings = section.settings as Record<string, unknown>;
  switch (section.type) {
    case "hero":
      return Boolean(settings.title || settings.subtitle);
    case "countdown":
      return Boolean(settings.body || (settings.endsAt && !settings.endsAtAuto)) || !COUNTDOWN_TITLES.includes(settings.title as string);
    case "testimonials":
      return (section as LayoutSection<"testimonials">).settings.items.some((item) => Boolean(item.name || item.quote) && !isSampleReview(item));
    case "scrolling_words":
      return (section as LayoutSection<"scrolling_words">).settings.words.some(Boolean);
    case "product_spotlight":
      return Boolean(settings.productId || settings.title || settings.body);
    case "before_after": {
      const { beforeLabel, afterLabel } = (section as LayoutSection<"before_after">).settings;
      return !["", BEFORE_AFTER.beforeLabel].includes(beforeLabel) || !["", BEFORE_AFTER.afterLabel].includes(afterLabel);
    }
    case "shop_look":
      return (section as LayoutSection<"shop_look">).settings.points.length > 0;
    case "tile_mosaic":
      return (section as LayoutSection<"tile_mosaic">).settings.tiles.some((tile) => Boolean(tile.label));
    case "story_steps":
      return (section as LayoutSection<"story_steps">).settings.steps.some((step) => Boolean(step.title || step.body));
    case "trust_badges":
    case "faq":
      return Array.isArray(settings.items) && settings.items.length > 0;
    case "video_shopping":
      return Array.isArray(settings.videos) && settings.videos.length > 0;
    case "rich_text":
      return Boolean(settings.body);
    case "image_text":
      return Boolean(settings.body || settings.imageUrl);
    case "contact_details":
      return true;
    case "promo_banner":
      return Boolean(settings.body || settings.ctaHref || settings.imageUrl);
    case "collection":
      return Boolean(settings.categoryId);
    case "category_grid":
      return (section as LayoutSection<"category_grid">).settings.categoryIds.length > 0;
    default:
      return false;
  }
}

/** Whether a premium look or layout set how these sections show. */
export const isPremiumDesign = ({ themeId, layoutId }: Pick<StoreLayout, "themeId" | "layoutId">) => isPremium(themeId) || isPremium(layoutId);

/** The theme's tokens, with the merchant's own colours if they keep them. */
export function themedTokens(base: StoreLayout, theme: StoreThemeDefinition, keepBrandColors = false): LayoutTokens {
  return keepBrandColors ? { ...theme.tokens, accent: base.tokens.accent, secondary: base.tokens.secondary } : { ...theme.tokens };
}

/**
 * Applies a theme to a draft layout. Tokens come from the theme (optionally keeping the
 * merchant's brand colours). With applyLayout, the section order follows the theme but every
 * existing section's settings are reused by type, and filled-in sections the theme does not
 * use are kept (hidden) at the end. Nothing the merchant wrote is ever deleted.
 */
export function installTheme(
  current: StoreLayout | null,
  theme: StoreThemeDefinition,
  options: { keepBrandColors?: boolean; applyLayout?: boolean } = {}
): StoreLayout {
  const base = current ?? storeLayoutSchema.parse({ sections: defaultSections() });
  const tokens = themedTokens(base, theme, options.keepBrandColors);
  // With only the style changing, a premium layout stays in place.
  const leavesPremium = !theme.premium && isPremiumDesign(base) && (options.applyLayout || !isPremium(base.layoutId));
  const titled = options.applyLayout ? withoutPremiumTitles(base) : base.sections;
  const existing = leavesPremium ? titled.map(withoutPremiumDisplay) : titled;
  if (!options.applyLayout) {
    const sections = existing.map((section) => withPresentation(section, theme));
    return { ...base, themeId: theme.id, tokens, header: themedHeader(base, theme, sections), sections };
  }

  const sections = normalizeSections(arrangeSections(existing, theme.sections).map((section) => withPresentation(section, theme)));
  // The theme's own structure replaces any layout picked from the library.
  return { ...base, themeId: theme.id, layoutId: "", tokens, header: themedHeader(base, theme, sections), sections };
}

/** How many new sections fit in a design beside `existing` ones, which are never left out for them. */
export const roomForNew = (existing: number) => Math.max(0, MAX_SECTIONS - existing);

/**
 * Orders sections to match `plan` (a list of section types). Existing sections are reused by
 * type, in their current order, so a plan asking for two category grids takes the merchant's
 * first two. Missing types get a fresh section from `create`. Filled-in sections the plan does
 * not use are kept, hidden, just before the catalog. When that is more than a design can hold,
 * the last fresh sections are left out, never an existing one. The result is not normalized.
 */
export function arrangeSections<T extends SectionType>(
  current: LayoutSection[],
  plan: readonly T[],
  create: (type: T, index: number) => LayoutSection = (type) => makeSection(type, type === "catalog" ? "catalog" : undefined)
): LayoutSection[] {
  const pool = [...current];
  const reused = plan.map((type) => {
    const at = pool.findIndex((section) => section.type === type);
    return at === -1 ? null : { ...pool.splice(at, 1)[0], visible: true };
  });
  const kept = pool.filter(hasMerchantContent).map((section) => ({ ...section, visible: false }));
  // The catalog is always there, so a fresh one takes its place first.
  const needsCatalog = plan.some((type, index) => type === "catalog" && !reused[index]);
  let room = roomForNew(kept.length + reused.filter(Boolean).length + (needsCatalog ? 1 : 0));
  const ordered = plan.flatMap((type, index): LayoutSection[] => {
    const own = reused[index];
    if (own) return [own];
    return type === "catalog" || room-- > 0 ? [create(type, index)] : [];
  });
  const catalogIndex = ordered.findIndex((section) => section.type === "catalog");
  ordered.splice(catalogIndex === -1 ? ordered.length : catalogIndex, 0, ...kept);
  return ordered;
}

/** The sections without the titles a premium layout supplied. A premium look supplies none, so without such a layout they are the seller's. */
export function withoutPremiumTitles({ layoutId, sections }: StoreLayout): LayoutSection[] {
  return isPremium(layoutId) ? sections.map((section) => withoutTitles(section, PREMIUM_TITLES[section.type])) : sections;
}

/** Undoes what the premium looks and layouts set on featured products and the older ones do not know. */
export function withoutPremiumDisplay(section: LayoutSection): LayoutSection {
  if (section.type !== "featured_products") return section;
  const settings = section.settings as LayoutSection<"featured_products">["settings"];
  return { ...section, settings: { ...settings, display: settings.display === "tall" ? "grid" : settings.display, autoFill: false } as LayoutSection["settings"] };
}

/** The section with its built-in title when it has one of `titles`, which a layout supplied. */
export function withoutTitles(section: LayoutSection, titles: string[] = []): LayoutSection {
  if (!titles.includes((section.settings as { title?: string }).title ?? "")) return section;
  const { title } = SECTION_SETTINGS[section.type].parse({}) as { title?: string };
  return { ...section, settings: { ...section.settings, title } as LayoutSection["settings"] };
}

/** Gives a countdown without an end date one a week out, as it needs one to show. A festive one shows without. */
export function withAutomaticEnd(settings: LayoutSection<"countdown">["settings"]): LayoutSection<"countdown">["settings"] {
  if (settings.endsAt || settings.style === "festive") return settings;
  return { ...settings, endsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), endsAtAuto: true };
}

/** Takes out an end date that a theme or layout set. */
export function withoutAutomaticEnd(settings: LayoutSection<"countdown">["settings"]): LayoutSection<"countdown">["settings"] {
  return settings.endsAtAuto ? { ...settings, endsAt: null, endsAtAuto: false } : settings;
}

/**
 * Applies a theme's presentation choices: styles, never the merchant's text, products or dates. The end date of a countdown
 * is the exception while the merchant has not set one: older themes give it an automatic one, premium looks take that out.
 */
export function withPresentation(section: LayoutSection, theme: StoreThemeDefinition): LayoutSection {
  const look = theme.presentation;
  if (!look) return section;
  if (section.type === "hero" && look.hero) return { ...section, settings: { ...section.settings, style: look.hero } as LayoutSection["settings"] };
  if (section.type === "category_grid" && look.categories) {
    const settings = section.settings as LayoutSection<"category_grid">["settings"];
    return { ...section, settings: { ...settings, style: look.categories, eyebrow: settings.eyebrow || look.categoriesEyebrow || "" } as LayoutSection["settings"] };
  }
  if (section.type === "featured_products" && (look.featured || look.autoFill)) {
    const settings = section.settings as LayoutSection<"featured_products">["settings"];
    return { ...section, settings: { ...settings, display: look.featured ?? settings.display, autoFill: look.autoFill ?? settings.autoFill } as LayoutSection["settings"] };
  }
  if (section.type === "countdown") {
    const settings = section.settings as LayoutSection<"countdown">["settings"];
    const next = theme.premium
      ? { ...withoutAutomaticEnd(settings), style: look.countdown ?? settings.style }
      : withAutomaticEnd(settings);
    return { ...section, settings: next as LayoutSection["settings"] };
  }
  return section;
}

export function themedHeader(base: StoreLayout, theme: StoreThemeDefinition, sections: LayoutSection[]): StoreLayout["header"] {
  const header = { ...base.header, announcement: { ...base.header.announcement } };
  if (theme.presentation?.announcement) header.announcement.style = theme.presentation.announcement;
  if (theme.starterMenu && !header.menu.length) header.menu = starterMenu(sections);
  return header;
}

/** A short header menu pointing at the page's own sections, for stores that have not written one. */
export function starterMenu(sections: LayoutSection[]): StoreLayout["header"]["menu"] {
  const visible = (type: SectionType) => sections.find((section) => section.type === type && section.visible);
  const menu: StoreLayout["header"]["menu"] = [{ label: "Shop all", kind: "section", value: "catalog" }];
  const categories = visible("category_grid");
  if (categories) menu.push({ label: "Collections", kind: "section", value: categories.id });
  const best = visible("best_sellers") ?? visible("featured_products");
  if (best) menu.push({ label: best.type === "best_sellers" ? "Best sellers" : "New in", kind: "section", value: best.id });
  menu.push({ label: "Shipping", kind: "policy", value: "shipping" });
  return menu;
}
