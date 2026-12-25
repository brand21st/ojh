// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StoreGroup, StoreProduct, StoreVariant } from "@/components/storefront/store-types";
import { ProductOptions, VariantPicker } from "@/components/storefront/variant-picker";
import { storeGroup, summaryCard, withGroup } from "@/modules/storefront/variants";

const product = (id: string, inStock = true): StoreProduct => ({ id, name: id, sku: id, description: null, price: 499, compareAtPrice: null, discountPercent: null, imageUrls: [], onHand: inStock ? 5 : 0, inStock, prepaidEnabled: true, codEnabled: true });
const tee = storeGroup({ id: "tee", name: "Tee", options: [{ name: "Size", values: ["S", "M", "L"] }, { name: "Colour", values: ["Red", "Blue"] }] }, [
  { product: product("s-red"), values: { Size: "S", Colour: "Red" } },
  { product: product("m-red", false), values: { Size: "M", Colour: "Red" } },
  { product: product("l-blue"), values: { Size: "L", Colour: "Blue" } },
]) as StoreGroup;
let host: HTMLDivElement;
let root: Root;
let chosen: string[];

async function show(group: StoreGroup, value: Record<string, string>) {
  await act(async () => root.render(<VariantPicker group={group} value={value} onChange={(variant: StoreVariant) => chosen.push(variant.id)} />));
}
const groups = () => [...host.querySelectorAll("[role=radiogroup]")];
const choice = (value: string) => [...host.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((input) => input.value === value)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  chosen = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("shows one radio group per option, with the chosen value in its label", async () => {
  await show(tee, { Size: "S", Colour: "Red" });
  expect(groups().map((group) => document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent)).toEqual(["Size: S", "Colour: Red"]);
  expect([choice("S").checked, choice("M").checked, choice("Red").checked]).toEqual([true, false, true]);
  // One tab stop per option; the browser's own arrow keys work inside a shared name.
  expect(new Set([...groups()[0].querySelectorAll("input")].map((input) => input.name)).size).toBe(1);
  expect(choice("S").name).not.toBe(choice("Red").name);
});

it("reports the exact variant", async () => {
  await show(tee, { Size: "S", Colour: "Red" });
  await act(async () => choice("M").click());
  expect(chosen).toEqual(["m-red"]);
});

it("keeps sold-out values selectable and says so", async () => {
  await show(tee, { Size: "S", Colour: "Red" });
  expect(choice("M").disabled).toBe(false);
  expect(choice("M").closest("label")?.textContent).toBe("M, sold out");
  expect(choice("S").closest("label")?.textContent).toBe("S");
});

it("moves to the nearest variant when the combination does not exist", async () => {
  await show(tee, { Size: "S", Colour: "Red" });
  expect(choice("L").closest("label")?.textContent).toBe("L, changes your other choices");
  await act(async () => choice("L").click());
  expect(chosen).toEqual(["l-blue"]);
});

it("explains a move once, and clears it on the next normal choice", async () => {
  const note = () => host.querySelector("[role=status]")?.textContent;
  await show(tee, { Size: "S", Colour: "Red" });
  expect(note()).toBe("");
  await act(async () => choice("L").click());
  expect(note()).toBe("Red isn't available in L. Changed to Blue.");
  await show(tee, { Size: "L", Colour: "Blue" });
  expect(note()).toBe("Red isn't available in L. Changed to Blue.");
  await act(async () => choice("Red").click());
  expect(note()).toBe("L isn't available in Red. Changed to S.");
  await show(tee, { Size: "S", Colour: "Red" });
  await act(async () => choice("M").click());
  expect(note()).toBe("");
});

it("disables a value that no product has", async () => {
  await show({ ...tee, options: [{ name: "Size", values: ["S", "XXL"] }, tee.options[1]] }, { Size: "S", Colour: "Red" });
  expect(choice("XXL").disabled).toBe(true);
  expect(choice("XXL").closest("label")?.textContent).toBe("XXL, not available");
});

it("shows a single option as one row", async () => {
  const values = Array.from({ length: 30 }, (_, i) => `Shade ${i + 1}`);
  await show(storeGroup({ id: "thread", name: "Thread", options: [{ name: "Shade", values }] }, values.map((Shade) => ({ product: product(Shade), values: { Shade } })))!, { Shade: "Shade 7" });
  expect(groups()).toHaveLength(1);
  expect(host.querySelectorAll("input")).toHaveLength(30);
  // One option never changes another, so no line is held open for it.
  expect(host.querySelector("[role=status]")).toBeNull();
});

const card = summaryCard(withGroup({ ...product("s-red"), name: "An old name" }, tee));
async function options(failure: "missing" | "error" | null, item: StoreProduct = card) {
  await act(async () => root.render(<ProductOptions product={item} accent="#9f1239" failure={failure} onRetry={() => {}} onChange={() => {}} />));
}

it("holds one loading row per option", async () => {
  await options(null);
  expect(host.querySelectorAll("[role=status] > [aria-hidden]")).toHaveLength(2);
});

it("says a removed product is gone, with nothing to retry", async () => {
  await options("missing");
  expect(host.querySelector("[role=alert]")?.textContent).toBe("This product is no longer available.");
  expect(host.querySelector("button")).toBeNull();
});

it("moves focus from Try again to the options, or back when it fails again", async () => {
  await options("error");
  const retry = () => host.querySelector<HTMLButtonElement>("button")!;
  retry().focus();
  await act(async () => retry().click());
  await options(null);
  expect(host.contains(document.activeElement)).toBe(true);
  await options("error");
  expect(document.activeElement).toBe(retry());
  await act(async () => retry().click());
  await options(null);
  await options(null, withGroup(product("s-red"), tee));
  expect(document.activeElement).toBe(choice("S"));
});

it("leaves focus alone when the options load by themselves", async () => {
  await options(null);
  await options(null, withGroup(product("s-red"), tee));
  expect(document.activeElement).toBe(document.body);
});
