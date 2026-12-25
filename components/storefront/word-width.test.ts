import { describe, expect, it } from "vitest";
import { widestWord } from "./word-width";

/** The widest each word is in Chrome, in em: in the store's heading fonts, and for other scripts in Noto Sans Bold and Nirmala UI Bold. */
const MEASURED: Record<string, number> = {
  SAMANGA: 5.234,
  HANDCRAFTED: 7.556,
  WEDDING: 4.784,
  Wardrobe: 5.102,
  Handloom: 5.276,
  Millilitre: 4.067,
  commandment: 7.993,
  2026: 2.549,
  കൈത്തറി: 6.491,
  ആഭരണങ്ങൾ: 8.369,
  വിവാഹം: 5.824,
  हथकरघा: 3.670,
  आभूषण: 3.357,
  கைத்தறி: 5.225,
  பண்டிகை: 5.821,
  আমাদের: 4.156,
  বিবাহ: 2.610,
  ఆభరణాలు: 5.386,
  మన: 2.135,
  ಆಭರಣಗಳು: 5.824,
  ಮದುವೆ: 3.681,
  સાડીઓ: 3.412,
  તહેવાર: 2.939,
};

describe("widestWord", () => {
  it.each(Object.entries(MEASURED))("%s has room, and not much more than it needs", (word, em) => {
    expect(widestWord(word)).toBeGreaterThanOrEqual(em);
    expect(widestWord(word)).toBeLessThan(em * 1.35);
  });

  it("is that of the widest word, not of the longest", () => {
    expect(widestWord("Millilitre WOMMM of it")).toBe(widestWord("WOMMM"));
    expect(widestWord("Made slowly.\nKept  forever.")).toBe(Math.max(...["Made", "slowly.", "Kept", "forever."].map(widestWord)));
  });

  it("does not count accents, joiners or how a letter is stored", () => {
    expect(widestWord("Café")).toBe(widestWord("Cafe"));
    expect(widestWord("Cafe\u0301")).toBe(widestWord("Cafe"));
    expect(widestWord("കൊ\u200d")).toBe(widestWord("ക\u0d46\u0d3e"));
  });

  it("is never nothing", () => {
    for (const title of ["", "  ", "\u200d"]) expect(widestWord(title)).toBe(1);
  });
});
