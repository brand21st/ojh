import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { StoreApp } from "@/components/storefront/store-app";
import type { StorePayload } from "@/components/storefront/store-types";
import {
  assertStorePublished,
  getPublicProductBySlug,
  loadPublicProductCards,
  loadPublicStorefront,
  organizationFromLink,
  publicStoreClient,
} from "@/modules/storefront/public";

import { canonicalProductSlug, productStructuredData } from "@/modules/storefront/host-seo";
import { storeCanonicalUrl, storeRequestBasePath } from "@/modules/storefront/host-server";
import { cardIds, summaryCard } from "@/modules/storefront/variants";

export const dynamic = "force-dynamic";

/** Shared by the metadata and the page. Pass both arguments in lower case, or it loads twice. */
const loadProductPage = cache(async (workspace: string, slug: string) => {
  const supabase = publicStoreClient();
  const ref = { kind: "path" as const, workspace };
  const organizationId = await organizationFromLink(supabase, ref);
  await assertStorePublished(supabase, organizationId);
  const [loaded, product] = await Promise.all([
    loadPublicStorefront(supabase, ref),
    getPublicProductBySlug(supabase, organizationId, slug),
  ]);
  const store = loaded as StorePayload;
  const recommendationIds = [...new Set([...(product.upsellIds ?? []), ...(product.crossSellIds ?? [])])];
  if (recommendationIds.length) {
    const extra = await loadPublicProductCards(supabase, organizationId, recommendationIds);
    const seen = new Set((store.products.related ?? []).flatMap(cardIds));
    store.products.related = [
      ...(store.products.related ?? []),
      ...extra.filter((item) => !seen.has(item.id)).map((item) => ({ ...item, bestSeller: false })),
    ];
  }
  return { store, product };
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ workspace: string; slug: string }>;
}): Promise<Metadata> {
  const { workspace, slug: typed } = await params;
  const slug = typed.toLowerCase();
  try {
    const { store, product } = await loadProductPage(workspace.toLowerCase(), slug);
    const url = storeCanonicalUrl(workspace, `/products/${canonicalProductSlug(product, slug)}`);
    const description = product.description || `Buy ${product.name} from ${store.storeName}.`;
    return {
      title: `${product.name} · ${store.storeName}`,
      description,
      alternates: { canonical: url },
      openGraph: {
        title: product.name,
        description,
        type: "website",
        url,
        images: product.imageUrls[0] ? [{ url: product.imageUrls[0] }] : undefined,
      },
    };
  } catch {
    return { title: "Product not found" };
  }
}

export default async function StoreProductPage({
  params,
}: {
  params: Promise<{ workspace: string; slug: string }>;
}) {
  const { workspace, slug: typed } = await params;
  const slug = typed.toLowerCase();
  let data: Awaited<ReturnType<typeof loadProductPage>>;
  try {
    data = await loadProductPage(workspace.toLowerCase(), slug);
  } catch {
    notFound();
  }
  const { store, product } = data;
  if (!store.products.items.some((item) => cardIds(item).includes(product.id))) {
    store.products.items = [summaryCard(product), ...store.products.items];
    store.products.total += 1;
  }
  const structuredData = productStructuredData(product, slug, (path) => storeCanonicalUrl(workspace, `/products/${path}`));
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }}
      />
      <StoreApp workspace={workspace} basePath={await storeRequestBasePath(workspace)} initialStore={store} initialProduct={product} />
    </>
  );
}
