import { describe, expect, it } from "vitest";
import { campaignSchema, campaignStatus, pickCampaign, type Campaign } from "@/modules/instagram/campaigns";

const NOW = new Date("2026-12-25T10:00:00.000Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const PRODUCT = "40000000-0000-4000-8000-0000000000c1";

let made = 0;
/** Launched an hour ago for every post and any comment. */
const campaign = (over: Partial<Campaign> = {}): Campaign => ({
  id: `campaign-${(made += 1)}`,
  connectionId: "connection",
  name: "Onam sarees",
  posts: "all",
  words: [],
  products: { mode: "pick", ids: [PRODUCT] },
  message: "Here it is",
  publicReplies: [],
  startsAt: null,
  endsAt: null,
  launchedAt: at(-60),
  pausedAt: null,
  archivedAt: null,
  createdAt: at(-120),
  updatedAt: at(-60),
  ...over,
});
const comment = (text: string, over: { mediaId?: string; at?: Date } = {}) => ({ mediaId: "reel", text, at: NOW, ...over });
const matches = (word: string, text: string) => pickCampaign([campaign({ words: [word] })], comment(text)) !== null;

const input = (over: Record<string, unknown> = {}) => ({
  name: "Onam sarees", posts: ["reel"], words: ["price"], products: { mode: "pick", ids: [PRODUCT] }, message: "Here it is", publicReplies: [], startsAt: null, endsAt: null, ...over,
});
const accepts = (over: Record<string, unknown>) => campaignSchema.safeParse(input(over)).success;
const list = (count: number, value = (index: number) => `item ${index}`) => Array.from({ length: count }, (_, index) => value(index));

describe("status", () => {
  it.each<[string, Partial<Campaign>]>([
    ["archived", { archivedAt: at(-1), endsAt: at(-5), pausedAt: at(-6) }],
    ["archived", { archivedAt: at(-1), launchedAt: null }],
    ["draft", { launchedAt: null, startsAt: at(5), endsAt: at(-5) }],
    ["ended", { endsAt: at(-1), pausedAt: at(-6) }],
    // Ended by hand before it began.
    ["ended", { endsAt: at(-1), startsAt: at(60) }],
    ["paused", { pausedAt: at(-1), startsAt: at(60) }],
    ["scheduled", { startsAt: at(1) }],
    ["active", {}],
    ["active", { startsAt: at(-1), endsAt: at(1) }],
    ["active", { startsAt: at(0) }],
    ["ended", { endsAt: at(0) }],
    ["active", { endsAt: new Date(NOW.getTime() + 1).toISOString() }],
    // As the database writes it.
    ["ended", { endsAt: "2026-12-25T15:30:00+05:30" }],
  ])("works out status %s", (status, over) => {
    expect(campaignStatus(campaign(over), NOW)).toBe(status);
  });
});

describe("words", () => {
  it("matches 'price' in 'Price?' but not in 'priceless'", () => {
    for (const text of ["Price?", "PRICE", "what's the price", "#price", "(price)", "price😍", "ᴀ price\npls"]) expect(matches("price", text), text).toBe(true);
    for (const text of ["priceless", "reprice", "price2", "pri ce", ""]) expect(matches("price", text), text).toBe(false);
    expect(matches("PP", "pp")).toBe(true);
    expect(matches("how  much", "How much\nis it?")).toBe(true);
    expect(matches("how much", "much how")).toBe(false);
    expect(matches("₹?", "₹? please")).toBe(true);
    expect(matches("p.p", "pxp")).toBe(false);
    expect(matches("😍", "wow😍")).toBe(true);
    expect(matches("❤", "❤️")).toBe(true);
  });

  it("matches Malayalam and Hindi words", () => {
    expect(matches("വില", "വില?")).toBe(true);
    expect(matches("വില", "ഇതിന്റെ വില എത്ര")).toBe(true);
    // A vowel sign goes on with the word.
    expect(matches("വില", "വിലാസം")).toBe(false);
    expect(matches("കട", "കടി")).toBe(false);
    expect(matches("कीमत", "इसकी कीमत क्या है?")).toBe(true);
    expect(matches("दाम", "दामाद")).toBe(false);
    expect(matches("क", "की")).toBe(false);
    // The same letters, stored in two ways.
    expect(matches("\u0958\u0940\u092e\u0924", "\u0915\u093c\u0940\u092e\u0924")).toBe(true);
    expect(matches("caf\u00e9", "cafe\u0301")).toBe(true);
    expect(matches("cafe", "cafe\u0301")).toBe(false);
    expect(matches("ക്\u200cഷ", "ക്ഷ")).toBe(true);
  });

  it.each([
    ["\u0d7a", "\u0d23"],
    ["\u0d7b", "\u0d28"],
    ["\u0d7c", "\u0d30"],
    ["\u0d7d", "\u0d32"],
    ["\u0d7e", "\u0d33"],
    ["\u0d7f", "\u0d15"],
  ])("matches the Malayalam letter %s in both ways of storing it", (single, base) => {
    const joined = `${base}\u0d4d\u200d`;
    expect(matches(`അവ${single}`, `അവ${joined}?`)).toBe(true);
    expect(matches(`അവ${joined}`, `അവ${single}?`)).toBe(true);
    // Without the joiner it is another letter.
    expect(matches(`അവ${single}`, `അവ${base}\u0d4d`)).toBe(false);
  });

  it("matches ഓർഡർ however it was typed", () => {
    const [single, joined] = ["ഓ\u0d7cഡ\u0d7c", "ഓ\u0d30\u0d4d\u200dഡ\u0d30\u0d4d\u200d"];
    expect(matches(single, `${joined} ചെയ്യണം`)).toBe(true);
    expect(matches(joined, `${single} ചെയ്യണം`)).toBe(true);
    expect(campaignSchema.parse(input({ words: [single, joined] })).words).toEqual([single]);
  });

  it.each([
    ["payment, with a joiner", "\u0d2a\u0d47\u0d2f\u0d4d\u0d2e\u0d46\u0d28\u0d4d\u0d31\u0d4d", "\u0d2a\u0d47\u0d2f\u0d4d\u0d2e\u0d46\u0d28\u0d4d\u200d\u0d31\u0d4d"],
    ["my, with a joiner", "\u0d0e\u0d28\u0d4d\u0d31\u0d46", "\u0d0e\u0d28\u0d4d\u200d\u0d31\u0d46"],
    ["my, with the single sign", "\u0d0e\u0d28\u0d4d\u0d31\u0d46", "\u0d0e\u0d7b\u0d31\u0d46"],
    ["my, with the single sign and a virama", "\u0d0e\u0d28\u0d4d\u0d31\u0d46", "\u0d0e\u0d7b\u0d4d\u0d31\u0d46"],
    ["my, joiner against single sign", "\u0d0e\u0d28\u0d4d\u200d\u0d31\u0d46", "\u0d0e\u0d7b\u0d31\u0d46"],
    ["patience, with a joiner", "\u0d15\u0d4d\u0d37\u0d2e", "\u0d15\u0d4d\u200d\u0d37\u0d2e"],
  ])("matches older Malayalam spellings: %s", (_, one, other) => {
    expect(matches(one, `${other}?`)).toBe(true);
    expect(matches(other, `${one}?`)).toBe(true);
  });

  it("does not look for words in usernames", () => {
    for (const text of ["@price.kerala nice", "@kerala_price", "@Kerala.Price nice", "\uff20price"]) expect(matches("price", text), text).toBe(false);
    expect(matches("price", "@price.kerala price?")).toBe(true);
    expect(matches("വില", "@shopവില")).toBe(true);
    // Any comment is still any comment.
    expect(pickCampaign([campaign()], comment("@friend"))).not.toBeNull();
  });
});

describe("which campaign answers", () => {
  it("prefers a named post, then matching words, then the latest launch", () => {
    const allAny = campaign({ launchedAt: at(-1) });
    const allWord = campaign({ words: ["price"], launchedAt: at(-2) });
    const namedAny = campaign({ posts: ["other", "reel"], launchedAt: at(-3) });
    const namedWord = campaign({ posts: ["reel"], words: ["link", "price"], launchedAt: at(-5) });
    const namedWordNewer = campaign({ posts: ["reel"], words: ["price"], launchedAt: at(-4) });
    const all = [allAny, allWord, namedWord, namedWordNewer, namedAny];
    const picked = (left: Campaign[], text = "price?", mediaId = "reel") => [left, [...left].reverse()].map((order) => pickCampaign(order, comment(text, { mediaId }))?.id);
    const twice = (one: Campaign) => [one.id, one.id];

    expect(picked(all)).toEqual(twice(namedWordNewer));
    expect(picked([allAny, allWord, namedWord, namedAny])).toEqual(twice(namedWord));
    expect(picked([allAny, allWord, namedAny])).toEqual(twice(namedAny));
    expect(picked([allAny, allWord])).toEqual(twice(allWord));
    // A campaign whose words do not match does not count, however well its post fits.
    expect(picked(all, "nice")).toEqual(twice(namedAny));
    expect(picked([allAny, namedWord], "nice")).toEqual(twice(allAny));
    expect(picked(all, "price?", "third")).toEqual(twice(allWord));
    expect(pickCampaign([namedWord, namedAny], comment("price", { mediaId: "third" }))).toBeNull();
    expect(pickCampaign([], comment("price"))).toBeNull();
  });

  it("ignores comments made before launch, before the start, while paused or after the end", () => {
    const answers = (over: Partial<Campaign>, minutes: number) => pickCampaign([campaign(over)], comment("price", { at: new Date(at(minutes)) })) !== null;
    expect(answers({ launchedAt: at(-10) }, -11)).toBe(false);
    expect(answers({ launchedAt: at(-10) }, -10)).toBe(true);
    expect(answers({ launchedAt: null }, 0)).toBe(false);
    // A start before the launch does not open it earlier.
    expect(answers({ launchedAt: at(-10), startsAt: at(-30) }, -20)).toBe(false);
    expect(answers({ startsAt: at(-5) }, -6)).toBe(false);
    expect(answers({ startsAt: at(-5) }, -5)).toBe(true);
    expect(answers({ pausedAt: at(-5) }, 0)).toBe(false);
    // A comment that waited is judged by today's pause.
    expect(answers({ pausedAt: at(-5) }, -10)).toBe(false);
    expect(answers({ archivedAt: at(-5) }, -10)).toBe(false);
    expect(answers({ endsAt: at(-5) }, -5)).toBe(false);
    // Made in time, handled after the end.
    expect(answers({ endsAt: at(-5) }, -6)).toBe(true);
    // Ended before it began: it never answers.
    expect(answers({ startsAt: at(30), endsAt: at(-5) }, -6)).toBe(false);
  });
});

describe("what a seller may enter", () => {
  it("cleans words, posts and products", () => {
    const upper = PRODUCT.toUpperCase();
    expect(campaignSchema.parse(input({
      name: "  Onam ", posts: ["reel", " reel ", "post"], words: [" Price ", "", "price", "  ", "how  much", "How much", "വില"], products: { mode: "pick", ids: [PRODUCT, upper] }, message: " Hi ", publicReplies: [" Sent! "],
      startsAt: "2026-12-26T10:00:00+05:30",
    }))).toEqual({
      name: "Onam", posts: ["reel", "post"], words: ["Price", "how much", "വില"], products: { mode: "pick", ids: [PRODUCT] }, message: "Hi", publicReplies: ["Sent!"],
      startsAt: "2026-12-26T04:30:00.000Z", endsAt: null,
    });
    // Repeated words do not use up the 20.
    expect(accepts({ words: [...list(20), ...list(20, (index) => `ITEM ${index}`)] })).toBe(true);
  });

  it("keeps to the limits", () => {
    const uuids = (count: number) => list(count, (index) => `40000000-0000-4000-8000-0000000000d${index}`);
    for (const over of [
      { posts: "all" }, { posts: list(50) }, { words: [] }, { words: list(20) }, { products: { mode: "ai" } }, { products: { mode: "pick", ids: uuids(3) } },
      { name: "a".repeat(80) }, { message: "a".repeat(300) }, { publicReplies: list(5, () => "a".repeat(150)) },
    ]) expect(accepts(over), JSON.stringify(over).slice(0, 80)).toBe(true);
    for (const over of [
      { posts: [] }, { posts: list(51) }, { posts: [" "] }, { posts: "some" }, { words: list(21) }, { products: { mode: "pick", ids: [] } }, { products: { mode: "pick", ids: uuids(4) } },
      { products: { mode: "pick", ids: ["x"] } }, { name: " " }, { name: "a".repeat(81) }, { message: " " }, { message: "a".repeat(301) }, { publicReplies: list(6) }, { publicReplies: ["a".repeat(151)] },
      { publicReplies: [" "] }, { startsAt: "tomorrow" }, { extra: true },
    ]) expect(accepts(over), JSON.stringify(over).slice(0, 80)).toBe(false);
  });

  it("refuses words with a username", () => {
    for (const word of ["@price", " @ ", "\uff20price", "ask @shop"]) {
      expect(campaignSchema.safeParse(input({ words: ["price", word] })).error?.issues, word).toMatchObject([{ path: ["words", 1], message: "Words cannot include a username such as @name." }]);
    }
  });

  it("refuses an end before the start", () => {
    const result = campaignSchema.safeParse(input({ startsAt: at(60), endsAt: at(30) }));
    expect(result.error?.issues).toMatchObject([{ path: ["endsAt"], message: "The end must be after the start." }]);
    expect(accepts({ startsAt: at(60), endsAt: at(60) })).toBe(false);
    // Earlier by the clock, later in fact.
    expect(accepts({ startsAt: "2026-12-26T10:00:00+05:30", endsAt: "2026-12-26T05:00:00Z" })).toBe(true);
  });
});
