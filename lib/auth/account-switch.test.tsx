/**
 * @vitest-environment happy-dom
 *
 * Every page shares one TanStack Query cache, and many query keys carry no account id. Only a full
 * page load empties it, so signing out and signing in must never use client-side navigation.
 */
import { readFileSync } from "node:fs";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard", useRouter: () => router }));

const auth = {
  signOut: vi.fn(),
  getUser: vi.fn(async () => ({ data: { user: { id: "u2", email: "wrong@example.in" } } })),
  signInWithPassword: vi.fn(async () => ({ error: null })),
  updateUser: vi.fn(async () => ({ error: null })),
};
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth }) }));
vi.mock("@/lib/analytics/posthog", () => ({ resetAnalyticsUser: vi.fn() }));
vi.mock("@/lib/admin/access", () => ({ hasPlatformAdminRow: async () => false }));
vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<typeof import("@/lib/hooks/use-api")>()),
  api: vi.fn(async (path: string) => {
    if (path.startsWith("/api/v1/auth/invite")) {
      return { status: "OPEN", email: "right@example.in", role: "STAFF", organizationName: "Demo", hasAccount: true };
    }
    if (path === "/api/auth/otp/request") return { status: "sent", challengeId: "c1", expiresInSeconds: 300, resendAfterSeconds: 30 };
    if (path === "/api/auth/otp/verify") return { status: "authenticated" };
    if (path === "/api/v1/me") return { user: { fullName: "Asha", email: "asha@example.in" } };
    return {};
  }),
}));

vi.mock("@/lib/hooks/use-india-post", () => ({ INDIA_POST_QUERY_KEY: ["india-post"], useIndiaPost: () => ({}) }));
vi.mock("@/lib/hooks/use-notifications", () => ({ useNotifications: () => ({ items: [], unread: 0 }) }));
vi.mock("@/components/dashboard/command-search", () => ({ CommandSearch: () => null }));
vi.mock("@/components/dashboard/service-toggle", () => ({ ServiceToggle: () => null }));
vi.mock("@/components/sidekick/sidekick-launcher", () => ({ SidekickLauncher: () => null }));
vi.mock("@/components/dashboard/theme-toggle", () => ({ ThemeToggle: () => null }));
vi.mock("@/components/ui/dropdown-menu", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    DropdownMenu: Box,
    DropdownMenuContent: Box,
    DropdownMenuLabel: Box,
    DropdownMenuTrigger: Box,
    DropdownMenuSeparator: () => null,
    DropdownMenuItem: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
      <button type="button" onClick={onClick}>{children}</button>
    ),
  };
});

import { InviteAccept } from "@/app/(site)/(auth)/invite/[token]/invite-accept";
import { LoginForm } from "@/app/(site)/(auth)/login/login-form";
import ResetPasswordPage from "@/app/(site)/(auth)/reset-password/page";
import PartnerLoginPage from "@/app/(site)/partner/login/page";
import { AdminAccountMenu } from "@/components/admin/account-menu";
import { PartnerDashboard } from "@/components/affiliates/partner-dashboard";
import { PartnerShell } from "@/components/affiliates/partner-shell";
import { Topbar } from "@/components/dashboard/topbar";

let root: Root | null = null;
let loads: string[] = [];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  loads = [];
  vi.clearAllMocks();
  auth.signOut.mockResolvedValue({ error: null });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 403 })));
  const record = (url: string | URL) => void loads.push(String(url));
  vi.spyOn(window.location, "assign").mockImplementation(record);
  vi.spyOn(window.location, "replace").mockImplementation(record);
  vi.spyOn(window.location, "href", "set").mockImplementation(record);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
}

async function render(node: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root!.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>));
  await settle();
  return container;
}

async function click(view: HTMLElement, text: string) {
  const button = [...view.querySelectorAll("button")].find((el) => el.textContent?.includes(text));
  if (!button) throw new Error(`No "${text}" button in: ${view.textContent}`);
  await act(async () => button.click());
  await settle();
}

async function fill(view: HTMLElement, selector: string, value: string) {
  const input = view.querySelector<HTMLInputElement>(selector);
  if (!input) throw new Error(`No ${selector}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(view: HTMLElement) {
  await act(async () => {
    view.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
}

function expectFullLoad(url: string) {
  expect(loads).toEqual([url]);
  expect(router.push).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
}

describe("signing out loads the next page in full", () => {
  const places: Array<[string, () => ReactNode, string, string]> = [
    ["dashboard", () => <Topbar onMenuClick={() => {}} />, "Sign out", "/login"],
    ["admin", () => <AdminAccountMenu />, "Log out", "/login"],
    ["partner shell", () => <PartnerShell>x</PartnerShell>, "Sign out", "/partner/login"],
    ["partner dashboard", () => <PartnerDashboard />, "Sign out", "/partner/login"],
    ["invite for another email", () => <InviteAccept token="t1" />, "Sign out and use", "/login?next=%2Finvite%2Ft1"],
  ];

  it.each(places)("%s", async (_name, node, button, url) => {
    await click(await render(node()), button);
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expectFullLoad(url);
  });

  it.each(places)("%s, when the sign-out request fails", async (_name, node, button, url) => {
    auth.signOut.mockRejectedValue(new Error("offline"));
    await click(await render(node()), button);
    expectFullLoad(url);
  });
});

describe("signing in loads the app in full, so an expired session's data is gone too", () => {
  it("email and password", async () => {
    const view = await render(<LoginForm next="/dashboard/orders" />);
    await fill(view, "#email", "new@example.in");
    await fill(view, "#password", "secret-123");
    await submit(view);
    expectFullLoad("/dashboard/orders");
  });

  it("WhatsApp code", async () => {
    const view = await render(<LoginForm otpEnabled next="/dashboard" />);
    await fill(view, "#whatsapp", "9876543210");
    await submit(view);
    await fill(view, "input", "123456");
    await settle();
    expectFullLoad("/dashboard");
  });

  it("partner", async () => {
    await submit(await render(<PartnerLoginPage />));
    expectFullLoad("/partner/dashboard");
  });

  it("password reset", async () => {
    const view = await render(<ResetPasswordPage />);
    await fill(view, "#password", "secret-123");
    await fill(view, "#confirmPassword", "secret-123");
    await submit(view);
    expectFullLoad("/dashboard");
  });

  it("registration (both forms)", () => {
    const src = readFileSync("app/(site)/(auth)/register/register-form.tsx", "utf8");
    expect(src.includes("useRouter")).toBe(false);
    expect(src.split('enterSignedIn("/dashboard")').length - 1).toBe(2);
  });
});
