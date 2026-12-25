"use client";

import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeMarketplace } from "@/components/store-builder/theme-marketplace";
import styles from "@/components/store-builder/store-builder.module.css";
import { BUILDER_KEY, STOREFRONT_KEY } from "@/components/store-builder/use-store-builder";
import { normalizeStorefrontFooterConfig } from "@/modules/storefront/footer";
import { applyLayoutPreset, findLayout } from "@/modules/storefront/layout/layouts";
import { defaultSections, storeLayoutSchema } from "@/modules/storefront/layout/schema";
import { findTheme, installTheme } from "@/modules/storefront/layout/themes";

/** Seeds the Store Builder queries with sample data so the gallery renders without an account. Nothing here talks to a database. */
function seededClient() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, enabled: false } } });
  const draftLayout = applyLayoutPreset(installTheme(storeLayoutSchema.parse({ sections: defaultSections() }), findTheme("aurum")), findLayout("profile")!);
  client.setQueryData(["me"], { role: "OWNER" });
  client.setQueryData(STOREFRONT_KEY, { storeName: "Samanga", published: true, storeUrl: "#" });
  client.setQueryData(BUILDER_KEY, {
    draft: { layout: draftLayout, footer: normalizeStorefrontFooterConfig(null), featuredProductIds: [] },
    draftUpdatedAt: "2026-12-05T04:00:00.000Z",
    publishedLayout: storeLayoutSchema.parse({ themeId: "classic", sections: defaultSections() }),
    publishedAt: "2026-11-30T04:00:00.000Z",
    hasUnpublishedChanges: true,
    businessCategory: "jewellery",
    draftDigest: "sample",
  });
  return client;
}

export function GalleryFixture() {
  const [client] = useState(seededClient);
  return (
    <QueryClientProvider client={client}>
      <div className={styles.builder}>
        <main className="mx-auto max-w-6xl p-6">
          <ThemeMarketplace />
        </main>
      </div>
    </QueryClientProvider>
  );
}
