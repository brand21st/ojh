import { makeSection, normalizeSections, SECTION_SETTINGS, type LayoutSection, type SectionType, type StoreLayout, storeLayoutSchema, defaultSections } from "./schema";
import { FESTIVE_TEXT } from "./premium";
import {
  arrangeSections,
  BUSINESS_CATEGORY_IDS,
  findTheme,
  isPremiumDesign,
  starterMenu,
  themedHeader,
  themedTokens,
  withAutomaticEnd,
  withoutAutomaticEnd,
  withoutPremiumDisplay,
  type BusinessCategory,
} from "./themes";

/**
 * Layout library: ready-made home-page structures. A layout decides which sections appear, in
 * what order and in which presentation style. It touches theme tokens (colours, fonts, header)
 * only when the merchant also takes a premium layout's matching look, and never deletes anything
 * the merchant wrote, so any layout works with any theme.
 */

type HeroStyle = LayoutSection<"hero">["settings"]["style"];
type CategoryStyle = LayoutSection<"category_grid">["settings"]["style"];
type VideoLayout = LayoutSection<"video_shopping">["settings"]["layout"];
type ProductDisplay = LayoutSection<"featured_products">["settings"]["display"];

export type LayoutBlock =
  | { type: "hero"; style: HeroStyle }
  | { type: "category_grid"; style: CategoryStyle; title?: string; eyebrow?: string }
  | { type: "video_shopping"; style: VideoLayout; title?: string }
  | { type: "featured_products"; display?: ProductDisplay; title?: string; autoFill?: true }
  | { type: "best_sellers"; display?: Exclude<ProductDisplay, "tall">; title?: string }
  | { type: "countdown"; style?: "festive"; title?: string }
  | { type: Exclude<SectionType, "hero" | "category_grid" | "video_shopping" | "featured_products" | "best_sellers" | "countdown">; title?: string };

export type LayoutGoal = "browse" | "brand" | "offer" | "video" | "single-product" | "repeat-buy" | "social";

export type StoreLayoutPreset = {
  id: string;
  /** One of the animated layouts. */
  premium?: true;
  /** Id of the theme with the matching colours and fonts. */
  look?: string;
  name: string;
  tagline: string;
  description: string;
  goal: LayoutGoal;
  recommendedFor: BusinessCategory[];
  blocks: LayoutBlock[];
  /** Presentation of the announcement bar (its text stays the merchant's). */
  announcement?: "static" | "marquee";
  /** Show or hide the category chip bar under the header (left as is when unset). */
  categoryBar?: boolean;
  /** Seed a short header menu when the store has none. */
  starterMenu?: boolean;
  /** Sections that look best once the merchant fills them in; listed in the apply dialog. */
  needsContent: SectionType[];
};

export const STORE_LAYOUTS: StoreLayoutPreset[] = [
  {
    id: "catalog-first",
    name: "Catalog first",
    tagline: "Straight to the products",
    description: "Your covers, your delivery promises, then every product with search and filters. Fastest path to the cart for big catalogs and repeat buyers.",
    goal: "browse",
    recommendedFor: ["grocery", "food", "mobile", "electronics", "pets", "books"],
    blocks: [{ type: "hero", style: "covers" }, { type: "trust_badges" }, { type: "catalog" }],
    needsContent: [],
  },
  {
    id: "category-explorer",
    name: "Category explorer",
    tagline: "Browse by aisle",
    description: "Round category photos up top, best sellers, then a row of products for each of your main categories. For stores with many categories.",
    goal: "browse",
    recommendedFor: ["grocery", "kitchen", "electronics", "kids", "home-decor", "books", "sports"],
    blocks: [
      { type: "hero", style: "covers" },
      { type: "category_grid", style: "round", title: "Shop by category" },
      { type: "best_sellers" },
      { type: "category_grid", style: "rows", title: "Top picks in every category", eyebrow: "Browse" },
      { type: "catalog" },
    ],
    starterMenu: true,
    needsContent: [],
  },
  {
    id: "lookbook",
    name: "Lookbook",
    tagline: "Editorial and visual",
    description: "A statement headline, shoppable reels and a product row per category, like flipping through a catalogue. Made for fashion and ethnic wear.",
    goal: "brand",
    recommendedFor: ["fashion", "ethnic", "jewellery", "sports"],
    blocks: [
      { type: "hero", style: "statement" },
      { type: "featured_products", title: "New arrivals" },
      { type: "video_shopping", style: "reels", title: "Style it" },
      { type: "category_grid", style: "rows", title: "Shop the edit", eyebrow: "Curated for you" },
      { type: "testimonials" },
      { type: "catalog" },
    ],
    starterMenu: true,
    needsContent: ["video_shopping", "testimonials"],
  },
  {
    id: "brand-story",
    name: "Brand story",
    tagline: "Lead with why",
    description: "A brand intro and your story first, then hand-picked products and reviews. For D2C, Ayurveda and handmade brands that win on trust.",
    goal: "brand",
    recommendedFor: ["ayurveda", "wellness", "beauty", "handicrafts", "food"],
    blocks: [
      { type: "hero", style: "intro" },
      { type: "rich_text" },
      { type: "featured_products", title: "Our favourites" },
      { type: "testimonials" },
      { type: "trust_badges" },
      { type: "catalog" },
    ],
    needsContent: ["rich_text", "testimonials"],
  },
  {
    id: "offer-led",
    name: "Offer led",
    tagline: "Built for sales",
    description: "A live countdown, an offer banner and bundles above the fold, with a scrolling offers bar. Switch to it for festive drops and sale weeks.",
    goal: "offer",
    recommendedFor: ["gifts", "ethnic", "fashion", "food", "beauty"],
    blocks: [
      { type: "countdown" },
      { type: "promo_banner" },
      { type: "hero", style: "covers" },
      { type: "bundles" },
      { type: "best_sellers" },
      { type: "catalog" },
    ],
    announcement: "marquee",
    needsContent: ["countdown", "promo_banner"],
  },
  {
    id: "video-first",
    name: "Video first",
    tagline: "Show it working",
    description: "A split hero then vertical shoppable reels with the product pinned under each. For demos, tutorials and before-and-after brands.",
    goal: "video",
    recommendedFor: ["beauty", "electronics", "kitchen", "sports", "mobile"],
    blocks: [
      { type: "hero", style: "split" },
      { type: "video_shopping", style: "reels", title: "Watch and shop" },
      { type: "featured_products" },
      { type: "upsell" },
      { type: "testimonials" },
      { type: "catalog" },
    ],
    needsContent: ["video_shopping", "testimonials"],
  },
  {
    id: "hero-product",
    name: "Hero product",
    tagline: "One product, front and centre",
    description: "A split hero, your star products, promises, the story and reviews, then add-ons. For stores with a handful of products.",
    goal: "single-product",
    recommendedFor: ["wellness", "beauty", "electronics", "kitchen"],
    blocks: [
      { type: "hero", style: "split" },
      { type: "featured_products", title: "Our bestseller" },
      { type: "trust_badges" },
      { type: "rich_text" },
      { type: "testimonials" },
      { type: "upsell", title: "Goes well with" },
      { type: "catalog" },
    ],
    needsContent: ["rich_text", "testimonials"],
  },
  {
    id: "quick-reorder",
    name: "Quick reorder",
    tagline: "Buy again in seconds",
    description: "No big banner: best sellers, category tiles and combo packs come first so regulars reorder fast. For groceries, pet food and daily needs.",
    goal: "repeat-buy",
    recommendedFor: ["grocery", "pets", "baby", "food", "wellness"],
    blocks: [
      { type: "best_sellers", title: "Buy again" },
      { type: "category_grid", style: "tiles" },
      { type: "bundles", title: "Combo packs" },
      { type: "featured_products" },
      { type: "catalog" },
    ],
    needsContent: [],
  },
  {
    id: "gallery",
    name: "Gallery",
    tagline: "Let the photos talk",
    description: "Your covers, captioned category photos, hand-picked pieces and a short story, with plenty of space. For jewellery, decor and art.",
    goal: "brand",
    recommendedFor: ["jewellery", "handicrafts", "home-decor", "furniture", "gifts"],
    blocks: [
      { type: "hero", style: "covers" },
      { type: "category_grid", style: "photo", title: "Collections", eyebrow: "Explore" },
      { type: "featured_products" },
      { type: "rich_text" },
      { type: "testimonials" },
      { type: "catalog" },
    ],
    starterMenu: true,
    needsContent: ["rich_text", "testimonials"],
  },
  {
    id: "profile",
    name: "Profile",
    tagline: "Feels like your Instagram",
    description: "A social-profile header with your logo, counts and bio, story-style category circles, Home/Shop/Categories/Contact tabs, then new arrivals and trending products in a grid. For brands that sell through Instagram.",
    goal: "social",
    recommendedFor: ["jewellery", "fashion", "beauty", "ethnic", "handicrafts", "gifts"],
    blocks: [
      { type: "hero", style: "profile" },
      { type: "category_grid", style: "round", title: "" },
      { type: "profile_tabs" },
      { type: "featured_products", display: "grid", title: "New arrivals" },
      { type: "best_sellers", display: "grid", title: "Trending now" },
      { type: "catalog" },
    ],
    categoryBar: false,
    needsContent: [],
  },
  {
    id: "minimal",
    name: "Minimal",
    tagline: "Just the essentials",
    description: "A branded intro and your products. Nothing to fill in, ideal for a store you are launching today.",
    goal: "browse",
    recommendedFor: [],
    blocks: [{ type: "hero", style: "intro" }, { type: "catalog" }],
    needsContent: [],
  },
  {
    id: "cinema",
    premium: true,
    look: "cinema",
    name: "Cinema",
    tagline: "Photos that fill the screen",
    description: "Full-screen photos that slowly move and change, big scrolling words, your newest products and photo tiles. For sarees, ethnic wear and fashion.",
    goal: "brand",
    recommendedFor: ["ethnic", "fashion"],
    blocks: [
      { type: "hero", style: "moving" },
      { type: "scrolling_words" },
      { type: "featured_products", display: "grid", title: "New this week", autoFill: true },
      { type: "tile_mosaic", title: "Shop by category" },
      { type: "photo_strip" },
      { type: "catalog" },
    ],
    needsContent: [],
  },
  {
    id: "runway",
    premium: true,
    look: "runway",
    name: "Runway",
    tagline: "Swipe through the drop",
    description: "Big scrolling words, tall photo cards you swipe sideways, one outfit to shop from its photo and a moving photo strip. For clothing drops.",
    goal: "brand",
    recommendedFor: ["fashion", "sports"],
    blocks: [
      { type: "scrolling_words" },
      { type: "featured_products", display: "tall", title: "New in", autoFill: true },
      { type: "shop_look" },
      { type: "photo_strip" },
      { type: "catalog" },
    ],
    needsContent: ["shop_look"],
  },
  {
    id: "maison",
    premium: true,
    look: "maison",
    name: "Maison",
    tagline: "Tell the story, then the piece",
    description: "Two photos beside your headline, a story that changes as shoppers scroll, your collection and one piece shown large. For jewellery and gifting.",
    goal: "brand",
    recommendedFor: ["jewellery", "gifts"],
    blocks: [
      { type: "hero", style: "duo" },
      { type: "story_steps" },
      { type: "featured_products", display: "grid", title: "The collection", autoFill: true },
      { type: "product_spotlight" },
      { type: "catalog" },
    ],
    needsContent: ["story_steps"],
  },
  {
    id: "spotlight",
    premium: true,
    look: "spotlight",
    name: "Spotlight",
    tagline: "One star product",
    description: "One product gets the whole stage, then how it works in steps and what goes with it. For stores with a few products.",
    goal: "single-product",
    recommendedFor: ["beauty", "wellness", "ayurveda"],
    blocks: [
      { type: "product_spotlight" },
      { type: "scrolling_words" },
      { type: "story_steps" },
      { type: "featured_products", display: "rail", title: "Goes well with it", autoFill: true },
      { type: "catalog" },
    ],
    needsContent: ["story_steps"],
  },
  {
    id: "living",
    premium: true,
    look: "living",
    name: "Living",
    tagline: "Shop the room",
    description: "Photo tiles, a room photo with dots that open its products, and a before and after to slide between. For decor, furniture and kitchen.",
    goal: "browse",
    recommendedFor: ["home-decor", "furniture", "kitchen"],
    blocks: [
      { type: "tile_mosaic" },
      { type: "shop_look", title: "Shop this room" },
      { type: "before_after" },
      { type: "featured_products", display: "grid", title: "Picked for you", autoFill: true },
      { type: "catalog" },
    ],
    needsContent: ["shop_look", "before_after"],
  },
  {
    id: "utsav",
    premium: true,
    look: "utsav",
    name: "Utsav",
    tagline: "Made for festivals",
    description: "A festive opening with falling petals, and a countdown once you set an end date, then gift tiles and your products. For festivals and sale weeks.",
    goal: "offer",
    recommendedFor: ["gifts", "food", "handicrafts"],
    blocks: [
      { type: "countdown", style: "festive", title: FESTIVE_TEXT.title },
      { type: "tile_mosaic", title: "Pick a gift" },
      { type: "featured_products", display: "grid", title: "Festive favourites", autoFill: true },
      { type: "photo_strip" },
      { type: "catalog" },
    ],
    needsContent: [],
  },
];

export const LAYOUT_GOAL_LABELS: Record<LayoutGoal, string> = {
  browse: "Browsing",
  brand: "Brand",
  offer: "Offers",
  video: "Video",
  "single-product": "Few products",
  "repeat-buy": "Repeat buyers",
  social: "Social-first",
};

export function findLayout(id: string | null | undefined): StoreLayoutPreset | null {
  return STORE_LAYOUTS.find((layout) => layout.id === id) ?? null;
}

/** Layouts made for the category first (most specific first), then the rest in library order. */
export function recommendLayouts(category: string | null | undefined): StoreLayoutPreset[] {
  if (!category || !BUSINESS_CATEGORY_IDS.includes(category as BusinessCategory)) return STORE_LAYOUTS;
  const score = (layout: StoreLayoutPreset) => {
    const index = layout.recommendedFor.indexOf(category as BusinessCategory);
    return index === -1 ? 100 : index;
  };
  return [...STORE_LAYOUTS].sort((a, b) => score(a) - score(b));
}

export function isLayoutRecommended(layout: StoreLayoutPreset, category: string | null | undefined) {
  return Boolean(category) && layout.recommendedFor.includes(category as BusinessCategory);
}

const titlesOf = (layouts: StoreLayoutPreset[], type: SectionType) =>
  layouts.flatMap((layout) => layout.blocks).flatMap((block) => (block.type === type && "title" in block && block.title !== undefined ? [block.title] : []));

/** Titles that count as built in for this change, because a layout supplied them. Between older layouts a title stays. */
function suppliedTitles(type: SectionType, toPremium: boolean, fromPremium: boolean): string[] {
  if (toPremium) return titlesOf(STORE_LAYOUTS, type);
  return fromPremium || type === "countdown" ? titlesOf(STORE_LAYOUTS.filter((layout) => layout.premium), type) : [];
}

/** Applies a block's presentation (styles only) to a section, plus the block's title where the merchant has not set one. */
function styled(section: LayoutSection, block: LayoutBlock, fresh: boolean, supplied: string[]): LayoutSection {
  const settings = { ...(section.settings as Record<string, unknown>) };
  if ("display" in block && block.display) settings.display = block.display;
  if ("autoFill" in block && block.autoFill) settings.autoFill = true;
  if (block.type === "countdown") settings.style = block.style ?? "standard";
  else if ("style" in block) {
    if (block.type === "video_shopping") settings.layout = block.style;
    else settings.style = block.style;
  }
  // Retitle fresh sections, and reused ones still showing the built-in default; a merchant's own title stays.
  const defaultTitle = (SECTION_SETTINGS[block.type].parse({}) as { title?: string }).title;
  if (supplied.includes(settings.title as string)) settings.title = defaultTitle;
  // An empty block title hides the heading (e.g. story-style category circles).
  if ("title" in block && block.title !== undefined && (fresh || !settings.title || settings.title === defaultTitle)) settings.title = block.title;
  if (block.type === "category_grid" && block.eyebrow && !settings.eyebrow) settings.eyebrow = block.eyebrow;
  const styledSettings = block.type === "countdown" ? withAutomaticEnd(settings as LayoutSection<"countdown">["settings"]) : settings;
  return { ...section, settings: styledSettings as LayoutSection["settings"] };
}

/** A countdown without an end date the merchant did not set. */
function undated(section: LayoutSection): LayoutSection {
  if (section.type !== "countdown") return section;
  return { ...section, settings: withoutAutomaticEnd(section.settings as LayoutSection<"countdown">["settings"]) as LayoutSection["settings"] };
}

/**
 * Applies a layout preset to a draft layout. Sections follow the preset, reusing the merchant's
 * existing sections (and their content) by type; filled-in sections the preset does not use are
 * kept, hidden. Footer, product page and WhatsApp settings are untouched. A premium layout turns
 * motion on and, with `look`, also applies its matching theme, optionally with the merchant's
 * brand colours; otherwise motion and tokens stay as they are.
 */
export function applyLayoutPreset(current: StoreLayout | null, preset: StoreLayoutPreset, options: { look?: boolean; keepBrandColors?: boolean } = {}): StoreLayout {
  const base = current ?? storeLayoutSchema.parse({ sections: defaultSections() });
  const toPremium = Boolean(preset.premium);
  const fromPremium = isPremiumDesign(base);
  const existing = fromPremium && !toPremium ? base.sections.map(withoutPremiumDisplay) : base.sections;
  const fresh = new Set<string>();
  const arranged = arrangeSections(existing, preset.blocks.map((block) => block.type), (type) => {
    const section = makeSection(type, type === "catalog" ? "catalog" : undefined);
    fresh.add(section.id);
    return section;
  });
  // arrangeSections keeps the plan's order for the first blocks.length entries, except where it
  // inserted hidden kept sections before the catalog; match blocks to sections by position among planned ones.
  let blockIndex = 0;
  const withStyles = arranged.map((section) => {
    const block = preset.blocks[blockIndex];
    if (!section.visible || !block || block.type !== section.type) return section;
    blockIndex += 1;
    return styled(section, block, fresh.has(section.id), suppliedTitles(block.type, toPremium, fromPremium));
  });
  const sections = normalizeSections(toPremium ? withStyles.map(undated) : withStyles);
  const look = options.look && preset.look ? findTheme(preset.look) : null;
  const header = look ? themedHeader(base, look, sections) : { ...base.header, announcement: { ...base.header.announcement } };
  if (preset.announcement) header.announcement.style = preset.announcement;
  if (preset.categoryBar !== undefined) header.showCategoryBar = preset.categoryBar;
  if (preset.starterMenu && !header.menu.length) header.menu = starterMenu(sections);
  return {
    ...base,
    ...(look ? { themeId: look.id, tokens: themedTokens(base, look, options.keepBrandColors) } : {}),
    ...(toPremium ? { motion: "lively" as const } : {}),
    layoutId: preset.id,
    header,
    sections,
  };
}
