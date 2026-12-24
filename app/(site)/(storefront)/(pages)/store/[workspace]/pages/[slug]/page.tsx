import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { StoreApp } from "@/components/storefront/store-app";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { pageStructuredData } from "@/modules/storefront/host-seo";
import { storeCanonicalUrl, storeRequestBasePath } from "@/modules/storefront/host-server";
import { pagePath, pageSeo } from "@/modules/storefront/pages/content";
import { getPublicStorePage } from "@/modules/storefront/pages/public";
import { publicStoreClient } from "@/modules/storefront/public";

export const dynamic = "force-dynamic";

// This route sits in its own group so that store/[workspace]/loading.tsx is not above it. A loading screen would send
// "200 OK" before the page is read, and a missing page has to answer 404.

type Params = { params: Promise<{ workspace: string; slug: string }> };

/** Read once for the metadata and the page. */
const loadPage = cache(async (workspace: string, slug: string) => {
  try {
    return await getPublicStorePage(publicStoreClient(), workspace, slug);
  } catch (error) {
    // Search engines drop a page that answers 404, so a passing fault must stay an error.
    if (error instanceof AppError && error.code === ERROR_CODES.RESOURCE_NOT_FOUND) notFound();
    throw error;
  }
});

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { workspace: rawWorkspace, slug } = await params;
  const workspace = rawWorkspace.toLowerCase();
  const { store, content } = await loadPage(workspace, slug);
  const { title, description, image } = pageSeo(content, store);
  const url = storeCanonicalUrl(workspace, pagePath(slug));
  const images = image ? [{ url: image }] : undefined;
  return {
    title,
    // Null, not missing: PostBus's own description would be used instead.
    description: description || null,
    alternates: { canonical: url },
    openGraph: { title, description: description || undefined, type: "website", url, images },
    twitter: { card: image ? "summary_large_image" : "summary", title, description: description || undefined, images },
    ...(content.noindex ? { robots: { index: false } } : {}),
  };
}

export default async function StoreWebsitePage({ params }: Params) {
  const { workspace: rawWorkspace, slug } = await params;
  const workspace = rawWorkspace.toLowerCase();
  const { store, content, kind } = await loadPage(workspace, slug);
  const structuredData = pageStructuredData({
    kind,
    content,
    facts: store.facts ?? null,
    storeName: store.storeName,
    url: storeCanonicalUrl(workspace, pagePath(slug)),
    storeUrl: storeCanonicalUrl(workspace),
  });
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }} />
      <StoreApp workspace={workspace} basePath={await storeRequestBasePath(workspace)} initialStore={store} />
    </>
  );
}
