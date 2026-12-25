/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Topbar } from "@/components/dashboard/topbar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const themeState = vi.hoisted(() => ({ theme: "light", setTheme: vi.fn() }));

vi.mock("next-themes", () => ({ useTheme: () => themeState }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/lib/hooks/use-api", () => ({ api: vi.fn(() => new Promise(() => {})) }));
vi.mock("@/components/dashboard/command-search", () => ({ CommandSearch: () => null }));
vi.mock("@/components/sidekick/sidekick-launcher", () => ({ SidekickLauncher: () => null }));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  themeState.theme = "light";
  themeState.setTheme.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

async function openProfileMenu() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Topbar onMenuClick={() => {}} />
      </QueryClientProvider>
    );
  });
  const profile = host.querySelector<HTMLButtonElement>('button[aria-label$="profile"]')!;
  await act(async () => {
    profile.focus();
    profile.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
}

const themeItem = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => /theme/i.test(item.textContent ?? ""));

it("switches the theme from the profile menu, where phones keep it", async () => {
  await openProfileMenu();
  expect(themeItem()?.textContent).toBe("Switch to dark theme");
  await act(async () => themeItem()!.click());
  expect(themeState.setTheme).toHaveBeenCalledWith("dark");
});

it("offers the light theme when dark is on", async () => {
  themeState.theme = "dark";
  await openProfileMenu();
  expect(themeItem()?.textContent).toBe("Switch to light theme");
  await act(async () => themeItem()!.click());
  expect(themeState.setTheme).toHaveBeenCalledWith("light");
});

it("shows the theme control in one place at each width: menu on phones, top bar above", async () => {
  await openProfileMenu();
  const button = host.querySelector('button[aria-label="Switch to dark theme"]')!;
  expect(button.classList.contains("max-sm:hidden")).toBe(true);
  expect(themeItem()!.classList.contains("sm:hidden")).toBe(true);
});
