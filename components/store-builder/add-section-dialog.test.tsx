// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AddSectionDialog } from "@/components/store-builder/add-section-dialog";
import { SECTION_PICTURES } from "@/components/store-builder/section-picture";
import { makeSection, SECTION_TYPES, type LayoutSection } from "@/modules/storefront/layout/schema";
import { SECTION_PICKS } from "@/modules/storefront/layout/section-picks";
import { PAGE_SECTION_TYPES } from "@/modules/storefront/pages/content";

let host: HTMLDivElement;
let root: Root;
const onPick = vi.fn();
const onOpenChange = vi.fn();
const window_ = () => document.querySelector<HTMLElement>("[role=dialog]")!;
const cards = () => [...window_().querySelectorAll<HTMLButtonElement>("section button")];
const described = (card: Element, by: string) => document.getElementById(card.getAttribute(by)!)!.textContent;
const names = () => cards().map((card) => described(card, "aria-labelledby"));
const show = (props: Partial<Parameters<typeof AddSectionDialog>[0]> = {}) =>
  act(async () => root.render(<AddSectionDialog open onOpenChange={onOpenChange} types={SECTION_TYPES} context="home" sections={[]} onPick={onPick} {...props} />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("every type except the product grid can be picked once, plus the moving photo hero, each with its own picture", () => {
  const plain = SECTION_PICKS.filter((pick) => !pick.settings);
  expect(plain.map(({ type }) => type).sort()).toEqual(SECTION_TYPES.filter((type) => type !== "catalog").sort());
  expect(SECTION_PICKS.filter((pick) => pick.settings)).toMatchObject([{ type: "hero", group: "Hero", label: "Moving photo hero", settings: { style: "moving" } }]);
  expect(new Set(SECTION_PICKS.map(({ key }) => key)).size).toBe(SECTION_PICKS.length);
  expect(Object.keys(SECTION_PICTURES).sort()).toEqual(SECTION_PICKS.map(({ key }) => key).sort());
});

it("shows the sections in their groups, each with a name, what it is for and a picture", async () => {
  await show();
  expect([...window_().querySelectorAll("section h3")].map((title) => title.textContent)).toEqual(["Hero", "Products", "Photos", "Story", "Trust", "Offers"]);
  expect(cards()).toHaveLength(SECTION_PICKS.length);
  for (const card of cards()) {
    expect(described(card, "aria-labelledby")).not.toBe("");
    expect(described(card, "aria-describedby")).not.toBe("");
    expect(card.querySelector("svg")!.closest("[aria-hidden]")).not.toBeNull();
  }
});

it("does not offer a section that is already there and may exist only once", async () => {
  await show({ sections: [makeSection("bundles", "b"), makeSection("rich_text", "t"), makeSection("hero", "h")] });
  expect(names()).not.toContain("Bundles");
  expect(names()).not.toContain("Hero banner");
  expect(names()).toContain("Text block");
  expect(names()).toContain("Moving photo hero");
});

it("offers the moving photo hero until the store shows one", async () => {
  const hero = (visible: boolean): LayoutSection => ({ ...makeSection("hero", "h", { style: "moving" }), visible });
  await show({ sections: [hero(true)] });
  expect(names()).not.toContain("Moving photo hero");
  await show({ sections: [hero(false)] });
  expect(names()).toContain("Moving photo hero");
});

it("on a page offers only page sections, and says nothing about covers", async () => {
  await show({ types: PAGE_SECTION_TYPES, context: "page" });
  expect(names()).not.toContain("Profile tabs");
  expect(names()).toHaveLength(PAGE_SECTION_TYPES.length);
  expect(names()).not.toContain("Moving photo hero");
  await show({ types: PAGE_SECTION_TYPES, context: "page", sections: [makeSection("hero", "h", { style: "split" })] });
  expect(names()).not.toContain("Moving photo hero");
  expect(window_().textContent).not.toMatch(/covers/i);
});

it("leaves out a group with nothing to offer", async () => {
  await show({ types: ["rich_text"] });
  expect([...window_().querySelectorAll("section h3")].map((title) => title.textContent)).toEqual(["Story"]);
});

it("starts on the first section for the keyboard, gives the picked one and closes with Escape", async () => {
  await show();
  expect(document.activeElement).toBe(cards()[0]);
  await act(async () => cards()[names().indexOf("Story steps")].click());
  expect(onPick.mock.calls).toEqual([[SECTION_PICKS.find(({ key }) => key === "story_steps")]]);
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
});

it("pictures move only while pointed at or focused, and never for people who asked for less motion", () => {
  const css = readFileSync("components/store-builder/store-builder.module.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const start = css.indexOf("@media (prefers-reduced-motion: no-preference)");
  let end = css.indexOf("{", start) + 1;
  for (let depth = 1; depth > 0; end++) depth += css[end] === "{" ? 1 : css[end] === "}" ? -1 : 0;
  const block = css.slice(css.indexOf("{", start) + 1, end - 1);
  const rules = [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector, body }));
  const moving = rules.filter(({ body }) => body.includes("animation"));
  expect(moving.length).toBeGreaterThan(0);
  for (const { selector } of moving) expect(selector).toContain(".plays:is(:hover, :focus-visible)");
  expect(css.slice(0, start) + css.slice(end)).not.toMatch(/\.(pick|plays)[^{}]*\{[^{}]*animation/);
  // Nothing moves for more than 5 seconds, as there is no pause button.
  expect(block).not.toContain("infinite");
});
