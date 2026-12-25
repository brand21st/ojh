"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Eye, Loader2, RotateCcw, Rows3, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { hiddenSections } from "@/components/storefront/section-content";
import { api } from "@/lib/hooks/use-api";
import { layoutTokensSchema, SECTION_LABELS, type LayoutSection, type StoreLayout } from "@/modules/storefront/layout/schema";
import { completeTestimonials } from "@/modules/storefront/layout/premium";
import {
  applyLayoutPreset,
  isLayoutRecommended,
  LAYOUT_GOAL_LABELS,
  recommendLayouts,
  type LayoutGoal,
  type StoreLayoutPreset,
} from "@/modules/storefront/layout/layouts";
import { findTheme } from "@/modules/storefront/layout/themes";
import { buildStorefrontPreview, STORE_PREVIEW_PAGE_SIZE, type PreviewBundle, type PreviewCategory } from "@/modules/storefront/preview";
import type { Paginated, ProductRecord } from "@/types/api";
import { DeviceStage, GalleryCard, galleryStyles, LookChange, PillFilter, StatusBadge } from "./gallery-ui";
import { LayoutWireframe } from "./layout-wireframe";
import { RetryButton, StorefrontPreviewPane, useRetry, type PreviewMode } from "./parts";
import { useBuilderMutations, useCanEditStore, useStoreBuilder, useStorefront } from "./use-store-builder";

const DEFAULT_TOKENS = layoutTokensSchema.parse({});

/** Sections this layout adds that the merchant still has to fill in. */
export function sectionsToFill(draft: StoreLayout | null, layout: StoreLayoutPreset) {
  const next = applyLayoutPreset(draft, layout);
  return layout.needsContent.filter((type) => {
    const section = next.sections.find((s) => s.type === type && s.visible);
    if (!section) return false;
    const before = draft?.sections.find((s) => s.id === section.id);
    const settings = (before ?? section).settings as Record<string, unknown>;
    if (type === "testimonials") return !completeTestimonials((settings as LayoutSection<"testimonials">["settings"]).items).length;
    if (type === "video_shopping") return !(settings.videos as unknown[] | undefined)?.length;
    if (type === "rich_text") return !settings.body;
    if (type === "promo_banner") return !settings.body && !settings.ctaHref;
    return !before;
  });
}

/** What the apply window says beside a section of a premium layout that shoppers would not see yet. */
const HIDDEN_LABELS = { photos: "Add photos after", other: "Fill in after" };

/** Hero styles that show the store's live covers. */
const COVER_STYLES: Array<LayoutSection<"hero">["settings"]["style"]> = ["covers", "split", "statement"];
export const showsCovers = ({ sections }: StoreLayout) => sections.some((section) => section.visible && section.type === "hero" && COVER_STYLES.includes((section as LayoutSection<"hero">).settings.style));

const GOALS = Object.keys(LAYOUT_GOAL_LABELS) as LayoutGoal[];

/** Whether a premium layout brings its colours and fonts. `explained` is the fuller form for the apply window. */
function LookOptions({ look, onLook, keepBrandColors, onKeepBrandColors, explained = false }: {
  look: boolean;
  onLook: (look: boolean) => void;
  keepBrandColors: boolean;
  onKeepBrandColors: (keep: boolean) => void;
  explained?: boolean;
}) {
  const options = [
    { label: "Use the matching colours and fonts", about: "Also sets corners, cards, header style and spacing.", checked: look, onChange: onLook, disabled: false },
    { label: "Keep my brand colours", about: "Keeps your accent and secondary colour instead of the matching ones.", checked: keepBrandColors, onChange: onKeepBrandColors, disabled: !look },
  ];
  return (
    <div className={explained ? "grid gap-2 text-sm" : "flex flex-wrap items-center gap-x-4 gap-y-2 text-xs"}>
      {options.map(({ label, about, checked, onChange, disabled }) => (
        <label key={label} className={explained ? galleryStyles.option : "flex items-center gap-2"}>
          {explained ? <span><span className="font-medium">{label}</span><span className="block text-xs text-muted">{about}</span></span> : null}
          <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={label} />
          {explained ? null : label}
        </label>
      ))}
    </div>
  );
}

export function LayoutGallery() {
  const router = useRouter();
  const { canWrite } = useCanEditStore();
  const storefront = useStorefront();
  const builder = useStoreBuilder();
  const storeRetry = useRetry(storefront.refetch);
  const { saveDraft } = useBuilderMutations();
  const [goal, setGoal] = useState<LayoutGoal | "all" | "premium">("all");
  const [previewing, setPreviewing] = useState<StoreLayoutPreset | null>(null);
  const [applying, setApplying] = useState<StoreLayoutPreset | null>(null);
  /** The matching colours and fonts of a premium layout. The preview and the apply window share both choices. */
  const [look, setLook] = useState(true);
  const [keepBrandColors, setKeepBrandColors] = useState(false);
  /** What had the keyboard when a window opened. Without a trigger, a dialog gives the focus back to nothing. */
  const previewOpener = useRef<Element | null>(null);
  const applyOpener = useRef<Element | null>(null);
  const [previewMode, setPreviewMode] = useState<PreviewMode>("desktop");
  const chosen = applying ?? previewing;
  const needsStore = Boolean(previewing || applying?.premium);
  const categories = useQuery({ queryKey: ["product-categories"], enabled: needsStore, queryFn: () => api<PreviewCategory[]>("/api/v1/inventory/categories") });
  const products = useQuery({
    queryKey: ["products", "storefront-preview"],
    enabled: needsStore,
    queryFn: () => api<Paginated<ProductRecord>>(`/api/v1/products?page=1&pageSize=${STORE_PREVIEW_PAGE_SIZE}&active=true&storeVisible=true`),
  });
  const bundles = useQuery({ queryKey: ["inventory-bundles"], enabled: needsStore, retry: false, queryFn: () => api<PreviewBundle[]>("/api/v1/inventory/bundles") });

  const category = builder.data?.businessCategory ?? null;
  const tokens = builder.data?.draft.layout.tokens ?? DEFAULT_TOKENS;
  const draftLayoutId = builder.data?.draftUpdatedAt ? builder.data.draft.layout.layoutId : "";
  const liveLayoutId = builder.data?.publishedLayout?.layoutId ?? "";
  const storeName = storefront.data?.storeName ?? "Your store";
  const allLayouts = useMemo(() => {
    const ordered = recommendLayouts(category);
    return [...ordered.filter((layout) => layout.premium), ...ordered.filter((layout) => !layout.premium)];
  }, [category]);
  const layouts = useMemo(() => allLayouts.filter((layout) => goal === "all" || (goal === "premium" ? layout.premium : layout.goal === goal)), [allLayouts, goal]);

  /** The draft with the chosen layout: what the preview shows, the apply window describes and Apply saves. */
  const design = useMemo(
    () => (chosen && builder.data ? applyLayoutPreset(builder.data.draft.layout, chosen, { look, keepBrandColors }) : null),
    [builder.data, chosen, keepBrandColors, look]
  );
  const preview = useMemo(() => {
    if (!design || !storefront.data || !builder.data) return null;
    return buildStorefrontPreview({
      settings: storefront.data,
      products: products.data?.items ?? [],
      productTotal: products.data?.total,
      categories: categories.data ?? [],
      bundles: bundles.data ?? [],
      drafts: { layout: design, footer: builder.data.draft.footer, featuredProductIds: builder.data.draft.featuredProductIds },
    });
  }, [builder.data, bundles.data, categories.data, design, products.data, storefront.data]);

  function openPreview(layout: StoreLayoutPreset) {
    setLook(true);
    setKeepBrandColors(false);
    previewOpener.current = document.activeElement;
    setPreviewing(layout);
  }
  /** From the preview, the choices made there stay. */
  function openApply(layout: StoreLayoutPreset) {
    if (!previewing) {
      setLook(true);
      setKeepBrandColors(false);
    }
    applyOpener.current = document.activeElement;
    setApplying(layout);
  }
  function giveBack(event: Event, opener: Element | null) {
    event.preventDefault();
    if (opener instanceof HTMLElement) opener.focus();
  }

  async function apply(layout: StoreLayoutPreset) {
    if (!builder.data || !design) return;
    try {
      await saveDraft.mutateAsync({ ...builder.data.draft, layout: design, expectedDraftUpdatedAt: builder.data.draftUpdatedAt });
      toast.success(`${layout.name} layout added to your draft. Fill in the sections, then publish.`);
      setApplying(null);
      setPreviewing(null);
      router.push("/dashboard/store-builder/customize");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not apply the layout.");
    }
  }

  if (builder.isError) {
    return <div className="rounded-xl border border-border bg-card p-6 text-center text-sm">Could not load layouts. <Button size="xs" variant="ghost" onClick={() => void builder.refetch()}>Retry</Button></div>;
  }

  const storeRead = storefront.isSuccess && products.isSuccess && categories.isSuccess;
  /** Said beside a section of the layout, by section id. */
  const notes = new Map<string, string>();
  if (applying?.premium && preview && storeRead) {
    for (const [id, missing] of hiddenSections(preview)) notes.set(id, HIDDEN_LABELS[missing]);
  } else if (applying && design && !applying.premium) {
    const fill = sectionsToFill(builder.data?.draft.layout ?? null, applying);
    for (const section of design.sections) if (section.visible && fill.includes(section.type)) notes.set(section.id, "Fill in after");
  }
  const hiddenStatus = storefront.isError
    ? "Your store settings could not be read, so we can’t tell which sections stay hidden or whether your live cover shows."
    : products.isError || categories.isError
    ? "Your products could not be read, so sections that need photos are not marked."
    : !storeRead ? "Checking which sections need photos…" : notes.size ? "Marked sections stay hidden from customers until you fill them in." : "";

  const lookSentence = !look
    ? "Your colours and fonts stay the same."
    : keepBrandColors ? "Your fonts change to match. Your brand colours stay." : "Your colours and fonts change to match.";

  const goalItems = [
    { value: "all" as const, label: "All layouts", count: allLayouts.length },
    { value: "premium" as const, label: "Premium", count: allLayouts.filter((layout) => layout.premium).length },
    ...GOALS.map((item) => ({ value: item, label: LAYOUT_GOAL_LABELS[item], count: allLayouts.filter((layout) => layout.goal === item).length })).filter((item) => item.count > 0),
  ];

  return (
    <div className="space-y-4">
      <PillFilter id="layout-goal" label="Filter layouts" value={goal} onChange={setGoal} items={goalItems} />

      <section aria-labelledby="layout-gallery">
        <h2 id="layout-gallery" className="sr-only">Layouts</h2>
        {!builder.data ? (
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="aspect-[3/5] w-full rounded-2xl" />)}</div>
        ) : (
          <ul className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {layouts.map((layout, index) => {
              const recommended = isLayoutRecommended(layout, category);
              const inDraft = draftLayoutId === layout.id;
              const live = liveLayoutId === layout.id;
              return (
                <GalleryCard key={layout.id} index={index} beam={inDraft && !live}>
                  <DeviceStage
                    label={`Preview the ${layout.name} layout`}
                    onOpen={() => openPreview(layout)}
                    badges={<>
                      {live ? <StatusBadge tone="live">Live</StatusBadge> : null}
                      {inDraft && !live ? <StatusBadge tone="draft">In your draft</StatusBadge> : null}
                      {recommended ? <StatusBadge tone="recommended"><Sparkles className="size-3" aria-hidden />Recommended</StatusBadge> : null}
                    </>}
                  >
                    <LayoutWireframe layout={layout} tokens={layout.look ? findTheme(layout.look).tokens : tokens} storeName={storeName} />
                  </DeviceStage>
                  <div className="flex flex-1 flex-col gap-2 p-4">
                    <div className="flex items-baseline justify-between gap-3">
                      <h3 className="text-[15px] font-semibold tracking-tight text-ink">{layout.name}</h3>
                      <span className="shrink-0 rounded-full bg-surface-soft px-2 py-0.5 text-[11px] font-medium text-muted">{LAYOUT_GOAL_LABELS[layout.goal]}</span>
                    </div>
                    <p className="text-xs font-medium text-ink/80">{layout.tagline}</p>
                    <p className="line-clamp-4 text-[13px] leading-relaxed text-muted">{layout.description}</p>
                    <p className="mt-auto pt-1 text-xs text-muted"><Rows3 aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />{layout.blocks.length} sections</p>
                  </div>
                  <div className="flex items-center gap-2 border-t border-border px-4 py-3">
                    <Button type="button" size="sm" variant="ghost" className="flex-1" onClick={() => openPreview(layout)}><Eye />Preview</Button>
                    {canWrite ? <Button type="button" size="sm" variant="secondary" className="flex-1" onClick={() => openApply(layout)}>{inDraft ? <><RotateCcw />Reapply</> : "Apply"}</Button> : null}
                  </div>
                </GalleryCard>
              );
            })}
          </ul>
        )}
        {builder.data && !layouts.length ? <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted">No layouts for this goal. <button type="button" className="font-medium text-brand underline-offset-2 hover:underline" onClick={() => setGoal("all")}>Show all layouts</button></p> : null}
      </section>

      <Dialog open={Boolean(previewing)} onOpenChange={(open) => !open && setPreviewing(null)}>
        <DialogContent className="max-h-[95vh] w-[min(1100px,96vw)] max-w-none overflow-y-auto" onCloseAutoFocus={(event) => giveBack(event, previewOpener.current)}>
          <DialogHeader>
            <DialogTitle>{previewing?.name} layout preview</DialogTitle>
            <DialogDescription>{previewing?.premium ? "Your products and content" : "Your current theme, products and content"} arranged in this layout. Nothing is saved until you apply it.</DialogDescription>
          </DialogHeader>
          {previewing?.premium ? <LookOptions look={look} onLook={setLook} keepBrandColors={keepBrandColors} onKeepBrandColors={setKeepBrandColors} /> : null}
          {preview && storefront.data ? (
            <StorefrontPreviewPane key={`${previewing?.id}-${previewMode}`} store={preview} published initialMode={previewMode} label="Layout preview" note="desktop and mobile · orders can’t be placed here" />
          ) : storefront.isError || storeRetry.retrying ? (
            <div role="alert" className="grid h-[60vh] w-full place-content-center justify-items-center gap-3 rounded-xl border border-border p-6 text-center text-sm">
              <p>Could not load your store, so there is no preview. Check your connection and try again.</p>
              <RetryButton size="sm" variant="secondary" label="Try again" retry={storeRetry} />
            </div>
          ) : (
            <Skeleton className="h-[60vh] w-full" />
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setPreviewMode(previewMode === "desktop" ? "iphone" : "desktop")}>Start in {previewMode === "desktop" ? "mobile" : "desktop"} view</Button>
            {canWrite && previewing ? <Button type="button" onClick={() => openApply(previewing)}>Apply {previewing.name}</Button> : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(applying)} onOpenChange={(open) => !open && setApplying(null)}>
        <DialogContent onCloseAutoFocus={(event) => giveBack(event, applyOpener.current)}>
          <DialogHeader>
            <DialogTitle>Apply the {applying?.name} layout?</DialogTitle>
            <DialogDescription>
              {applying?.premium
                ? `Your home page sections are rearranged in your draft, with lively motion. ${lookSentence} Customers keep seeing your current store until you publish.`
                : "Your home page sections are rearranged in your draft. Your theme, colours and fonts stay the same, and customers keep seeing your current store until you publish."} Nothing you wrote is deleted: sections this layout doesn’t use are kept, hidden.
            </DialogDescription>
          </DialogHeader>
          {applying?.premium && design ? (
            <>
              <LookOptions look={look} onLook={setLook} keepBrandColors={keepBrandColors} onKeepBrandColors={setKeepBrandColors} explained />
              <LookChange current={tokens} next={design.tokens} />
              {preview?.slides.length && !showsCovers(design) ? <p className="text-[13px] text-ink">Your live cover won’t show in this layout.</p> : null}
            </>
          ) : null}
          {applying && design ? (
            <div className="rounded-xl border border-border bg-surface-soft/60 p-3">
              <p className="text-xs font-medium text-ink">Your home page, top to bottom</p>
              <ol className="mt-2 grid gap-1">
                {design.sections.filter((section) => section.visible).map((section, index) => {
                  const note = notes.get(section.id);
                  return (
                    <li key={section.id} className="flex items-center gap-2.5 rounded-lg bg-card px-2.5 py-1.5 text-[13px] ring-1 ring-border">
                      <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-soft text-[11px] font-semibold tabular-nums text-muted">{index + 1}</span>
                      <span className="min-w-0 flex-1 truncate">{SECTION_LABELS[section.type].label}</span>
                      {note ? <span className="shrink-0 text-[11px] font-medium text-amber-700 dark:text-amber-400">{note}</span> : null}
                    </li>
                  );
                })}
              </ol>
              {applying.premium ? <p role="status" className="mt-2 text-xs text-muted empty:hidden">{hiddenStatus}</p> : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setApplying(null)}>Cancel</Button>
            <Button type="button" disabled={saveDraft.isPending || !design} onClick={() => applying && void apply(applying)}>
              {saveDraft.isPending ? <Loader2 className="animate-spin" /> : null}Apply to draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
