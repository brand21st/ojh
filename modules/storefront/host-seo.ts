import type { MetadataRoute } from "next";
import { parseTrackingSubdomain } from "@/modules/tracking-pages/host";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import type { StoreProductDetail } from "@/components/storefront/store-types";
import { storeSubdomainUrl, storeSubdomainsEnabled } from "./host";
import { resolveStoreHost } from "./host-resolver";
import type { LayoutSection } from "./layout/schema";
import { pagePath, type PageContent, type PageKind } from "./pages/content";
import { faqEntries, type StoreFacts } from "./pages/facts";
import { loadSitemapPages } from "./pages/links";
import { cardName, priceRange } from "./variants";

/** The store served on this Host header, when subdomain stores are live. */
export async function storeForHost(host: string | null) {
  if (!storeSubdomainsEnabled()) return null;
  const label = parseTrackingSubdomain(host);
  if (!label) return null;
  return (await resolveStoreHost(label)) ?? null;
}

export function storeRobots(workspace: string): MetadataRoute.Robots {
  const origin = storeSubdomainUrl(workspace);
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/track"] },
    sitemap: `${origin}/sitemap.xml`,
    host: origin,
  };
}

/** Every variant of a group points search engines at one address: its first visible variant's. */
export function canonicalProductSlug(product: StoreProductDetail, slug: string) {
  return product.group?.variants.find((variant) => variant.slug)?.slug ?? slug;
}

/** schema.org Product. One offer for the product on the page, or the price range when its variants cost different amounts. */
export function productStructuredData(product: StoreProductDetail, slug: string, urlFor: (slug: string) => string) {
  const { min, max } = priceRange(product);
  const variants = product.group?.variants ?? [];
  const ranged = min !== max;
  const inStock = ranged ? variants.some((variant) => variant.inStock) : product.inStock;
  const availability = inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock";
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: ranged ? cardName(product) : product.name,
    description: product.description || undefined,
    image: product.imageUrls,
    sku: ranged ? undefined : product.sku,
    offers: ranged
      ? {
          "@type": "AggregateOffer",
          priceCurrency: "INR",
          lowPrice: min,
          highPrice: max,
          offerCount: variants.length,
          availability,
          url: urlFor(canonicalProductSlug(product, slug)),
        }
      : { "@type": "Offer", priceCurrency: "INR", price: product.price, availability, url: urlFor(slug) },
  };
}

const PAGE_TYPES: Record<PageKind, string> = { about: "AboutPage", contact: "ContactPage", faq: "FAQPage", custom: "WebPage" };

/** schema.org data for a store page. An FAQ page lists exactly the questions shoppers see on it. */
export function pageStructuredData({ kind, content, facts, storeName, url, storeUrl }: {
  kind: PageKind;
  content: PageContent;
  facts: StoreFacts | null;
  storeName: string;
  url: string;
  storeUrl: string;
}) {
  const questions =
    kind === "faq"
      ? content.sections
          .filter((section): section is LayoutSection<"faq"> => section.visible && section.type === "faq")
          .flatMap((section) => faqEntries(section.settings, facts))
      : [];
  return {
    "@context": "https://schema.org",
    // An FAQPage without questions is invalid.
    "@type": kind === "faq" && !questions.length ? "WebPage" : PAGE_TYPES[kind],
    name: content.title,
    url,
    isPartOf: { "@type": "OnlineStore", name: storeName, url: storeUrl },
    ...(questions.length
      ? { mainEntity: questions.map(({ question, answer }) => ({ "@type": "Question", name: question, acceptedAnswer: { "@type": "Answer", text: answer } })) }
      : {}),
  };
}

type SitemapProduct = { id: string; public_slug: string; updated_at: string | null; group_id: string | null; variant_position: number };

/** One row per group: its first variant, with the latest change of any of them. Rows arrive newest change first. */
function sitemapProducts(rows: SitemapProduct[]) {
  const cards = new Map<string, SitemapProduct>();
  for (const row of rows) {
    const key = row.group_id ?? row.id;
    const card = cards.get(key);
    const first =
      !card || row.variant_position < card.variant_position || (row.variant_position === card.variant_position && row.id < card.id) ? row : card;
    cards.set(key, { ...first, updated_at: card ? card.updated_at : row.updated_at });
  }
  return [...cards.values()];
}

/** Home, active categories, visible products and live pages of one published store; nothing for another tenant. */
export async function storeSitemap(workspace: string, organizationId: string): Promise<MetadataRoute.Sitemap> {
  const origin = storeSubdomainUrl(workspace);
  if (!hasAdminClient()) return [{ url: origin }];
  const supabase = createAdminClient();
  const { data: settings } = await supabase
    .from("storefront_settings")
    .select("published")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (settings?.published === false) return [];
  const [{ data: categories }, { data: products }, pages] = await Promise.all([
    supabase.from("product_categories").select("slug, updated_at").eq("organization_id", organizationId).eq("active", true).limit(200),
    supabase
      .from("products")
      .select("id, public_slug, updated_at, group_id, variant_position")
      .eq("organization_id", organizationId)
      .eq("active", true)
      .eq("store_visible", true)
      .not("public_slug", "is", null)
      .order("updated_at", { ascending: false })
      .limit(2000),
    loadSitemapPages(supabase, organizationId),
  ]);
  return [
    { url: origin, changeFrequency: "daily", priority: 1 },
    ...(categories ?? []).map((row) => ({
      url: `${origin}/category/${row.slug}`,
      lastModified: row.updated_at ? new Date(String(row.updated_at)) : undefined,
      changeFrequency: "weekly" as const,
      priority: 0.7,
    })),
    ...sitemapProducts((products ?? []) as SitemapProduct[]).map((row) => ({
      url: `${origin}/products/${row.public_slug}`,
      lastModified: row.updated_at ? new Date(String(row.updated_at)) : undefined,
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
    ...pages.map((page) => ({
      url: `${origin}${pagePath(page.slug)}`,
      lastModified: page.publishedAt ? new Date(page.publishedAt) : undefined,
      changeFrequency: "monthly" as const,
      priority: 0.6,
    })),
  ];
}
