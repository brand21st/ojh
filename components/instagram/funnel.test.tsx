// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { roundTop } from "@/components/instagram/day-chart";
import { FunnelSteps } from "@/components/instagram/funnel";
import { Figures, InstagramNumbers } from "@/components/instagram/results";
import type { PostResult } from "@/modules/instagram/analytics";

let host: HTMLDivElement;
let root: Root;
const show = (node: ReactNode) => act(async () => root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
const all = (selector: string) => [...document.body.querySelectorAll<HTMLElement>(selector)];
const text = () => host.textContent ?? "";
const button = (name: string) => all("button").find((item) => item.textContent === name)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const post = (id: string, over: Partial<PostResult> = {}): PostResult => ({
  id, permalink: `https://www.instagram.com/reel/${id}/`, thumbnailUrl: null, caption: `About ${id}`, isReel: true, postedAt: "2026-12-20T20:00:00Z", missingAt: null,
  views: 48200, reach: 31900, likes: 0, comments: 12, saves: 412, shares: 9, whyMissing: "not_available_yet", ...over,
});
const nothing = { views: null, reach: null, likes: null, comments: null, saves: null, shares: null };
const cells = () => all("tbody tr").map((row) => [...row.querySelectorAll("[data-value]")].map((cell) => cell.textContent));

it("shows 'Not shared' without the insights permission and 'Not available yet' for null", async () => {
  const share = <p>How to share</p>;
  await show(<InstagramNumbers posts={[post("a"), post("b", { reach: null, saves: null }), post("c", nothing), post("d", { ...nothing, whyMissing: "not_shared" })]} howToShare={share} />);
  expect(cells()).toEqual([
    ["48,200", "31,900", "0", "12", "412", "9"],
    ["48,200", "Not available yet", "0", "12", "Not available yet", "9"],
    ["Not available yet"],
    ["Not shared"],
  ]);
  expect(text()).toContain("Instagram's own numbers can be up to 48 hours late.");
  expect(text()).toContain("since each post was published, whatever period you choose");
  expect(text().split("How to share")).toHaveLength(2);
  // Nothing is shared: no list that says so for each post.
  await show(<InstagramNumbers posts={[post("c", { ...nothing, whyMissing: "not_shared" }), post("d", { ...nothing, whyMissing: "not_shared" })]} howToShare={share} />);
  expect(all("table")).toEqual([]);
  expect(text()).toContain("Not shared");
  expect(text().split("How to share")).toHaveLength(2);
  // Shared, only not there yet.
  await show(<InstagramNumbers posts={[post("c", nothing)]} howToShare={share} />);
  expect(text()).not.toMatch(/Not shared|How to share/);
});

it("says that a post was deleted, and keeps its numbers", async () => {
  await show(<InstagramNumbers posts={[post("a", { missingAt: "2026-12-22T05:00:00Z" })]} howToShare={null} />);
  expect(text()).toContain("Deleted on Instagram");
  expect(all("a")).toEqual([]);
  expect(cells()[0][0]).toBe("48,200");
});

const funnel = { dmed: 214, notConfirmed: 0, answered: 121, tapped: 96, ordered: 18, orders: 20, sales: 26982 };
const steps = () => all("ol > li").map((item) => item.textContent);

it("shows each step with its share of the step before", async () => {
  await show(<FunnelSteps funnel={funnel} />);
  // Tapped is a share of DMed: people can tap without answering.
  expect(steps()).toEqual(["DMed214", "Answered12157% of those DMed", "Tapped9645% of those DMed", "Ordered1819% of those who tapped"]);
  expect(text()).not.toContain("not confirmed");
  await show(<FunnelSteps funnel={{ ...funnel, dmed: 1000, answered: 3, notConfirmed: 2 }} />);
  expect(steps()[1]).toBe("Answered3less than 1% of those DMed");
  expect(text()).toContain("2 not confirmed");
  await show(<FunnelSteps funnel={{ ...funnel, dmed: 1000, answered: 999 }} />);
  expect(steps()[1]).toBe("Answered99999% of those DMed");
});

it("shows no percentage when the earlier step is 0", async () => {
  await show(<FunnelSteps funnel={{ ...funnel, tapped: 0, ordered: 0 }} />);
  expect(steps()).toEqual(["DMed214", "Answered12157% of those DMed", "Tapped00% of those DMed", "Ordered0"]);
  await show(<FunnelSteps funnel={{ dmed: 0, notConfirmed: 0, answered: 0, tapped: 0, ordered: 0, orders: 0, sales: 0 }} />);
  expect(text()).not.toMatch(/%|NaN/);
});

const totals = (chats: number, taps: number, orders: number, sales: number) => ({ chats, taps, orders, sales });
const figures = () => all("dl > div").map((item) => item.textContent);

it("shows no change figure when the period before had nothing", async () => {
  await show(<Figures now={totals(40, 5, 3, 1249999)} before={totals(0, 0, 0, 0)} />);
  expect(figures()).toEqual(["Chats40", "Buy now taps5", "Orders3", "Sales₹12,49,999"]);
});

it("says a rise and a fall in the same calm way", async () => {
  await show(<Figures now={totals(50, 30, 3, 999.6)} before={totals(40, 40, 3, 1000)} />);
  expect(figures()).toEqual(["Chats50Up 25% from 40", "Buy now taps30Down 25% from 40", "Orders3Same as before", "Sales₹1,000About the same as before"]);
  const [up, down] = all("dl > div").map((item) => item.lastElementChild!.className);
  expect(down).toBe(up);
  expect(host.innerHTML).not.toMatch(/red|error/);
});

it("gives the day chart a round scale whose half is whole", () => {
  expect([0, 1, 2, 3, 7, 9, 54, 150, 6214, 80000, 80001].map(roundTop)).toEqual([2, 2, 2, 4, 8, 10, 60, 160, 8000, 80000, 100000]);
});

it("explains a figure on hover, on tap and by keyboard", async () => {
  await show(<Figures now={totals(50, 30, 3, 1000)} />);
  const label = button("Orders");
  const tip = () => document.querySelector('[role="tooltip"]')?.textContent ?? null;
  const fire = (event: Event, target: EventTarget = label) => act(async () => void target.dispatchEvent(event));
  expect(tip()).toBeNull();
  await fire(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  expect(tip()).toContain("COD orders count when placed");
  expect(document.getElementById(label.getAttribute("aria-describedby")!)!.textContent).toBe(tip());
  await fire(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }), document);
  expect(tip()).toBeNull();
  // A finger: open, and closed by a tap anywhere else.
  await act(async () => label.click());
  expect(tip()).toContain("COD orders");
  await fire(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }), document.body);
  expect(tip()).toBeNull();
  await act(async () => label.focus());
  expect(tip()).toContain("COD orders");
  await act(async () => button("Sales").focus());
  expect(tip()).toContain("full amount");
  expect(all('[role="tooltip"]')).toHaveLength(1);
});
