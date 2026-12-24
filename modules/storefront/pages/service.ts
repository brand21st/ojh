import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { productImagePublicUrl } from "@/modules/products/images";
import { sectionReferences } from "../builder";
import type { LayoutSection } from "../layout/schema";
import { uploadStorefrontImage } from "../service";
import { freeSlug, isPageSlug, MAX_PAGES, normalizePageContent, PAGE_TEXT_LIMITS, publishProblem, slugFromTitle, type PageContent, type PageKind } from "./content";
import { blankPage, landingPage, readyMadePage, type ReadyMadeStore } from "./ready-made";

type ReadyMadeKind = Exclude<PageKind, "custom">;

export type StorePageSummary = {
  id: string;
  kind: PageKind;
  slug: string;
  title: string;
  status: "draft" | "live" | "hidden";
  hasUnpublishedChanges: boolean;
  publishedAt: string | null;
};

export type StorePageState = StorePageSummary & {
  content: PageContent;
  /** Changes with every write to the page. Send it back to save, publish or discard. */
  draftUpdatedAt: string | null;
  slugLocked: boolean;
};

type PageRow = {
  id: string;
  kind: PageKind;
  slug: string;
  draft: unknown;
  published: unknown;
  draft_updated_at: string | null;
  first_published_at: string | null;
  published_at: string | null;
};

const READY_MADE: ReadyMadeKind[] = ["about", "contact", "faq"];
const COLUMNS = "id, kind, slug, draft, published, draft_updated_at, first_published_at, published_at";

export const createStorePageSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["about", "contact", "faq"]) }),
  z.object({ kind: z.literal("custom"), title: z.string(), template: z.enum(["blank", "landing"]) }),
]);

const expectedDraftUpdatedAt = z.string().datetime({ offset: true }).nullable();
export const saveStorePageSchema = z.object({ content: z.unknown(), slug: z.string(), expectedDraftUpdatedAt });
export const publishStorePageSchema = z.object({ expectedDraftUpdatedAt });
/** Sent in the address, where an empty value means null. */
export const discardStorePageQuery = z.object({ expectedDraftUpdatedAt: z.string().transform((value) => value || null).pipe(expectedDraftUpdatedAt) });

function dbError(error: { code?: string; message: string }, ctx: TenantContext, message: string): AppError {
  if (error.code === "42501") return new AppError(ERROR_CODES.FORBIDDEN, "You don't have permission to change store pages.");
  logError("storefront.pages.query_failed", { organizationId: ctx.organizationId, code: error.code, message: error.message });
  return new AppError(ERROR_CODES.PROVIDER_ERROR, message);
}
const loadError = (error: { code?: string; message: string }, ctx: TenantContext) => dbError(error, ctx, "Could not load your pages. Try again.");
const saveError = (error: { code?: string; message: string }, ctx: TenantContext) => dbError(error, ctx, "Could not save the page. Try again.");

const invalid = (message: string) => new AppError(ERROR_CODES.VALIDATION_ERROR, message);
const TEXT_NAMES = { title: "title", seoTitle: "Google title", seoDescription: "Google description" };
type TextField = keyof typeof TEXT_NAMES;
const tooLong = (field: TextField) => invalid(`Keep the ${TEXT_NAMES[field]} to ${PAGE_TEXT_LIMITS[field]} characters or fewer.`);
const notFound = () => new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Page not found.");
const stale = () => new AppError(ERROR_CODES.CONFLICT, "Someone else changed this page. Reload to see the latest version.");
const slugTaken = () => new AppError(ERROR_CODES.CONFLICT, "Another page already uses that address.");

function toState(row: PageRow): StorePageState {
  const draft = normalizePageContent(row.draft);
  const published = normalizePageContent(row.published);
  const content = draft ?? published ?? blankPage("");
  return {
    id: row.id,
    kind: row.kind,
    slug: row.slug,
    title: content.title,
    status: published ? "live" : row.first_published_at ? "hidden" : "draft",
    hasUnpublishedChanges: Boolean(draft) && JSON.stringify(draft) !== JSON.stringify(published),
    publishedAt: row.published_at,
    content,
    draftUpdatedAt: row.draft_updated_at,
    slugLocked: row.first_published_at !== null,
  };
}

function toSummary(row: PageRow): StorePageSummary {
  const { id, kind, slug, title, status, hasUnpublishedChanges, publishedAt } = toState(row);
  return { id, kind, slug, title, status, hasUnpublishedChanges, publishedAt };
}

async function loadRow(supabase: SupabaseClient, ctx: TenantContext, id: string): Promise<PageRow> {
  const { data, error } = await supabase.from("storefront_pages").select(COLUMNS).eq("organization_id", ctx.organizationId).eq("id", id).maybeSingle();
  if (error) throw loadError(error, ctx);
  if (!data) throw notFound();
  return data as PageRow;
}

const toMs = (value: string | null) => (value ? new Date(value).getTime() : null);

function assertNotStale(row: PageRow, expected: string | null) {
  if (toMs(row.draft_updated_at) !== toMs(expected)) throw stale();
}

/** Always later than the last one, so two writes in the same millisecond still differ. */
function nextStamp(row?: PageRow): string {
  return new Date(Math.max(Date.now(), (toMs(row?.draft_updated_at ?? null) ?? 0) + 1)).toISOString();
}

/**
 * Writes only if nobody else wrote since `row` was read. Publish and discard get a new stamp too:
 * clearing it would let a tab opened before them overwrite what they did.
 */
async function writePage(supabase: SupabaseClient, ctx: TenantContext, row: PageRow, values: Partial<PageRow>): Promise<PageRow> {
  const update = supabase
    .from("storefront_pages")
    .update({ ...values, draft_updated_at: nextStamp(row) })
    .eq("organization_id", ctx.organizationId)
    .eq("id", row.id);
  const { data, error } = await (row.draft_updated_at === null ? update.is("draft_updated_at", null) : update.eq("draft_updated_at", row.draft_updated_at))
    .select(COLUMNS)
    .maybeSingle();
  // The address is the only unique value an update can change.
  if (error?.code === "23505") throw slugTaken();
  if (error) throw saveError(error, ctx);
  if (!data) throw stale();
  return data as PageRow;
}

/** Which of these ids are this merchant's own rows. A failed read throws: it must never look like "all of them are gone". */
async function ownIds(supabase: SupabaseClient, ctx: TenantContext, table: "products" | "product_categories", ids: Set<string>): Promise<Set<string>> {
  if (!ids.size) return new Set();
  const { data, error } = await supabase.from(table).select("id").eq("organization_id", ctx.organizationId).in("id", [...ids]);
  if (error || !data) throw saveError(error ?? { message: `no rows returned from ${table}` }, ctx);
  return new Set(data.map((row) => String(row.id)));
}

/** The content without products and categories that were deleted or belong to another store. */
async function withoutMissingReferences(supabase: SupabaseClient, ctx: TenantContext, content: PageContent): Promise<PageContent> {
  const used = sectionReferences(content.sections);
  const featured = content.sections.filter((section): section is LayoutSection<"featured_products"> => section.type === "featured_products");
  const productIds = new Set([...used.productIds, ...featured.flatMap((section) => section.settings.productIds)]);
  const [products, categories] = await Promise.all([
    ownIds(supabase, ctx, "products", productIds),
    ownIds(supabase, ctx, "product_categories", used.categoryIds),
  ]);
  // The database returns ids in lowercase, so they are stored that way however they were written.
  const keep = (ids: string[], own: Set<string>) => ids.map((id) => id.toLowerCase()).filter((id) => own.has(id));
  const clean = (section: LayoutSection): LayoutSection => {
    if (section.type === "featured_products") {
      const { settings } = section as LayoutSection<"featured_products">;
      return { ...section, settings: { ...settings, productIds: keep(settings.productIds, products) } };
    }
    if (section.type === "video_shopping") {
      const { settings } = section as LayoutSection<"video_shopping">;
      return { ...section, settings: { ...settings, videos: settings.videos.map((video) => ({ ...video, productIds: keep(video.productIds, products) })) } };
    }
    if (section.type === "collection") {
      const { settings } = section as LayoutSection<"collection">;
      const [categoryId = null] = keep(settings.categoryId ? [settings.categoryId] : [], categories);
      return { ...section, settings: { ...settings, categoryId } };
    }
    if (section.type === "category_grid") {
      const { settings } = section as LayoutSection<"category_grid">;
      const categoryIds = keep(settings.categoryIds, categories);
      // An empty grid shows every category, so one that lost all its picks is hidden instead.
      const lostAll = settings.categoryIds.length > 0 && !categoryIds.length;
      return { ...section, visible: section.visible && !lostAll, settings: { ...settings, categoryIds } };
    }
    return section;
  };
  return { ...content, sections: content.sections.map(clean) };
}

/** The normalizer empties text that is too long, so saving it would lose what the merchant wrote. */
function assertTextFits(raw: unknown) {
  const values = raw as Record<string, unknown>;
  for (const field of Object.keys(TEXT_NAMES) as TextField[]) {
    const value = values[field];
    if (typeof value === "string" && value.trim().length > PAGE_TEXT_LIMITS[field]) throw tooLong(field);
  }
}

const CREATE_ATTEMPTS = 3;

/** Adds a page at a free address. A ready-made kind that already exists is returned as it is. */
async function insertPage(
  supabase: SupabaseClient,
  ctx: TenantContext,
  kind: PageKind,
  baseSlug: string,
  makeContent: () => PageContent | Promise<PageContent>
): Promise<StorePageState> {
  let content: PageContent | null = null;
  for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt++) {
    const { data: rows, error: readError } = await supabase.from("storefront_pages").select("id, kind, slug").eq("organization_id", ctx.organizationId);
    if (readError) throw loadError(readError, ctx);
    const pages = (rows ?? []) as Array<Pick<PageRow, "id" | "kind" | "slug">>;
    const existing = kind === "custom" ? undefined : pages.find((page) => page.kind === kind);
    if (existing) return getStorePage(supabase, ctx, existing.id);
    if (pages.length >= MAX_PAGES) throw invalid(`You can have up to ${MAX_PAGES} pages.`);

    content ??= await makeContent();
    const { data, error } = await supabase
      .from("storefront_pages")
      .insert({
        organization_id: ctx.organizationId,
        kind,
        slug: freeSlug(baseSlug, pages.map((page) => page.slug)),
        draft: content,
        draft_updated_at: nextStamp(),
      })
      .select(COLUMNS)
      .maybeSingle();
    if (data) return toState(data as PageRow);
    // Someone added the same kind or address since the read: look again.
    if (error?.code === "23505") continue;
    throw error ? saveError(error, ctx) : notFound();
  }
  throw slugTaken();
}

async function activeCategories(supabase: SupabaseClient, ctx: TenantContext): Promise<Array<{ id: string; name: string }>> {
  const { data, error } = await supabase
    .from("product_categories")
    .select("id, name")
    .eq("organization_id", ctx.organizationId)
    .eq("active", true)
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true })
    .limit(30);
  if (error) throw loadError(error, ctx);
  return (data ?? []) as Array<{ id: string; name: string }>;
}

async function loadReadyMadeStore(supabase: SupabaseClient, ctx: TenantContext): Promise<ReadyMadeStore> {
  const [settings, organization, categories] = await Promise.all([
    supabase.from("storefront_settings").select("store_name, seo_description").eq("organization_id", ctx.organizationId).maybeSingle(),
    supabase.from("organizations").select("name, city, state").eq("id", ctx.organizationId).maybeSingle(),
    activeCategories(supabase, ctx),
  ]);
  const error = settings.error ?? organization.error;
  if (error) throw loadError(error, ctx);
  return {
    storeName: settings.data?.store_name || organization.data?.name || "Store",
    description: settings.data?.seo_description ?? null,
    city: organization.data?.city ?? null,
    state: organization.data?.state ?? null,
    categories: categories.slice(0, 3).map((category) => category.name),
  };
}

/** The first active category with a product shoppers can see, else the first active one. */
async function landingCategoryId(supabase: SupabaseClient, ctx: TenantContext): Promise<string | null> {
  const ids = (await activeCategories(supabase, ctx)).map((category) => category.id);
  if (!ids.length) return null;
  const { data, error } = await supabase
    .from("product_category_members")
    .select("category_id, products!inner(id)")
    .eq("organization_id", ctx.organizationId)
    .in("category_id", ids)
    .eq("products.active", true)
    .eq("products.store_visible", true);
  if (error) throw loadError(error, ctx);
  const stocked = new Set((data ?? []).map((row) => String(row.category_id)));
  return ids.find((id) => stocked.has(id)) ?? ids[0];
}

export async function listStorePages(supabase: SupabaseClient, ctx: TenantContext) {
  const { data, error } = await supabase
    .from("storefront_pages")
    .select(COLUMNS)
    .eq("organization_id", ctx.organizationId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) throw loadError(error, ctx);
  const pages = ((data ?? []) as PageRow[]).map(toSummary);
  const noStore: ReadyMadeStore = { storeName: "", description: null, city: null, state: null, categories: [] };
  return {
    pages,
    readyMade: READY_MADE.filter((kind) => !pages.some((page) => page.kind === kind)).map((kind) => ({ kind, title: readyMadePage(kind, noStore).title })),
  };
}

export async function createStorePage(supabase: SupabaseClient, ctx: TenantContext, input: z.infer<typeof createStorePageSchema>): Promise<StorePageState> {
  if (input.kind !== "custom") {
    const { kind } = input;
    return insertPage(supabase, ctx, kind, kind, async () => readyMadePage(kind, await loadReadyMadeStore(supabase, ctx)));
  }
  const title = input.title.trim();
  if (!title) throw invalid("Give the page a title.");
  if (title.length > PAGE_TEXT_LIMITS.title) throw tooLong("title");
  return insertPage(supabase, ctx, "custom", slugFromTitle(title), async () =>
    input.template === "landing" ? landingPage(title, await landingCategoryId(supabase, ctx)) : blankPage(title)
  );
}

export async function getStorePage(supabase: SupabaseClient, ctx: TenantContext, id: string): Promise<StorePageState> {
  return toState(await loadRow(supabase, ctx, id));
}

export async function saveStorePageDraft(
  supabase: SupabaseClient,
  ctx: TenantContext,
  id: string,
  input: { content: unknown; slug: string; expectedDraftUpdatedAt: string | null }
): Promise<StorePageState> {
  const content = normalizePageContent(input.content);
  if (!content) throw invalid("The page content is not valid.");
  assertTextFits(input.content);
  const row = await loadRow(supabase, ctx, id);
  assertNotStale(row, input.expectedDraftUpdatedAt);
  if (input.slug !== row.slug) {
    if (row.first_published_at) throw invalid("This page's address can't change after it has been published.");
    if (!isPageSlug(input.slug)) throw invalid("Use lowercase letters, numbers and single hyphens for the address, up to 60 characters.");
  }
  const draft = await withoutMissingReferences(supabase, ctx, content);
  return toState(await writePage(supabase, ctx, row, { draft, slug: input.slug }));
}

/** Goes back to the live copy. Without one, the draft is the only copy of the page. */
export async function discardStorePageDraft(
  supabase: SupabaseClient,
  ctx: TenantContext,
  id: string,
  input: { expectedDraftUpdatedAt: string | null }
): Promise<StorePageState> {
  const row = await loadRow(supabase, ctx, id);
  assertNotStale(row, input.expectedDraftUpdatedAt);
  if (!row.published) throw invalid("This page isn't live, so there is no live version to go back to.");
  if (!row.draft) return toState(row);
  return toState(await writePage(supabase, ctx, row, { draft: null }));
}

export async function publishStorePage(
  supabase: SupabaseClient,
  ctx: TenantContext,
  id: string,
  input: { expectedDraftUpdatedAt: string | null }
): Promise<StorePageState> {
  const row = await loadRow(supabase, ctx, id);
  assertNotStale(row, input.expectedDraftUpdatedAt);
  const draft = normalizePageContent(row.draft);
  if (!draft) throw invalid("There are no changes to publish.");
  const content = await withoutMissingReferences(supabase, ctx, draft);
  const problem = publishProblem(content);
  if (problem) throw invalid(problem);
  const now = new Date().toISOString();
  const published = await writePage(supabase, ctx, row, {
    draft: null,
    published: content,
    published_at: now,
    first_published_at: row.first_published_at ?? now,
  });
  const { error: auditError } = await supabase.from("audit_logs").insert({
    organization_id: ctx.organizationId,
    actor_id: ctx.userId,
    action: "storefront.page_published",
    entity_type: "storefront_page",
    entity_id: row.id,
    after: { kind: row.kind, slug: row.slug, title: content.title, sections: content.sections.length },
  });
  if (auditError) logError("storefront.pages.audit_failed", { organizationId: ctx.organizationId, pageId: row.id, message: auditError.message });
  return toState(published);
}

/** Takes the page off the store. Its content stays as the draft. */
export async function hideStorePage(supabase: SupabaseClient, ctx: TenantContext, id: string): Promise<StorePageState> {
  const row = await loadRow(supabase, ctx, id);
  if (!row.published) return toState(row);
  return toState(await writePage(supabase, ctx, row, { draft: row.draft ?? row.published, published: null }));
}

export async function duplicateStorePage(supabase: SupabaseClient, ctx: TenantContext, id: string): Promise<StorePageState> {
  const { content } = await getStorePage(supabase, ctx, id);
  // Cutting an emoji in half leaves text the database refuses.
  const title = `Copy of ${content.title}`.slice(0, PAGE_TEXT_LIMITS.title).replace(/[\uD800-\uDBFF]$/, "").trim();
  return insertPage(supabase, ctx, "custom", slugFromTitle(title), () => ({ ...content, title, showInFooter: false }));
}

export async function deleteStorePage(supabase: SupabaseClient, ctx: TenantContext, id: string): Promise<{ deleted: true }> {
  const { data, error } = await supabase.from("storefront_pages").delete().eq("organization_id", ctx.organizationId).eq("id", id).select("id").maybeSingle();
  if (error) throw dbError(error, ctx, "Could not delete the page. Try again.");
  if (!data) throw notFound();
  return { deleted: true };
}

export async function uploadStorePageImage(supabase: SupabaseClient, ctx: TenantContext, file: File): Promise<{ url: string }> {
  const url = productImagePublicUrl(await uploadStorefrontImage(supabase, ctx, file, "page"));
  if (!url) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not upload the image. Try again.");
  return { url };
}
