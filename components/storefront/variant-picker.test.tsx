// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StoreGroup, StoreProduct, StoreVariant } from "@/components/storefront/store-types";
import { VariantPicker } from "@/components/storefront/variant-picker";
import { storeGroup } from "@/modules/storefront/variants";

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
});
