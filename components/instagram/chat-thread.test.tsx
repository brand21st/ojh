// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatThread } from "@/components/instagram/chat-thread";
import type { InstagramConnection } from "@/components/instagram/shared";
import type { InstagramView } from "@/lib/api/v1/instagram";
import { ApiError } from "@/lib/hooks/use-api";
import type { ChatDetail } from "@/modules/instagram/dashboard";

const state = vi.hoisted(() => ({
  chat: null as unknown,
  error: null as Error | null,
  reads: 0,
  posts: [] as Array<{ text: string; requestId: string }>,
  answer: async (): Promise<unknown> => ({ status: "sent" }),
}));
vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<object>()),
  api: async (path: string, init?: RequestInit) => {
    if (init?.method !== "POST") {
      state.reads += 1;
      if (state.error) throw state.error;
      return state.chat;
    }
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
async function show(over: Partial<ChatDetail> = {}, conn = connection, view: Partial<InstagramView> = {}, canManage = true) {
  state.chat = { ...chat, ...over };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><ChatThread chatId="chat-1" view={{ connection: conn, freeReplies: null, storeProblem: null, billing: null, replyPrice: null, ...view }} connection={conn} canManage={canManage} onBack={() => {}} /></QueryClientProvider>));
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
  state.error = null;
  state.reads = 0;
  state.answer = async () => ({ status: "sent" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("labels messages AI, Campaign and Seller, and locks the box when the window is closed", async () => {
  await show();
  const rows = [...host.querySelectorAll("li")].map((row) => row.textContent);
  expect(rows[1]).toContain("AI");
  expect(rows[2]).toContain("Campaign");
  expect(rows[3]).toContain("Seller");
  expect(box()).not.toBeNull();

  await act(async () => root.unmount());
  root = createRoot(host);
  await show({ windowOpen: false });
  expect(box()).toBeNull();
  expect(host.textContent).toContain("24 hours");
  expect(host.querySelector('a[href="https://www.instagram.com/direct/inbox/"]')).not.toBeNull();
});

it("calls a story rule's message Story, and opens the story of a mention in a new tab", async () => {
  const mentionUrl = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=99";
  await show({
    messages: [
      message("m1", "customer", null, { media: "story_mention", mentionUrl }),
      message("m2", "story", "Thanks for the mention!"),
      message("m3", "customer", null, { media: "story_mention", mentionUrl: null }),
    ] as unknown as ChatDetail["messages"],
  });
  const [first, second, third] = [...host.querySelectorAll("li")];
  const link = first.querySelector("a")!;
  expect([link.href, link.target, link.rel]).toEqual([mentionUrl, "_blank", "noopener noreferrer"]);
  expect(first.textContent).toContain("View story");
  expect(first.textContent).toContain("This link stops working when the story ends.");
  expect(second.textContent).toContain("Story");
  expect(second.textContent).not.toContain("Campaign");
  expect(third.querySelector("a")).toBeNull();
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

/** What the 10-second refresh does. */
async function refresh(over: Partial<ChatDetail>) {
  state.chat = { ...chat, ...over };
  await act(async () => { await client.invalidateQueries({ queryKey: ["instagram", "chat", "chat-1"] }); });
  await settle();
}
const lost = async () => { throw new TypeError("Failed to fetch"); };
const YES = message("m9", "seller", "Yes");

it("sends the same words again as a new message once the first one is in the chat", async () => {
  await show();
  state.answer = lost;
  await type("Yes");
  await submit();
  expect(box()!.value).toBe("Yes");
  // It did arrive. Nothing is left to press, so it cannot go out twice.
  await refresh({ messages: [...chat.messages, YES] as ChatDetail["messages"] });
  expect(box()!.value).toBe("");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  state.answer = async () => ({ status: "sent" });
  await type("Yes");
  await submit();
  expect(state.posts).toHaveLength(2);
  expect(state.posts[1].requestId).not.toBe(state.posts[0].requestId);
});

it("forgets a lost request when the box is emptied", async () => {
  await show();
  state.answer = lost;
  await type("Yes");
  await submit();
  await type("");
  await refresh({ messages: [...chat.messages, YES] as ChatDetail["messages"] });
  await type("Yes");
  await submit();
  expect(state.posts[1].requestId).not.toBe(state.posts[0].requestId);
});

it("does not take an older message with the same words for the lost one", async () => {
  await show({ messages: [...chat.messages, YES] as ChatDetail["messages"] });
  state.answer = lost;
  await type("Yes");
  await submit();
  await refresh({ messages: [...chat.messages, YES, message("m10", "customer", "?")] as ChatDetail["messages"] });
  expect(box()!.value).toBe("Yes");
  await submit();
  expect(state.posts[1].requestId).toBe(state.posts[0].requestId);
});

it.each([
  [{ pauseReason: "plan" }, {}, "plan has ended"],
  [{ pauseReason: "credits" }, { billing: "wallet" }, "wallet balance is used up"],
  [{ pauseReason: "credits" }, { billing: "credits" }, "AI credits are used up"],
  [{ pauseReason: "daily_cap" }, {}, "limit of 1,000 AI replies"],
  [{}, { storeProblem: "unpublished" }, "Mini Store is not published"],
])("says that the AI is paused for the whole shop (%o %o)", async (conn, view, reason) => {
  await show({}, { ...connection, ...conn } as InstagramConnection, view as Partial<InstagramView>);
  expect(host.textContent).toContain("AI paused for your shop");
  expect(host.textContent).toContain(reason);
  expect(host.textContent).not.toContain("AI is answering");
});

it("keeps a reply that was being typed when the window closes", async () => {
  await show();
  await type("I can send it tomorrow");
  await refresh({ windowOpen: false });
  expect(host.querySelector("form")).toBeNull();
  expect(box()!.readOnly).toBe(true);
  expect(box()!.value).toBe("I can send it tomorrow");
  expect(host.textContent).toContain("Copy");
  await refresh({ windowOpen: true });
  expect(box()!.readOnly).toBe(false);
  expect(box()!.value).toBe("I can send it tomorrow");
});

it("tells an operator whom to ask when Instagram must be reconnected", async () => {
  await show({}, { ...connection, status: "RECONNECT_NEEDED" }, {}, false);
  expect(host.textContent).toContain("Ask an owner or admin");
  expect(host.textContent).not.toContain("Reconnect it");
});

it("stops asking for a chat that is gone", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  try {
    state.error = new ApiError("This chat was not found.", 404);
    client = new QueryClient();
    const view = { connection, freeReplies: null, storeProblem: null, billing: null, replyPrice: null };
    await act(async () => root.render(<QueryClientProvider client={client}><ChatThread chatId="chat-1" view={view} connection={connection} canManage onBack={() => {}} /></QueryClientProvider>));
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
    expect(host.textContent).toContain("no longer here");
    expect(state.reads).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

const banner = () => host.querySelector('[role="alert"]')?.textContent ?? "";

it("keeps its promise when the words are changed and changed back after a lost answer", async () => {
  await show();
  state.answer = lost;
  await type("Yes");
  await submit();
  await type("Yes!");
  expect(banner()).not.toContain("will not send it twice");
  expect(banner()).toContain("earlier reply may have arrived");
  await type("Yes");
  expect(banner()).toContain("will not send it twice");
  await submit();
  expect(state.posts[1].requestId).toBe(state.posts[0].requestId);
});

it("sends changed words as their own message, and still knows the lost ones", async () => {
  await show();
  state.answer = lost;
  await type("Yes");
  await submit();
  await type("Yes, two left");
  expect(banner()).toContain("Check the chat");
  state.answer = async () => ({ status: "sent" });
  await submit();
  expect(state.posts[1]).toMatchObject({ text: "Yes, two left" });
  expect(state.posts[1].requestId).not.toBe(state.posts[0].requestId);
  expect(banner()).toBe("");
  await type("Yes");
  await submit();
  expect(state.posts[2].requestId).toBe(state.posts[0].requestId);
});

it("drops a refusal from the screen when the words change", async () => {
  await show();
  state.answer = async () => ({ status: "failed" });
  await type("Yes");
  await submit();
  expect(banner()).toContain("was not sent");
  await type("Yes!");
  expect(banner()).toBe("");
});

it("does not say that the AI is answering after the 24 hours", async () => {
  await show({ windowOpen: false });
  expect(host.textContent).not.toContain("AI is answering");
  expect(host.textContent).toContain("answers when the customer writes again");
});

it("keeps the customer's name out of the labels that error reports copy", async () => {
  await show();
  const labels = [...host.querySelectorAll("*")].flatMap((element) => ["aria-label", "title", "alt", "name"].map((key) => element.getAttribute(key) ?? ""));
  expect(labels).toContain("Your reply");
  expect(labels.join(" ")).not.toMatch(/asha/i);
  // The chat is still named for screen readers.
  const thread = host.querySelector("section[aria-labelledby]")!;
  expect(host.querySelector(`#${thread.getAttribute("aria-labelledby")}`)?.textContent).toBe("Asha");
});
