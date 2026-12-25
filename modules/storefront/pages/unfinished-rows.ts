import { SECTION_SETTINGS, type LayoutSection, type SectionType } from "../layout/schema";

/**
 * Videos, reviews and badges with a required field still blank. Sending one would lose the stored version while
 * it is being retyped: the schema drops the video or badge, and the store hides the review. Client-safe: no server imports.
 */

type Row = object;
/** A page's content, or the layout of the home page. */
type WithSections = { sections: LayoutSection[] };
type List = { key: "videos" | "items"; one: string; many: string };
const LISTS: Partial<Record<SectionType, List>> = {
  video_shopping: { key: "videos", one: "video", many: "videos" },
  testimonials: { key: "items", one: "review", many: "reviews" },
  trust_badges: { key: "items", one: "badge", many: "badges" },
};

const rowsOf = (section: LayoutSection): Row[] => {
  const list = LISTS[section.type];
  return list ? (section.settings as unknown as Record<string, Row[]>)[list.key] : [];
};
const isFinished = (section: LayoutSection, row: Row) => {
  const { key } = LISTS[section.type]!;
  const [stored] = (SECTION_SETTINGS[section.type].parse({ [key]: [row] }) as Record<string, object[]>)[key];
  if (!stored) return false;
  // The schema keeps half-written reviews.
  if (section.type !== "testimonials") return true;
  const { name, quote } = stored as { name: string; quote: string };
  return Boolean(name && quote);
};

export const hasUnfinishedRow = (section: LayoutSection) => rowsOf(section).some((row) => !isFinished(section, row));

/** One row over time. `stored` is the version the server holds, if any. */
type Life = { stored: Row | null };
export type StoredRows = Array<[Life, Row]>;
export type Unfinished = { notice: string; left: string };

/**
 * Rows have no id, so this follows the objects. The forms keep every untouched row object when they add, move or
 * remove one, and replace just one object, in place, when a row is edited. The new object continues the old one's life.
 */
export class RowHistory {
  private lives = new WeakMap<Row, Life>();

  private lifeOf(row: Row): Life {
    const life = this.lives.get(row) ?? { stored: null };
    this.lives.set(row, life);
    return life;
  }

  /** Every row in here came from the server. */
  opened(content: WithSections) {
    for (const row of content.sections.flatMap(rowsOf)) this.lives.set(row, { stored: row });
  }

  edited(before: WithSections, after: WithSections) {
    for (const section of after.sections) {
      const previous = before.sections.find((item) => item.id === section.id);
      if (!previous || previous === section) continue;
      const was = rowsOf(previous);
      const now = rowsOf(section);
      if (was.length !== now.length) continue;
      now.forEach((row, index) => {
        if (!was.includes(row) && !now.includes(was[index])) this.lives.set(row, this.lifeOf(was[index]));
      });
    }
  }

  /** The content to send. An unfinished row goes as the version the server holds, or is left out when there is none. */
  toStore<T extends WithSections>(content: T): { content: T; rows: StoredRows } {
    const rows: StoredRows = [];
    const sections = content.sections.map((section) => {
      const list = LISTS[section.type];
      if (!list) return section;
      const kept = rowsOf(section).flatMap((row) => {
        const life = this.lifeOf(row);
        const version = isFinished(section, row) ? row : life.stored;
        if (!version) return [];
        rows.push([life, version]);
        return [version];
      });
      return { ...section, settings: { ...section.settings, [list.key]: kept } as LayoutSection["settings"] };
    });
    return { content: { ...content, sections }, rows };
  }

  stored(rows: StoredRows) {
    for (const [life, version] of rows) life.stored = version;
  }

  /** What to tell the merchant while editing, and after leaving. Null when every row is finished. */
  unfinished(content: WithSections): Unfinished | null {
    const groups = new Map<string, { list: List; isNew: boolean; count: number }>();
    for (const section of content.sections) {
      for (const row of rowsOf(section)) {
        if (isFinished(section, row)) continue;
        const list = LISTS[section.type]!;
        const isNew = !this.lifeOf(row).stored;
        const group = groups.get(`${list.one}:${isNew}`) ?? { list, isNew, count: 0 };
        groups.set(`${list.one}:${isNew}`, { ...group, count: group.count + 1 });
      }
    }
    if (!groups.size) return null;
    const say = (sentence: (group: { name: string; one: boolean; isNew: boolean }) => string) =>
      [...groups.values()].map(({ list, isNew, count }) => sentence({ name: `${count} ${count === 1 ? list.one : list.many}`, one: count === 1, isNew })).join(" ");
    return {
      notice: say(({ name, one, isNew }) => `${name} ${one ? "isn’t" : "aren’t"} finished, so ${
        isNew ? `${one ? "it isn’t" : "they aren’t"} saved or published yet.` : `your changes to ${one ? "it" : "them"} aren’t saved or published yet. The last saved version stays.`}`),
      left: say(({ name, one, isNew }) => `${name} ${one ? "wasn’t" : "weren’t"} finished, so ${
        isNew ? `${one ? "it wasn’t" : "they weren’t"} saved.` : `your last changes to ${one ? "it" : "them"} weren’t saved.`}`),
    };
  }
}
