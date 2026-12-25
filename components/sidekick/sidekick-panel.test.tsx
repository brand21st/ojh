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
  for (const part of ["panel", "bar"]) localStorage.removeItem(`postbus.sidekick.position.${part}`);
  sessionStorage.clear();
  // Less motion: the panel closes at once.
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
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

  it("shrinks away before it closes, unless less motion is wanted", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    await open();
    await act(async () => button("Close Sidekick").click());
    expect(panel()).toBeTruthy();
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 200))));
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

describe("moving Sidekick", () => {
  const panel = () => host.querySelector<HTMLElement>("#postbus-sidekick")!;
  const bar = () => host.querySelector<HTMLButtonElement>("[data-sidekick-bar]");
  const barBox = () => bar()!.closest<HTMLElement>("[data-sidekick-bar-box]")!;
  const pointer = (target: EventTarget, type: string, clientX: number, clientY: number) =>
    act(async () => void target.dispatchEvent(new PointerEvent(type, { clientX, clientY, button: 0, pointerId: 1, bubbles: true, cancelable: true })));
  const drag = async (target: EventTarget, dx: number, dy: number) => {
    await pointer(target, "pointerdown", 300, 300);
    await pointer(window, "pointermove", 300 + dx, 300 + dy);
    // Held still before letting go, so it does not glide on.
    await new Promise((resolve) => setTimeout(resolve, 120));
    await pointer(window, "pointerup", 300 + dx, 300 + dy);
  };
  const size = (left: number, top: number, width: number, height: number) => {
    const values: Record<string, number> = { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height };
    for (const [name, value] of Object.entries(values)) vi.spyOn(HTMLElement.prototype, name as "offsetLeft", "get").mockReturnValue(value);
  };

  beforeEach(() => size(200, 200, 400, 300));
  afterEach(() => vi.restoreAllMocks());

  it("moves by its header and remembers the place", async () => {
    await open();
    await drag(panel().querySelector("header")!, 60, -40);
    expect(panel().style.translate).toBe("60px -40px");
    await act(async () => root.unmount());
    await open();
    expect(panel().style.translate).toBe("60px -40px");
  });

  it("stays inside the window", async () => {
    await open();
    await drag(panel().querySelector("header")!, -5000, -5000);
    expect(panel().style.translate).toBe("-188px -188px");
  });

  it("lands near where it is let go, however fast it was thrown", async () => {
    await open();
    const header = panel().querySelector("header")!;
    await pointer(header, "pointerdown", 300, 300);
    await pointer(window, "pointermove", 400, 300);
    await pointer(window, "pointerup", 400, 300);
    const x = parseFloat(panel().style.translate);
    expect(x).toBeGreaterThanOrEqual(100);
    expect(x).toBeLessThanOrEqual(164);
  });

  it("does not move on a phone, where it fills the screen", async () => {
    await open();
    vi.stubGlobal("innerWidth", 390);
    await drag(panel().querySelector("header")!, 60, 40);
    expect(panel().style.translate).toBe("0px 0px");
  });

  it("ignores a tiny movement and drags that start on a button or in the chat", async () => {
    await open();
    await drag(panel().querySelector("header")!, 2, 1);
    await drag(host.querySelector('[aria-label="New chat"]')!, 60, 40);
    await drag(box(), 60, 40);
    expect(panel().style.translate).toBe("0px 0px");
  });

  it("moves with the arrow keys and goes back with Home", async () => {
    await open();
    const handle = host.querySelector<HTMLElement>('[aria-label="Move Sidekick"]')!;
    const key = (name: string) => act(async () => void handle.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })));
    await key("ArrowLeft");
    await key("ArrowUp");
    expect(panel().style.translate).toBe("-24px -24px");
    await key("Home");
    expect(panel().style.translate).toBe("0px 0px");
  });

  it("goes back to its place when the layout button is used", async () => {
    await open();
    await drag(panel().querySelector("header")!, 60, 40);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await click("Move to side");
    expect(panel().style.translate).toBe("0px 0px");
  });

  it("drags the bar without opening the chat, and still opens on a click", async () => {
    localStorage.setItem("postbus.sidekick.open", "0");
    await open();
    await drag(bar()!, 50, -50);
    await act(async () => bar()!.click());
    expect(host.querySelector("#postbus-sidekick")).toBeNull();
    expect(barBox().style.translate).toBe("50px -50px");
    await act(async () => bar()!.click());
    expect(panel()).toBeTruthy();
  });

  it("hides the bar with its small close button until Sidekick is opened again", async () => {
    localStorage.setItem("postbus.sidekick.open", "0");
    await open();
    await click("Hide Sidekick bar");
    expect(bar()).toBeNull();
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", ctrlKey: true, bubbles: true, cancelable: true })));
    expect(panel()).toBeTruthy();
    await click("Close Sidekick");
    expect(bar()).toBeTruthy();
  });
});
