"use client";

import { useContext, useMemo, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ThemeMarketplace } from "@/components/store-builder/theme-marketplace";
import styles from "@/components/store-builder/store-builder.module.css";
import { BUILDER_KEY, STOREFRONT_KEY } from "@/components/store-builder/use-store-builder";
import type { StoreBuilderState } from "@/modules/storefront/builder";
import type { CoverRecord } from "@/modules/storefront/cover-model";
import { normalizeStorefrontFooterConfig } from "@/modules/storefront/footer";
import { applyLayoutPreset, findLayout } from "@/modules/storefront/layout/layouts";
import { defaultSections, storeLayoutSchema } from "@/modules/storefront/layout/schema";
import { findTheme, installTheme } from "@/modules/storefront/layout/themes";
import { samplePhotoUrls } from "../premium-sample";
import { categories, products, sampleSettings } from "../store-pages-fixture/sample-store";

export type GalleryParams = { photos?: string; cover?: string; brand?: string; draft?: string };

const HERE = "/dev/store-builder-gallery";
const DRAFT = "/api/v1/inventory/storefront/builder/draft";

const COVER: CoverRecord = {
  id: "cover", name: "Sale", imageUrl: samplePhotoUrls[0], imagePath: "", mobileImageUrl: null, mobileImagePath: null, title: "Festive sale", subtitle: null, hook: null, description: null, ctaLabel: "Shop now", ctaHref: null,
  offerBadge: null, discountPercent: null, coverType: "HERO", status: "PUBLISHED", textPosition: "left", overlayStrength: 40, textColor: "#ffffff", desktopFocal: { x: 50, y: 50 }, mobileFocal: { x: 50, y: 50 }, luminance: null,
  startsAt: null, endsAt: null, sourceAssetId: null, aiAssetId: null, festival: null, preset: null, sortOrder: 0, enabled: true,
} as CoverRecord;

/** Seeds the Store Builder queries with sample data so the gallery renders without an account. Nothing here talks to a database. */
function seededClient({ photos, cover, brand, draft }: GalleryParams) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, enabled: false } } });
  const themed = installTheme(storeLayoutSchema.parse({ sections: defaultSections() }), findTheme("aurum"));
  const tokens = brand === "1" ? { ...themed.tokens, accent: "#0369a1", secondary: "#f59e0b" } : themed.tokens;
  const state: Partial<StoreBuilderState> = {
    draft: { layout: applyLayoutPreset({ ...themed, tokens }, findLayout(draft) ?? findLayout("profile")!), footer: normalizeStorefrontFooterConfig(null), featuredProductIds: [] },
    draftUpdatedAt: "2026-12-05T04:00:00.000Z",
    publishedLayout: storeLayoutSchema.parse({ themeId: "classic", sections: defaultSections() }),
    publishedAt: "2026-11-30T04:00:00.000Z",
    hasUnpublishedChanges: true,
    businessCategory: "jewellery",
    draftDigest: "sample",
  };
  client.setQueryData(["me"], { role: "OWNER" });
  client.setQueryData(STOREFRONT_KEY, { ...sampleSettings([]), featuredProductIds: [], storeName: "Samanga", published: true, storeUrl: "#", slides: cover === "1" ? [COVER] : [] });
  client.setQueryData(BUILDER_KEY, state);
  const items = products.map((product, index) => ({ ...product, imageUrls: photos === "0" ? [] : [samplePhotoUrls[index % samplePhotoUrls.length]] }));
  client.setQueryData(["products", "storefront-preview"], { items, page: 1, pageSize: 100, total: items.length });
  client.setQueryData(["product-categories"], categories);
  client.setQueryData(["inventory-bundles"], []);
  return client;
}

/** Keeps an applied design in this window, instead of sending it to the server. */
function keepDraftsHere(client: QueryClient) {
  if (typeof window === "undefined") return;
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    if (input !== DRAFT || init?.method !== "PUT" || typeof init.body !== "string") return realFetch(input, init);
    const { layout, footer, featuredProductIds } = JSON.parse(init.body);
    const data = { ...client.getQueryData<StoreBuilderState>(BUILDER_KEY), draft: { layout, footer, featuredProductIds }, draftUpdatedAt: new Date().toISOString() };
    return Response.json({ success: true, message: "OK", data, errors: [] });
  };
}

/** The real screen goes to dashboard addresses, which need an account. Its tabs are here, and so is what follows after applying. */
function here(href: string) {
  const url = new URL(href, window.location.href);
  if (!url.pathname.startsWith("/dashboard/store-builder")) return href;
  const params = new URLSearchParams(window.location.search);
  if (url.pathname.endsWith("/themes")) {
    params.delete("tab");
    url.searchParams.forEach((value, key) => params.set(key, value));
  }
  return `${HERE}?${params}`;
}

export function GalleryFixture({ params }: { params: GalleryParams }) {
  const [client] = useState(() => {
    const seeded = seededClient(params);
    keepDraftsHere(seeded);
    return seeded;
  });
  const router = useContext(AppRouterContext)!;
  const inside = useMemo<typeof router>(() => ({ ...router, push: (href, options) => router.push(here(href), options), replace: (href, options) => router.replace(here(href), options) }), [router]);
  return (
    <AppRouterContext.Provider value={inside}>
      <QueryClientProvider client={client}>
        <div className={styles.builder}>
          <main className="mx-auto max-w-6xl p-6 max-sm:p-4">
            <ThemeMarketplace />
          </main>
        </div>
      </QueryClientProvider>
    </AppRouterContext.Provider>
  );
}
