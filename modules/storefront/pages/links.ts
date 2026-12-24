import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import type { PageKind, StorePageLink } from "./content";

/** Lists of live pages for the footer, menu and sitemap. They read parts of the published copy only, never the draft. */

const KIND_ORDER: PageKind[] = ["about", "contact", "faq", "custom"];

/** Live pages in footer order: About, Contact, FAQ, then by title. A failed read gives undefined, so the store still loads and the menu editor does not call pages hidden. */
export async function loadPublishedPageLinks(supabase: SupabaseClient, organizationId: string): Promise<StorePageLink[] | undefined> {
  try {
    const { data, error } = await supabase
      .from("storefront_pages")
      .select("kind, slug, title:published->>title, showInFooter:published->showInFooter")
      .eq("organization_id", organizationId)
      .not("published", "is", null);
    if (error) throw error;
    const rows = data as unknown as Array<{ kind: PageKind; slug: string; title: string | null; showInFooter: unknown }>;
    return rows
      .flatMap(({ title, ...row }) => (title ? [{ ...row, title }] : []))
      .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.title.localeCompare(b.title, "en") || a.slug.localeCompare(b.slug, "en"))
      .map(({ slug, title, showInFooter }) => ({ slug, title, showInFooter: showInFooter === true }));
  } catch (error) {
    logError("storefront.pages.links_failed", { organizationId, message: (error as { message?: string }).message });
    return undefined;
  }
}

/** Live pages search engines may list. A failed read gives none. */
export async function loadSitemapPages(supabase: SupabaseClient, organizationId: string): Promise<Array<{ slug: string; publishedAt: string | null }>> {
  try {
    const { data, error } = await supabase
      .from("storefront_pages")
      .select("slug, published_at, noindex:published->noindex")
      .eq("organization_id", organizationId)
      .not("published", "is", null)
      .order("slug", { ascending: true });
    if (error) throw error;
    const rows = data as unknown as Array<{ slug: string; published_at: string | null; noindex: unknown }>;
    return rows.filter((row) => row.noindex !== true).map((row) => ({ slug: row.slug, publishedAt: row.published_at }));
  } catch (error) {
    logError("storefront.pages.sitemap_failed", { organizationId, message: (error as { message?: string }).message });
    return [];
  }
}
