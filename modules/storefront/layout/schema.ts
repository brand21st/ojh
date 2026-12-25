import { z } from "zod";

/**
 * Store Builder layout: the structured, theme-driven description of a store's home page.
 * The editor writes it to storefront_settings.draft_layout; Publish copies it to
 * published_layout (and the branding fields to the legacy columns other readers use).
 * Sections only reference products/categories by id — product data stays in inventory.
 */

const HEX = /^#[0-9a-f]{6}$/i;
const hex = (fallback: string) => z.string().trim().regex(HEX, "Use a hex color like #E11D48.").catch(fallback);
const text = (max: number) => z.string().trim().max(max).catch("");
/** Longest text per field. The schema empties anything longer, so the editor's fields stop at the same numbers. */
export const SECTION_TEXT_LIMITS = {
  heading: 80,
  link: 300,
  buttonLabel: 30,
  heroText: 200,
  contactText: 300,
  question: 150,
  answer: 1000,
  longText: 1500,
  imageAlt: 120,
  /** One entry of the big scrolling words. */
  word: 30,
  /** A mosaic tile's label, and the two labels of a before and after. */
  photoLabel: 40,
  spotlightText: 300,
  stepText: 300,
} as const;
const LIMIT = SECTION_TEXT_LIMITS;
const title = (fallback: string) => z.string().trim().max(LIMIT.heading).catch(fallback).default(fallback);
const photoLabel = (fallback: string) => z.string().trim().max(LIMIT.photoLabel).catch(fallback).default(fallback);
/** Same-site paths, store anchors and http(s) links only: never javascript: or data: URLs. */
export const isStoreLink = (value: string) => !value || value.startsWith("/") || value.startsWith("#") || /^https?:\/\//i.test(value);
const href = z
  .string()
  .trim()
  .max(LIMIT.link)
  .refine(isStoreLink, "Use a link starting with https://, / or #.")
  .catch("");

export const MAX_SECTIONS = 30;
export const MAX_MENU_LINKS = 8;
export const MAX_MENU_LABEL = 30;
export const MAX_FAQ_ITEMS = 30;
/** Products a store page's own featured list can hold. */
export const MAX_PAGE_FEATURED = 12;
/** Most rows each premium list can hold. */
export const PREMIUM_ROW_LIMITS = { heroPhotos: 5, stripPhotos: 12, words: 8, lookPoints: 5, tiles: 6, steps: 5 } as const;

/** How much a store moves as shoppers scroll. */
export const STORE_MOTION = ["off", "gentle", "lively"] as const;
export type StoreMotion = (typeof STORE_MOTION)[number];

export const STORE_FONTS = ["geist", "inter", "manrope", "poppins", "playfair", "dm-serif"] as const;

export const layoutTokensSchema = z.object({
  accent: hex("#E11D48").default("#E11D48"),
  secondary: hex("#0f766e").default("#0f766e"),
  /** Page background and heading ink let themes go dark, warm or editorial. */
  background: hex("#ffffff").default("#ffffff"),
  ink: hex("#18181b").default("#18181b"),
  font: z.enum(STORE_FONTS).catch("geist").default("geist"),
  headingFont: z.enum(STORE_FONTS).catch("geist").default("geist"),
  radius: z.enum(["sharp", "rounded", "pill"]).catch("rounded").default("rounded"),
  card: z.enum(["plain", "bordered", "elevated"]).catch("bordered").default("bordered"),
  /** classic: logo left + search; centered: logo centred; minimal: no bar; inline: menu links in the header row; split: links left, logo centred, icons right. */
  header: z.enum(["classic", "centered", "minimal", "inline", "split"]).catch("classic").default("classic"),
  density: z.enum(["comfortable", "compact"]).catch("comfortable").default("comfortable"),
  /** display: bigger headings and more space between sections. */
  scale: z.enum(["standard", "display"]).catch("standard").default("standard"),
  /** Floating bottom tab bar on phones: Home, Shop, Categories, Cart. */
  mobileNav: z.boolean().catch(false).default(false),
});
export type LayoutTokens = z.infer<typeof layoutTokensSchema>;

const menuLinkSchema = z.object({
  label: z.string().trim().min(1).max(MAX_MENU_LABEL),
  kind: z.enum(["category", "policy", "section", "url"]),
  /** Category id, policy slug, section id or URL depending on kind. */
  value: z.string().trim().min(1).max(LIMIT.link),
});
export type MenuLink = z.infer<typeof menuLinkSchema>;

/** A list where one bad row is left out instead of losing them all. */
const validRows = <T extends z.ZodType>(row: T, max: number) =>
  z
    .unknown()
    .transform((raw): z.output<T>[] =>
      (Array.isArray(raw) ? raw : [])
        .flatMap((item) => {
          const parsed = row.safeParse(item);
          return parsed.success ? [parsed.data] : [];
        })
        .slice(0, max)
    )
    .default([]);

export const layoutHeaderSchema = z.object({
  announcement: z
    .object({
      enabled: z.boolean().catch(false).default(false),
      text: text(120).default(""),
      href: href.default(""),
      /** "marquee" scrolls the message (paused for reduced motion). */
      style: z.enum(["static", "marquee"]).catch("static").default("static"),
    })
    .catch({ enabled: false, text: "", href: "", style: "static" })
    .default({ enabled: false, text: "", href: "", style: "static" }),
  menu: validRows(menuLinkSchema, MAX_MENU_LINKS),
  showCategoryBar: z.boolean().catch(true).default(true),
});

/** Half-written rows are kept so a merchant's draft never loses them. The row schema must accept any object. */
const keptRows = <T extends z.ZodType>(row: T, max: number) =>
  z.preprocess(
    (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object" && !Array.isArray(item)).slice(0, max) : []),
    z.array(row)
  );

const testimonialSchema = z.object({
  name: text(60),
  quote: text(400),
  rating: z.number().int().min(1).max(5).catch(5).default(5),
  location: text(60).default(""),
});
const videoSchema = z.object({
  url: z.string().trim().url().max(LIMIT.link),
  caption: text(120).default(""),
  productIds: z.array(z.string().uuid()).max(4).catch([]).default([]),
});
const trustItemSchema = z.object({ title: z.string().trim().min(1).max(40), body: text(80).default("") });

const faqItemSchema = z.object({ question: text(LIMIT.question), answer: text(LIMIT.answer) });
const photoSchema = z.object({ url: href, alt: text(LIMIT.imageAlt) });
const stripPhotoSchema = photoSchema.extend({ href });
const tileSchema = z.object({ imageUrl: href, imageAlt: text(LIMIT.imageAlt), label: text(LIMIT.photoLabel), href });
const stepSchema = z.object({ imageUrl: href, imageAlt: text(LIMIT.imageAlt), title: text(LIMIT.heading), body: text(LIMIT.stepText) });
/** Percent of the photo's width or height, so a point stays on its product at every size. */
const percent = z
  .number()
  .catch(50)
  .transform((value) => Math.min(100, Math.max(0, value)));
const productId = z.string().uuid().nullable().catch(null).default(null);
const lookPointSchema = z.object({ id: text(40), x: percent, y: percent, productId });
const words = z.preprocess(
  (value) => (Array.isArray(value) ? value.filter((item) => typeof item === "string").slice(0, PREMIUM_ROW_LIMITS.words) : []),
  z.array(text(LIMIT.word))
);
const shown = z.boolean().catch(true).default(true);

/** rail: one swipeable row; grid: a few rows of product tiles. */
const productDisplay = z.enum(["rail", "grid"]).catch("rail").default("rail");

/** End dates saved before the mark: those the store set itself were a week from that moment, while the date field saves whole minutes. */
const looksAutomatic = (iso: string) => {
  const date = new Date(iso);
  return date.getUTCSeconds() !== 0 || date.getUTCMilliseconds() !== 0;
};

/** Settings per section type. Unknown keys are dropped; bad values fall back to defaults. */
export const SECTION_SETTINGS = {
  hero: z.object({
    title: text(LIMIT.heading).default(""),
    subtitle: text(LIMIT.heroText).default(""),
    ctaLabel: text(LIMIT.buttonLabel).default(""),
    /** covers: Cover Studio banner; intro: brand intro; split: image half + copy half; statement: oversized headline over a photo; profile: social-profile card (round logo, counts, bio, buttons); moving: full-width photos that change; duo: two photos beside the copy. */
    style: z.enum(["covers", "intro", "split", "statement", "profile", "moving", "duo"]).catch("covers").default("covers"),
    /** Used on store pages only; the home page shows covers or product photos. */
    imageUrl: href.default(""),
    /** Used by the moving and duo styles. */
    photos: keptRows(photoSchema, PREMIUM_ROW_LIMITS.heroPhotos),
  }),
  trust_badges: z.object({ items: validRows(trustItemSchema, 4) }),
  category_grid: z.object({
    title: title("Shop by category"),
    eyebrow: text(40).default(""),
    categoryIds: z.array(z.string().uuid()).max(12).catch([]).default([]),
    /** tiles: square tiles; round: circular photos in a swipeable row; mosaic: one large + smaller photo tiles; photo: photos with captions; rows: banner tile + products per category. */
    style: z.enum(["tiles", "round", "mosaic", "photo", "rows"]).catch("tiles").default("tiles"),
  }),
  featured_products: z.object({
    title: title("Featured picks"),
    /** rail and grid as in productDisplay; tall: large swipe cards. */
    display: z.enum(["rail", "grid", "tall"]).catch("rail").default("rail"),
    /** Shows the newest products when none are picked. */
    autoFill: z.boolean().catch(false).default(false),
    /** Used on store pages only; the home page shows the store-wide featured list. */
    productIds: z.array(z.string().uuid()).max(MAX_PAGE_FEATURED).catch([]).default([]),
  }),
  collection: z.object({ title: title("Collection"), categoryId: z.string().uuid().nullable().catch(null).default(null), limit: z.number().int().min(2).max(12).catch(8).default(8) }),
  promo_banner: z.object({
    title: title("Limited time offer"),
    body: text(200).default(""),
    ctaLabel: text(30).default(""),
    ctaHref: href.default(""),
    imageUrl: href.default(""),
    tone: z.enum(["accent", "dark", "light"]).catch("accent").default("accent"),
  }),
  video_shopping: z.object({
    title: title("Watch and shop"),
    /** grid: 16:9 players; reels: vertical 9:16 cards with the product pinned under each video. */
    layout: z.enum(["grid", "reels"]).catch("grid").default("grid"),
    videos: validRows(videoSchema, 8),
  }),
  bundles: z.object({ title: title("Better together") }),
  upsell: z.object({ title: title("You may also like") }),
  best_sellers: z.object({ title: title("Best sellers"), display: productDisplay }),
  testimonials: z.object({ title: title("What customers say"), items: keptRows(testimonialSchema, 12) }),
  rich_text: z.object({ title: text(80).default(""), body: text(1500).default("") }),
  countdown: z.object({
    style: z.enum(["standard", "festive"]).catch("standard").default("standard"),
    eyebrow: text(40).default("Limited drop"),
    title: title("Ends soon"),
    body: text(160).default(""),
    endsAt: z.string().datetime({ offset: true }).nullable().catch(null).default(null),
    /** A theme or layout set the end date, not the seller. Null, not left out, until worked out below: that keeps its place among the keys, which are compared as text. */
    endsAtAuto: z.boolean().nullable().catch(null).default(null),
    ctaLabel: text(30).default("Shop the drop"),
    ctaHref: href.default("#all-products"),
  }).transform((settings) => ({ ...settings, endsAtAuto: settings.endsAt !== null && (settings.endsAtAuto ?? looksAutomatic(settings.endsAt)) })),
  /** Values come from the business profile when the page loads, so they are never saved here. */
  contact_details: z.object({
    title: title("Get in touch"),
    body: text(LIMIT.contactText).default(""),
    showWhatsapp: shown,
    showPhone: shown,
    showEmail: shown,
    showAddress: shown,
  }),
  /** Written questions plus automatic answers worked out from live store settings. */
  faq: z.object({
    title: title("Questions and answers"),
    items: keptRows(faqItemSchema, MAX_FAQ_ITEMS),
    autoDelivery: shown,
    autoPayment: shown,
    autoTracking: shown,
    autoReturns: shown,
  }),
  image_text: z.object({
    title: text(LIMIT.heading).default(""),
    body: text(LIMIT.longText).default(""),
    imageUrl: href.default(""),
    imageAlt: text(LIMIT.imageAlt).default(""),
    side: z.enum(["left", "right"]).catch("left").default("left"),
    ctaLabel: text(LIMIT.buttonLabel).default(""),
    ctaHref: href.default(""),
  }),
  photo_strip: z.object({ title: title(""), photos: keptRows(stripPhotoSchema, PREMIUM_ROW_LIMITS.stripPhotos) }),
  scrolling_words: z.object({ words }),
  product_spotlight: z.object({
    productId,
    /** The chosen product was deleted. The words and photo are about that one, so the store leaves them out until a product is chosen. */
    productRemoved: z.boolean().catch(false).default(false),
    title: title(""),
    body: text(LIMIT.spotlightText).default(""),
    imageUrl: href.default(""),
    imageAlt: text(LIMIT.imageAlt).default(""),
  }),
  before_after: z.object({
    title: title("See the difference"),
    beforeUrl: href.default(""),
    beforeAlt: text(LIMIT.imageAlt).default(""),
    beforeLabel: photoLabel("Before"),
    afterUrl: href.default(""),
    afterAlt: text(LIMIT.imageAlt).default(""),
    afterLabel: photoLabel("After"),
  }),
  shop_look: z.object({
    title: title("Shop the look"),
    imageUrl: href.default(""),
    imageAlt: text(LIMIT.imageAlt).default(""),
    points: keptRows(lookPointSchema, PREMIUM_ROW_LIMITS.lookPoints),
  }),
  tile_mosaic: z.object({ title: title(""), tiles: keptRows(tileSchema, PREMIUM_ROW_LIMITS.tiles) }),
  story_steps: z.object({ title: title(""), steps: keptRows(stepSchema, PREMIUM_ROW_LIMITS.steps) }),
  /** Profile-style tab row (Home, Shop, Categories, Contact) that jumps around the page. */
  profile_tabs: z.object({}),
  catalog: z.object({ title: title("All products") }),
} as const;

export type SectionType = keyof typeof SECTION_SETTINGS;
export const SECTION_TYPES = Object.keys(SECTION_SETTINGS) as SectionType[];
/** Sections that may appear only once. The catalog is required so shoppers can always browse. */
export const SINGLETON_SECTIONS: SectionType[] = ["hero", "trust_badges", "featured_products", "bundles", "upsell", "best_sellers", "profile_tabs", "catalog"];

export const SECTION_LABELS: Record<SectionType, { label: string; description: string }> = {
  hero: { label: "Hero banner", description: "Your live covers, or a branded intro when there are none." },
  trust_badges: { label: "Trust badges", description: "Delivery, COD and returns promises." },
  category_grid: { label: "Featured categories", description: "Tiles that open a category." },
  featured_products: { label: "Featured products", description: "Your hand-picked products, in order." },
  collection: { label: "Collection", description: "A row of products from one category." },
  promo_banner: { label: "Promotional banner", description: "An offer with a call to action." },
  video_shopping: { label: "Video shopping", description: "YouTube or Vimeo videos with shoppable products." },
  bundles: { label: "Bundles", description: "Your product bundles with savings." },
  upsell: { label: "Upsells", description: "Products linked as upsells and cross-sells." },
  best_sellers: { label: "Best sellers", description: "Your top-selling products, automatically." },
  testimonials: { label: "Testimonials", description: "Customer reviews and ratings." },
  rich_text: { label: "Text block", description: "A heading and a paragraph about your brand." },
  countdown: { label: "Countdown", description: "A limited-time drop with a live timer." },
  contact_details: { label: "Contact details", description: "Your WhatsApp, phone, email and address, always up to date." },
  faq: { label: "Questions and answers", description: "Your own answers, plus automatic ones about delivery, payment and tracking." },
  image_text: { label: "Image with text", description: "A photo beside a heading, text and an optional button." },
  photo_strip: { label: "Scrolling photo strip", description: "A moving row of your photos, each with an optional link." },
  scrolling_words: { label: "Big scrolling words", description: "Short words or phrases about your brand in large, moving type." },
  product_spotlight: { label: "Product spotlight", description: "One product, large, with its live price." },
  before_after: { label: "Before and after", description: "Two photos of your product that shoppers slide between." },
  shop_look: { label: "Shop the look", description: "One photo with points that open the products in it." },
  tile_mosaic: { label: "Tile mosaic", description: "Photo tiles in different sizes, each with a label and a link." },
  story_steps: { label: "Story steps", description: "Your story or process in 2 to 5 steps, each with a photo." },
  profile_tabs: { label: "Profile tabs", description: "Home, Shop, Categories and Contact tabs, like a social profile." },
  catalog: { label: "Product grid", description: "All products with search, filters and sort." },
};

export type LayoutSection<T extends SectionType = SectionType> = {
  id: string;
  type: T;
  visible: boolean;
  settings: z.infer<(typeof SECTION_SETTINGS)[T]>;
};

/** What the merchant sees as the section's name: its heading, or else its type. */
export function sectionTitle(section: LayoutSection) {
  return (section.settings as { title?: string }).title || SECTION_LABELS[section.type].label;
}

const SECTION_ID = /^[a-z0-9_-]{1,40}$/i;

function parseSection(raw: unknown): LayoutSection | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const type = value.type as SectionType;
  if (!SECTION_TYPES.includes(type)) return null;
  const id = typeof value.id === "string" && SECTION_ID.test(value.id) ? value.id : null;
  if (!id) return null;
  const settings = SECTION_SETTINGS[type].safeParse(value.settings ?? {});
  return {
    id,
    type,
    visible: value.visible !== false,
    settings: (settings.success ? settings.data : SECTION_SETTINGS[type].parse({})) as LayoutSection["settings"],
  };
}

/** Valid sections of the allowed types, up to max, without duplicate ids or duplicate singletons. */
export function collectSections(raw: unknown, max: number, allowed: SectionType[] = SECTION_TYPES): LayoutSection[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: LayoutSection[] = [];
  const ids = new Set<string>();
  const singles = new Set<SectionType>();
  for (const item of list) {
    const section = parseSection(item);
    if (!section || !allowed.includes(section.type) || ids.has(section.id)) continue;
    if (SINGLETON_SECTIONS.includes(section.type)) {
      if (singles.has(section.type)) continue;
      singles.add(section.type);
    }
    ids.add(section.id);
    out.push(section);
    if (out.length >= max) break;
  }
  return out;
}

/** The home page's sections: whatever is valid, plus a guaranteed catalog. */
export function normalizeSections(raw: unknown): LayoutSection[] {
  const out = collectSections(raw, MAX_SECTIONS);
  if (!out.some((section) => section.type === "catalog")) {
    if (out.length >= MAX_SECTIONS) out.pop();
    out.push(makeSection("catalog", "catalog"));
  }
  // The catalog cannot be hidden: it is the only way to reach every product.
  return out.map((section) => (section.type === "catalog" ? { ...section, visible: true } : section));
}

export function makeSection<T extends SectionType>(type: T, id?: string, settings?: Partial<LayoutSection<T>["settings"]>): LayoutSection<T> {
  return {
    id: id ?? `${type}-${Math.random().toString(36).slice(2, 8)}`,
    type,
    visible: true,
    settings: SECTION_SETTINGS[type].parse(settings ?? {}) as LayoutSection<T>["settings"],
  };
}

/** Today's marketplace home, in order. A store with no layout renders exactly this. */
export function defaultSections(): LayoutSection[] {
  return [
    makeSection("hero", "hero"),
    makeSection("trust_badges", "trust"),
    makeSection("category_grid", "categories"),
    makeSection("featured_products", "featured"),
    makeSection("bundles", "bundles"),
    makeSection("best_sellers", "best-sellers"),
    makeSection("catalog", "catalog"),
  ];
}

export const whatsappButtonSchema = z.object({
  enabled: z.boolean().catch(false).default(false),
  position: z.enum(["right", "left"]).catch("right").default("right"),
  message: text(200).default("Hi, I have a question about your products."),
});

/** Product page extras shown on every product: short selling points, a guarantee line, the related-products heading. */
export const productPageSchema = z.object({
  highlights: z.array(z.object({ title: z.string().trim().min(1).max(40), body: text(90).default("") })).max(4).catch([]).default([]),
  guarantee: text(160).default(""),
  relatedTitle: title("You may also like"),
});
export type ProductPageConfig = z.infer<typeof productPageSchema>;

export const storeLayoutSchema = z.object({
  version: z.literal(1).catch(1).default(1),
  themeId: z.string().trim().max(40).catch("classic").default("classic"),
  /** Layout preset last applied from the Layouts library ("" when the structure came from a theme or the merchant). */
  layoutId: z.string().trim().max(40).catch("").default(""),
  tokens: layoutTokensSchema.catch(layoutTokensSchema.parse({})).default(layoutTokensSchema.parse({})),
  /** Beside the tokens, not inside them, so changing theme never changes it. */
  motion: z.enum(STORE_MOTION).catch("off").default("off"),
  header: layoutHeaderSchema.catch(layoutHeaderSchema.parse({})).default(layoutHeaderSchema.parse({})),
  sections: z.unknown().transform(normalizeSections),
  whatsappButton: whatsappButtonSchema.catch(whatsappButtonSchema.parse({})).default(whatsappButtonSchema.parse({})),
  productPage: productPageSchema.catch(productPageSchema.parse({})).default(productPageSchema.parse({})),
});
export type StoreLayout = z.infer<typeof storeLayoutSchema>;

export function normalizeStoreLayout(raw: unknown): StoreLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = storeLayoutSchema.safeParse({ sections: defaultSections(), ...(raw as object) });
  return parsed.success ? parsed.data : null;
}

/** Product ids a layout points at, so the public loader can fetch them in one query. */
export function layoutProductIds(layout: Pick<StoreLayout, "sections"> | null | undefined): string[] {
  if (!layout) return [];
  const ids = new Set<string>();
  for (const section of layout.sections) {
    if (!section.visible) continue;
    if (section.type === "video_shopping") {
      for (const video of (section as LayoutSection<"video_shopping">).settings.videos) for (const id of video.productIds) ids.add(id);
    }
    if (section.type === "product_spotlight") {
      const { productId } = (section as LayoutSection<"product_spotlight">).settings;
      if (productId) ids.add(productId);
    }
    if (section.type === "shop_look") {
      for (const { productId } of (section as LayoutSection<"shop_look">).settings.points) if (productId) ids.add(productId);
    }
  }
  return [...ids];
}

const LINKED_PRODUCT_SECTIONS: SectionType[] = ["video_shopping", "product_spotlight", "shop_look"];

/** The products each section points at, keyed by section id. `find` returns nothing for a product shoppers can't see. */
export function linkedSectionProducts<T>(layout: Pick<StoreLayout, "sections">, find: (id: string) => T | undefined): Record<string, T[]> {
  return Object.fromEntries(
    layout.sections
      .filter((section) => section.visible && LINKED_PRODUCT_SECTIONS.includes(section.type))
      // Sections look up their own products by id, so variants stay instead of one card per group.
      .map((section) => [section.id, layoutProductIds({ sections: [section] }).flatMap((id) => find(id) ?? [])])
  );
}

/** The photos of the premium sections and of the hero's photo styles. Only these must be the store's own. */
export function sectionPhotoUrls(section: LayoutSection): string[] {
  const urls = () => {
    switch (section.type) {
      case "hero":
        return (section as LayoutSection<"hero">).settings.photos.map((photo) => photo.url);
      case "photo_strip":
        return (section as LayoutSection<"photo_strip">).settings.photos.map((photo) => photo.url);
      case "product_spotlight":
        return [(section as LayoutSection<"product_spotlight">).settings.imageUrl];
      case "before_after": {
        const { beforeUrl, afterUrl } = (section as LayoutSection<"before_after">).settings;
        return [beforeUrl, afterUrl];
      }
      case "shop_look":
        return [(section as LayoutSection<"shop_look">).settings.imageUrl];
      case "tile_mosaic":
        return (section as LayoutSection<"tile_mosaic">).settings.tiles.map((tile) => tile.imageUrl);
      case "story_steps":
        return (section as LayoutSection<"story_steps">).settings.steps.map((step) => step.imageUrl);
      default:
        return [];
    }
  };
  return urls().filter(Boolean);
}

/** Categories shown as product rows (category grid in "rows" style), max 4. */
export function layoutCategoryRowIds(layout: Pick<StoreLayout, "sections"> | null | undefined, allCategoryIds: string[]): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  if (!layout) return result;
  for (const section of layout.sections) {
    if (!section.visible || section.type !== "category_grid") continue;
    const settings = (section as LayoutSection<"category_grid">).settings;
    if (settings.style !== "rows") continue;
    result[section.id] = (settings.categoryIds.length ? settings.categoryIds : allCategoryIds).slice(0, 4);
  }
  return result;
}

/** A home page that looks like a social profile: it opens with the profile header. */
export function isProfileHome(layout: Pick<StoreLayout, "sections"> | null | undefined): boolean {
  return Boolean(layout?.sections.some((section) => section.visible && section.type === "hero" && (section as LayoutSection<"hero">).settings.style === "profile"));
}

/** Categories listed in the Categories tab of a profile home, under the id of its tab row. */
export function profileCategoryIds(layout: Pick<StoreLayout, "sections"> | null | undefined, allCategoryIds: string[]): Record<string, string[]> {
  const tabs = layout?.sections.find((section) => section.visible && section.type === "profile_tabs");
  return tabs && isProfileHome(layout) && allCategoryIds.length >= 2 ? { [tabs.id]: allCategoryIds } : {};
}

/** Category ids used by collection sections. */
export function layoutCollectionCategoryIds(layout: Pick<StoreLayout, "sections"> | null | undefined): string[] {
  if (!layout) return [];
  return [
    ...new Set(
      layout.sections
        .filter((section): section is LayoutSection<"collection"> => section.visible && section.type === "collection")
        .map((section) => section.settings.categoryId)
        .filter((id): id is string => Boolean(id))
    ),
  ];
}
