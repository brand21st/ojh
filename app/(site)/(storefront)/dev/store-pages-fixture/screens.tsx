"use client";

import { useContext, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { NavigationPromisesContext, PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import StoreBuilderLayout from "@/app/(site)/dashboard/store-builder/layout";
import { DashboardShell } from "@/components/dashboard/shell";
import { StoreCustomizer } from "@/components/store-builder/customizer";
import { StorePageEditor } from "@/components/store-builder/page-editor";
import { StorePagesPanel } from "@/components/store-builder/pages-panel";
import { StoreApp } from "@/components/storefront/store-app";
import type { StorePayload } from "@/components/storefront/store-types";
import { startPretendApi } from "./pretend-api";
import { WORKSPACE } from "./sample-store";

const HERE = "/dev/store-pages-fixture";
const DASHBOARD = "/dashboard/store-builder";

/** Where a link of the real screens leads inside this fixture, or null when it has no such screen. */
function fixtureHref(href: string): string | null {
  const { origin, pathname } = new URL(href, window.location.href);
  if (origin !== window.location.origin) return null;
  const params = new URLSearchParams(window.location.search);
  const kept = new URLSearchParams([...params].filter(([key]) => ["theme", "role", "full", "forms"].includes(key)));
  if (pathname === `/store/${WORKSPACE}`) kept.set("page", "home");
  else if (pathname.startsWith(`/store/${WORKSPACE}/pages/`)) kept.set("page", pathname.split("/").pop()!);
  else if (pathname === `${DASHBOARD}/pages`) kept.set("screen", "pages");
  else if (pathname === `${DASHBOARD}/customize`) kept.set("screen", "customize");
  else if (pathname.startsWith(`${DASHBOARD}/pages/`)) {
    kept.set("screen", "editor");
    kept.set("id", pathname.split("/").pop()!);
  } else return null;
  return `${HERE}?${kept}`;
}

function onLink(open: (href: string) => void) {
  return (event: MouseEvent) => {
    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const target = anchor && fixtureHref(anchor.getAttribute("href")!);
    if (!target) return;
    event.preventDefault();
    if (anchor.getAttribute("target") === "_blank") window.open(target, "_blank");
    else open(target);
  };
}

export function StorefrontFixture({ store }: { store: StorePayload }) {
  useState(() => startPretendApi({ role: "OWNER", full: false, theme: undefined }));
  return (
    <div onClickCapture={onLink((href) => window.location.assign(href))}>
      <StoreApp workspace={WORKSPACE} initialStore={store} />
    </div>
  );
}

const SCREENS: Record<string, { path: (id: string) => string; render: (id: string) => ReactNode }> = {
  pages: { path: () => `${DASHBOARD}/pages`, render: () => <StorePagesPanel /> },
  editor: { path: (id) => `${DASHBOARD}/pages/${id}`, render: (id) => <StorePageEditor id={id} /> },
  customize: { path: () => `${DASHBOARD}/customize`, render: () => <StoreCustomizer /> },
};

export function DashboardFixture({ screen, id, role, full, theme, forms }: { screen: string; id: string; role: string; full: boolean; theme?: string; forms: boolean }) {
  useState(() => startPretendApi({ role, full, theme, forms }));
  const router = useContext(AppRouterContext)!;
  // The real screens navigate to real dashboard addresses, which need an account.
  const inside = useMemo(() => ({ ...router, push: (href: string, options?: Parameters<typeof router.push>[1]) => router.push(fixtureHref(href) ?? href, options) }), [router]);
  const { path, render } = SCREENS[screen] ?? SCREENS.pages;
  return (
    <AppRouterContext.Provider value={inside}>
      {/* In development usePathname prefers this context, so it has to be empty. */}
      <NavigationPromisesContext.Provider value={null}>
        <PathnameContext.Provider value={path(id)}>
          <div onClickCapture={onLink((href) => router.push(href))}>
            <DashboardShell>
              <StoreBuilderLayout>{render(id)}</StoreBuilderLayout>
            </DashboardShell>
          </div>
        </PathnameContext.Provider>
      </NavigationPromisesContext.Provider>
    </AppRouterContext.Provider>
  );
}
