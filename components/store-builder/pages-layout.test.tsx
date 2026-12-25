// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import StoreBuilderLayout from "@/app/(site)/dashboard/store-builder/layout";
import { AiWebsiteBuilder } from "@/components/store-builder/ai-builder";
import { BUILDER_SECTIONS } from "@/components/store-builder/builder-nav";

const route = vi.hoisted(() => ({ path: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.path }));
vi.mock("@/components/store-builder/store-status-bar", () => ({ StoreStatusBar: () => null }));

function columnsAt(path: string) {
  route.path = path;
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<StoreBuilderLayout><p id="content" /></StoreBuilderLayout>);
  return host.querySelector("#content")!.parentElement!.parentElement!.classList;
}

it.each([...BUILDER_SECTIONS.map(({ href }) => href), "/dashboard/store-builder/pages/00000000-0000-4000-8000-000000000001"])("on %s the content is as wide as the screen, not as wide as the nav", (path) => {
  expect(columnsAt(path).contains("grid-cols-[minmax(0,1fr)]")).toBe(true);
});

it("only the visual editors put the nav on top on a wide screen", () => {
  const beside = "lg:grid-cols-[220px_minmax(0,1fr)]";
  expect(columnsAt("/dashboard/store-builder/pages").contains(beside)).toBe(true);
  expect(columnsAt("/dashboard/store-builder/themes").contains(beside)).toBe(true);
  expect(columnsAt("/dashboard/store-builder/customize").contains(beside)).toBe(false);
  expect(columnsAt("/dashboard/store-builder/pages/00000000-0000-4000-8000-000000000001").contains(beside)).toBe(false);
});

it("the AI form fits its card, which hides whatever is wider", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><AiWebsiteBuilder /></QueryClientProvider>);
  expect(host.querySelector("#ai-prompt")!.closest(".grid")!.classList.contains("grid-cols-[minmax(0,1fr)]")).toBe(true);
});
