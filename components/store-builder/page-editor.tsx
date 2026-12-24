"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { flushSync } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Check, ExternalLink, Lightbulb, Loader2, Rocket, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import { isPageSlug, MAX_PAGE_SECTIONS, PAGE_SECTION_TYPES, PAGE_TEXT_LIMITS, pagePath, pageSeo, publishProblem, type PageKind } from "@/modules/storefront/pages/content";
import { sectionsNeedFacts } from "@/modules/storefront/pages/facts";
import type { StorePageState } from "@/modules/storefront/pages/service";
import { buildStorefrontPreview, STORE_PREVIEW_PAGE_SIZE, type PreviewBundle, type PreviewCategory, type PreviewTarget } from "@/modules/storefront/preview";
import type { Paginated, ProductRecord } from "@/types/api";
import { SwitchRow } from "./page-section-editors";
import { Notice, PageStatusBadge, publicPageUrl } from "./pages-panel";
import { AreaField, focusFirst, RetryButton, showOpened, StorefrontPreviewPane, TextField, useRetry } from "./parts";
import { SectionSettingsForm } from "./section-editors";
import { SectionList } from "./section-list";
import styles from "./store-builder.module.css";
import { usePageDraft } from "./use-page-draft";
import { uploadSectionImage, useCanEditStore, useStorefront } from "./use-store-builder";
import { isMissingPageError, useIsSavingPage, useStoreFacts, useStorePage } from "./use-store-pages";

const PAGES_PATH = "/dashboard/store-builder/pages";
const HEADING_ID = "page-editor-title";
const DISCARD_ID = "page-editor-discard";
const PUBLISH_ID = "page-editor-publish";
const PANEL_ID = "page-editor-panel";
const BACK_ID = "page-editor-back";
const TABS_ID = "page-editor-tabs";

type Panel = "sections" | "settings";
const PANELS: Array<{ id: Panel; label: string }> = [
  { id: "sections", label: "Sections" },
  { id: "settings", label: "Page settings" },
];
/** Shown beside the editor only. */
const HINTS: Partial<Record<PageKind, string>> = {
  about: "Add your story and a photo. Customers buy more easily from people they know.",
  contact: "Add your support hours, so customers know when you reply.",
};

const bigButton = "max-sm:min-h-11 max-sm:min-w-11";
const noop = () => {};

/** Everything below belongs to one page, so opening another one starts again. */
export function StorePageEditor({ id }: { id: string }) {
  return <PageLoader key={id} id={id} />;
}

function PageLoader({ id }: { id: string }) {
  const page = useStorePage(id);
  const saving = useIsSavingPage(id);
  const retry = useRetry(page.refetch);
  // Taken once. Later reads must not replace what is being edited.
  const [opened, setOpened] = useState<StorePageState | null>(null);
  if (!opened && page.isFresh && page.data && !saving) setOpened(page.data);
  if (opened) return <PageEditor initial={opened} refetch={page.refetch} />;

  if (!page.isError && !retry.retrying) {
    return (
      <div role="status" aria-label="Loading page" className="grid gap-5 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
        <div className="space-y-3"><Skeleton className="h-10 w-full" /><Skeleton className="h-64 w-full" /></div>
        <Skeleton className="h-[min(72vh,760px)] w-full" />
      </div>
    );
  }
  const missing = isMissingPageError(page.error);
  return (
    <div role="alert" className="rounded-2xl border border-border bg-card p-6 text-center">
      <AlertTriangle className="mx-auto size-6 text-amber-500" aria-hidden />
      <p className="mt-2 font-semibold">{missing ? "This page doesn’t exist." : "Could not load this page."}</p>
      <p className="mt-1 text-xs text-muted">{missing ? "It may have been deleted." : "Your page is safe. Check your connection and try again."}</p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {missing ? null : <RetryButton size="sm" retry={retry} />}
        <Link href={PAGES_PATH} className={cn(buttonVariants({ size: "sm", variant: "secondary" }), bigButton)}>Back to Pages</Link>
      </div>
    </div>
  );
}

function PageEditor({ initial, refetch }: { initial: StorePageState; refetch: Parameters<typeof usePageDraft>[1]["refetch"] }) {
  const { canWrite, loading: roleLoading, failed: roleFailed, retry: retryRole } = useCanEditStore();
  const storefront = useStorefront();
  const facts = useStoreFacts();
  const categories = useQuery({ queryKey: ["product-categories"], queryFn: () => api<PreviewCategory[]>("/api/v1/inventory/categories") });
  const products = useQuery({
    queryKey: ["products", "storefront-preview"],
    queryFn: () => api<Paginated<ProductRecord>>(`/api/v1/products?page=1&pageSize=${STORE_PREVIEW_PAGE_SIZE}&active=true&storeVisible=true`),
  });
  const bundles = useQuery({ queryKey: ["inventory-bundles"], retry: false, queryFn: () => api<PreviewBundle[]>("/api/v1/inventory/bundles") });
  const draft = usePageDraft(initial, { canWrite, refetch });
  const { content, server, busy, conflict, deleted, unfinished, revision } = draft;
  const { kind, slug: savedSlug } = server;

  const [panel, setPanel] = useState<Panel>("sections");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [asking, setAsking] = useState<"publish" | "discard" | null>(null);
  const openedBy = useRef<string | null>(null);
  const sectionOpened = useRef(false);
  useEffect(() => {
    // The row that was pressed is gone, so the keyboard moves into the section.
    if (sectionOpened.current) focusFirst(BACK_ID);
    sectionOpened.current = false;
  }, [selectedId]);
  const roleRetry = useRetry(retryRole);
  const storeRetry = useRetry(storefront.refetch);
  const factsRetry = useRetry(facts.refetch);
  const saveRetry = useRetry(draft.save);
  const reload = useRetry(async () => {
    const { ok, problem: refusal } = await draft.reload();
    if (refusal) toast.error(refusal);
    if (!ok) return;
    setSelectedId(null);
    focusFirst(HEADING_ID);
  });

  const store = storefront.data;
  const preview = useMemo(() => {
    if (!store) return null;
    return buildStorefrontPreview({
      settings: store,
      products: products.data?.items ?? [],
      productTotal: products.data?.total,
      categories: categories.data ?? [],
      bundles: bundles.data ?? [],
      // Shoppers see the page in the published design, not in the one being prepared in Customize.
      drafts: { layout: store.publishedLayout ?? null, page: { kind, slug: savedSlug, content } },
      facts: facts.data,
    });
  }, [bundles.data, categories.data, content, facts.data, kind, products.data, savedSlug, store]);
  const deferredPreview = useDeferredValue(preview);

  const title = content.title.trim() || "Untitled page";
  const selected = content.sections.find((section) => section.id === selectedId) ?? null;
  const editorCategories = (categories.data ?? []).filter((category) => category.active).map(({ id, name }) => ({ id, name }));
  const isLive = server.status === "live";
  const unpublished = !isLive || server.hasUnpublishedChanges || draft.dirty;
  const problem = !unpublished ? null
    : publishProblem(content) ?? (draft.slugTaken ? "Another page uses this address. Change it in Page settings." : !isPageSlug(draft.slug) ? "Finish the address in Page settings." : null);
  const url = deleted ? null : publicPageUrl(store, server);
  const hint = canWrite ? HINTS[kind] : undefined;

  /** The header and footer belong to Customize. */
  function openFromPreview(target: PreviewTarget) {
    if (target.area !== "section" || !content.sections.some((section) => section.id === target.id)) return;
    flushSync(() => {
      setPanel("sections");
      setSelectedId(target.id);
    });
    showOpened(TABS_ID, BACK_ID);
  }
  function ask(question: "publish" | "discard") {
    openedBy.current = question === "publish" ? PUBLISH_ID : DISCARD_ID;
    setAsking(question);
  }
  async function doPublish() {
    const { ok, problem: refusal } = await draft.publish();
    setAsking(null);
    if (ok) toast.success(unfinished ? "Published, except what isn’t finished." : store && !store.published ? "Published. Customers can open it once your store is visible." : "Published. Customers can open this page now.");
    else if (refusal) toast.error(refusal);
  }
  async function doDiscard() {
    const { ok, problem: refusal } = await draft.discard();
    setAsking(null);
    if (ok) {
      setSelectedId(null);
      toast.success("Changes discarded.");
    } else if (refusal) toast.error(refusal);
  }

  return (
    <div className={cn(styles.touch, "w-full min-w-0")}>
      {/* Everything that sticks stops under the dashboard's top bar, which is 3.5rem high. */}
      <div className="sticky top-14 z-20 -mx-1 mb-4 border-b border-border bg-background/95 px-1 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <Link href={PAGES_PATH} aria-label="Back to Pages" className={cn(buttonVariants({ size: "xs", variant: "ghost" }), bigButton, "-ml-2")}><ArrowLeft aria-hidden />Pages</Link>
            <h2 id={HEADING_ID} className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">{title}</h2>
            <PageStatusBadge page={{ status: server.status, hasUnpublishedChanges: server.hasUnpublishedChanges || draft.unsaved }} />
            {canWrite ? (
              <span role="status" aria-live="polite" data-save-status className="flex items-center gap-1 text-muted">
                {busy === "saving" ? <><Loader2 className="size-3 animate-spin" aria-hidden />Saving draft…</>
                  : deleted ? <span className="flex items-center gap-1 text-red-600 dark:text-red-400"><X className="size-3" aria-hidden />Deleted</span>
                  : conflict ? <span className="flex items-center gap-1 text-red-600 dark:text-red-400"><X className="size-3" aria-hidden />Changed elsewhere</span>
                    : draft.error ? <span className="flex items-center gap-1 text-red-600 dark:text-red-400"><X className="size-3" aria-hidden />Not saved</span>
                      : draft.unsaved ? (unfinished && !draft.dirty && draft.slug === server.slug ? "Unfinished items not saved" : "Unsaved changes")
                        : <><Check className="size-3" aria-hidden />{unpublished ? "Draft saved · not published" : "Published"}</>}
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {url ? <a href={url} target="_blank" rel="noreferrer" className={cn(buttonVariants({ size: "xs", variant: "secondary" }), bigButton)}>View<ExternalLink className="size-3.5" aria-hidden /></a> : null}
            {canWrite && !deleted ? (
              <>
                {isLive && (unpublished || draft.unsaved) && !conflict ? <Button id={DISCARD_ID} type="button" size="xs" variant="ghost" onClick={() => ask("discard")}><Undo2 />Discard changes</Button> : null}
                <Button type="button" size="xs" variant="secondary" disabled={!(draft.dirty || draft.slug !== server.slug) || conflict || busy !== null} onClick={() => void draft.save().then((ok) => ok && toast.success(unfinished ? "Draft saved, except what isn’t finished." : "Draft saved."))}>Save draft</Button>
                <Button id={PUBLISH_ID} type="button" size="xs" disabled={!unpublished || Boolean(problem) || conflict || busy === "publishing"} aria-describedby={problem ? "page-editor-problem" : undefined} onClick={() => ask("publish")}>
                  {busy === "publishing" ? <Loader2 className="animate-spin" /> : <Rocket />}Publish
                </Button>
              </>
            ) : null}
          </div>
        </div>
        {canWrite && !deleted && problem ? <p id="page-editor-problem" className="mt-1 text-xs text-amber-700 sm:text-right dark:text-amber-300">{problem}</p> : null}
      </div>

      <div className="mb-3 space-y-2 empty:hidden">
        {deleted ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            <span className="min-w-0">This page was deleted. Your text is still on screen, so you can copy it.</span>
            <Link href={PAGES_PATH} className={cn(buttonVariants({ size: "xs", variant: "secondary" }), bigButton)}>Go to Pages</Link>
          </div>
        ) : conflict ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            <span>Someone else changed this page. Reload to see their version (your unsaved edits here will be replaced).</span>
            <RetryButton size="xs" variant="secondary" label="Reload" retry={reload} />
          </div>
        ) : draft.error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            <span className="min-w-0 [overflow-wrap:anywhere]">Your latest edits are not saved yet. {draft.error}</span>
            <RetryButton size="xs" variant="secondary" retry={saveRetry} />
          </div>
        ) : null}
        {unfinished && !deleted ? <p role="status" className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">{unfinished}</p> : null}
        {roleFailed || (roleLoading && roleRetry.retrying) ? <Notice retry={roleRetry}>Could not check whether you can change pages.</Notice>
          : !roleLoading && !canWrite ? <p className="rounded-lg bg-surface-soft px-3 py-2 text-xs text-muted">You can look at this page. Ask an owner, admin or manager to make changes.</p> : null}
      </div>

      <div className="grid w-full min-w-0 gap-5 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
        <div className={styles.editor}>
          <div id={TABS_ID} role="tablist" aria-label="Editor panels" className="flex scroll-mt-44 gap-1 overflow-x-auto rounded-lg border border-border bg-surface-soft p-1">
            {PANELS.map((item) => (
              <button key={item.id} id={`page-editor-tab-${item.id}`} type="button" role="tab" aria-selected={panel === item.id} aria-controls={PANEL_ID} onClick={() => setPanel(item.id)}
                className={cn("h-8 shrink-0 rounded-md px-3 text-xs font-medium focus-visible:outline-2 focus-visible:outline-brand", panel === item.id ? "bg-card text-ink shadow-sm" : "text-muted hover:text-ink")}>
                {item.label}
              </button>
            ))}
          </div>

          <div id={PANEL_ID} role="tabpanel" aria-labelledby={`page-editor-tab-${panel}`} tabIndex={-1} className="outline-none">
            {panel === "settings" ? (
              <fieldset disabled={!canWrite}>
                <PageSettingsForm draft={draft} storeName={store?.storeName ?? "Your store"} />
              </fieldset>
            ) : selected ? (
              <>
                <Button id={BACK_ID} type="button" size="xs" variant="ghost" className="-ml-2 mb-2" onClick={() => { setSelectedId(null); document.getElementById(PANEL_ID)?.focus({ preventScroll: true }); }}>← All sections</Button>
                <fieldset disabled={!canWrite}>
                  <SectionSettingsForm
                    key={`${revision}:${selected.id}`}
                    section={selected}
                    context="page"
                    uploadScope={server.id}
                    categories={editorCategories}
                    featuredIds={[]}
                    onFeatured={noop}
                    onSettings={(change) => draft.changeSection(revision, selected.id, change)}
                    onUploadImage={uploadSectionImage}
                  />
                </fieldset>
              </>
            ) : (
              <>
                {hint ? <p className="mb-3 flex gap-2 rounded-lg bg-surface-soft px-3 py-2 text-xs text-muted"><Lightbulb className="size-4 shrink-0" aria-hidden />{hint}</p> : null}
                <SectionList
                  sections={content.sections}
                  types={PAGE_SECTION_TYPES}
                  max={MAX_PAGE_SECTIONS}
                  title="Page sections"
                  intro={canWrite ? "Drag or use the arrows to reorder. Hidden sections stay saved." : "Open a section to see its settings."}
                  context="page"
                  canWrite={canWrite}
                  onChange={(sections) => draft.setContent({ sections })}
                  onSelect={(id) => { sectionOpened.current = true; setSelectedId(id); }}
                />
              </>
            )}
          </div>
        </div>

        <aside className="w-full min-w-0 space-y-2 lg:sticky lg:top-28 lg:self-start">
          {(facts.isError || factsRetry.retrying) && !facts.data && sectionsNeedFacts(content.sections) ? <Notice retry={factsRetry}>Your contact details and automatic answers could not be loaded, so they are missing from the preview.</Notice> : null}
          {deferredPreview && store ? (
            <StorefrontPreviewPane store={deferredPreview} published={store.published} label="Page preview" note="in your published design · customers see changes after you publish" onSelect={openFromPreview} selectedId={panel === "sections" ? selected?.id ?? null : null} />
          ) : storefront.isError || storeRetry.retrying ? (
            <Notice retry={storeRetry}>Could not load the preview. You can still edit the page.</Notice>
          ) : <Skeleton className="h-[min(72vh,760px)] w-full" />}
        </aside>
      </div>

      <Dialog open={asking !== null} onOpenChange={(isOpen) => !isOpen && busy !== "publishing" && busy !== "discarding" && setAsking(null)}>
        <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); focusFirst(openedBy.current, HEADING_ID); }}>
          {asking === "discard" ? (
            <>
              <DialogHeader>
                <DialogTitle>Discard your changes?</DialogTitle>
                <DialogDescription>The page goes back to what customers see now. Changes you have not published are lost.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button type="button" variant="ghost" disabled={busy === "discarding"} onClick={() => setAsking(null)}>Keep editing</Button>
                <Button type="button" className="bg-red-600 hover:bg-red-700" disabled={busy === "discarding"} onClick={() => void doDiscard()}>{busy === "discarding" ? <Loader2 className="animate-spin" /> : null}Discard changes</Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle className="[overflow-wrap:anywhere]">Publish “{title}”?</DialogTitle>
                <DialogDescription className="[overflow-wrap:anywhere]">
                  {isLive ? "Customers will see your changes right away."
                    : server.slugLocked ? `The page goes back on your store at ${pagePath(draft.slug)}.`
                      : `Customers can open it at ${pagePath(draft.slug)}. You can’t change this address after publishing.`}
                </DialogDescription>
              </DialogHeader>
              {unfinished ? <p className="rounded-md bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 dark:text-amber-200">{unfinished}</p> : null}
              {store && !store.published ? <p className="rounded-md bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 dark:text-amber-200">Your store is hidden, so customers won’t see the page until you turn on Store visible in Settings.</p> : null}
              <DialogFooter>
                <Button type="button" variant="ghost" disabled={busy === "publishing"} onClick={() => setAsking(null)}>Cancel</Button>
                <Button type="button" disabled={busy === "publishing"} onClick={() => void doPublish()}>{busy === "publishing" ? <Loader2 className="animate-spin" /> : <Rocket />}Publish</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PageSettingsForm({ draft, storeName }: { draft: ReturnType<typeof usePageDraft>; storeName: string }) {
  const { content, slug, slugTaken, server, setContent } = draft;
  const fallback = pageSeo({ ...content, title: content.title.trim() || "Page title", seoTitle: "", seoDescription: "" }, { storeName, logoUrl: null });
  return (
    <div className="grid min-w-0 gap-4">
      <TextField id="page-title" label="Title" value={content.title} max={PAGE_TEXT_LIMITS.title} placeholder="Diwali sale" onChange={draft.setTitle} />
      <div className="min-w-0">
        <Label htmlFor="page-address">Address</Label>
        <Input id="page-address" className="mt-1 min-w-0 read-only:bg-surface-soft" value={slug} maxLength={60} readOnly={server.slugLocked} autoCapitalize="none" autoCorrect="off" spellCheck={false}
          aria-invalid={slugTaken || undefined} aria-describedby={slugTaken ? "page-address-error page-address-hint" : "page-address-hint"}
          onChange={(event) => draft.setSlug(event.target.value)} onBlur={draft.settleSlug} />
        {slugTaken ? <p id="page-address-error" role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">Another page already uses that address.</p> : null}
        <p id="page-address-hint" className="mt-1 text-xs text-muted [overflow-wrap:anywhere]">
          {server.slugLocked ? `Customers open ${pagePath(slug)}. The address can’t change because the page has been published, so links you shared keep working.`
            : `Customers will open ${pagePath(slug)}. Use lowercase letters, numbers and hyphens. You can’t change it after the page is published.`}
        </p>
      </div>
      <TextField id="page-seo-title" label="Google title" value={content.seoTitle} max={PAGE_TEXT_LIMITS.seoTitle} placeholder={fallback.title} hint="Leave empty to use the title shown in grey." onChange={(seoTitle) => setContent({ seoTitle })} />
      <div className="min-w-0">
        <AreaField id="page-seo-description" label="Google description" value={content.seoDescription} max={PAGE_TEXT_LIMITS.seoDescription} placeholder={fallback.description} onChange={(seoDescription) => setContent({ seoDescription })} />
        <p className="mt-1 text-xs text-muted">Leave empty to use the first text on the page.</p>
      </div>
      <div className="min-w-0">
        <SwitchRow label="Show in footer" hint="Adds a link under Pages in your store footer." checked={content.showInFooter} onChange={(showInFooter) => setContent({ showInFooter })} />
        <SwitchRow label="Hide from search engines" hint="Google won’t list the page. People with the link can still open it." checked={content.noindex} onChange={(noindex) => setContent({ noindex })} />
      </div>
    </div>
  );
}
