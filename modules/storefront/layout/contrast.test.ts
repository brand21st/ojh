import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrastText } from "../config";
import { contrastRatio, darkSurface, isDarkColor, tileText } from "./contrast";
import { STORE_THEMES } from "./themes";

describe("contrastRatio", () => {
  it("runs from 1 for the same colour to 21 for black on white, in either order", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBe(21);
    expect(contrastRatio("#FFFFFF", "#000000")).toBe(21);
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
    expect(contrastRatio("#d9b36c", "#d9b36c")).toBe(1);
  });
});

describe("isDarkColor", () => {
  it("is for page colours that need light text", () => {
    expect(["#14110f", "#000000", "#14532d", "#1e3a8a"].map(isDarkColor)).toEqual([true, true, true, true]);
    expect(["#fbf7f4", "#ffffff", "#e8dcc8", "#d9b36c", "#808080"].map(isDarkColor)).toEqual([false, false, false, false, false]);
  });
  it("is true for Maison only of the built-in themes, and false for something that is no colour", () => {
    expect(STORE_THEMES.filter((theme) => isDarkColor(theme.tokens.background)).map((theme) => theme.id)).toEqual(["maison"]);
    expect(isDarkColor("black")).toBe(false);
  });
});

describe("premium looks", () => {
  const css = readFileSync("components/storefront/marketplace.module.css", "utf8");
  const lightMuted = /--muted: (#[0-9a-f]{6});/.exec(css)![1];
  it.each(STORE_THEMES.filter((theme) => theme.premium).map((theme) => [theme.name, theme.tokens] as const))("%s can be read", (_name, tokens) => {
    const dark = darkSurface(tokens);
    const { background, accent } = tokens;
    const pairs = {
      ink: [dark?.["--ink"] ?? tokens.ink, background],
      button: [contrastText(accent), accent],
      muted: [dark?.["--muted"] ?? lightMuted, background],
      accentText: [dark?.["--accent-ink"] ?? accent, background],
    };
    for (const [name, [text, ground]] of Object.entries(pairs)) expect(contrastRatio(text, ground), `${name}: ${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    expect(dark?.["--ink"] ?? tokens.ink).toBe(tokens.ink);
  });
});

describe("tileText", () => {
  const usual = (accent: string) => Math.max(contrastRatio(accent, "#18181b"), contrastRatio(accent, "#ffffff"));
  it("keeps the usual colours while one of them can be read", () => {
    expect(["#ffffff", "#facc15", "#d9b36c"].map(tileText)).toEqual(["#18181b", "#18181b", "#18181b"]);
    expect(["#000000", "#0f766e", "#9f1239"].map(tileText)).toEqual(["#ffffff", "#ffffff", "#ffffff"]);
  });
  it("is black on a brand colour where neither can", () => {
    expect(usual("#7a7a7a")).toBeLessThan(4.5);
    expect(tileText("#7a7a7a")).toBe("#000000");
  });
  it("can be read on every brand colour", () => {
    for (const accent of everyColour()) expect(contrastRatio(tileText(accent), accent), accent).toBeGreaterThanOrEqual(4.5);
  });
});

describe("darkSurface", () => {
  it("keeps the seller's text colour and draws cards and lines from it", () => {
    expect(darkSurface({ background: "#14110f", ink: "#f3e9dc", accent: "#d9b36c", secondary: "#0f766e" })).toMatchObject({
      "--ink": "#f3e9dc", "--surface": "#211e1b", "--line": "#383430", "--accent-ink": "#d9b36c",
    });
  });
  it("is nothing for a light page", () => {
    expect(darkSurface({ background: "#fbf7f4", ink: "#f3e9dc", accent: "#d9b36c", secondary: "#0f766e" })).toBeNull();
  });
  it("gives a dark page light text when the seller only changed the page colour", () => {
    expect(darkSurface({ background: "#14110f", ink: "#18181b", accent: "#e11d48", secondary: "#0f766e" })?.["--ink"]).toBe("#ffffff");
  });
  it("gives light text where the seller's can be read on the page but not on cards", () => {
    expect(contrastRatio("#000000", "#757575")).toBeGreaterThan(4.5);
    expect(darkSurface({ background: "#757575", ink: "#000000", accent: "#e11d48", secondary: "#0f766e" })?.["--ink"]).toBe("#ffffff");
  });
  it("keeps all text readable on the page, on cards and on tinted cards, whatever the colours", () => {
    const unreadable: string[] = [];
    for (const background of [...everyColour().filter(isDarkColor), "#757575"]) {
      for (const ink of ["#f3e9dc", "#000000"]) for (const accent of ["#000000", "#e11d48", "#1e3a8a", "#d9b36c", "#ffffff", background]) {
        const vars = darkSurface({ background, ink, accent, secondary: accent })!;
        for (const text of ["--ink", "--soft-ink", "--muted", "--accent-ink", "--secondary-ink", "--ok", "--warn"] as const)
          for (const ground of [background, vars["--surface"], vars["--split"], vars["--accent-soft"]])
            if (contrastRatio(vars[text], ground) < 4.5) unreadable.push(`${text} ${vars[text]} on ${ground}, page ${background}, ink ${ink}, accent ${accent}`);
      }
    }
    expect(unreadable).toEqual([]);
  });
});

describe("the green and orange of a light store", () => {
  it("can be read on the page of every theme", () => {
    const css = readFileSync("components/storefront/marketplace.module.css", "utf8");
    const pages = STORE_THEMES.map(({ tokens }) => tokens.background).filter((page) => !isDarkColor(page));
    expect(pages.length).toBeGreaterThan(5);
    for (const name of ["--ok", "--warn"]) {
      const color = css.match(new RegExp(`${name}: (#[0-9a-f]{6});`))![1];
      expect(pages.filter((page) => contrastRatio(color, page) < 4.5), name).toEqual([]);
    }
  });
});

function everyColour() {
  const steps = ["00", "22", "44", "66", "77", "88", "aa", "cc", "ee", "ff"];
  return steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
}
