import { expect, it } from "vitest";
import { makeSection, type LayoutSection } from "../layout/schema";
import { normalizePageContent, type PageContent } from "./content";
import { RowHistory } from "./unfinished-rows";

type Review = { name: string; quote: string; rating: number; location: string };
const review = (name: string, quote = "Lovely."): Review => ({ name, quote, rating: 5, location: "" });
const page = (...sections: LayoutSection[]): PageContent => ({ title: "Sale", sections, seoTitle: "", seoDescription: "", showInFooter: false, noindex: false });
const section = (type: "testimonials" | "video_shopping" | "trust_badges" | "faq", settings: object) => ({ ...makeSection(type, type), settings: { ...makeSection(type, type).settings, ...settings } }) as LayoutSection;
const reviews = (items: Review[]) => page(section("testimonials", { items }));
const names = (content: PageContent) => (normalizePageContent(content)!.sections[0].settings as { items: Review[] }).items.map((item) => item.name);

/** Changes the list the way the forms do. */
function editor(start: Review[]) {
  const history = new RowHistory();
  let items = start;
  history.opened(reviews(items));
  const to = (next: Review[]) => { history.edited(reviews(items), reviews(next)); items = next; };
  return {
    history,
    type: (index: number, patch: Partial<Review>) => to(items.map((item, i) => (i === index ? { ...item, ...patch } : item))),
    add: (item: Review) => to([...items, item]),
    remove: (index: number) => to(items.filter((_, i) => i !== index)),
    swap: (a: number, b: number) => to(items.map((item, i) => (i === a ? items[b] : i === b ? items[a] : item))),
    send: () => history.toStore(reviews(items)),
    notice: () => history.unfinished(reviews(items))?.notice ?? null,
  };
}

it("sends the stored version of a row that is blank for now, whatever happens to the others", () => {
  const form = editor([review("Asha"), review("Ben"), review("Chitra")]);
  form.type(1, { name: "Be" });
  form.type(1, { name: "" });
  expect(names(form.send().content)).toEqual(["Asha", "Ben", "Chitra"]);
  form.remove(0);
  form.add(review("Divya"));
  form.swap(0, 1);
  form.type(0, { name: "Chitra K" });
  expect(names(form.send().content)).toEqual(["Chitra K", "Ben", "Divya"]);
  form.type(1, { quote: "New words." });
  expect(form.send().content.sections[0].settings).toMatchObject({ items: [{ name: "Chitra K" }, { name: "Ben", quote: "Lovely." }, {}] });
  form.remove(1);
  expect(names(form.send().content)).toEqual(["Chitra K", "Divya"]);
  expect(form.notice()).toBeNull();
});

it("a new row counts as stored only once the server has it", () => {
  const form = editor([]);
  form.add(review("Customer"));
  const { rows } = form.send();
  form.type(0, { name: "" });
  expect(names(form.send().content)).toEqual([]);
  expect(form.notice()).toBe("1 review isn’t finished, so it isn’t saved or published yet.");
  form.history.stored(rows);
  expect(names(form.send().content)).toEqual(["Customer"]);
  expect(form.notice()).toBe("1 review isn’t finished, so your changes to it aren’t saved or published yet. The last saved version stays.");
});

it("leaves the finished rows of every list alone, and counts the others", () => {
  const video = { url: "https://youtu.be/abc", caption: "", productIds: [] };
  const badge = { title: "Fast", body: "" };
  const question = { question: "Half", answer: "" };
  const content = page(
    section("video_shopping", { videos: [video, { ...video, url: "youtu" }, { ...video, url: "" }] }),
    section("trust_badges", { items: [{ title: " ", body: "x" }, badge] }),
    section("faq", { items: [question] })
  );
  const history = new RowHistory();
  const stored = normalizePageContent(history.toStore(content).content)!.sections.map(({ settings }) => settings as { items?: unknown[]; videos?: unknown[] });
  expect(stored.map((settings) => settings.videos ?? settings.items)).toEqual([[video], [badge], [question]]);
  expect(history.unfinished(content)).toEqual({
    notice: "2 videos aren’t finished, so they aren’t saved or published yet. 1 badge isn’t finished, so it isn’t saved or published yet.",
    left: "2 videos weren’t finished, so they weren’t saved. 1 badge wasn’t finished, so it wasn’t saved.",
  });
});
