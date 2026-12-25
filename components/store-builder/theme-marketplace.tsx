"use client";

import { useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Eye, Loader2, RotateCcw, Sparkles, Store } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import { BUSINESS_CATEGORIES, installTheme, isRecommended, recommendThemes, STORE_THEMES, type StoreThemeDefinition } from "@/modules/storefront/layout/themes";
import { STORE_LAYOUTS } from "@/modules/storefront/layout/layouts";
import { buildStorefrontPreview, STORE_PREVIEW_PAGE_SIZE, type PreviewBundle, type PreviewCategory } from "@/modules/storefront/preview";
import type { Paginated, ProductRecord } from "@/types/api";
import { DeviceStage, GalleryCard, galleryStyles, PillFilter, SegmentedTabs, StatusBadge, TokenSummary } from "./gallery-ui";
import { LayoutGallery } from "./layout-gallery";
import { StorefrontPreviewPane, type PreviewMode } from "./parts";
import { cardStyle, FONT_STACK, RADIUS, thumbColors } from "./theme-tokens";
import { useBuilderMutations, useCanEditStore, useStoreBuilder, useStorefront } from "./use-store-builder";

/** A small static mock of the theme: header, hero, product cards. Rendered with the theme tokens. */
export function ThemeThumbnail({ theme, storeName }: { theme: StoreThemeDefinition; storeName: string }) {
  const t = theme.tokens;
  const radius = RADIUS[t.radius];
  const colors = thumbColors(t);
  const card = cardStyle(t.card, colors);
  return (
    <div aria-hidden className="relative aspect-[16/11] w-full overflow-hidden" style={{ background: t.background, color: colors.ink, fontFamily: FONT_STACK[t.font] }}>
      <div className={cn("flex items-center gap-1.5 px-3 py-2", t.header === "centered" && "justify-center", t.header !== "minimal" && "border-b")} style={t.header === "minimal" ? undefined : { background: colors.bar, borderColor: colors.edge }}>
        <span className="grid size-4 place-items-center text-[8px] font-bold" style={{ background: t.accent, color: colors.onAccent, borderRadius: radius }}>{storeName.charAt(0).toUpperCase()}</span>
        <span className="truncate text-[10px] font-bold" style={{ fontFamily: FONT_STACK[t.headingFont] }}>{storeName}</span>
      </div>
      <div className="mx-3 mt-2 flex h-[34%] flex-col justify-end gap-1 p-2" style={{ background: `linear-gradient(135deg, ${t.accent}, ${t.secondary})`, borderRadius: radius }}>
        <span className="h-2 w-2/3 rounded-sm bg-white/90" />
        <span className="h-1.5 w-1/3 rounded-sm bg-white/60" />
      </div>
      <div className={cn("mx-3 mt-2 grid grid-cols-3", t.density === "compact" ? "gap-1" : "gap-1.5")}>
        {[0, 1, 2].map((i) => (
          <div key={i} className="overflow-hidden p-1" style={{ ...card, borderRadius: radius }}>
            <div className="aspect-square w-full" style={{ background: `color-mix(in srgb, ${t.accent} ${12 + i * 6}%, ${colors.photo})`, borderRadius: `calc(${radius} - 2px)` }} />
            <div className="mt-1 h-1 w-3/4 rounded-sm" style={{ background: colors.text }} />
            <div className="mt-1 h-2.5 w-full" style={{ background: t.accent, borderRadius: t.radius === "pill" ? "999px" : radius }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function ThemeMarketplace() {
  const router = useRouter();
  const { canWrite } = useCanEditStore();
  const storefront = useStorefront();
  const builder = useStoreBuilder();
  const { saveDraft, setCategory } = useBuilderMutations();
  const [previewTheme, setPreviewTheme] = useState<StoreThemeDefinition | null>(null);
  const [previewMode, setPreviewMode] = useState<PreviewMode>("desktop");
  const [installing, setInstalling] = useState<StoreThemeDefinition | null>(null);
  const [keepBrandColors, setKeepBrandColors] = useState(false);
  const [applyLayout, setApplyLayout] = useState(true);
  const [themeFilter, setThemeFilter] = useState<"all" | "recommended">("all");
  const searchParams = useSearchParams();
  const tab = searchParams.get("tab") === "layouts" ? "layouts" : "themes";
  const changeTab = (next: string) => router.replace(next === "layouts" ? "/dashboard/store-builder/themes?tab=layouts" : "/dashboard/store-builder/themes", { scroll: false });
  const categories = useQuery({ queryKey: ["product-categories"], enabled: Boolean(previewTheme), queryFn: () => api<PreviewCategory[]>("/api/v1/inventory/categories") });
  const products = useQuery({
    queryKey: ["products", "storefront-preview"],
    enabled: Boolean(previewTheme),
    queryFn: () => api<Paginated<ProductRecord>>(`/api/v1/products?page=1&pageSize=${STORE_PREVIEW_PAGE_SIZE}&active=true&storeVisible=true`),
  });
  const bundles = useQuery({ queryKey: ["inventory-bundles"], enabled: Boolean(previewTheme), retry: false, queryFn: () => api<PreviewBundle[]>("/api/v1/inventory/bundles") });

  const category = builder.data?.businessCategory ?? null;
  const themes = useMemo(() => recommendThemes(category), [category]);
  const draftThemeId = builder.data?.draft.layout.themeId;
  const liveThemeId = builder.data?.publishedLayout?.themeId ?? null;
  const storeName = storefront.data?.storeName ?? "Your store";
  // A layout picked from the library wins over the theme's own section order unless the merchant opts in.
  const hasPickedLayout = Boolean(builder.data?.draft.layout.layoutId);
  function openPreview(theme: StoreThemeDefinition) {
    setApplyLayout(!hasPickedLayout);
    setPreviewTheme(theme);
  }
  function openInstall(theme: StoreThemeDefinition) {
    setApplyLayout(!hasPickedLayout);
    setInstalling(theme);
  }

  const preview = useMemo(() => {
    if (!previewTheme || !storefront.data || !builder.data) return null;
    const layout = installTheme(builder.data.draft.layout, previewTheme, { keepBrandColors, applyLayout });
    return buildStorefrontPreview({
      settings: storefront.data,
      products: products.data?.items ?? [],
      productTotal: products.data?.total,
      categories: categories.data ?? [],
      bundles: bundles.data ?? [],
      drafts: { layout, footer: builder.data.draft.footer, featuredProductIds: builder.data.draft.featuredProductIds },
    });
  }, [applyLayout, builder.data, bundles.data, categories.data, keepBrandColors, previewTheme, products.data, storefront.data]);

  async function install(theme: StoreThemeDefinition) {
    if (!builder.data) return;
    const layout = installTheme(builder.data.draft.layout, theme, { keepBrandColors, applyLayout });
    try {
      await saveDraft.mutateAsync({ ...builder.data.draft, layout, expectedDraftUpdatedAt: builder.data.draftUpdatedAt });
      toast.success(`${theme.name} added to your draft. Customize it, then publish.`);
      setInstalling(null);
      setPreviewTheme(null);
      router.push("/dashboard/store-builder/customize");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not install the theme.");
    }
  }

  if (builder.isError) {
    return <div className="rounded-xl border border-border bg-card p-6 text-center text-sm">Could not load themes. <Button size="xs" variant="ghost" onClick={() => void builder.refetch()}>Retry</Button></div>;
  }

  const recommendedCount = themes.filter((theme) => isRecommended(theme, category)).length;
  const shownThemes = themeFilter === "recommended" && recommendedCount ? themes.filter((theme) => isRecommended(theme, category)) : themes;
  const categoryLabel = BUSINESS_CATEGORIES.find((item) => item.id === category)?.label ?? null;

  return (
    <div className="space-y-5">
      <Tabs value={tab} onValueChange={changeTab}>
        <div className="flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 space-y-2">
            <SegmentedTabs id="sb-gallery" value={tab} items={[{ value: "themes", label: "Themes", count: STORE_THEMES.length }, { value: "layouts", label: "Layouts", count: STORE_LAYOUTS.length }]} />
            <p className="max-w-[68ch] text-[13px] text-muted">{tab === "themes" ? "Themes change the look: colours, fonts, header and cards. Your sections stay where they are unless you choose otherwise." : "Layouts change the structure: which sections your home page shows and in what order. Your colours and fonts stay the same, unless you take the matching look of a premium layout."}</p>
          </div>
          <label className="flex shrink-0 flex-col gap-1 text-xs font-medium text-muted sm:w-64">
            Recommend for
            <span className="relative">
              <Store aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
              <select
                id="business-category"
                aria-label="Business category"
                className="h-10 w-full appearance-none rounded-xl border border-border bg-card pl-8 pr-8 text-sm font-medium text-ink shadow-sm transition-colors hover:border-ink/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-60"
                value={category ?? ""}
                disabled={!canWrite || setCategory.isPending || !builder.data}
                onChange={(event) => setCategory.mutate(event.target.value || null)}
              >
                <option value="">What do you sell?</option>
                {BUSINESS_CATEGORIES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
              <ChevronDown aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
            </span>
          </label>
        </div>

      <TabsContent value="themes" className="mt-4 space-y-4">
        {categoryLabel && recommendedCount ? (
          <PillFilter id="theme-filter" label="Filter themes" value={themeFilter} onChange={setThemeFilter} items={[
            { value: "all", label: "All themes", count: themes.length },
            { value: "recommended", label: `For ${categoryLabel}`, count: recommendedCount },
          ]} />
        ) : null}
      <section aria-labelledby="theme-gallery">
        <h2 id="theme-gallery" className="sr-only">Themes</h2>
        {!builder.data ? (
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="aspect-[4/5] w-full rounded-2xl" />)}</div>
        ) : (
          <ul className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {shownThemes.map((theme, index) => {
              const recommended = isRecommended(theme, category);
              const inDraft = Boolean(draftThemeId === theme.id && builder.data?.draftUpdatedAt);
              const live = liveThemeId === theme.id;
              return (
                <GalleryCard key={theme.id} index={index} beam={inDraft && !live}>
                  <DeviceStage
                    label={`Preview ${theme.name}`}
                    onOpen={() => openPreview(theme)}
                    badges={<>
                      {live ? <StatusBadge tone="live">Live</StatusBadge> : null}
                      {inDraft && !live ? <StatusBadge tone="draft">In your draft</StatusBadge> : null}
                      {recommended ? <StatusBadge tone="recommended"><Sparkles className="size-3" aria-hidden />Recommended</StatusBadge> : null}
                    </>}
                  >
                    <ThemeThumbnail theme={theme} storeName={storeName} />
                  </DeviceStage>
                  <div className="flex flex-1 flex-col gap-3 p-4">
                    <div className="space-y-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <h3 className="text-[15px] font-semibold tracking-tight text-ink">{theme.name}</h3>
                        <span className="truncate text-xs text-muted">{theme.tagline}</span>
                      </div>
                      <p className="line-clamp-2 text-[13px] leading-relaxed text-muted">{theme.description}</p>
                    </div>
                    <TokenSummary tokens={theme.tokens} />
                    <ul className="grid gap-1 text-xs text-ink/80">
                      {theme.highlights.slice(0, 3).map((item) => <li key={item} className="flex items-center gap-1.5"><Check aria-hidden className="size-3.5 shrink-0 text-brand" />{item}</li>)}
                    </ul>
                  </div>
                  <div className="flex items-center gap-2 border-t border-border px-4 py-3">
                    <Button type="button" size="sm" variant="ghost" className="flex-1" onClick={() => openPreview(theme)}><Eye />Preview</Button>
                    {canWrite ? <Button type="button" size="sm" variant="secondary" className="flex-1" onClick={() => openInstall(theme)}>{inDraft ? <><RotateCcw />Reinstall</> : "Install"}</Button> : null}
                  </div>
                </GalleryCard>
              );
            })}
          </ul>
        )}
      </section>
      </TabsContent>
      <TabsContent value="layouts" className="mt-4">
        <LayoutGallery />
      </TabsContent>
      </Tabs>

      <Dialog open={Boolean(previewTheme)} onOpenChange={(open) => !open && setPreviewTheme(null)}>
        <DialogContent className="max-h-[95vh] w-[min(1100px,96vw)] max-w-none overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{previewTheme?.name} preview</DialogTitle>
            <DialogDescription>Your products, covers and footer in this theme. Nothing is saved until you install.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="flex items-center gap-2"><Switch checked={applyLayout} onCheckedChange={setApplyLayout} aria-label="Also use the theme's layout" />Also use the theme’s layout</label>
            <label className="flex items-center gap-2"><Switch checked={keepBrandColors} onCheckedChange={setKeepBrandColors} aria-label="Keep my brand colours" />Keep my brand colours</label>
          </div>
          {preview && storefront.data ? (
            <StorefrontPreviewPane key={`${previewTheme?.id}-${previewMode}`} store={preview} published initialMode={previewMode} label="Theme preview" note="desktop and mobile · orders can’t be placed here" />
          ) : (
            <Skeleton className="h-[60vh] w-full" />
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setPreviewMode(previewMode === "desktop" ? "iphone" : "desktop")}>Start in {previewMode === "desktop" ? "mobile" : "desktop"} view</Button>
            {canWrite && previewTheme ? <Button type="button" onClick={() => setInstalling(previewTheme)}>Install {previewTheme.name}</Button> : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(installing)} onOpenChange={(open) => !open && setInstalling(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Install {installing?.name}?</DialogTitle>
            <DialogDescription>
              The theme goes into your draft. Customers keep seeing your current store until you publish. Your products, covers, coupons, bundles, reviews and videos are never deleted.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 text-sm">
            <label className={galleryStyles.option}>
              <span><span className="font-medium">Also use the theme’s layout</span><span className="block text-xs text-muted">{hasPickedLayout ? "Replaces the layout you picked from the library. " : ""}Reorders sections to match the theme. Sections you filled in that the theme doesn’t use are kept, hidden.</span></span>
              <Switch checked={applyLayout} onCheckedChange={setApplyLayout} aria-label="Also use the theme's layout" />
            </label>
            <label className={galleryStyles.option}>
              <span><span className="font-medium">Keep my brand colours</span><span className="block text-xs text-muted">Keeps your accent and secondary colour instead of the theme’s.</span></span>
              <Switch checked={keepBrandColors} onCheckedChange={setKeepBrandColors} aria-label="Keep my brand colours" />
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setInstalling(null)}>Cancel</Button>
            <Button type="button" disabled={saveDraft.isPending} onClick={() => installing && void install(installing)}>
              {saveDraft.isPending ? <Loader2 className="animate-spin" /> : null}Install to draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
