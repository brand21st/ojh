import { makeSection, type LayoutSection } from "../layout/schema";
import type { PageContent } from "./content";

/** Suggested pages built from store details. They only say what PostBus knows. Client-safe: no server imports. */

export type ReadyMadeStore = {
  storeName: string;
  description: string | null;
  city: string | null;
  state: string | null;
  categories: string[];
};

const MAX_CATEGORIES = 3;

const page = (title: string, sections: LayoutSection[], showInFooter: boolean): PageContent => ({
  title,
  sections,
  seoTitle: "",
  seoDescription: "",
  showInFooter,
  noindex: false,
});

const known = (values: Array<string | null>) => values.map((value) => value?.trim() ?? "").filter(Boolean);

const asSentence = (value: string) => (/[.!?…।]["'”’)]*$/.test(value) ? value : `${value}.`);

function aboutText(store: ReadyMadeStore): string {
  const place = known([store.city, store.state]).join(", ");
  const categories = known(store.categories).slice(0, MAX_CATEGORIES);
  const sentences = known([store.description]).map(asSentence);
  sentences.push(`${store.storeName} is an online store${place ? ` based in ${place}` : ""}.`);
  if (categories.length) {
    const last = categories[categories.length - 1];
    sentences.push(`We sell ${categories.length > 1 ? `${categories.slice(0, -1).join(", ")} and ${last}` : last}.`);
  }
  return sentences.join(" ");
}

export function readyMadePage(kind: "about" | "contact" | "faq", store: ReadyMadeStore): PageContent {
  if (kind === "about") return page("About us", [makeSection("rich_text", "about", { body: aboutText(store) })], true);
  if (kind === "contact") return page("Contact us", [makeSection("contact_details", "contact")], true);
  return page("Questions and answers", [makeSection("faq", "faq")], true);
}

export function landingPage(title: string, categoryId: string | null): PageContent {
  return page(
    title,
    [
      makeSection("hero", "hero", { style: "split", title }),
      makeSection("trust_badges", "trust"),
      makeSection("collection", "collection", { categoryId }),
      makeSection("faq", "faq"),
    ],
    false
  );
}

export function blankPage(title: string): PageContent {
  return page(title, [makeSection("rich_text", "text")], false);
}
