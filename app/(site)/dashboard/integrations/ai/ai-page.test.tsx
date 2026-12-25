// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiConnectCard } from "@/components/integrations/ai-connect-card";
import AiConnectionsPage from "@/app/(site)/dashboard/integrations/ai/page";

const state = vi.hoisted(() => ({ calls: [] as string[], data: {} as Record<string, unknown> }));
vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<object>()),
  api: async (path: string, init?: RequestInit) => {
    state.calls.push(`${init?.method ?? "GET"} ${path}`);
    return state.data;
  },
}));

const connection = { id: "c1", app: "ChatGPT", member_name: "Asha", created_at: "2026-12-25T01:00:00Z", last_used_at: null, mine: true };
const open = { enabled: true, url: "https://www.postbus.in/mcp", items: [connection] };
const closed = { enabled: false, url: null, items: [] };
const writeText = vi.fn(async () => undefined);
let host: HTMLDivElement;
let root: Root;

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
async function show(node: ReactNode) {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
  await settle();
}
async function press(label: string) {
  const buttons = [...document.body.querySelectorAll("button")].filter((item) => item.textContent?.trim() === label);
  expect(buttons.length, label).toBeGreaterThan(0);
  await act(async () => buttons.at(-1)!.click());
  await settle();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  state.calls = [];
  state.data = open;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("copies the link and shows the steps for both apps", async () => {
  await show(<AiConnectionsPage />);
  await press("Copy link");
  expect(writeText).toHaveBeenCalledWith("https://www.postbus.in/mcp");
  expect(host.textContent).toContain("Add custom MCP server");
  expect(host.textContent).toContain("Add custom connector");
  expect(host.textContent).toContain("Where is order 1099?");
  expect(host.textContent).toContain("Gemini is not available in India yet");
});

it("asks before disconnecting, and only then deletes", async () => {
  await show(<AiConnectionsPage />);
  await press("Disconnect");
  expect(document.body.textContent).toContain("Disconnect ChatGPT?");
  expect(state.calls.some((call) => call.startsWith("DELETE"))).toBe(false);
  await press("Disconnect");
  expect(state.calls).toContain("DELETE /api/v1/ai-connections/c1");
});

it("keeps existing connections manageable when new ones are closed", async () => {
  state.data = { ...closed, items: [connection] };
  await show(<AiConnectionsPage />);
  expect(host.textContent).not.toContain("Copy link");
  expect(host.textContent).toContain("ChatGPT");
  await press("Disconnect");
  expect(document.body.textContent).toContain("Disconnect ChatGPT?");
});

it("shows the Integrations card only while the workspace is open", async () => {
  await show(<AiConnectCard />);
  expect(host.textContent).toContain("ChatGPT and Claude");
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/dashboard/integrations/ai");
  state.data = closed;
  await show(<AiConnectCard key="again" />);
  expect(host.textContent).toBe("");
});
