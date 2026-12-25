// @vitest-environment happy-dom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlainImage, StoreImage } from "./store-image";

let host: HTMLDivElement;
let root: Root;
let width: number | null;
beforeEach(() => {
  // happy-dom loads no pictures and calls every one complete.
  width = null;
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockImplementation(() => width !== null);
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockImplementation(() => width ?? 0);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const image = () => host.querySelector("img")!;
async function finish(size: number, event = "load") {
  width = size;
  await act(async () => image().dispatchEvent(new Event(event)));
}

const both: [string, (src: string) => ReactElement][] = [
  ["StoreImage", (src: string) => <StoreImage src={src} alt="" sizes="64px" />],
  ["PlainImage", (src: string) => <PlainImage src={src} />],
];
it.each(both)("%s: is marked loaded when its picture was there before it, which sends no event", async (_, element) => {
  width = 40;
  await act(async () => root.render(element("/one.png")));
  expect(image().hasAttribute("data-loaded")).toBe(true);
});

it.each(both)("%s: is marked loaded only once its picture is there", async (_, element) => {
  await act(async () => root.render(element("/one.png")));
  expect(image().hasAttribute("data-loaded")).toBe(false);
  await finish(0, "error");
  await act(async () => root.render(element("/one.png")));
  expect(image().hasAttribute("data-loaded")).toBe(false);
  await finish(40);
  expect(image().hasAttribute("data-loaded")).toBe(true);
  width = null;
  await act(async () => root.render(element("/two.png")));
  expect(image().hasAttribute("data-loaded")).toBe(false);
});
