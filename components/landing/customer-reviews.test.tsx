// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CustomerReviews } from "./customer-reviews";

const reviews = ["One", "Two", "Three", "Four"].map((name) => ({ name, business: "Test shop", quote: "Test quote" }));
const CARD = 300;
const END = 600;

let host: HTMLElement;
let root: Root;
let left = 0;
let reducedMotion = false;

const track = () => host.querySelector<HTMLElement>("[role=group]")!;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
const fire = (type: string) =>
  act(async () => void track().dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body })));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  left = 0;
  reducedMotion = false;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private run: () => void) {}
      observe() {
        this.run();
      }
      disconnect() {}
    }
  );
  vi.spyOn(window, "matchMedia").mockImplementation(
    () => ({ matches: reducedMotion, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList
  );
  const proto = HTMLElement.prototype;
  vi.spyOn(proto, "scrollWidth", "get").mockReturnValue(END + CARD);
  vi.spyOn(proto, "clientWidth", "get").mockReturnValue(CARD);
  vi.spyOn(proto, "scrollLeft", "get").mockImplementation(() => left);
  vi.spyOn(proto, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
    return this.parentElement ? Array.from(this.parentElement.children).indexOf(this) * CARD : 0;
  });
  proto.scrollTo = ((options: ScrollToOptions) => {
    left = Math.min(END, options.left ?? 0);
  }) as typeof proto.scrollTo;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const render = () => act(async () => root.render(<CustomerReviews reviews={reviews} />));

describe("CustomerReviews", () => {
  it("shows each rating in stars and the average of real ratings only", async () => {
    const rated = reviews.map((review, i) => ({ ...review, rating: ([5, 4, 5, undefined] as const)[i] }));
    await act(async () => root.render(<CustomerReviews reviews={rated} />));
    const stars = Array.from(host.querySelectorAll("[role=img]"), (el) => el.getAttribute("aria-label"));
    expect(stars).toEqual(["4.7", "5", "4", "5"].map((value) => `${value} out of 5 stars`));
    expect(host.textContent).toContain("Average of 3 customer ratings");
  });

  it("leaves out the average when there are too few ratings", async () => {
    await act(async () => root.render(<CustomerReviews reviews={[{ ...reviews[0], rating: 5 }]} />));
    expect(host.textContent).not.toContain("Average of");
  });

  it("moves one review at a time, then returns to the first", async () => {
    await render();
    await wait(5000);
    expect(left).toBe(CARD);
    await wait(5000);
    expect(left).toBe(END);
    await wait(5000);
    expect(left).toBe(0);
  });

  it("holds while the pointer is over the reviews and resumes after", async () => {
    await render();
    await fire("pointerover");
    await wait(20000);
    expect(left).toBe(0);
    await fire("pointerout");
    await wait(5000);
    expect(left).toBe(CARD);
  });

  it("stops on pause and still lets the visitor step through", async () => {
    await render();
    await act(async () => button("Pause auto-scroll")!.click());
    await wait(20000);
    expect(left).toBe(0);
    await act(async () => button("Next review")!.click());
    expect(left).toBe(CARD);
    await act(async () => button("Start auto-scroll")!.click());
    await wait(5000);
    expect(left).toBe(END);
  });

  it("does not auto-scroll for visitors who prefer reduced motion", async () => {
    reducedMotion = true;
    await render();
    await wait(20000);
    expect(left).toBe(0);
    expect(button("Start auto-scroll")).not.toBeNull();
  });
});
