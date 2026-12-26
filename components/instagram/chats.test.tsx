// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Chats } from "@/components/instagram/chats";
import type { InstagramConnection } from "@/components/instagram/shared";
import { ApiError } from "@/lib/hooks/use-api";
import type { ChatListItem } from "@/modules/instagram/dashboard";

/** A stand-in for the server: newest first, 3 per page, the cursor is the last row shown. */
const PAGE = 3;
const server = vi.hoisted(() => ({ chats: [] as unknown[], calls: [] as string[], down: false }));
vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<object>()),
  api: async (path: string) => {
    server.calls.push(path);
    if (server.down) throw new ApiError("Down", 500);
    const params = new URLSearchParams(path.split("?")[1]);
    const before = params.get("before");
    const all = (server.chats as ChatListItem[])
      .filter((chat) => params.get("filter") !== "needs_you" || chat.aiState === "needs_you")
      .toSorted((a, b) => b.lastMessageAt!.localeCompare(a.lastMessageAt!));
    const rest = before ? all.filter((chat) => chat.lastMessageAt! < before) : all;
    return { items: rest.slice(0, PAGE), next: rest.length > PAGE ? rest[PAGE - 1].lastMessageAt : null };
  },
}));

const at = (minute: number) => `2026-12-25T05:${String(minute).padStart(2, "0")}:00.000001+00:00`;
const chat = (name: string, minute: number, aiState = "on") => ({ id: name, name, username: null, aiState, windowOpen: true, waiting: false, preview: null, lastMessageAt: at(minute) });
const connection = { status: "CONNECTED", aiOn: true } as InstagramConnection;
const view = { connection, freeReplies: null, storeProblem: null, billing: null, replyPrice: null };

let host: HTMLDivElement;
let root: Root;
const names = () => [...host.querySelectorAll("li button > span:first-child > span:first-child")].map((item) => item.textContent);
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function press(label: string) {
  await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent === label)!.click());
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  Object.assign(server, { calls: [], down: false, chats: ["a", "b", "c", "d", "e", "f", "g", "h"].map((name, index) => chat(name, 50 - index)) });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><Chats view={view} connection={connection} canManage chatId={null} onOpen={() => {}} /></QueryClientProvider>));
  await pass(50);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("says who wrote the last message, and names a campaign's DM and a story's", async () => {
  const last = (sender: string) => ({ ...chat(sender, 50), preview: { sender, text: "Hello", media: null } });
  server.chats = [last("rule"), last("story"), { ...last("seller"), lastMessageAt: at(49) }];
  await pass(10_100);
  expect(host.textContent).toContain("Campaign: Hello");
  expect(host.textContent).toContain("Story: Hello");
  expect(host.textContent).toContain("You: Hello");
});

it("refreshes only the first page, and loses or doubles no row", async () => {
  await press("Show more chats");
  await pass(50);
  expect(names()).toEqual(["a", "b", "c", "d", "e", "f"]);
  server.calls = [];
  // One moves up from the second page, one from a page that was not opened, and one is new.
  server.chats = [chat("new", 59), chat("e", 58), chat("h", 57), ...["a", "b", "c", "d", "f", "g"].map((name, index) => chat(name, 50 - index - (index > 3 ? 1 : 0)))];
  await pass(10_100);
  expect(server.calls).toEqual(["/api/v1/instagram/chats?filter=all"]);
  // Three new rows can hide others behind them, so the list starts again and nothing is skipped.
  expect(names()).toEqual(["new", "e", "h"]);
  await press("Show more chats");
  await pass(50);
  await press("Show more chats");
  await pass(50);
  expect(names()).toEqual(["new", "e", "h", "a", "b", "c", "d", "f", "g"]);
  server.calls = [];
  server.chats = server.chats.map((item) => ((item as ChatListItem).id === "d" ? { ...(item as object), lastMessageAt: "2026-12-25T05:59:30.000001+00:00" } : item));
  await pass(10_100);
  expect(server.calls).toHaveLength(1);
  expect(names()).toEqual(["d", "new", "e", "h", "a", "b", "c", "f", "g"]);
});

it("drops a chat that no longer fits the filter", async () => {
  server.chats = [chat("x", 50, "needs_you"), chat("y", 49, "needs_you"), chat("z", 48, "needs_you"), chat("w", 47, "needs_you"), chat("v", 46, "needs_you")];
  await press("Needs you");
  await pass(50);
  await press("Show more chats");
  await pass(50);
  expect(names()).toEqual(["x", "y", "z", "w", "v"]);
  server.chats = (server.chats as ChatListItem[]).map((item) => (item.id === "y" ? { ...item, aiState: "on" } : item));
  await pass(10_100);
  expect(names()).toEqual(["x", "z", "w", "v"]);
});

it("shows loading and not the old rows after a change of filter", async () => {
  await press("Needs you");
  expect(names()).toEqual([]);
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
});

it("says so when the list stops refreshing, until it works again", async () => {
  server.down = true;
  await pass(16_000);
  expect(names()).toEqual(["a", "b", "c"]);
  expect(host.textContent).toContain("not refreshing");
  server.down = false;
  await pass(21_000);
  expect(host.textContent).not.toContain("not refreshing");
});

it("goes on refreshing after Show more chats failed, says so and can try again", async () => {
  server.down = true;
  await press("Show more chats");
  await pass(9_000);
  expect(names()).toEqual(["a", "b", "c"]);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("More chats could not be loaded");
  await pass(16_000);
  expect(host.textContent).toContain("not refreshing");
  server.down = false;
  server.chats = [chat("new", 59), ...server.chats];
  await pass(21_000);
  expect(names()).toEqual(["new", "a", "b"]);
  expect(host.textContent).not.toContain("not refreshing");
  await press("Try again");
  await pass(50);
  expect(names()).toEqual(["new", "a", "b", "c", "d", "e"]);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("does not show an old failure again after another filter was open", async () => {
  server.down = true;
  await press("Show more chats");
  await pass(9_000);
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  server.down = false;
  await press("Needs you");
  await pass(50);
  await press("All");
  await pass(50);
  expect(names()).toEqual(["a", "b", "c"]);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
