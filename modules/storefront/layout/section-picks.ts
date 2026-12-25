import { makeSection, SECTION_LABELS, SINGLETON_SECTIONS, type LayoutSection, type SectionType } from "./schema";

/** Where a section is used. A page has no covers and its own featured list. */
export type SectionContext = "home" | "page";

const HERO_DESCRIPTIONS: Record<LayoutSection<"hero">["settings"]["style"], string> = {
  covers: SECTION_LABELS.hero.description,
  intro: "Your headline with a few product photos. Covers are not used.",
  split: "Your headline beside one photo: your live cover’s, or a product photo when there is none.",
  statement: "A giant headline with one photo: your live cover’s, or a product photo when there is none.",
  profile: "Your logo, counts and a short bio. Covers are not used.",
  moving: "Large photos that change. Covers are not used, and your product photos show when you add none.",
  duo: "Two photos beside your text. Covers are not used, and your product photos show when you add none.",
};

/** Covers never show on a page, so its hero is described without them. A section that exists is described by its style. */
export function sectionDescription(type: SectionType, context: SectionContext, section?: LayoutSection) {
  if (type !== "hero") return SECTION_LABELS[type].description;
  return context === "page" ? "A headline with a photo and a button." : HERO_DESCRIPTIONS[(section as LayoutSection<"hero"> | undefined)?.settings.style ?? "covers"];
}

export const PICK_GROUPS = ["Hero", "Products", "Photos", "Story", "Trust", "Offers"] as const;

export type SectionPick = {
  key: string;
  type: SectionType;
  group: (typeof PICK_GROUPS)[number];
  label: string;
  description: string;
  settings?: Record<string, unknown>;
};

const plain = (group: SectionPick["group"], ...types: SectionType[]): SectionPick[] => types.map((type) => ({ key: type, type, group, ...SECTION_LABELS[type] }));

const MOVING_HERO = "moving_hero";

/** What the Add section window shows, in order. */
export const SECTION_PICKS: SectionPick[] = [
  { key: MOVING_HERO, type: "hero", group: "Hero", label: "Moving photo hero", description: "Large photos that change behind your headline.", settings: { style: "moving" } },
  ...plain("Hero", "hero", "profile_tabs"),
  ...plain("Products", "featured_products", "best_sellers", "product_spotlight", "category_grid", "collection", "bundles", "upsell", "video_shopping"),
  ...plain("Photos", "photo_strip", "tile_mosaic", "shop_look", "before_after", "image_text"),
  ...plain("Story", "story_steps", "scrolling_words", "rich_text"),
  ...plain("Trust", "testimonials", "trust_badges", "faq", "contact_details"),
  ...plain("Offers", "promo_banner", "countdown"),
];

const existingFor = (pick: SectionPick, sections: LayoutSection[]) => (SINGLETON_SECTIONS.includes(pick.type) ? sections.find(({ type }) => type === pick.type) : undefined);

/** The picks that would change something. A section that may appear once is left out when it is there, unless the pick gives it another style or shows it again. */
export function offeredPicks(types: SectionType[], context: SectionContext, sections: LayoutSection[]): SectionPick[] {
  return SECTION_PICKS.filter((pick) => {
    if (!types.includes(pick.type)) return false;
    // A page draws every photo hero as the plain one.
    if (context === "page" && pick.key === MOVING_HERO) return false;
    const existing = existingFor(pick, sections);
    if (!existing) return true;
    if (!pick.settings) return false;
    const now = existing.settings as Record<string, unknown>;
    return !existing.visible || Object.entries(pick.settings).some(([key, value]) => now[key] !== value);
  });
}

/** A new section goes before All products. A pick for a section that is already there changes that one and keeps its content. */
export function applyPick(sections: LayoutSection[], pick: SectionPick): { sections: LayoutSection[]; id: string; isNew: boolean } {
  const existing = existingFor(pick, sections);
  if (existing) {
    const changed = { ...existing, visible: true, settings: { ...existing.settings, ...pick.settings } } as LayoutSection;
    return { sections: sections.map((section) => (section === existing ? changed : section)), id: existing.id, isNew: false };
  }
  const section = makeSection(pick.type, undefined, pick.settings);
  const catalogIndex = sections.findIndex(({ type }) => type === "catalog");
  const at = catalogIndex === -1 ? sections.length : catalogIndex;
  return { sections: [...sections.slice(0, at), section, ...sections.slice(at)], id: section.id, isNew: true };
}
