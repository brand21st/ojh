"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { flushSync } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  History,
  Loader2,
  Palette,
  Rocket,
  Undo2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import { MAX_SECTIONS, SECTION_TYPES } from "@/modules/storefront/layout/schema";
import { findTheme } from "@/modules/storefront/layout/themes";
import { buildStorefrontPreview, STORE_PREVIEW_PAGE_SIZE, type PreviewBundle, type PreviewCategory, type PreviewTarget } from "@/modules/storefront/preview";
import type { StoreBuilderState } from "@/modules/storefront/builder";
import type { Paginated, ProductRecord } from "@/types/api";
import { StorefrontFooterForm } from "./storefront-footer-form";
import { StoreFactsNotice } from "./pages-panel";
import { RetryButton, showOpened, StorefrontPreviewPane, usePreviewPlay, useRetry } from "./parts";
import { HeaderForm, ProductPageForm, SectionSettingsForm, ThemeTokensForm, WhatsAppButtonForm } from "./section-editors";
import { MotionControl } from "./motion-control";
import { SectionList } from "./section-list";
import { VersionHistoryDialog } from "./version-history";
import styles from "./store-builder.module.css";
import { uploadSectionImage, useCanEditStore, useIsDraftChanging, useStoreBuilder, useStorefront, type Storefront } from "./use-store-builder";
import { useStoreDraft } from "./use-store-draft";
import { useStoreFacts } from "./use-store-pages";

type Panel = "sections" | "theme" | "header" | "product" | "footer" | "whatsapp";
const PANELS: Array<{ id: Panel; label: string }> = [
  { id: "sections", label: "Sections" },
  { id: "theme", label: "Theme" },
  { id: "header", label: "Header" },
  { id: "product", label: "Product page" },
  { id: "footer", label: "Footer" },
  { id: "whatsapp", label: "WhatsApp" },
];
const TABS_ID = "customize-tabs";
const BACK_ID = "customize-back";

export function StoreCustomizer() {
  const storefront = useStorefront();
  const builder = useStoreBuilder();
  const changing = useIsDraftChanging();
  // Not while an editor that was just closed is still changing the draft. Once open, it stays: a later read that fails must not take unsaved edits with it.
  const [opened, setOpened] = useState(false);
  if (!opened && !changing && storefront.data && builder.data) setOpened(true);
  if (opened && storefront.data && builder.data) return <Customizer storefront={storefront.data} builder={builder.data} refetch={builder.refetch} />;
  if (storefront.isError || builder.isError) {
    const error = storefront.error ?? builder.error;
    return (
      <div className="rounded-2xl border border-border bg-card p-6 text-center">
        <AlertTriangle className="mx-auto size-6 text-amber-500" aria-hidden />
        <p className="mt-2 font-semibold">Could not load the store editor.</p>
        <p className="mt-1 text-xs text-muted">{error instanceof Error ? error.message : "Please try again."}</p>
        <Button className="mt-3" size="sm" onClick={() => { void storefront.refetch(); void builder.refetch(); }}>Retry</Button>
      </div>
    );
  }
  return (
    <div role="status" aria-label="Loading store editor" className="grid gap-5 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
      <div className="space-y-3"><Skeleton className="h-10 w-full" /><Skeleton className="h-64 w-full" /><Skeleton className="h-40 w-full" /></div>
      <Skeleton className="h-[min(72vh,760px)] w-full" />
    </div>
  );
}

function Customizer({ storefront, builder, refetch }: { storefront: Storefront; builder: StoreBuilderState; refetch: ReturnType<typeof useStoreBuilder>["refetch"] }) {
  const { canWrite } = useCanEditStore();
  const store = useStoreDraft(builder, { canWrite, refetch });
  const { draft, server, busy, conflict, dirty, unfinished, revision, setLayout } = store;
  const categories = useQuery({ queryKey: ["product-categories"], queryFn: () => api<PreviewCategory[]>("/api/v1/inventory/categories") });
  const products = useQuery({
    queryKey: ["products", "storefront-preview"],
    queryFn: () => api<Paginated<ProductRecord>>(`/api/v1/products?page=1&pageSize=${STORE_PREVIEW_PAGE_SIZE}&active=true&storeVisible=true`),
  });
  const bundles = useQuery({ queryKey: ["inventory-bundles"], retry: false, queryFn: () => api<PreviewBundle[]>("/api/v1/inventory/bundles") });
  const facts = useStoreFacts();

  const [panel, setPanel] = useState<Panel>("sections");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  /** Pressed and not finished. It can first have to wait for a save. */
  const [acting, setActing] = useState<"publish" | "discard" | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const saveRetry = useRetry(store.save);
  const reload = useRetry(async () => {
    const { problem } = await store.reload();
    if (problem) toast.error(problem);
  });

  const preview = useMemo(
    () =>
      buildStorefrontPreview({
        settings: storefront,
        products: products.data?.items ?? [],
        productTotal: products.data?.total,
        categories: categories.data ?? [],
        bundles: bundles.data ?? [],
        drafts: { layout: draft.layout, footer: draft.footer, featuredProductIds: draft.featuredProductIds },
        facts: facts.data,
      }),
    [bundles.data, categories.data, draft, facts.data, products.data, storefront]
  );
  const deferredPreview = useDeferredValue(preview);
  const { playRequest, play } = usePreviewPlay(deferredPreview === preview);
  const previewPane = useRef<HTMLElement>(null);
  const sectionOpened = useRef(false);
  useEffect(() => {
    // The row or window that was used is gone, so the keyboard moves into the section.
    if (sectionOpened.current) showOpened(TABS_ID, BACK_ID);
    sectionOpened.current = false;
  }, [selectedId]);

  const sections = draft.layout.sections;
  const selected = sections.find((section) => section.id === selectedId) ?? null;
  const theme = findTheme(draft.layout.themeId);
  const editorCategories = (categories.data ?? []).filter((c) => c.active).map((c) => ({ id: c.id, name: c.name }));
  const unpublished = server.hasUnpublishedChanges || dirty;
  const switchingToBuilder = !server.publishedLayout;

  function openFromPreview(target: PreviewTarget) {
    if (target.area === "section" && !sections.some((section) => section.id === target.id)) return;
    flushSync(() => {
      setPanel(target.area === "section" ? "sections" : target.area);
      if (target.area === "section") setSelectedId(target.id);
    });
    showOpened(TABS_ID, target.area === "section" ? BACK_ID : undefined);
  }
  function replay() {
    // On a phone the preview is below the settings.
    const pane = previewPane.current;
    if (pane && pane.getBoundingClientRect().top > window.innerHeight / 2) pane.scrollIntoView({ block: "start" });
    play(null);
  }
  async function doPublish() {
    setActing("publish");
    const { ok, problem } = await store.publish().finally(() => setActing(null));
    // What went wrong with a save is shown behind the dialog.
    setConfirmPublish(false);
    if (ok) toast.success(unfinished ? "Published, except what isn’t finished." : "Published. Your store is updated.");
    else if (problem) toast.error(problem);
  }
  async function doDiscard() {
    setActing("discard");
    const { ok, problem } = await store.discard().finally(() => setActing(null));
    if (!ok) return toast.error(problem);
    setSelectedId(null);
    setConfirmDiscard(false);
    toast.success("Draft discarded.");
  }
  async function restoreVersion(versionId: string) {
    const { ok, problem } = await store.restore(versionId);
    if (ok) {
      setSelectedId(null);
      setHistoryOpen(false);
    }
    return problem;
  }

  return (
    <div className="w-full min-w-0">
      {/* Sticky action bar: draft status, history, discard, publish. Everything that sticks stops under the dashboard's top bar, which is 3.5rem high. */}
      <div className="sticky top-14 z-20 -mx-1 mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background/95 px-1 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-surface-soft px-2 py-1 font-medium"><Palette className="size-3.5" aria-hidden />{theme.name}</span>
          <span role="status" aria-live="polite" className="flex items-center gap-1 text-muted">
            {busy === "saving" ? <><Loader2 className="size-3 animate-spin" />Saving draft…</>
              : conflict ? <span className="flex items-center gap-1 text-red-600"><X className="size-3" />Changed elsewhere</span>
                : store.error ? <span className="flex items-center gap-1 text-red-600"><X className="size-3" />Not saved</span>
                  : dirty ? <>Unsaved changes</>
                    : unfinished ? <>Unfinished items not saved</>
                      : unpublished ? <><Check className="size-3" />Draft saved · not published</>
                        : <><Check className="size-3" />Published</>}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="xs" variant="ghost" onClick={() => setHistoryOpen(true)}><History />History</Button>
          {canWrite && ((unpublished && server.draftUpdatedAt) || unfinished) ? (
            <Button type="button" size="xs" variant="ghost" onClick={() => setConfirmDiscard(true)}><Undo2 />Discard</Button>
          ) : null}
          {canWrite ? (
            <Button type="button" size="xs" variant="secondary" disabled={!dirty || conflict || busy !== null} onClick={() => void store.save().then((ok) => ok && toast.success(unfinished ? "Draft saved, except what isn’t finished." : "Draft saved."))}>Save draft</Button>
          ) : null}
          {canWrite ? (
            <Button type="button" size="xs" disabled={!unpublished || acting !== null || conflict} onClick={() => setConfirmPublish(true)}>
              {acting === "publish" ? <Loader2 className="animate-spin" /> : <Rocket />}Publish
            </Button>
          ) : null}
        </div>
      </div>

      {conflict ? (
        <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          <span>Someone else changed this draft. Reload to see their version (your unsaved edits here will be replaced).</span>
          <RetryButton size="xs" variant="secondary" label="Reload draft" retry={reload} />
        </div>
      ) : store.error ? (
        <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          <span className="min-w-0 [overflow-wrap:anywhere]">Your latest edits are not saved yet. {store.error}</span>
          <RetryButton size="xs" variant="secondary" label="Try again" retry={saveRetry} />
        </div>
      ) : null}
      {unfinished ? <p role="status" className="mb-3 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">{unfinished}</p> : null}
      {!canWrite ? <p className="mb-3 rounded-lg bg-surface-soft px-3 py-2 text-xs text-muted">You can view the store design. Ask an owner, admin or manager to make changes.</p> : null}

      <div className="grid w-full min-w-0 gap-5 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
        <div className={styles.editor}>
          <div id={TABS_ID} role="tablist" aria-label="Editor panels" className="flex scroll-mt-44 gap-1 overflow-x-auto rounded-lg border border-border bg-surface-soft p-1">
            {PANELS.map((item) => (
              <button key={item.id} type="button" role="tab" aria-selected={panel === item.id} onClick={() => setPanel(item.id)}
                className={cn("h-8 shrink-0 rounded-md px-3 text-xs font-medium focus-visible:outline-2 focus-visible:outline-brand", panel === item.id ? "bg-card text-ink shadow-sm" : "text-muted hover:text-ink")}>
                {item.label}
              </button>
            ))}
          </div>

          {/* Outside the fieldset, so people who can only look can go back too. */}
          {panel === "sections" && selected ? <Button id={BACK_ID} type="button" size="xs" variant="ghost" className="-ml-2 -mb-2 mt-5" onClick={() => setSelectedId(null)}>← All sections</Button> : null}
          {/* A new draft starts new forms. */}
          <fieldset key={revision} disabled={!canWrite} className="mt-1">
            {panel === "sections" ? (
              <section aria-labelledby="sections-title">
                {selected ? (
                  <div>
                    <SectionSettingsForm
                      key={selected.id}
                      section={selected}
                      categories={editorCategories}
                      featuredIds={draft.featuredProductIds}
                      featuredKnown={storefront.featuredProducts}
                      onSettings={(change) => store.changeSection(revision, selected.id, change)}
                      onFeatured={(featuredProductIds) => store.edit((now) => ({ ...now, featuredProductIds }))}
                      onUploadImage={uploadSectionImage}
                    />
                  </div>
                ) : (
                  <SectionList
                    sections={sections}
                    types={SECTION_TYPES}
                    max={MAX_SECTIONS}
                    title="Home page sections"
                    intro={<>Drag or use the arrows to reorder. Hidden sections stay saved. Or start from a <Link href="/dashboard/store-builder/themes?tab=layouts" className="font-medium text-brand underline-offset-2 hover:underline">ready-made layout</Link>.</>}
                    canWrite={canWrite}
                    onChange={(next) => setLayout({ sections: next })}
                    onSelect={(id) => { sectionOpened.current = true; setSelectedId(id); }}
                    onRestyled={play}
                  />
                )}
              </section>
            ) : null}

            {panel === "theme" ? (
              <section aria-label="Theme">
                <MotionControl value={draft.layout.motion} onChange={(motion) => { setLayout({ motion }); if (motion !== "off") play(null); }} onPlay={replay} />
                <div className="mt-5 flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">{theme.name} theme</h3>
                    <p className="mt-1 text-xs text-muted">{theme.description}</p>
                  </div>
                  <Link href="/dashboard/store-builder/themes" className={cn(buttonVariants({ size: "xs", variant: "secondary" }), "shrink-0")}>Change theme</Link>
                </div>
                <div className="mt-4"><ThemeTokensForm tokens={draft.layout.tokens} onChange={(tokens) => setLayout({ tokens })} /></div>
              </section>
            ) : null}

            {panel === "header" ? (
              <section aria-label="Header and navigation">
                <HeaderForm header={draft.layout.header} sections={sections} categories={editorCategories} pages={storefront.pageLinks} onChange={(header) => setLayout({ header })} />
                <p className="mt-3 text-xs text-muted">Store name and logo are in <Link href="/dashboard/store-builder/settings" className="text-brand underline">Settings</Link> and update right away.</p>
              </section>
            ) : null}

            {panel === "product" ? (
              <section aria-label="Product page">
                <ProductPageForm value={draft.layout.productPage} onChange={(productPage) => setLayout({ productPage })} />
                <p className="mt-3 text-xs text-muted">Open any product in the preview to see it.</p>
              </section>
            ) : null}

            {panel === "footer" ? (
              <section aria-label="Footer">
                <StorefrontFooterForm value={draft.footer} disabled={!canWrite} onChange={(footer) => store.edit((now) => ({ ...now, footer }))} onCommit={(footer) => store.edit((now) => ({ ...now, footer }))} />
              </section>
            ) : null}

            {panel === "whatsapp" ? (
              <section aria-label="WhatsApp button">
                <WhatsAppButtonForm value={draft.layout.whatsappButton} phone={storefront.whatsappPhone} onChange={(whatsappButton) => setLayout({ whatsappButton })} />
              </section>
            ) : null}
          </fieldset>
        </div>

        <aside ref={previewPane} className="w-full min-w-0 scroll-mt-32 space-y-2 lg:sticky lg:top-28 lg:self-start">
          <StoreFactsNotice facts={facts} sections={sections} />
          <StorefrontPreviewPane store={deferredPreview} published={storefront.published} label="Draft preview" note="your draft · customers see it after you publish" onSelect={openFromPreview} selectedId={panel === "sections" ? selected?.id ?? null : null} playRequest={playRequest} />
        </aside>
      </div>

      <Dialog open={confirmPublish} onOpenChange={(isOpen) => acting === null && setConfirmPublish(isOpen)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Publish your store design?</DialogTitle>
            <DialogDescription>
              Customers will see the <span className="font-medium text-ink">{theme.name}</span> theme with {sections.filter((s) => s.visible).length} visible sections, your footer and {draft.featuredProductIds.length} featured products.
              {switchingToBuilder ? " Your store switches from the classic layout to this design. You can switch back from Settings at any time." : " The current live version is kept in History so you can restore it."}
            </DialogDescription>
          </DialogHeader>
          {!storefront.published ? <p className="rounded-md bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 dark:text-amber-200">Your store is hidden, so customers won’t see it until you turn on Store visible in Settings.</p> : null}
          {unfinished ? <p className="rounded-md bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 dark:text-amber-200">{unfinished}</p> : null}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={acting !== null} onClick={() => setConfirmPublish(false)}>Cancel</Button>
            <Button type="button" disabled={acting !== null} onClick={() => void doPublish()}>{acting === "publish" ? <Loader2 className="animate-spin" /> : <Rocket />}Publish</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmDiscard} onOpenChange={(isOpen) => acting === null && setConfirmDiscard(isOpen)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Discard draft changes?</DialogTitle>
            <DialogDescription>The editor goes back to what customers see now. Published versions in History are not affected.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={acting !== null} onClick={() => setConfirmDiscard(false)}>Keep editing</Button>
            <Button type="button" className="bg-red-600 hover:bg-red-700" disabled={acting !== null} onClick={() => void doDiscard()}>{acting === "discard" ? <Loader2 className="animate-spin" /> : null}Discard draft</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <VersionHistoryDialog open={historyOpen} onOpenChange={setHistoryOpen} canWrite={canWrite} onRestore={restoreVersion} />
    </div>
  );
}
