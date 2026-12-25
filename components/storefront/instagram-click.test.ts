// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readInstagramClick, useInstagramClick } from "@/components/storefront/instagram-click";

const CODE = "AbCd_efGh-123456";
const NEWER = "ZZZZ_efGh-123456";
const DAY = 24 * 60 * 60 * 1000;

describe("the Instagram click", () => {
  let root: Root;
  async function open(path: string, workspace = "demo") {
    window.history.replaceState({ kept: true }, "", path);
    const Page = () => {
      useInstagramClick(workspace);
      return null;
    };
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Page)));
  }
  const address = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
  });
  afterEach(async () => {
    await act(async () => root?.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps the code and removes only it from the address", async () => {
    await open(`/store/demo/products/saree?ig=${CODE}&discount=TEN#sizes`);
    expect(address()).toBe("/store/demo/products/saree?discount=TEN#sizes");
    expect(window.history.state).toEqual({ kept: true });
    expect(readInstagramClick("demo")).toBe(CODE);
  });

  it("keeps each store's code apart", async () => {
    await open(`/store/one?ig=${CODE}`, "one");
    expect(readInstagramClick("two")).toBeUndefined();
  });

  it("forgets the code after 7 days", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T00:00:00Z") });
    await open(`/store/demo?ig=${CODE}`);
    vi.setSystemTime(Date.now() + 7 * DAY - 1000);
    expect(readInstagramClick("demo")).toBe(CODE);
    vi.setSystemTime(Date.now() + 2000);
    expect(readInstagramClick("demo")).toBeUndefined();
  });

  it("takes the newest tap, and ignores a broken code or a visit without one", async () => {
    await open(`/store/demo?ig=${CODE}`);
    await open("/store/demo?q=saree");
    expect(address()).toBe("/store/demo?q=saree");
    await open("/store/demo?ig=broken");
    expect(address()).toBe("/store/demo");
    expect(readInstagramClick("demo")).toBe(CODE);
    await open(`/store/demo?ig=${NEWER}`);
    expect(readInstagramClick("demo")).toBe(NEWER);
  });

  it("ignores damaged storage", () => {
    for (const damaged of ["{", "null", "5", "{}", JSON.stringify({ code: 5, savedAt: Date.now() }), JSON.stringify({ code: "bad", savedAt: Date.now() }), JSON.stringify({ code: CODE })]) {
      localStorage.setItem("postbus:instagram-click:damaged", damaged);
      expect(readInstagramClick("damaged")).toBeUndefined();
    }
  });

  it("works while the page stays open when storage is blocked", async () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(readInstagramClick("blocked")).toBeUndefined();
    await open(`/store/blocked?ig=${CODE}`, "blocked");
    expect(address()).toBe("/store/blocked");
    expect(readInstagramClick("blocked")).toBe(CODE);
  });
});
