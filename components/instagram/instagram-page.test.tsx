// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Sidebar } from "@/components/dashboard/sidebar";
import { InstagramPage } from "@/components/instagram/instagram-page";
import { InstagramCard } from "@/components/integrations/instagram-card";
import { RolesOverview } from "@/components/team/roles-overview";
import { ApiError } from "@/lib/hooks/use-api";
import { permissionsFor } from "@/lib/permissions/rbac";
import type { MeResponse } from "@/types/api";
import type { MemberRole } from "@/types/domain";

const state = vi.hoisted(() => ({ me: {} as unknown, view: {} as unknown, error: null as Error | null, search: "", calls: [] as string[] }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/integrations/instagram",
  useSearchParams: () => new URLSearchParams(state.search),
}));
vi.mock("@/lib/hooks/use-support-unread", () => ({ useSupportUnread: () => 0 }));
vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<object>()),
  api: async (path: string, init?: RequestInit) => {
    state.calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path === "/api/v1/me") return state.me;
    if (path.startsWith("/api/v1/instagram/stats")) return { chats: 3, taps: 2, orders: 1, sales: 1499 };
    if (path === "/api/v1/instagram") {
      if (state.error) throw state.error;
      return state.view;
    }
    throw new Error(`No sample for ${path}`);
  },
}));

const connection = { status: "CONNECTED", username: "aurimo", aiOn: true, pauseReason: null, tone: "friendly", shopFacts: "", couponIds: [] };
const view = { connection, freeReplies: { left: 80, total: 100 }, storeProblem: null, billing: "credits", replyPrice: null };
const member = (role: MemberRole, instagram = { open: true, connected: true }) =>
  ({ user: { id: "u", email: "a@b.c", fullName: "Asha" }, role, permissions: permissionsFor(role), organization: { id: "o", name: "Shop", slug: "shop" }, instagram }) as unknown as MeResponse;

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
async function show(node: ReactNode) {
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  await act(async () => root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>));
  await settle();
}
const links = () => [...host.querySelectorAll("a")].map((item) => item.textContent);
const tabs = () => [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(state, { me: member("OWNER"), view, error: null, search: "", calls: [] });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("shows the numbers, the free replies and no tab that does nothing yet", async () => {
  await show(<InstagramPage />);
  expect(tabs()).toEqual(["Overview", "Campaigns", "Stories", "Analytics", "Chats", "AI settings"]);
  expect(host.textContent).toContain("Free replies left: 80 of 100");
  expect(host.textContent).toContain("₹1,499");
});

it("never shows 0 of 0 free replies", async () => {
  state.view = { ...view, freeReplies: { left: 0, total: 0 } };
  await show(<InstagramPage />);
  expect(host.textContent).toContain("Each AI reply uses 1 AI credit.");
  expect(host.textContent).not.toMatch(/0 of 0|free replies are used up/);
});

it.each([
  ["plan", "your PostBus plan has ended", "Choose a plan"],
  ["credits", "your AI balance is used up", "Add AI credits"],
])("says why AI is paused (%s) and what to do", async (pauseReason, text, link) => {
  state.view = { ...view, connection: { ...connection, pauseReason } };
  await show(<InstagramPage />);
  expect(host.textContent).toContain(text);
  expect([...host.querySelectorAll("a")].map((item) => item.textContent)).toContain(link);
});

it("shows the daily limit as fixed", async () => {
  state.view = { ...view, connection: { ...connection, pauseReason: "daily_cap" } };
  await show(<InstagramPage />);
  expect(host.textContent).toContain("paused until tomorrow");
  expect(host.textContent).toContain("1,000 AI replies");
  expect(host.textContent).not.toMatch(/higher limit/i);
});

it("says after a disconnect question how the old chats come back", async () => {
  await show(<InstagramPage />);
  await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent === "Disconnect")!.click());
  expect(document.body.textContent).toContain("Your existing chats stay. If you connect a different account, they are hidden until you connect this one again.");
  expect(document.body.textContent).toContain("Campaigns stop too. After you connect again, turn on AI replies, campaign replies and story replies again.");
});

it.each([
  ["personal", "This is a personal Instagram account"],
  ["taken", "connected to another PostBus workspace"],
  ["permissions", "did not give PostBus all permissions"],
])("explains a login that ended with %s", async (code, text) => {
  Object.assign(state, { search: `instagram=${code}`, view: { ...view, connection: null } });
  await show(<InstagramPage />);
  expect(host.textContent).toContain(text);
  expect(host.textContent).toContain("Connect Instagram");
});

it.each(["constructor", "<b>x</b>"])("ignores an outcome it does not know (%s)", async (code) => {
  Object.assign(state, { search: `instagram=${encodeURIComponent(code)}`, view: { ...view, connection: null } });
  await show(<InstagramPage />);
  expect(host.querySelector('[role="status"]')).toBeNull();
});

it("lets an operator read chats, not connect or change settings", async () => {
  Object.assign(state, { me: member("OPERATOR"), search: "tab=settings" });
  await show(<InstagramPage />);
  expect(tabs()).toEqual(["Overview", "Campaigns", "Analytics", "Chats"]);
  expect(host.querySelector('[role="switch"]')).toBeNull();
  expect(host.textContent).not.toContain("Disconnect");
});

it("says so when Instagram is not open, and offers a retry when it did not load", async () => {
  state.error = new ApiError("Not found.", 404);
  await show(<InstagramPage />);
  expect(host.textContent).toContain("Not open for this workspace yet");
  await act(async () => root.unmount());
  root = createRoot(host);
  state.error = new ApiError("Down", 500);
  await show(<InstagramPage />);
  expect(host.textContent).toContain("Try again");
});

it("keeps the card, the menu item and the team row away while Instagram is closed", async () => {
  state.me = member("OWNER", { open: false, connected: false });
  await show(<><InstagramCard /><RolesOverview /><Sidebar me={state.me as MeResponse} /></>);
  expect(host.textContent).not.toContain("Instagram");
  expect(state.calls).not.toContain("GET /api/v1/instagram");
});

it("shows the card, the team row, and one marked menu item once it is open", async () => {
  await show(<><InstagramCard /><RolesOverview /><Sidebar me={state.me as MeResponse} /></>);
  expect(host.textContent).toContain("Connected as @aurimo");
  expect([...host.querySelectorAll("td")].some((cell) => cell.textContent?.includes("Instagram"))).toBe(true);
  expect([...host.querySelectorAll('aside [aria-current="page"]')].map((item) => item.textContent)).toEqual(["Instagram"]);
});

it.each([
  ["credits", null, "uses 1 AI credit", "Add AI credits"],
  ["wallet", "200000", "uses ₹0.20 from your wallet", "Recharge wallet"],
  ["wallet", "115000", "uses ₹0.115 from your wallet", "Recharge wallet"],
  ["wallet", "0", "each AI reply is free", "Recharge wallet"],
  ["wallet", null, "each AI reply is paid from your wallet", "Recharge wallet"],
  [null, null, "each AI reply is charged", "Open billing"],
])("names what pays for this workspace (%s, price %s), not what PostBus has switched on", async (billing, replyPrice, text, link) => {
  state.me = { ...member("OWNER"), wallet: { enabled: true } };
  state.view = { ...view, billing, replyPrice, connection: { ...connection, pauseReason: "credits" } };
  await show(<InstagramPage />);
  expect(host.textContent).toContain(text);
  expect(links()).toContain(link);
  if (billing !== "wallet") expect(host.textContent).not.toMatch(/₹0\.|Recharge/);
  if (billing === null) expect(host.textContent).not.toMatch(/AI credit/);
});

it("notices a pause while the page stays open", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  try {
    client = new QueryClient();
    await act(async () => root.render(<QueryClientProvider client={client}><InstagramPage /></QueryClientProvider>));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(host.textContent).not.toContain("plan has ended");
    state.view = { ...view, connection: { ...connection, pauseReason: "plan" } };
    await act(async () => { await vi.advanceTimersByTimeAsync(62_000); });
    expect(host.textContent).toContain("plan has ended");
  } finally {
    vi.useRealTimers();
  }
});

it("promises only what is checked about coupons", async () => {
  state.search = "tab=settings";
  await show(<InstagramPage />);
  expect(host.textContent).toContain(
    "The AI is told to mention only the coupons you pick here. It may also repeat offers from your shop facts, policies and free delivery setting. Up to 5."
  );
});

it("does not offer Try it when the plan has ended", async () => {
  Object.assign(state, { search: "tab=settings", view: { ...view, connection: { ...connection, pauseReason: "plan" } } });
  await show(<InstagramPage />);
  expect(host.textContent).toContain("Choose a plan to try the AI");
});

it("does not tell a seller to turn on AI replies that are on", async () => {
  state.search = "instagram=connected";
  await show(<InstagramPage />);
  expect(host.textContent).toContain("Connected to @aurimo");
  expect(host.textContent).not.toContain("then turn on AI replies");
});

it("says so when the card could not be loaded", async () => {
  state.error = new ApiError("Down", 500);
  await show(<InstagramCard />);
  expect(host.textContent).toContain("could not be loaded");
});

it("hides the card from a member who may not open Instagram chats", async () => {
  state.error = new ApiError("Forbidden", 403);
  await show(<InstagramCard />);
  expect(host.textContent).toBe("");
});

it("does not promise before connecting that only AI replies send something", async () => {
  state.view = { ...view, connection: null };
  await show(<InstagramPage />);
  expect(host.textContent).toContain("Nothing is sent until you turn on AI replies, campaign replies or story replies, or launch a campaign.");
  expect(host.textContent).toContain("comment on your posts");
});
