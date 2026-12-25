"use client";

import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Eye, Loader2, RotateCcw, Rows3, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/hooks/use-api";
import { layoutTokensSchema, SECTION_LABELS, type LayoutSection, type LayoutTokens, type StoreLayout } from "@/modules/storefront/layout/schema";
import { completeTestimonials } from "@/modules/storefront/layout/premium";
import {
  applyLayoutPreset,
  isLayoutRecommended,
  LAYOUT_GOAL_LABELS,
  recommendLayouts,
  type LayoutBlock,
  type LayoutGoal,
  type StoreLayoutPreset,
} from "@/modules/storefront/layout/layouts";
import { buildStorefrontPreview, STORE_PREVIEW_PAGE_SIZE, type PreviewBundle, type PreviewCategory } from "@/modules/storefront/preview";
import type { Paginated, ProductRecord } from "@/types/api";
import { DeviceStage, GalleryCard, PillFilter, StatusBadge } from "./gallery-ui";
import { StorefrontPreviewPane, type PreviewMode } from "./parts";
import { cardStyle, FONT_STACK, RADIUS } from "./theme-tokens";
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

/** One wireframe row per block, drawn in the store's current theme tokens. */
function WireBlock({ block, tokens }: { block: LayoutBlock; tokens: LayoutTokens }) {
  const radius = RADIUS[tokens.radius];
  const soft = (pct: number): CSSProperties => ({ background: `color-mix(in srgb, ${tokens.accent} ${pct}%, #e4e4e7)`, borderRadius: radius });
  const line = (width: string, opacity = 0.2) => <span className="block h-1 rounded-sm" style={{ width, background: tokens.ink, opacity }} />;
  const heading = line("38%", 0.45);
  const products = (count: number) => (
    <div className="grid grid-cols-4 gap-1">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="p-0.5" style={{ ...cardStyle(tokens.card), borderRadius: radius }}>
          <div className="aspect-square" style={soft(10 + (i % 4) * 5)} />
          <span className="mt-0.5 block h-0.5 w-3/4 rounded-sm bg-black/20" />
        </div>
      ))}
    </div>
  );
  let body: ReactNode;
  switch (block.type) {
    case "hero":
      body =
        block.style === "profile" ? (
          <div className="flex items-center gap-2 border-b border-black/5 pb-1.5">
            <span className="size-9 shrink-0 rounded-full border-2 bg-white" style={{ borderColor: tokens.accent }} />
            <div className="flex-1 space-y-1">{line("45%", 0.6)}<div className="flex gap-2">{line("18%", 0.35)}{line("18%", 0.35)}</div>{line("70%", 0.15)}<span className="block h-2 w-8" style={{ background: tokens.accent, borderRadius: radius }} /></div>
          </div>
        ) : block.style === "split" ? (
          <div className="grid h-12 grid-cols-2 gap-1"><div style={soft(30)} /><div className="flex flex-col justify-center gap-1 pl-1">{line("80%", 0.6)}{line("55%")}<span className="h-2 w-8" style={{ background: tokens.accent, borderRadius: radius }} /></div></div>
        ) : block.style === "statement" ? (
          <div className="flex h-12 flex-col justify-end gap-1 p-1.5" style={{ ...soft(35), background: `linear-gradient(180deg, #a1a1aa, ${tokens.ink})` }}><span className="h-2 w-4/5 rounded-sm bg-white/90" /><span className="h-2 w-3/5 rounded-sm bg-white/90" /></div>
        ) : block.style === "intro" ? (
          <div className="flex h-10 flex-col items-center justify-center gap-1">{line("50%", 0.6)}{line("35%")}<span className="h-2 w-8" style={{ background: tokens.accent, borderRadius: radius }} /></div>
        ) : (
          <div className="flex h-11 flex-col justify-end gap-1 p-1.5" style={{ background: `linear-gradient(135deg, ${tokens.accent}, ${tokens.secondary})`, borderRadius: radius }}><span className="h-1.5 w-1/2 rounded-sm bg-white/90" /><span className="h-1 w-1/3 rounded-sm bg-white/60" /></div>
        );
      break;
    case "profile_tabs":
      body = <div className="grid grid-cols-4 border-y border-black/10">{[0, 1, 2, 3].map((i) => <span key={i} className="flex justify-center py-1" style={i === 0 ? { borderBottom: `1.5px solid ${tokens.ink}` } : undefined}><span className="size-1.5 rounded-sm" style={{ background: tokens.ink, opacity: i === 0 ? 0.7 : 0.25 }} /></span>)}</div>;
      break;
    case "featured_products":
    case "best_sellers":
      body = block.display === "grid"
        ? <div className="space-y-1">{heading}<div className="grid grid-cols-3 gap-1">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="aspect-square" style={soft(10 + (i % 3) * 6)} />)}</div></div>
        : <div className="space-y-1">{heading}{products(4)}</div>;
      break;
    case "trust_badges":
      body = <div className="grid grid-cols-3 gap-1">{[0, 1, 2].map((i) => <div key={i} className="flex items-center gap-0.5 rounded-sm bg-black/5 p-0.5"><span className="size-1.5 rounded-full" style={{ background: tokens.accent }} /><span className="h-0.5 flex-1 rounded-sm bg-black/20" /></div>)}</div>;
      break;
    case "category_grid":
      body = (
        <div className="space-y-1">
          {heading}
          {block.style === "round" ? (
            <div className="flex gap-1.5">{[0, 1, 2, 3, 4].map((i) => <span key={i} className="size-5 shrink-0 rounded-full" style={{ ...soft(15 + i * 6), borderRadius: "999px" }} />)}</div>
          ) : block.style === "rows" ? (
            [0, 1].map((r) => <div key={r} className="grid grid-cols-5 gap-1"><div className="col-span-1 aspect-[3/4]" style={soft(35)} />{[0, 1, 2, 3].map((i) => <div key={i} className="aspect-[3/4]" style={soft(10 + i * 4)} />)}</div>)
          ) : block.style === "photo" ? (
            <div className="grid grid-cols-3 gap-1">{[0, 1, 2].map((i) => <div key={i}><div className="aspect-[4/5]" style={soft(15 + i * 8)} /><span className="mt-0.5 block h-0.5 w-1/2 rounded-sm bg-black/30" /></div>)}</div>
          ) : block.style === "mosaic" ? (
            <div className="grid h-12 grid-cols-3 grid-rows-2 gap-1"><div className="col-span-2 row-span-2" style={soft(30)} /><div style={soft(15)} /><div style={soft(20)} /></div>
          ) : (
            <div className="grid grid-cols-4 gap-1">{[0, 1, 2, 3].map((i) => <div key={i} className="aspect-square" style={soft(12 + i * 5)} />)}</div>
          )}
        </div>
      );
      break;
    case "video_shopping":
      body = (
        <div className="space-y-1">
          {heading}
          {block.style === "reels" ? (
            <div className="grid grid-cols-4 gap-1">{[0, 1, 2, 3].map((i) => <div key={i} className="relative aspect-[9/16] bg-zinc-800" style={{ borderRadius: radius }}><span className="absolute inset-x-0.5 bottom-0.5 h-1.5 rounded-sm bg-white/80" /></div>)}</div>
          ) : (
            <div className="grid grid-cols-2 gap-1">{[0, 1].map((i) => <div key={i} className="aspect-video bg-zinc-800" style={{ borderRadius: radius }} />)}</div>
          )}
        </div>
      );
      break;
    case "promo_banner":
      body = <div className="flex h-7 items-center justify-between px-1.5" style={{ background: tokens.accent, borderRadius: radius }}><span className="h-1.5 w-1/2 rounded-sm bg-white/90" /><span className="h-2.5 w-6 bg-white" style={{ borderRadius: radius }} /></div>;
      break;
    case "countdown":
      body = <div className="flex h-8 items-center justify-between px-1.5" style={{ background: tokens.ink, borderRadius: radius }}><span className="h-1.5 w-1/3 rounded-sm bg-white/80" /><span className="flex gap-0.5">{[0, 1, 2].map((i) => <span key={i} className="size-3.5 rounded-sm bg-white/20" />)}</span></div>;
      break;
    case "testimonials":
      body = <div className="space-y-1">{heading}<div className="grid grid-cols-3 gap-1">{[0, 1, 2].map((i) => <div key={i} className="space-y-0.5 rounded-sm bg-black/5 p-1"><span className="block h-0.5 w-1/2 rounded-sm" style={{ background: tokens.accent }} />{line("90%", 0.15)}{line("70%", 0.15)}</div>)}</div></div>;
      break;
    case "rich_text":
      body = <div className="space-y-0.5 px-3 py-1">{heading}{line("100%", 0.15)}{line("92%", 0.15)}{line("70%", 0.15)}</div>;
      break;
    case "bundles":
      body = <div className="space-y-1">{heading}<div className="grid grid-cols-2 gap-1">{[0, 1].map((i) => <div key={i} className="flex gap-0.5 p-0.5" style={{ ...cardStyle(tokens.card), borderRadius: radius }}>{[0, 1, 2].map((j) => <span key={j} className="aspect-square flex-1" style={soft(12 + j * 6)} />)}</div>)}</div></div>;
      break;
    case "catalog":
      body = <div className="space-y-1">{heading}<span className="block h-2 w-full rounded-sm bg-black/5" />{products(8)}</div>;
      break;
    default:
      body = <div className="space-y-1">{heading}{products(4)}</div>;
  }
  return <div className="px-2.5 py-1.5">{body}</div>;
}

function LayoutWireframe({ layout, tokens, storeName }: { layout: StoreLayoutPreset; tokens: LayoutTokens; storeName: string }) {
  return (
    <div aria-hidden className="relative aspect-[4/5] w-full overflow-hidden" style={{ background: tokens.background, color: tokens.ink, fontFamily: FONT_STACK[tokens.font] }}>
      {layout.announcement === "marquee" ? <div className="h-2 w-full" style={{ background: tokens.ink }} /> : null}
      <div className="flex items-center gap-1 border-b border-black/5 bg-white/70 px-2.5 py-1">
        <span className="grid size-3 place-items-center text-[6px] font-bold text-white" style={{ background: tokens.accent, borderRadius: RADIUS[tokens.radius] }}>{storeName.charAt(0).toUpperCase()}</span>
        <span className="truncate text-[8px] font-bold" style={{ fontFamily: FONT_STACK[tokens.headingFont] }}>{storeName}</span>
      </div>
      {layout.blocks.map((block, index) => <WireBlock key={`${block.type}-${index}`} block={block} tokens={tokens} />)}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8" style={{ background: `linear-gradient(transparent, ${tokens.background})` }} />
    </div>
  );
}

const GOALS = Object.keys(LAYOUT_GOAL_LABELS) as LayoutGoal[];

export function LayoutGallery() {
  const router = useRouter();
  const { canWrite } = useCanEditStore();
  const storefront = useStorefront();
  const builder = useStoreBuilder();
  const { saveDraft } = useBuilderMutations();
  const [goal, setGoal] = useState<LayoutGoal | "all">("all");
  const [previewing, setPreviewing] = useState<StoreLayoutPreset | null>(null);
  const [applying, setApplying] = useState<StoreLayoutPreset | null>(null);
  const [previewMode, setPreviewMode] = useState<PreviewMode>("desktop");
  const categories = useQuery({ queryKey: ["product-categories"], enabled: Boolean(previewing), queryFn: () => api<PreviewCategory[]>("/api/v1/inventory/categories") });
  const products = useQuery({
    queryKey: ["products", "storefront-preview"],
    enabled: Boolean(previewing),
    queryFn: () => api<Paginated<ProductRecord>>(`/api/v1/products?page=1&pageSize=${STORE_PREVIEW_PAGE_SIZE}&active=true&storeVisible=true`),
  });
  const bundles = useQuery({ queryKey: ["inventory-bundles"], enabled: Boolean(previewing), retry: false, queryFn: () => api<PreviewBundle[]>("/api/v1/inventory/bundles") });

  const category = builder.data?.businessCategory ?? null;
  const tokens = builder.data?.draft.layout.tokens ?? DEFAULT_TOKENS;
  const draftLayoutId = builder.data?.draftUpdatedAt ? builder.data.draft.layout.layoutId : "";
  const liveLayoutId = builder.data?.publishedLayout?.layoutId ?? "";
  const storeName = storefront.data?.storeName ?? "Your store";
  const allLayouts = useMemo(() => recommendLayouts(category), [category]);
  const layouts = useMemo(() => allLayouts.filter((layout) => goal === "all" || layout.goal === goal), [allLayouts, goal]);

  const preview = useMemo(() => {
    if (!previewing || !storefront.data || !builder.data) return null;
    return buildStorefrontPreview({
      settings: storefront.data,
      products: products.data?.items ?? [],
      productTotal: products.data?.total,
      categories: categories.data ?? [],
      bundles: bundles.data ?? [],
      drafts: { layout: applyLayoutPreset(builder.data.draft.layout, previewing), footer: builder.data.draft.footer, featuredProductIds: builder.data.draft.featuredProductIds },
    });
  }, [builder.data, bundles.data, categories.data, previewing, products.data, storefront.data]);

  async function apply(layout: StoreLayoutPreset) {
    if (!builder.data) return;
    try {
      await saveDraft.mutateAsync({ ...builder.data.draft, layout: applyLayoutPreset(builder.data.draft.layout, layout), expectedDraftUpdatedAt: builder.data.draftUpdatedAt });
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

  const goalItems = [
    { value: "all" as const, label: "All layouts", count: allLayouts.length },
    ...GOALS.map((item) => ({ value: item, label: LAYOUT_GOAL_LABELS[item], count: allLayouts.filter((layout) => layout.goal === item).length })).filter((item) => item.count > 0),
  ];

  return (
    <div className="space-y-4">
      <PillFilter id="layout-goal" label="Filter layouts by goal" value={goal} onChange={setGoal} items={goalItems} />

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
                    onOpen={() => setPreviewing(layout)}
                    badges={<>
                      {live ? <StatusBadge tone="live">Live</StatusBadge> : null}
                      {inDraft && !live ? <StatusBadge tone="draft">In your draft</StatusBadge> : null}
                      {recommended ? <StatusBadge tone="recommended"><Sparkles className="size-3" aria-hidden />Recommended</StatusBadge> : null}
                    </>}
                  >
                    <LayoutWireframe layout={layout} tokens={tokens} storeName={storeName} />
                  </DeviceStage>
                  <div className="flex flex-1 flex-col gap-2 p-4">
                    <div className="flex items-baseline justify-between gap-3">
                      <h3 className="text-[15px] font-semibold tracking-tight text-ink">{layout.name}</h3>
                      <span className="shrink-0 rounded-full bg-surface-soft px-2 py-0.5 text-[11px] font-medium text-muted">{LAYOUT_GOAL_LABELS[layout.goal]}</span>
                    </div>
                    <p className="text-xs font-medium text-ink/80">{layout.tagline}</p>
                    <p className="line-clamp-3 text-[13px] leading-relaxed text-muted">{layout.description}</p>
                    <p className="mt-auto pt-1 text-xs text-muted"><Rows3 aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />{layout.blocks.length} sections</p>
                  </div>
                  <div className="flex items-center gap-2 border-t border-border px-4 py-3">
                    <Button type="button" size="sm" variant="ghost" className="flex-1" onClick={() => setPreviewing(layout)}><Eye />Preview</Button>
                    {canWrite ? <Button type="button" size="sm" variant="secondary" className="flex-1" onClick={() => setApplying(layout)}>{inDraft ? <><RotateCcw />Reapply</> : "Apply"}</Button> : null}
                  </div>
                </GalleryCard>
              );
            })}
          </ul>
        )}
        {builder.data && !layouts.length ? <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted">No layouts for this goal. <button type="button" className="font-medium text-brand underline-offset-2 hover:underline" onClick={() => setGoal("all")}>Show all layouts</button></p> : null}
      </section>

      <Dialog open={Boolean(previewing)} onOpenChange={(open) => !open && setPreviewing(null)}>
        <DialogContent className="max-h-[95vh] w-[min(1100px,96vw)] max-w-none overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{previewing?.name} layout preview</DialogTitle>
            <DialogDescription>Your current theme, products and content arranged in this layout. Nothing is saved until you apply it.</DialogDescription>
          </DialogHeader>
          {preview && storefront.data ? (
            <StorefrontPreviewPane key={`${previewing?.id}-${previewMode}`} store={preview} published initialMode={previewMode} label="Layout preview" note="desktop and mobile · orders can’t be placed here" />
          ) : (
            <Skeleton className="h-[60vh] w-full" />
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setPreviewMode(previewMode === "desktop" ? "iphone" : "desktop")}>Start in {previewMode === "desktop" ? "mobile" : "desktop"} view</Button>
            {canWrite && previewing ? <Button type="button" onClick={() => setApplying(previewing)}>Apply {previewing.name}</Button> : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(applying)} onOpenChange={(open) => !open && setApplying(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Apply the {applying?.name} layout?</DialogTitle>
            <DialogDescription>
              Your home page sections are rearranged in your draft. Your theme, colours and fonts stay the same, and customers keep seeing your current store until you publish. Nothing you wrote is deleted: sections this layout doesn’t use are kept, hidden.
            </DialogDescription>
          </DialogHeader>
          {applying ? (() => {
            const fill = new Set(sectionsToFill(builder.data?.draft.layout ?? null, applying));
            const order = applyLayoutPreset(builder.data?.draft.layout ?? null, applying).sections.filter((section) => section.visible);
            return (
              <div className="rounded-xl border border-border bg-surface-soft/60 p-3">
                <p className="text-xs font-medium text-ink">Your home page, top to bottom</p>
                <ol className="mt-2 grid gap-1">
                  {order.map((section, index) => (
                    <li key={section.id} className="flex items-center gap-2.5 rounded-lg bg-card px-2.5 py-1.5 text-[13px] ring-1 ring-border">
                      <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-soft text-[11px] font-semibold tabular-nums text-muted">{index + 1}</span>
                      <span className="min-w-0 flex-1 truncate">{SECTION_LABELS[section.type].label}</span>
                      {fill.has(section.type) ? <span className="shrink-0 text-[11px] font-medium text-amber-700 dark:text-amber-400">Fill in after</span> : null}
                    </li>
                  ))}
                </ol>
              </div>
            );
          })() : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setApplying(null)}>Cancel</Button>
            <Button type="button" disabled={saveDraft.isPending} onClick={() => applying && void apply(applying)}>
              {saveDraft.isPending ? <Loader2 className="animate-spin" /> : null}Apply to draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
