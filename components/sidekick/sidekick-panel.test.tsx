/**
 * @vitest-environment happy-dom
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard/labels" }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("@/components/wallet/recharge-dialog", () => ({ RechargeDialog: () => null }));

import { SidekickPanel } from "@/components/sidekick/sidekick-panel";

const THREAD = "55555555-5555-4555-8555-555555555555";
const KEY = "postbus.sidekick.thread";
const PROBLEM = "Labels do not print today";

type Handler = (body: Record<string, unknown>) => { status?: number; code?: string; message?: string; data?: unknown };
let routes: Record<string, Handler>;
let sent: Array<{ path: string; body: Record<string, unknown> }>;
let root: Root;
let host: HTMLDivElement;

const threadData = (messages: unknown[] = []) => ({ data: { thread: { id: THREAD, title: "t" }, ticket: null, messages } });
const userMessage = (text: string) => ({ id: `m-${text}`, role: "user", content: { text }, createdAt: "2026-12-25T01:00:00.000Z" });
const aiDown: Handler = () => ({ status: 422, code: "PROVIDER_ERROR", message: "Sidekick is temporarily unavailable." });
const answered: Handler = () => ({ data: { threadId: THREAD, answer: "All good now.", actions: [], tools: [] } });

let inFlight = 0;
/** Waits until no request is running and none starts for a few ticks, however slow the machine is. */
const settle = () =>
  act(async () => {
    for (let idle = 0; idle < 5; idle = inFlight ? 0 : idle + 1) await new Promise((resolve) => setTimeout(resolve, 5));
  });

async function open() {
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><SidekickPanel enabled /></QueryClientProvider>));
  await settle();
}

const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name) as HTMLButtonElement;
const box = () => host.querySelector("textarea") as HTMLTextAreaElement;
const click = async (name: string) => {
  await act(async () => button(name).click());
  await settle();
};
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), text);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const asks = () => sent.filter((call) => call.path.endsWith("/ask")).map((call) => call.body);

beforeEach(() => {
  sent = [];
  routes = { "/unread": () => ({ data: { unread: 0 } }), [`/threads/${THREAD}`]: () => threadData() };
  localStorage.setItem("postbus.sidekick.open", "1");
  localStorage.removeItem("postbus.sidekick.layout");
  sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    inFlight += 1;
    // Cleared after the body is read, so settle() also covers the caller's parsing.
    setTimeout(() => (inFlight -= 1), 0);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    sent.push({ path, body });
    const reply = routes[path.replace("/api/v1/sidekick", "")]?.(body) ?? { status: 404, code: "RESOURCE_NOT_FOUND", message: "Not found." };
    const status = reply.status ?? 200;
    return Response.json({ success: status < 400, message: reply.message ?? "", data: reply.data ?? null, errors: reply.code ? [{ code: reply.code }] : [] }, { status });
  }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("SidekickPanel", () => {
  it("shows Try again after a failure and resends the same requestId", async () => {
    routes["/ask"] = aiDown;
    await open();
    await type(PROBLEM);
    await click("Send");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("temporarily unavailable");
    routes["/ask"] = answered;
    await click("Try again");
    expect(asks()).toHaveLength(2);
    expect(asks()[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(asks()[1]).toEqual(asks()[0]);
    expect(host.textContent).toContain("All good now.");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(box().value).toBe("");
  });

  it("uses a new requestId when the text was edited first", async () => {
    routes["/ask"] = aiDown;
    await open();
    await type(PROBLEM);
    await click("Send");
    await click("Send");
    await type(`${PROBLEM} at all`);
    await click("Send");
    const ids = asks().map((body) => body.requestId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("shows the question once while trying again in an open chat", async () => {
    sessionStorage.setItem(KEY, THREAD);
    routes["/ask"] = aiDown;
    await open();
    await type(PROBLEM);
    routes[`/threads/${THREAD}`] = () => threadData([userMessage(PROBLEM)]);
    await click("Send");
    const shown = () => [...host.querySelectorAll("p")].filter((p) => p.textContent === PROBLEM);
    expect(shown()).toHaveLength(1);
    const original = fetch;
    vi.stubGlobal("fetch", vi.fn((path: string, init?: RequestInit) => (path.endsWith("/ask") ? new Promise(() => {}) : original(path, init))));
    await click("Try again");
    expect(host.textContent).toContain("Thinking…");
    expect(shown()).toHaveLength(1);
  });

  it("shows the failure and keeps the text when the merchant started a new chat meanwhile", async () => {
    sessionStorage.setItem(KEY, THREAD);
    await open();
    await type(PROBLEM);
    let fail = () => {};
    const original = fetch;
    vi.stubGlobal("fetch", vi.fn((path: string, init?: RequestInit) => {
      if (!path.endsWith("/ask")) return original(path, init);
      return new Promise((resolve) => {
        fail = () => resolve(Response.json({ success: false, message: "Sidekick is temporarily unavailable.", data: null, errors: [{ code: "PROVIDER_ERROR" }] }, { status: 422 }));
      });
    }));
    await click("Send");
    await click("New chat");
    await act(async () => fail());
    await settle();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("temporarily unavailable");
    expect(box().value).toBe(PROBLEM);
    // The failed question belongs to the other chat, so it is not resent into this one.
    expect(button("Try again")).toBeUndefined();
  });

  it("sends Talk to PostBus team to /sidekick/tickets, never /sidekick/ask", async () => {
    routes["/tickets"] = () => ({
      data: {
        threadId: THREAD,
        actions: [{
          actionId: "a-1", kind: "create_ticket", expiresAt: new Date(Date.now() + 600_000).toISOString(),
          preview: { title: "Create a support ticket", items: [{ label: "Summary", detail: PROBLEM }], skipped: [], confirmLabel: "Create ticket" },
        }],
      },
    });
    await open();
    await type(PROBLEM);
    await click("Talk to PostBus team");
    expect(sent.find((call) => call.path.endsWith("/tickets"))?.body).toEqual({ summary: PROBLEM, page: { path: "/dashboard/labels" } });
    expect(asks()).toHaveLength(0);
    expect(button("Create ticket")).toBeTruthy();
    expect(box().value).toBe("");
    expect(sessionStorage.getItem(KEY)).toBe(THREAD);
  });

  it("offers the earlier question to the team when nothing is typed", async () => {
    sessionStorage.setItem(KEY, THREAD);
    routes[`/threads/${THREAD}`] = () => threadData([userMessage("Why did order 1143 fail?")]);
    routes["/tickets"] = () => ({ data: { threadId: THREAD, actions: [] } });
    await open();
    await click("Talk to PostBus team");
    expect(sent.find((call) => call.path.endsWith("/tickets"))?.body).toMatchObject({ threadId: THREAD, summary: "Why did order 1143 fail?" });
  });

  it("asks for the problem when there is no text or earlier question to send", async () => {
    await open();
    await click("Talk to PostBus team");
    expect(host.textContent).toContain("Type your problem here, then tap Talk to PostBus team.");
    expect(document.activeElement).toBe(box());
    expect(sent.some((call) => call.path.endsWith("/tickets"))).toBe(false);
  });

  it("reopens the last chat after a reload, and forgets it on New chat", async () => {
    routes["/ask"] = answered;
    await open();
    await type(PROBLEM);
    await click("Send");
    expect(sessionStorage.getItem(KEY)).toBe(THREAD);
    await act(async () => root.unmount());
    routes[`/threads/${THREAD}`] = () => threadData([userMessage(PROBLEM)]);
    await open();
    expect(host.textContent).toContain(PROBLEM);
    await click("New chat");
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("clears the saved chat id when the thread returns 404", async () => {
    sessionStorage.setItem(KEY, THREAD);
    delete routes[`/threads/${THREAD}`];
    await open();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(host.textContent).not.toContain("Could not load this chat.");
    expect(host.querySelector('[aria-label="Suggested questions"]')).toBeTruthy();
  });
});

describe("floating bar", () => {
  const panel = () => host.querySelector("#postbus-sidekick");
  const bar = () => host.querySelector<HTMLButtonElement>("[data-sidekick-bar]");
  const press = (init: KeyboardEventInit) =>
    act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true })));

  it("shows the bar while closed, and the panel instead of it once opened", async () => {
    localStorage.setItem("postbus.sidekick.open", "0");
    await open();
    expect(panel()).toBeNull();
    await act(async () => bar()!.click());
    await settle();
    expect(panel()).toBeTruthy();
    expect(bar()).toBeNull();
    expect(document.activeElement).toBe(box());
    await click("Close Sidekick");
    expect(panel()).toBeNull();
    expect(bar()).toBeTruthy();
  });

  it("opens and closes with Ctrl or Cmd and slash", async () => {
    localStorage.setItem("postbus.sidekick.open", "0");
    await open();
    await press({ key: "/" });
    expect(panel()).toBeNull();
    await press({ key: "/", ctrlKey: true });
    expect(panel()).toBeTruthy();
    await press({ key: "/", metaKey: true });
    expect(panel()).toBeNull();
  });

  it("keeps the draft when closed and opened again", async () => {
    await open();
    await type(PROBLEM);
    await click("Close Sidekick");
    await act(async () => bar()!.click());
    expect(box().value).toBe(PROBLEM);
  });

  it("keeps thinking while closed, then says the answer is ready until it is opened", async () => {
    await open();
    await type(PROBLEM);
    let finish = () => {};
    const original = fetch;
    vi.stubGlobal("fetch", vi.fn((path: string, init?: RequestInit) => {
      if (!path.endsWith("/ask")) return original(path, init);
      return new Promise((resolve) => {
        finish = () => resolve(Response.json({ success: true, message: "", errors: [], data: { threadId: THREAD, answer: "All good now.", actions: [], tools: [] } }));
      });
    }));
    await click("Send");
    await click("Close Sidekick");
    expect(bar()!.textContent).toContain("Thinking");
    await act(async () => finish());
    await settle();
    expect(bar()!.textContent).toContain("Answer ready");
    await act(async () => bar()!.click());
    await settle();
    expect(host.textContent).toContain("All good now.");
    await click("Close Sidekick");
    expect(bar()!.textContent).toContain("Ask Sidekick");
  });

  it("says so when a question fails while closed", async () => {
    await open();
    await type(PROBLEM);
    let finish = () => {};
    const original = fetch;
    vi.stubGlobal("fetch", vi.fn((path: string, init?: RequestInit) => {
      if (!path.endsWith("/ask")) return original(path, init);
      return new Promise((resolve) => {
        finish = () => resolve(Response.json({ success: false, message: "Down.", data: null, errors: [{ code: "PROVIDER_ERROR" }] }, { status: 422 }));
      });
    }));
    await click("Send");
    await click("Close Sidekick");
    await act(async () => finish());
    await settle();
    expect(bar()!.textContent).toContain("Could not answer");
  });

  it("moves to the side and remembers it", async () => {
    await open();
    expect(panel()!.getAttribute("data-layout")).toBe("center");
    await click("Move to side");
    expect(panel()!.getAttribute("data-layout")).toBe("side");
    await act(async () => root.unmount());
    await open();
    expect(panel()!.getAttribute("data-layout")).toBe("side");
    await click("Move to center");
    expect(panel()!.getAttribute("data-layout")).toBe("center");
  });
});
