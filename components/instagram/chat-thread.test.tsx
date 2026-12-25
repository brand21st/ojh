// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatThread } from "@/components/instagram/chat-thread";
import type { InstagramConnection } from "@/components/instagram/shared";
import { ApiError } from "@/lib/hooks/use-api";
import type { ChatDetail } from "@/modules/instagram/dashboard";

const state = vi.hoisted(() => ({
  chat: null as unknown,
  posts: [] as Array<{ text: string; requestId: string }>,
  answer: async (): Promise<unknown> => ({ status: "sent" }),
}));
vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<object>()),
  api: async (path: string, init?: RequestInit) => {
    if (init?.method !== "POST") return state.chat;
    state.posts.push(JSON.parse(String(init.body)));
    return state.answer();
  },
}));

const connection = { status: "CONNECTED", username: "aurimo", aiOn: true } as InstagramConnection;
const message = (id: string, sender: string, text: string | null, extra = {}) => ({
  id, sender, text, media: null, cards: null, status: sender === "customer" ? "received" : "sent", createdAt: "2026-12-25T05:00:00Z", ...extra,
});
const chat = {
  id: "chat-1", name: "Asha", username: "asha.k", aiState: "on", windowOpen: true, lastMessageAt: "2026-12-25T05:00:00Z", current: true, hasOlder: false,
  messages: [
    message("m1", "customer", "Price of the green saree?"),
    message("m2", "ai", "It is ₹1,499."),
    message("m3", "rule", "Thanks for your comment."),
    message("m4", "seller", "I can pack it today."),
  ],
} as unknown as ChatDetail;

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
/** Until every request has ended and is on the screen, however busy the computer is. */
async function settle() {
  for (let quiet = 0; quiet < 3; quiet++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); });
    if (client.isFetching() || client.isMutating()) quiet = -1;
  }
}
async function show(over: Partial<ChatDetail> = {}, conn = connection) {
  state.chat = { ...chat, ...over };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><ChatThread chatId="chat-1" connection={conn} onBack={() => {}} /></QueryClientProvider>));
  await settle();
}
const box = () => host.querySelector("textarea");
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), text);
    box()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit(times = 1) {
  await act(async () => {
    for (let i = 0; i < times; i++) host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.posts = [];
  state.answer = async () => ({ status: "sent" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("labels messages AI, Rule and Seller, and locks the box when the window is closed", async () => {
  await show();
  const rows = [...host.querySelectorAll("li")].map((row) => row.textContent);
  expect(rows[1]).toContain("AI");
  expect(rows[2]).toContain("Rule");
  expect(rows[3]).toContain("Seller");
  expect(box()).not.toBeNull();

  await act(async () => root.unmount());
  root = createRoot(host);
  await show({ windowOpen: false });
  expect(box()).toBeNull();
  expect(host.textContent).toContain("24 hours");
  expect(host.querySelector('a[href="https://www.instagram.com/direct/inbox/"]')).not.toBeNull();
});

it("locks the box when Instagram is not connected, or the chat belongs to an old account", async () => {
  await show({}, { ...connection, status: "RECONNECT_NEEDED" });
  expect(box()).toBeNull();
  expect(host.textContent).toContain("Reconnect it");
  await act(async () => root.unmount());
  root = createRoot(host);
  await show({ current: false });
  expect(box()).toBeNull();
  expect(host.textContent).toContain("no longer connected here");
});

it("shows customer text as text, and says when a message was removed or not sent", async () => {
  await show({
    messages: [
      message("m1", "customer", "<img src=x onerror=alert(1)>"),
      message("m2", "customer", null),
      message("m3", "seller", "Hello", { status: "failed" }),
      message("m4", "ai", "Hello", { status: "unknown" }),
    ] as unknown as ChatDetail["messages"],
  });
  expect(host.querySelector("img")).toBeNull();
  expect(host.textContent).toContain("<img src=x onerror=alert(1)>");
  expect(host.textContent).toContain("This message was removed.");
  expect(host.textContent).toContain("Not sent");
  expect(host.textContent).toContain("May not have arrived");
});

it("sends once on a double press and clears the box", async () => {
  await show();
  await type("  Yes, in stock  ");
  await submit(2);
  expect(state.posts).toHaveLength(1);
  expect(state.posts[0]).toMatchObject({ text: "Yes, in stock", requestId: expect.stringMatching(/^[0-9a-f]{32}$/) });
  expect(box()!.value).toBe("");
});

it("keeps the text after a lost answer and tries again with the same request", async () => {
  await show();
  state.answer = async () => { throw new TypeError("Failed to fetch"); };
  await type("Yes, in stock");
  await submit();
  expect(box()!.value).toBe("Yes, in stock");
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("will not send it twice");
  // The first try did arrive, so the chat now ends with it.
  await submit();
  expect(state.posts).toHaveLength(2);
  expect(state.posts[1].requestId).toBe(state.posts[0].requestId);
});

it("keeps the text and says why when the message was refused", async () => {
  await show();
  state.answer = async () => { throw new ApiError("Wait 3 seconds.", 429); };
  await type("Yes");
  await submit();
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Wait 3 seconds.");
  state.answer = async () => ({ status: "failed" });
  await submit();
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("was not sent");
  expect(box()!.value).toBe("Yes");
});
