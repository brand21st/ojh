// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import StoreBuilderLayout from "@/app/(site)/dashboard/store-builder/layout";

const route = vi.hoisted(() => ({ path: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.path }));
vi.mock("@/components/store-builder/store-status-bar", () => ({ StoreStatusBar: () => null }));

it.each(["pages", "pages/00000000-0000-4000-8000-000000000001"])("on %s the content is as wide as the screen, not as wide as the nav", (path) => {
  route.path = `/dashboard/store-builder/${path}`;
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<StoreBuilderLayout><p id="content" /></StoreBuilderLayout>);
  const columns = host.querySelector("#content")!.parentElement!.parentElement!;
  expect(columns.classList.contains("grid-cols-[minmax(0,1fr)]")).toBe(true);
});
