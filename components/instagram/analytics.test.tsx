// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rangeProblem } from "@/components/instagram/campaign-report";
import { InstagramPage } from "@/components/instagram/instagram-page";
import { ApiError } from "@/lib/hooks/use-api";
import { permissionsFor } from "@/lib/permissions/rbac";
import type { MemberRole } from "@/types/domain";

/** The analytics tab and a campaign's results, on a pretend server. The address is the browser's own, as in Next.js. */
const state = vi.hoisted(() => ({ me: {} as unknown, connection: {} as Record<string, unknown>, campaign: {} as Record<string, unknown>, report: {} as Record<string, unknown>, account: {} as Record<string, unknown>, calls: [] as string[], error: null as Error | null, campaigns: [] as unknown[], wait: null as Promise<void> | null, detailError: null as Error | null }));
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    usePathname: () => "/dashboard/integrations/instagram",
    useSearchParams: () =>
      new URLSearchParams(useSyncExternalStore((change) => (window.addEventListener("address", change), () => window.removeEventListener("address", change)), () => window.location.search)),
  };
});
vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<object>()),
  api: async (path: string, init?: RequestInit) => {
    const address = path.replace("/api/v1/", "");
    state.calls.push(`${init?.method ?? "GET"} ${address}`);
    if (address === "me") return state.me;
    if (address === "instagram") return { connection: state.connection, freeReplies: { left: 80, total: 100 }, storeProblem: null, billing: "credits", replyPrice: null };
    if (address.startsWith("instagram/stats")) return state.account.now;
    if (address === "instagram/campaigns") return { campaigns: state.campaigns, repliesWaitUntil: null };
    if (address === "instagram/campaigns/c1") {
      await state.wait;
      if (state.detailError) throw state.detailError;
      return state.campaign;
    }
    await state.wait;
    if (state.error) throw state.error;
    if (address.startsWith("instagram/campaigns/c1/report")) return state.report;
    if (address.startsWith("instagram/analytics")) return { ...state.account, days: Number(address.split("=")[1]) };
    if (address.startsWith("instagram/media")) return { posts: [], next: null };
    if (address.startsWith("instagram/products") || address.includes("product-summaries")) return [];
    if (address.startsWith("products")) return { items: [], total: 0 };
    throw new Error(`No sample for ${path}`);
  },
}));

const post = (id: string, over: Record<string, unknown> = {}) => ({
  id, permalink: `https://www.instagram.com/reel/${id}/`, thumbnailUrl: null, caption: `About ${id}`, isReel: true, postedAt: "2026-12-20T20:00:00Z", missingAt: null,
  views: 48200, reach: 31900, likes: 50, comments: 12, saves: 412, shares: 9, whyMissing: "not_available_yet", ...over,
});
const missing = { views: null, reach: null, likes: null, comments: null, saves: null, shares: null, whyMissing: "not_shared" };
const people = { dmed: 214, notConfirmed: 0, answered: 121, tapped: 96, ordered: 18, orders: 18, sales: 26982 };
const nobody = { dmed: 0, notConfirmed: 0, answered: 0, tapped: 0, ordered: 0, orders: 0, sales: 0 };
const dates = { launchedAt: "2026-12-20T05:00:00Z", startsAt: null, endsAt: null, pausedAt: null, archivedAt: null, createdAt: "2026-12-19T05:00:00Z", updatedAt: "v1" };
const totals = (chats: number, taps: number, orders: number, sales: number) => ({ chats, taps, orders, sales });
const EMPTY = { now: totals(0, 0, 0, 0), before: totals(0, 0, 0, 0), bySource: { campaigns: totals(0, 0, 0, 0), chats: totals(0, 0, 0, 0) }, campaigns: [], posts: [], products: [], ai: { replies: 0, handedOver: 0 } };

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
async function settle() {
  for (let quiet = 0; quiet < 3; quiet++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); });
    if (client.isFetching() || client.isMutating()) quiet = -1;
  }
}
async function show(search: string) {
  window.history.replaceState(null, "", `/dashboard/integrations/instagram?${search}`);
  await act(async () => root.render(<QueryClientProvider client={client}><InstagramPage /></QueryClientProvider>));
  await settle();
}
const text = () => document.body.textContent ?? "";
const all = <T extends Element = HTMLElement>(selector: string) => [...document.body.querySelectorAll<T>(selector)];
const button = (name: string) => all<HTMLButtonElement>("button").find((item) => item.textContent === name);
async function press(name: string) {
  const found = button(name);
  if (!found) throw new Error(`No button "${name}"`);
  await act(async () => found.click());
  await settle();
}
async function openTab(name: string) {
  const tab = all('[role="tab"]').find((item) => item.textContent === name)!;
  await act(async () => void tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
  await settle();
}
/** Without waiting for the answer. */
async function openTabOnly(name: string) {
  const tab = all('[role="tab"]').find((item) => item.textContent === name)!;
  await act(async () => void tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
}
const table = (label: string) => all(`table[aria-label="${label}"] tbody tr`).map((row) => [...row.querySelectorAll("[data-value]")].map((cell) => cell.textContent));
const asked = (part: string) => state.calls.filter((call) => call.includes(part));
async function type(id: string, value: string) {
  const element = document.getElementById(id)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const signIn = (role: MemberRole) => (state.me = { user: { id: "u", email: "a@b.c", fullName: "Asha" }, role, permissions: permissionsFor(role), organization: { id: "o", name: "Shop", slug: "shop" }, instagram: { open: true, connected: true } });
/** The next answers wait until this is called. */
function holdAnswers() {
  let release = () => {};
  state.wait = new Promise((resolve) => (release = resolve));
  return async () => {
    state.wait = null;
    release();
    await settle();
  };
}
/** Presses without waiting for the answer. */
async function pressOnly(name: string) {
  await act(async () => button(name)!.click());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); });
}
async function goOnline(online: boolean) {
  await act(async () => onlineManager.setOnline(online));
}
const original = { push: window.history.pushState, replace: window.history.replaceState, back: window.history.back };
/** The addresses that the browser's back button would go through. */
let visited: string[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  visited = [""];
  const moved = () => void window.dispatchEvent(new Event("address"));
  window.history.pushState = (...args) => (original.push.apply(window.history, args), visited.push(window.location.search), moved());
  window.history.replaceState = (...args) => (original.replace.apply(window.history, args), (visited[visited.length - 1] = window.location.search), moved());
  // happy-dom would load the page again.
  window.history.back = () => {
    visited.pop();
    original.replace.call(window.history, null, "", `${window.location.pathname}${visited.at(-1)}`);
    moved();
  };
  Object.assign(state, {
    connection: { status: "CONNECTED", username: "aurimo", aiOn: true, commentsOn: true, storiesOn: false, pauseReason: null, tone: "friendly", shopFacts: "", couponIds: [], insightsAllowed: true },
    campaign: { id: "c1", name: "Onam sarees", status: "active", current: true, ...dates, posts: ["p1"], words: [], products: { mode: "ai" }, message: "Here it is", publicReplies: [], chosenPosts: [post("p1")], chosenProducts: [] },
    report: { funnel: people, days: [{ day: "2026-12-20", dms: 231, taps: 99, orders: 19 }, { day: "2026-12-21", dms: 0, taps: 1, orders: 0 }], posts: [{ ...post("p1"), ...people }], products: [{ id: "s1", name: "Green Saree", taps: 99, orders: 18, sales: 26982 }] },
    account: {
      now: totals(80, 140, 26, 1249999), before: totals(64, 0, 30, 1000), bySource: { campaigns: totals(50, 99, 18, 26982), chats: totals(30, 41, 8, 1223017) },
      campaigns: [{ id: "c1", connectionId: "x", name: "Onam sarees", posts: ["p1"], status: "active", ...dates, noProducts: { count: 0, lastAt: null }, failed: { count: 0, lastAt: null }, dms: 231, ...totals(50, 99, 18, 26982) }],
      posts: [{ ...post("p1"), dms: 231, ...totals(50, 99, 18, 26982) }],
      products: Array.from({ length: 12 }, (_, index) => ({ id: index ? `s${index}` : null, name: index ? `Saree ${index}` : null, taps: 12 - index, orders: 1, sales: 1499 })),
      ai: { replies: 310, handedOver: 7 },
    },
    calls: [], error: null, campaigns: [], wait: null, detailError: null,
  });
  signIn("OWNER");
  window.sessionStorage.clear();
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  onlineManager.setOnline(true);
  Object.assign(window.history, { pushState: original.push, replaceState: original.replace, back: original.back });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------- the account

it("shows the account's numbers for 7, 30 or 90 days, by date", async () => {
  await show("tab=analytics");
  expect(asked("analytics")).toEqual(["GET instagram/analytics?days=30"]);
  expect(text()).toContain("Compared with the 30 days before, up to the same time of day.");
  expect(all("dl > div").slice(0, 4).map((item) => item.textContent)).toEqual(["Chats80Up 25% from 64", "Buy now taps140", "Orders26Down 13% from 30", "Sales₹12,49,999Up 124,900% from ₹1,000".replace("124,900", "1,24,900")]);
  expect(table("Campaigns and ordinary chats")).toEqual([["50", "99", "18", "₹26,982"], ["30", "41", "8", "₹12,23,017"]]);
  expect(table("Best campaigns")).toEqual([["231", "50", "99", "18", "₹26,982"]]);
  expect(table("Products")).toHaveLength(10);
  expect(text()).toContain("Products you deleted");
  await press("Show all 12");
  expect(table("Products")).toHaveLength(12);
  expect(text()).toContain("AI replies310");
  expect(text()).toContain("Handed to you7");
  // People steps belong to a campaign's own page.
  expect(text()).not.toMatch(/DMed|Answered/);
  await press("90 days");
  expect(window.location.search).toBe("?tab=analytics&days=90");
  expect(asked("analytics").at(-1)).toBe("GET instagram/analytics?days=90");
});

it("opens the analytics from the overview for the same days, with the same figures", async () => {
  await show("");
  const overview = all("dl > div").map((item) => item.textContent);
  expect(overview).toEqual(["Chats80", "Buy now taps140", "Orders26", "Sales₹12,49,999"]);
  await press("See more in Analytics");
  expect(window.location.search).toBe("?tab=analytics&days=30");
  all("dl > div").slice(0, 4).forEach((item, index) => expect(item.textContent).toContain(overview[index]!));
  await press("Onam sarees");
  expect(window.location.search).toBe("?tab=campaigns&campaign=c1");
});

it("says so when there is nothing, and asks again after an error", async () => {
  state.account = EMPTY;
  await show("tab=analytics");
  expect(text()).toContain("Nothing from Instagram in this period");
  expect(all("table")).toEqual([]);
  expect(text()).not.toMatch(/NaN|%|Compared/);
  state.error = new ApiError("Down", 500);
  await press("7 days");
  expect(text()).toContain("Your numbers could not be loaded.");
  state.error = null;
  await press("Try again");
  expect(text()).toContain("Nothing from Instagram in this period");
});

it("asks once a minute, and not while another tab is shown", async () => {
  await show("tab=analytics");
  await openTab("Chats");
  await openTab("Analytics");
  expect(asked("analytics")).toHaveLength(1);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={client}><InstagramPage /></QueryClientProvider>));
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await pass(30_000);
  const before = asked("analytics").length;
  await pass(60_000);
  expect(asked("analytics").length).toBe(before + 1);
  await act(async () => window.history.replaceState(null, "", "?tab=overview"));
  await pass(200_000);
  expect(asked("analytics").length).toBe(before + 1);
});

it("says once how to share Instagram's numbers, with a button only for who may use it", async () => {
  state.connection.insightsAllowed = false;
  state.account = { ...state.account, posts: ["a", "b"].map((id) => ({ ...post(id, missing), dms: 1, ...totals(1, 1, 0, 0) })) };
  await show("tab=analytics");
  expect(text().split("leave every permission on")).toHaveLength(2);
  expect(button("Reconnect")).toBeDefined();
  signIn("OPERATOR");
  client.clear();
  await show("tab=analytics&days=7");
  expect(text()).toContain("Ask an owner or admin to reconnect Instagram and leave every permission on.");
  expect(button("Reconnect")).toBeUndefined();
  // Shared now. These posts are of an earlier account, and logging in again would not help.
  state.connection.insightsAllowed = true;
  client.clear();
  await show("tab=analytics&days=90");
  expect(text()).toContain("Not shared");
  expect(text()).not.toContain("leave every permission on");
});

it("downloads the CSV, and saves nothing when the server did not make one", async () => {
  await show("tab=analytics&days=7");
  const saved: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  const failed = vi.spyOn(toast, "error");
  const answers = [
    new Response("Campaign", { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="instagram-results-2026-12-19-to-2026-12-25.csv"' } }),
    Response.json({ success: false, message: "Something went wrong." }, { status: 500 }),
    new Response("<html>Log in</html>", { headers: { "content-type": "text/html" } }),
  ];
  const fetched = vi.fn(async (url: string) => {
    void url;
    const answer = answers.shift();
    if (!answer) throw new TypeError("offline");
    return answer;
  });
  vi.stubGlobal("fetch", fetched);
  await press("Download CSV");
  expect(fetched.mock.calls[0][0]).toBe("/api/v1/instagram/analytics/export?days=7");
  expect(saved).toEqual(["instagram-results-2026-12-19-to-2026-12-25.csv"]);
  for (const message of ["Something went wrong.", "The file could not be made. Try again in a minute.", "PostBus did not answer. Check your internet connection and try again."]) {
    await press("Download CSV");
    expect(failed).toHaveBeenLastCalledWith(message);
  }
  expect(saved).toHaveLength(1);
});

// ---------------------------------------------------------------- one campaign

it("opens a launched campaign with its results, and the editor with Edit", async () => {
  await show("tab=campaigns&campaign=c1");
  expect(asked("report")).toEqual(["GET instagram/campaigns/c1/report?"]);
  expect(text()).toContain("Everyone messaged by this campaign, and what they did since.");
  expect(all("ol > li").slice(0, 4).map((item) => item.textContent)).toEqual(["DMed214", "Answered12157% of those DMed", "Tapped9645% of those DMed", "Ordered1819% of those who tapped"]);
  expect(text()).toContain("Average order₹1,499");
  expect(table("Posts")).toEqual([["214", "121", "96", "18", "18", "₹26,982"]]);
  expect(table("Products")).toEqual([["99", "18", "₹26,982"]]);
  expect(table("Your posts on Instagram")).toEqual([["48,200", "31,900", "50", "12", "412", "9"]]);
  expect(all('[aria-label="Numbers by day"] thead button').map((item) => item.textContent)).toEqual(["DMs", "Taps", "Orders"]);
  expect(all('[aria-label="Numbers by day"] tbody tr').map((row) => row.textContent)).toEqual(["21 Dec 2026010", "20 Dec 20262319919"]);
  expect(["Edit", "Pause", "End", "Archive", "Save changes"].filter(button)).toEqual(["Edit", "Pause", "End", "Archive"]);
  await press("Edit");
  expect(window.location.search).toBe("?tab=campaigns&campaign=c1&edit=1");
  expect(button("Save changes")).toBeDefined();
  await press("Results");
  expect(window.location.search).toBe("?tab=campaigns&campaign=c1");
  expect(button("Save changes")).toBeUndefined();
  await press("Edit");
  await press("Results");
  await press("All campaigns");
  expect(window.location.search).toBe("?tab=campaigns");
});

it("opens a draft in the editor, without results", async () => {
  Object.assign(state.campaign, { launchedAt: null, status: "draft" });
  await show("tab=campaigns&campaign=c1");
  expect(button("Save as draft")).toBeDefined();
  expect(asked("report")).toEqual([]);
  await press("All campaigns");
  expect(window.location.search).toBe("?tab=campaigns");
});

it("shows a member the results without anything to change", async () => {
  signIn("OPERATOR");
  await show("tab=campaigns&campaign=c1&edit=1");
  expect(text()).toContain("From DM to order");
  expect(["Edit", "Pause", "End", "Archive", "Save changes"].filter(button)).toEqual([]);
});

it("shows a dash for the average without orders, and no empty lists", async () => {
  state.report = { funnel: nobody, days: [{ day: "2026-12-20", dms: 0, taps: 0, orders: 0 }], posts: [{ ...post("p1"), ...nobody }], products: [] };
  await show("tab=campaigns&campaign=c1");
  expect(text()).toContain("No DMs yet.");
  expect(text()).toContain("Average order-No orders");
  expect(text()).not.toMatch(/NaN|%|Day by day|not confirmed/);
  expect(all("table").map((item) => item.getAttribute("aria-label"))).toEqual(["Your posts on Instagram"]);
});

it("asks for days in India, and refuses a range that is too long", async () => {
  // 26 December in India, still the 25th in Europe.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T20:00:00Z") });
  await show("tab=campaigns&campaign=c1");
  await press("Choose dates");
  expect(asked("report").at(-1)).toBe("GET instagram/campaigns/c1/report?from=2026-11-27&to=2026-12-26");
  expect(text()).toContain("People messaged from 27 Nov 2026 to 26 Dec 2026, and what they did since, also after that.");
  const before = asked("report").length;
  await type("report-from", "2025-12-25");
  await press("Show");
  expect(text()).toContain("Choose at most 366 days.");
  expect(asked("report")).toHaveLength(before);
  await type("report-from", "2025-12-26");
  await press("Show");
  expect(asked("report").at(-1)).toBe("GET instagram/campaigns/c1/report?from=2025-12-26&to=2026-12-26");
  await press("Whole campaign");
  expect(text()).toContain("Everyone messaged by this campaign");
  expect(rangeProblem({ from: "2026-12-02", to: "2026-12-01" })).toMatch(/must not be after the last day/);
  expect(rangeProblem({ from: "2026-12-02", to: "2026-12-27" })).toMatch(/after today/);
  expect(rangeProblem({ from: "", to: "2026-12-27" })).toMatch(/first and the last/);
});

it("never asks to log in again for a campaign of an earlier account", async () => {
  state.connection.insightsAllowed = false;
  state.report = { ...state.report, posts: [{ ...post("p1", missing), ...people }] };
  await show("tab=campaigns&campaign=c1");
  expect(button("Reconnect")).toBeDefined();
  client.clear();
  Object.assign(state.campaign, { current: false });
  await show("tab=campaigns");
  await show("tab=campaigns&campaign=c1");
  expect(text()).toContain("Not shared");
  expect(button("Reconnect")).toBeUndefined();
  expect(button("Edit")).toBeUndefined();
});

it("names the people that the shown figures are about while others load", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T20:00:00Z") });
  const FIRST = "People messaged from 27 Nov 2026 to 26 Dec 2026";
  const SECOND = "People messaged from 1 Dec 2026 to 26 Dec 2026";
  const WHOLE = "Everyone messaged by this campaign";
  const shown = () => [FIRST, SECOND, WHOLE].filter((part) => text().includes(part));
  await show("tab=campaigns&campaign=c1");
  let answer = holdAnswers();
  await pressOnly("Choose dates");
  expect(shown()).toEqual([WHOLE]);
  await answer();
  expect(shown()).toEqual([FIRST]);
  // From dates to other dates.
  answer = holdAnswers();
  await type("report-from", "2026-12-01");
  await pressOnly("Show");
  expect(shown()).toEqual([FIRST]);
  await answer();
  expect(shown()).toEqual([SECOND]);
  // From dates to the whole campaign, which is not known any more.
  client.removeQueries({ queryKey: ["instagram", "report", "c1", null, null] });
  answer = holdAnswers();
  await pressOnly("Whole campaign");
  expect(shown()).toEqual([SECOND]);
  await answer();
  expect(shown()).toEqual([WHOLE]);
});

it("says so when there is no internet, with and without earlier figures", async () => {
  const OFFLINE = "You are offline";
  await show("tab=campaigns&campaign=c1");
  expect(text()).not.toContain(OFFLINE);
  await goOnline(false);
  await pressOnly("Choose dates");
  expect(text()).toContain("You are offline. These are still the earlier numbers.");
  expect(text()).toContain("Everyone messaged by this campaign");
  expect(all('[aria-busy="true"]')).toEqual([]);
  await goOnline(true);
  await settle();
  expect(text()).not.toContain(OFFLINE);
  expect(text()).toContain("People messaged from");

  await show("tab=analytics");
  await goOnline(false);
  await pressOnly("7 days");
  expect(text()).toContain("You are offline. These are still the earlier numbers.");
  expect(text()).toContain("What happened in the last 30 days.");
  await goOnline(true);
  await settle();
  expect(text()).toContain("What happened in the last 7 days.");
  expect(text()).not.toContain(OFFLINE);

  // Nothing to show yet.
  await goOnline(false);
  await act(async () => client.removeQueries({ queryKey: ["instagram", "analytics"] }));
  await openTabOnly("Chats");
  await openTabOnly("Analytics");
  expect(text()).toContain("You are offline. Your numbers load when you are connected again.");
  await goOnline(true);
  await settle();
  expect(text()).toContain("All of Instagram");
});

it("asks for no results of a campaign that has not started, and leads back to it by its right name", async () => {
  Object.assign(state.campaign, { startsAt: "2099-01-01T05:00:00Z", status: "scheduled" });
  await show("tab=campaigns&campaign=c1");
  expect(asked("report")).toEqual([]);
  expect(text()).toContain("What this campaign does");
  await press("Edit");
  expect(button("Results")).toBeUndefined();
  await press("Campaign details");
  expect(window.location.search).toBe("?tab=campaigns&campaign=c1");
  expect(asked("report")).toEqual([]);
});

it("leaves one step for the browser's back button after Edit and Results", async () => {
  await show("tab=campaigns");
  await act(async () => window.history.pushState(null, "", "?tab=campaigns&campaign=c1"));
  await settle();
  const before = [...visited];
  await press("Edit");
  expect(visited).toHaveLength(before.length + 1);
  await press("Results");
  expect(visited).toEqual(before);
  // Opened by its address: there is no step to go back to.
  await show("tab=campaigns&campaign=c1&edit=1");
  await press("Results");
  expect(window.location.search).toBe("?tab=campaigns&campaign=c1");
  expect(visited).toHaveLength(before.length);
});

it("reads the campaign again before the editor opens", async () => {
  await show("tab=campaigns&campaign=c1");
  state.campaign = { ...state.campaign, message: "Newer text", updatedAt: "v2" };
  await press("Edit");
  expect(text()).toContain("Newer text");
  expect(all("textarea").map((item) => (item as HTMLTextAreaElement).value)).toContain("Newer text");
  // Without an answer it opens with what is known. Saving over a newer version is refused as always.
  await press("Results");
  await goOnline(false);
  await pressOnly("Edit");
  expect(button("Save changes")).toBeDefined();
});

const pause = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
/**
 * Presses Edit without internet, or loses it while the campaign is read, types, and connects again. The answer comes late.
 * The field must stay the same one all the time, with its text and the focus. `late` changes what the answer will be.
 */
async function typeBeforeTheAnswer({ late = () => {}, dropped = false }: { late?: () => void; dropped?: boolean } = {}) {
  await show("tab=campaigns&campaign=c1");
  if (dropped) {
    const fail = holdAnswers();
    await pressOnly("Edit");
    expect(document.getElementById("campaign-name")).toBeNull();
    state.detailError = new TypeError("Failed to fetch");
    await goOnline(false);
    await fail();
    state.detailError = null;
  } else {
    await goOnline(false);
    await pressOnly("Edit");
  }
  const name = document.getElementById("campaign-name") as HTMLInputElement;
  await type("campaign-name", "Diwali");
  name.focus();
  const same = () => {
    expect(document.getElementById("campaign-name")).toBe(name);
    expect(name.value).toBe("Diwali");
    expect(document.activeElement).toBe(name);
  };
  const answer = holdAnswers();
  late();
  const before = asked("campaigns/c1").length;
  await goOnline(true);
  await pause(30);
  expect(asked("campaigns/c1").length).toBeGreaterThan(before);
  same();
  await answer();
  same();
}

it.each([false, true])("keeps the open editor when the connection returns (lost while reading: %s)", async (dropped) => {
  await typeBeforeTheAnswer({ dropped });
  expect(text()).not.toContain("changed somewhere else");
});

it("keeps the open editor when the connection returns, without the browser's storage", async () => {
  vi.stubGlobal("sessionStorage", new Proxy({}, { get: () => () => { throw new DOMException("full", "QuotaExceededError"); } }));
  await typeBeforeTheAnswer();
});

it("keeps the typed text beside the conflict when the late answer is a newer version", async () => {
  await typeBeforeTheAnswer({ late: () => (state.campaign = { ...state.campaign, message: "Theirs", updatedAt: "v2" }) });
  expect(text()).toContain("This campaign was changed somewhere else");
});

it("keeps the typed text when the late answer is an error, also when the campaign was deleted", async () => {
  await typeBeforeTheAnswer({ late: () => (state.detailError = new ApiError("Down", 500)) });
  await press("Results");
  await press("Leave");
  state.detailError = null;
  await typeBeforeTheAnswer({ late: () => (state.detailError = new ApiError("This campaign was not found.", 404)) });
  expect(text()).toContain("This campaign was not found");
  expect(text()).toContain("What you typed is still here");
  // Nothing is left to lose.
  await type("campaign-name", "Onam sarees");
  await pause(15);
  expect(document.getElementById("campaign-name")).toBeNull();
  expect(text()).toContain("This campaign was not found");
});

it("says on the results page that unsaved text is waiting", async () => {
  await show("tab=campaigns&campaign=c1&edit=1");
  await type("campaign-name", "Diwali");
  // Another page opens by itself.
  await act(async () => root.unmount());
  root = createRoot(host);
  await show("tab=campaigns&campaign=c1");
  expect(text()).toContain("You have changes that were not saved");
  await press("Open the editor");
  expect(window.location.search).toContain("edit=1");
  await press("Use them");
  expect((document.getElementById("campaign-name") as HTMLInputElement).value).toBe("Diwali");
  await press("Results");
  await press("Leave");
  expect(text()).not.toContain("were not saved");
});

it("explains the numbers in the campaign list on a phone too", async () => {
  state.campaigns = [{ id: "c1", connectionId: "x", name: "Onam sarees", posts: ["p1"], status: "active", current: true, products: null, ...dates, noProducts: { count: 0, lastAt: null }, failed: { count: 0, lastAt: null }, ...people }];
  await show("tab=campaigns");
  expect(all("tbody td button").map((item) => item.textContent)).toEqual(["Onam sarees", "DMed", "Tapped", "Orders", "Sales"]);
});

it("says that the analytics list only posts with campaign activity", async () => {
  await show("tab=analytics");
  expect(text()).toContain("Only posts with campaign activity in this period.");
  await show("tab=campaigns&campaign=c1");
  expect(text()).not.toContain("Only posts with campaign activity");
});
