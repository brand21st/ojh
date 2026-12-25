import type { StoreFooterLink } from "@/modules/storefront/footer";
import { isProfileHome, type LayoutSection, type StoreLayout } from "@/modules/storefront/layout/schema";
import type { StoreFacts } from "@/modules/storefront/pages/facts";
import { cardInStock } from "@/modules/storefront/variants";
import type { StoreCategory, StorePayload, StoreProduct } from "./store-types";

/** The rules of the Profile layout: what its tabs hold, which one an address opens and what a story shows. */

export const PROFILE_TABS = ["home", "shop", "categories", "contact"] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];

/** Where the page scrolls to when a tab opens: the row itself sticks, so its place on the page is marked. */
export const TAB_ROW_TOP = "store-tabs";

/** What the viewer shows: a category's products one after another, or the products of one photo grid. */
export type ProfileView = { kind: "story"; category: StoreCategory; items: StoreProduct[]; index: number } | { kind: "quick"; items: StoreProduct[]; index: number };

/** What the Profile layout needs from the store around it. */
export type ProfilePage = {
  /** Null when the seller has no tab row: the page then stays in one piece. */
  tabs: ProfileTab[] | null;
  tab: ProfileTab;
  /** Products in the whole store, or null when that is not known. */
  productTotal: number | null;
  /** The first time the page is shown, so the header may arrive. */
  arriving: boolean;
  viewed: ReadonlySet<string>;
  /** The category whose story is on its way. */
  loading: string | null;
  /** `at` is the element to scroll to there, by its id. */
  onTab: (tab: ProfileTab, at?: string) => void;
  onCategory: (id: string) => void;
  onHome: () => void;
  onStory: (category: StoreCategory, from: HTMLElement) => void;
  onQuickView: (items: StoreProduct[], index: number, from: HTMLElement) => void;
};

type Contact = { facts: Pick<StoreFacts, "contact">; policies: StoreFooterLink[] };

/** The contact details the store already shows somewhere, or null when it shows none. */
export function profileContact({ facts, footer, whatsappPhone }: StorePayload): Contact | null {
  const support = (scheme: string) => footer?.support.find((link) => link.href?.startsWith(scheme))?.href?.slice(scheme.length) || null;
  const shown = facts?.contact;
  const contact = {
    whatsapp: whatsappPhone || shown?.whatsapp || support("https://wa.me/91"),
    phone: shown?.phone || footer?.support.find((link) => link.href?.startsWith("tel:"))?.label || null,
    email: shown?.email || support("mailto:"),
    addressLines: shown?.addressLines.length ? shown.addressLines : footer?.business?.lines ?? [],
  };
  const policies = footer?.policies ?? [];
  return contact.whatsapp || contact.phone || contact.email || contact.addressLines.length || policies.length ? { facts: { contact }, policies } : null;
}

/** Null for every store that does not look like a social profile. */
export function profileOf(store: StorePayload | null): { tabs: ProfileTab[] | null } | null {
  if (!store?.marketplace || store.page || !isProfileHome(store.layout)) return null;
  if (!tabRowOf(store.layout)) return { tabs: null };
  return { tabs: PROFILE_TABS.filter((tab) => (tab === "categories" ? store.categories.length >= 2 : tab === "contact" ? profileContact(store) !== null : true)) };
}

const tabRowOf = (layout: StoreLayout | null | undefined) => layout?.sections.find((section) => section.visible && section.type === "profile_tabs");

/** The seller's sections around the tab row. The product list has a tab of its own, wherever the seller put it. */
export function profileParts(sections: LayoutSection[]) {
  const shown = sections.filter((section) => section.visible);
  const row = shown.findIndex((section) => section.type === "profile_tabs");
  const rest = (part: LayoutSection[]) => part.filter((section) => section.type !== "catalog");
  return { above: rest(shown.slice(0, row)), row: shown[row], home: rest(shown.slice(row + 1)), catalog: shown.find((section) => section.type === "catalog") };
}

/** The tab a section is in, or null when it shows on every tab. */
export function tabOfSection(layout: StoreLayout | null | undefined, id: string): ProfileTab | null {
  if (!layout) return null;
  const { home, catalog } = profileParts(layout.sections);
  if (catalog?.id === id) return "shop";
  return home.some((section) => section.id === id) ? "home" : null;
}

/** Whether a `#link` points at the tab row or a section above it, which show on every tab. */
export function isAboveTabs(layout: StoreLayout | null | undefined, hash: string) {
  if (!layout) return false;
  const { above, row } = profileParts(layout.sections);
  return [...above, row].some((section) => hash === `#section-${section?.id}` || (section?.type === "best_sellers" && hash === "#best-sellers"));
}

/** The tab that holds what a `#link` points at, or null when that is on every tab or nowhere. */
export function tabOfHash(layout: StoreLayout | null | undefined, hash: string): ProfileTab | null {
  const name = hash.replace(/^#/, "");
  if (name === "all-products") return "shop";
  const best = layout?.sections.find((section) => section.visible && section.type === "best_sellers");
  if (name === "best-sellers") return best && layout ? tabOfSection(layout, best.id) : null;
  return name.startsWith("section-") ? tabOfSection(layout, name.slice("section-".length)) : null;
}

/** A search, category or filter is about the product list. */
const FILTER_PARAMS = ["q", "category", "priceMin", "priceMax", "inStock"];
const usualTab = (url: URL, wholeStore: boolean): ProfileTab => (!wholeStore || FILTER_PARAMS.some((name) => url.searchParams.get(name)) ? "shop" : "home");

/** The tab an address opens. `wholeStore` is false on a category's own page. */
export function tabOfUrl(url: URL, layout: StoreLayout | null | undefined, tabs: ProfileTab[], wholeStore: boolean): ProfileTab {
  const asked = tabOfHash(layout, url.hash) ?? tabs.find((tab) => tab === url.searchParams.get("tab"));
  return asked ?? usualTab(url, wholeStore);
}

/** The tab a request asks for, or undefined for a store without tabs. The server never gets the `#` part of an address. */
export function askedTab(store: StorePayload | null, params: Record<string, string | string[] | undefined>, wholeStore = true): ProfileTab | undefined {
  const tabs = profileOf(store)?.tabs;
  if (!tabs) return undefined;
  const url = new URL("https://store.invalid");
  for (const [name, value] of Object.entries(params)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) url.searchParams.set(name, first);
  }
  return tabOfUrl(url, store?.layout, tabs, wholeStore);
}

/** Keeps the tab in the address, but only when the address would open another one. */
export function writeTab(url: URL, tab: ProfileTab, wholeStore: boolean) {
  if (tab === usualTab(url, wholeStore)) url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
}

const STORY_LENGTH = 10;
/** A story is about photos, so it leaves out what has none. In stock first. */
export function storyItems(items: StoreProduct[]) {
  return items.filter((item) => item.imageUrls[0]).sort((a, b) => Number(cardInStock(b)) - Number(cardInStock(a))).slice(0, STORY_LENGTH);
}

const viewedKey = (workspace: string) => `postbus-store-viewed:${workspace}`;

/** The categories whose story was seen in this visit. */
export function loadViewed(workspace: string): string[] {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(viewedKey(workspace)) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function saveViewed(workspace: string, ids: Iterable<string>) {
  try {
    sessionStorage.setItem(viewedKey(workspace), JSON.stringify([...ids]));
  } catch {
    // Blocked storage: remembered until the page is closed.
  }
}
