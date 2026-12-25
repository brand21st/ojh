import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { askedTab } from "@/components/storefront/profile";
import { StoreApp } from "@/components/storefront/store-app";
import type { StorePayload } from "@/components/storefront/store-types";
import {
  assertStorePublished,
  listPublicProducts,
  loadPublicStorefront,
  organizationFromLink,
  publicStoreClient,
} from "@/modules/storefront/public";
import { isProfileHome } from "@/modules/storefront/layout/schema";

import { storeCanonicalUrl, storeRequestBasePath } from "@/modules/storefront/host-server";

export const dynamic = "force-dynamic";

/** Shared by the metadata and the page. Pass both arguments in lower case, or it loads twice. */
const loadCategoryPage = cache(async (workspace: string, slug: string) => {
  const supabase = publicStoreClient();
  const ref = { kind: "path" as const, workspace };
  const organizationId = await organizationFromLink(supabase, ref);
  await assertStorePublished(supabase, organizationId);
  const store = (await loadPublicStorefront(supabase, ref)) as StorePayload;
  const category = store.categories.find((item) => item.slug === slug);
  if (!category) return null;
  store.productTotal = store.products.total;
  store.products = {
    // The Home tab of a profile is on this page too.
    ...(isProfileHome(store.layout) ? { featured: store.products.featured } : {}),
    ...(await listPublicProducts(supabase, organizationId, {
      page: 1,
      pageSize: 24,
      categoryId: category.id,
    })),
  };
  return { store, category };
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ workspace: string; slug: string }>;
}): Promise<Metadata> {
  const { workspace, slug: typed } = await params;
  const slug = typed.toLowerCase();
  const data = await loadCategoryPage(workspace.toLowerCase(), slug).catch(() => null);
  if (!data) return { title: "Category not found" };
  const description = data.category.description || `Shop ${data.category.name} from ${data.store.storeName}.`;
  return {
    title: `${data.category.name} · ${data.store.storeName}`,
    description,
    alternates: { canonical: storeCanonicalUrl(workspace, `/category/${slug}`) },
    openGraph: {
      title: `${data.category.name} · ${data.store.storeName}`,
      description,
      images: data.category.imageUrl ? [{ url: data.category.imageUrl }] : undefined,
    },
  };
}

export default async function StoreCategoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspace: string; slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspace, slug: typed } = await params;
  const slug = typed.toLowerCase();
  const data = await loadCategoryPage(workspace.toLowerCase(), slug).catch(() => null);
  if (!data) notFound();
  const breadcrumbs = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: data.store.storeName, item: storeCanonicalUrl(workspace) },
      { "@type": "ListItem", position: 2, name: data.category.name, item: storeCanonicalUrl(workspace, `/category/${slug}`) },
    ],
  };
  const initialTab = askedTab(data.store, await searchParams, false);
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbs).replace(/</g, "\\u003c") }}
      />
      <StoreApp
        workspace={workspace}
        basePath={await storeRequestBasePath(workspace)}
        initialStore={data.store}
        initialCategoryId={data.category.id}
        {...(initialTab ? { initialTab } : {})}
      />
    </>
  );
}
