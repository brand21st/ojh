import { z } from "zod";
import { SECTION_SETTINGS, SECTION_TYPES, collectSections, type LayoutSection, type SectionType } from "../layout/schema";

/** Content of a store page (About, Contact, FAQ, landing pages). Client-safe: no server imports. */

export type PageKind = "about" | "contact" | "faq" | "custom";

export const MAX_PAGES = 30;
export const MAX_PAGE_SECTIONS = 20;
const MAX_SLUG = 60;
/** Longest allowed text per field. The normalizer empties anything longer, so writers check first. */
export const PAGE_TEXT_LIMITS = { title: 80, seoTitle: 70, seoDescription: 160 } as const;

/** The dashboard recognises a conflict by this sentence, because a taken address has the same error code. */
export const STALE_PAGE_MESSAGE = "Someone else changed this page. Reload to see the latest version.";

/** The product grid and profile tabs belong to the home page. */
export const PAGE_SECTION_TYPES: SectionType[] = SECTION_TYPES.filter((type) => type !== "catalog" && type !== "profile_tabs");

export type PageContent = {
  title: string;
  sections: LayoutSection[];
  seoTitle: string;
  seoDescription: string;
  showInFooter: boolean;
  noindex: boolean;
};

/** A live page, as the footer and menu need it. */
export type StorePageLink = { slug: string; title: string; showInFooter: boolean };

export function normalizePageSections(raw: unknown): LayoutSection[] {
  return collectSections(raw, MAX_PAGE_SECTIONS, PAGE_SECTION_TYPES).map((section) => {
    if (section.type !== "hero") return section;
    const settings = (section as LayoutSection<"hero">).settings;
    // Covers and the profile card show home page content, so a page uses the brand intro instead.
    return settings.style === "covers" || settings.style === "profile" ? { ...section, settings: { ...settings, style: "intro" } } : section;
  });
}

const text = (max: number) => z.string().trim().max(max).catch("");
const pageContentSchema = z.object({
  title: text(PAGE_TEXT_LIMITS.title),
  sections: z.unknown().transform(normalizePageSections),
  seoTitle: text(PAGE_TEXT_LIMITS.seoTitle),
  seoDescription: text(PAGE_TEXT_LIMITS.seoDescription),
  showInFooter: z.boolean().catch(false),
  noindex: z.boolean().catch(false),
});

export function normalizePageContent(raw: unknown): PageContent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const parsed = pageContentSchema.safeParse({ sections: [], ...raw });
  return parsed.success ? parsed.data : null;
}

/**
 * The content as it can be stored. The schema empties a whole list of videos, reviews or badges when one
 * of them is unfinished, so only that one is left out.
 */
export function withoutUnfinishedRows(content: PageContent): PageContent {
  const clean = (section: LayoutSection): LayoutSection => {
    const settings = section.settings as Record<string, unknown>;
    const list = ["items", "videos"].find((key) => Array.isArray(settings[key]));
    if (!list) return section;
    const isFinished = (row: unknown) => (SECTION_SETTINGS[section.type].parse({ [list]: [row] }) as Record<string, unknown[]>)[list].length > 0;
    return { ...section, settings: { ...settings, [list]: (settings[list] as unknown[]).filter(isFinished) } as LayoutSection["settings"] };
  };
  return { ...content, sections: content.sections.map(clean) };
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isPageSlug(value: string): boolean {
  return value.length <= MAX_SLUG && SLUG.test(value);
}

const cutSlug = (value: string, max: number) => value.slice(0, max).replace(/-+$/, "");

export function slugFromTitle(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "");
  return cutSlug(slug, MAX_SLUG) || "page";
}

export function freeSlug(base: string, taken: string[]): string {
  const used = new Set(taken);
  let slug = cutSlug(base, MAX_SLUG);
  for (let n = 2; used.has(slug); n++) {
    const suffix = `-${n}`;
    slug = cutSlug(base, MAX_SLUG - suffix.length) + suffix;
  }
  return slug;
}

/** Whether the address was made from this title, with or without the number `freeSlug` adds. */
export function isAutomaticSlug(slug: string, title: string): boolean {
  const base = slugFromTitle(title);
  const number = /-\d+$/.exec(slug)?.[0];
  return slug === base || (number !== undefined && slug === cutSlug(base, MAX_SLUG - number.length) + number);
}

export function pagePath(slug: string): string {
  return `/pages/${slug}`;
}

export function pageSlugFromHref(href: string): string | null {
  const slug = /^\/pages\/([^/?#]+)\/?(?:[?#]|$)/.exec(href)?.[1];
  return slug && isPageSlug(slug) ? slug : null;
}

const visibleSections = (content: PageContent) => content.sections.filter((section) => section.visible);

export function pageHeadingFromHero(content: PageContent): boolean {
  return visibleSections(content)[0]?.type === "hero";
}

function sectionText(section: LayoutSection): string {
  if (section.type === "faq") return (section as LayoutSection<"faq">).settings.items.find((item) => item.question && item.answer)?.answer ?? "";
  const settings = section.settings as { subtitle?: string; body?: string };
  return settings.subtitle || settings.body || "";
}

function cutAtWord(value: string, max: number): string {
  const line = value.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const end = line.lastIndexOf(" ", max);
  return end > 0 ? line.slice(0, end) : line.slice(0, max);
}

/** Link previews need a full web address. */
const isWebImage = (url: string | null | undefined): url is string => /^https?:\/\//i.test(url ?? "");

export function pageSeo(content: PageContent, store: { storeName: string; logoUrl: string | null }): { title: string; description: string; image: string | null } {
  const sections = visibleSections(content);
  const firstText = sections.map(sectionText).find(Boolean) ?? "";
  const firstImage = sections.map((section) => (section.settings as { imageUrl?: string }).imageUrl).find(isWebImage);
  return {
    title: content.seoTitle || `${content.title} · ${store.storeName}`,
    description: content.seoDescription || cutAtWord(firstText, PAGE_TEXT_LIMITS.seoDescription),
    image: firstImage ?? (isWebImage(store.logoUrl) ? store.logoUrl : null),
  };
}

/** Why a page can't go live yet, in words for the merchant. */
export function publishProblem(content: PageContent): string | null {
  if (!content.title.trim()) return "Give the page a title.";
  if (!visibleSections(content).length) return "Show at least one section before publishing.";
  return null;
}
