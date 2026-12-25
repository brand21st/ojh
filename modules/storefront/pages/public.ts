import type { SupabaseClient } from "@supabase/supabase-js";
import type { StorePayload } from "@/components/storefront/store-types";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { loadPublicStorefront, organizationFromLink } from "../public";
import { isPageSlug, normalizePageContent, type PageContent, type PageKind } from "./content";

export type { StorePageLink } from "./content";
export { loadPublishedPageLinks } from "./links";

const notFound = () => new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Page not found.");

/**
 * A live page with the store around it. Only RESOURCE_NOT_FOUND means the page does not exist. Any other error is a
 * passing fault and must not become a 404, which search engines act on.
 */
export async function getPublicStorePage(
  supabase: SupabaseClient,
  workspace: string,
  slug: string
): Promise<{ store: StorePayload; content: PageContent; kind: PageKind }> {
  if (!isPageSlug(slug)) throw notFound();
  const ref = { kind: "path" as const, workspace };
  const organizationId = await organizationFromLink(supabase, ref);
  const { data, error } = await supabase
    .from("storefront_pages")
    .select("kind, published")
    .eq("organization_id", organizationId)
    .eq("slug", slug)
    .maybeSingle();
  if (error) {
    logError("storefront.pages.read_failed", { organizationId, slug, message: error.message });
    throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not load the page. Try again.");
  }
  if (!data || data.published === null) throw notFound();
  const published = normalizePageContent(data.published);
  if (!published) {
    logError("storefront.pages.invalid_content", { organizationId, slug });
    throw notFound();
  }
  // Everything returned here reaches the browser, so what the merchant hid stays out.
  const content = { ...published, sections: published.sections.filter((section) => section.visible) };
  const kind = data.kind as PageKind;
  const store = await loadPublicStorefront(supabase, ref, { kind, slug, content });
  if (!store.published) throw notFound();
  return { store, content, kind };
}
