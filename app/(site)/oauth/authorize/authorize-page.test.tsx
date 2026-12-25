// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://www.postbus.in";
});
const mocks = vi.hoisted(() => ({ auth: vi.fn(), workspaces: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`redirect:${url}`); },
  notFound: () => { throw new Error("not-found"); },
}));
vi.mock("@/lib/supabase/request-auth", () => ({ getRequestAuthUser: mocks.auth }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/modules/ai-connect/tenant", () => ({ listConnectableWorkspaces: mocks.workspaces }));

import AuthorizePage from "@/app/(site)/oauth/authorize/page";
import { ConsentForm } from "@/app/(site)/oauth/authorize/consent-form";
import { safeAuthNext } from "@/lib/auth/safe-next";
import { AI_CLIENTS } from "@/modules/ai-connect/clients";

const [CHATGPT] = AI_CLIENTS;
const QUERY: Record<string, string> = {
  response_type: "code", client_id: CHATGPT.clientId, redirect_uri: CHATGPT.redirectUri, state: "s 1&2",
  code_challenge: "A".repeat(43), code_challenge_method: "S256", resource: "https://www.postbus.in/mcp",
};
const page = (query = QUERY) => AuthorizePage({ searchParams: Promise.resolve(query) }) as Promise<ReactNode>;
const html = async (query = QUERY) => renderToStaticMarkup(await page(query));
const WORKSPACES = [{ id: "org-1", name: "Demo Shop" }];

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("AI_CONNECT_ENABLED", "true");
  mocks.auth.mockReset().mockResolvedValue({ user: { id: "u1", email: "asha@example.com" }, classification: "AUTH_VALID" });
  mocks.workspaces.mockReset().mockResolvedValue(WORKSPACES);
  host = document.body.appendChild(document.createElement("div"));
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("is hidden while the connector is off", async () => {
  vi.stubEnv("AI_CONNECT_ENABLED", "false");
  await expect(page()).rejects.toThrow("not-found");
});

it("sends a signed-out seller to login and back to the same request", async () => {
  mocks.auth.mockResolvedValue({ user: null, classification: "AUTH_MISSING" });
  const target = (await page().then(() => "", (error: Error) => error.message)).replace("redirect:", "");
  const next = new URL(target, "https://www.postbus.in").searchParams.get("next")!;
  expect(target.startsWith("/login?next=")).toBe(true);
  expect(safeAuthNext(next)).toBe(next);
  const back = new URL(next, "https://www.postbus.in");
  expect(back.pathname).toBe("/oauth/authorize");
  expect(Object.fromEntries(back.searchParams)).toEqual(QUERY);
});

it("does not offer Allow to an unknown app", async () => {
  const text = await html({ ...QUERY, client_id: "https://evil.example/client.json" });
  expect(text).toContain("This app can&#x27;t connect to PostBus.");
  expect(text).not.toContain("Allow");
});

it("returns other faults to the app", async () => {
  await expect(page({ ...QUERY, response_type: "token" })).rejects.toThrow(/redirect:https:\/\/chatgpt\.com\/.*unsupported_response_type/);
});

it("offers only Cancel when no workspace can connect", async () => {
  mocks.workspaces.mockResolvedValue([]);
  const text = await html();
  expect(text).toContain("None of your workspaces can connect yet.");
  expect(text).toContain("Cancel");
  expect(text).not.toContain("Allow");
});

it("says who is connecting, to what, and what it can see", async () => {
  const text = await html();
  for (const part of [
    "Connect ChatGPT to PostBus", "asha@example.com", "Demo Shop", "ChatGPT will be able to see:",
    "Orders, parcels and tracking", "Failed bookings and delivery problems", "Order totals and India Post rates",
    "Customer name, city, state and PIN code",
    "It cannot book, change or cancel anything, and it never gets phone numbers, emails or street addresses.",
    "Answers are sent to ChatGPT (chatgpt.com). You can disconnect any time at <a href=\"/dashboard/integrations/ai\"",
  ]) expect(text).toContain(part);
});

const render = (workspaces = WORKSPACES) =>
  act(async () => {
    root = createRoot(host);
    root.render(<ConsentForm appName="ChatGPT" appHost="chatgpt.com" email="asha@example.com" workspaces={workspaces} query="q=1" />);
  });
const button = (name: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === name)!;

it("sends one request when Allow is pressed twice, then goes back to the app", async () => {
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  const fetchMock = vi.fn(async () => Response.json({ redirect_to: "https://chatgpt.com/done" }));
  vi.stubGlobal("fetch", fetchMock);
  await render();
  await act(async () => { button("Allow").click(); button("Allow").click(); });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/oauth/consent");
  expect(JSON.parse(String(init.body))).toEqual({ decision: "allow", organization_id: "org-1", query: "q=1" });
  expect(assign).toHaveBeenCalledWith("https://chatgpt.com/done");
});

it("shows a failure and lets the seller try again", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Please sign in again." }, { status: 401 })));
  await render();
  await act(async () => button("Allow").click());
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("Please sign in again.");
  expect(button("Allow").disabled).toBe(false);
});

it("asks for a choice when there are several workspaces", async () => {
  await render([...WORKSPACES, { id: "org-2", name: "Second" }]);
  expect(host.textContent).toContain("Choose a workspace");
  expect(button("Allow").disabled).toBe(true);
});

it("is built for every request, so turning the connector on needs no new build", async () => {
  // Without this, the build runs the page once with the connector off and keeps that "not found".
  expect(await import("@/app/(site)/oauth/authorize/page")).toHaveProperty("dynamic", "force-dynamic");
});
