# Store Builder — Layout library

**Goal:** Add a **Layouts** tab to `/dashboard/store-builder/themes`. A *theme* controls the look (colours, fonts, header, card style). A *layout* controls the structure (which home-page sections appear, in what order, and which presentation style each uses). Merchants mix any theme with any layout.

**Status:** plan only, not built yet.

## Why
Today each of the 15 themes in `modules/storefront/layout/themes.ts` fixes the look and the section order together. The only way to get a different structure is to install another theme, which also changes the look, or to reorder sections by hand in Customize. A layout library separates the two.

## Design

### Data: no migration
A layout only writes `layout.sections` (plus `header.menu` when it seeds one). Those fields already exist in `storefront_settings.draft_layout` (`storeLayoutSchema`). No schema or DB change is needed. Optional: add `layoutId: z.string().max(40).catch("").default("")` to `storeLayoutSchema` so the UI can show "In draft / Live" badges. The field is JSON-only and old rows parse fine.

### New module: `modules/storefront/layout/layouts.ts`
```ts
export type StoreLayoutPreset = {
  id: string;            // "catalog-first"
  name: string;          // "Catalog first"
  tagline: string;
  description: string;
  goal: "browse" | "brand" | "offer" | "video" | "single-product" | "repeat-buy";
  recommendedFor: BusinessCategory[];
  sections: Array<{ type: SectionType; presentation?: Partial<SectionSettings> }>; // styles only, never content
  starterMenu?: boolean;
};
export const STORE_LAYOUTS: StoreLayoutPreset[];
export function recommendLayouts(category): StoreLayoutPreset[];
export function applyLayoutPreset(current: StoreLayout | null, preset): StoreLayout;
```
`applyLayoutPreset` reuses the same safety rules as `installTheme`: it takes existing sections by type and keeps their settings, makes fresh sections for missing types, keeps filled-in sections the preset doesn't use (hidden, before the catalog), runs `normalizeSections` so the catalog is always present, and **never changes tokens**. Refactor the shared "reorder by type, keep merchant content" step out of `installTheme` into one helper that both functions use.

### Starter set (~10 layouts, built only from existing section types and styles)
| id | Structure | Good for |
|---|---|---|
| catalog-first | hero(covers) · trust · catalog | big catalogs, repeat buyers |
| category-explorer | hero · category_grid(round) · category_grid(rows) · best_sellers · catalog | many categories |
| lookbook | hero(statement) · collection ×2 · video_shopping(reels) · testimonials · catalog | fashion, ethnic |
| brand-story | hero(intro) · rich_text · featured · testimonials · catalog | D2C brands, Ayurveda |
| offer-led | announcement(marquee) · countdown · promo_banner · bundles · best_sellers · catalog | sales, festive |
| video-first | hero(split) · video_shopping(reels) · featured · upsell · catalog | demos, beauty |
| single-hero-product | hero(split) · featured · trust · testimonials · upsell · catalog | 1–5 product stores |
| quick-reorder | category_grid(tiles, compact) · best_sellers · bundles · catalog | grocery, pets |
| gallery | hero(covers) · category_grid(photo) · featured · rich_text · catalog | jewellery, handicrafts |
| minimal | hero(intro) · catalog | brand-new stores |

Each one must render well under every theme, so it relies only on tokens and has no colour assumptions.

### UI: `components/store-builder/theme-marketplace.tsx`
- Add a segmented control at the top: **Themes | Layouts**, synced to `?tab=layouts` so it can be linked.
- New `LayoutGallery` component (`components/store-builder/layout-gallery.tsx`):
  - Cards show a **wireframe thumbnail**: grey blocks per section, drawn in the draft theme's tokens. This reuses the `ThemeThumbnail` approach, so no images are needed.
  - Badges: Recommended (from the business category), In draft, Live.
  - **Preview** opens the existing `StorefrontPreviewPane` with `applyLayoutPreset(draft, preset)` and the current theme, using the merchant's real products.
  - **Apply** opens a confirm dialog: "Sections are reordered; nothing you wrote is deleted; unused filled-in sections are kept hidden." Saving uses `saveDraft` with `expectedDraftUpdatedAt`, then goes to `/customize`.
- Theme install dialog: rename the existing "Use the theme's section layout" switch to "Also use the theme's layout". Default it to **off** when the draft already has a `layoutId`, so installing a theme doesn't overwrite a layout the merchant picked.
- Customize page (optional, small): add a "Change layout" link next to the section list, pointing to `?tab=layouts`.

### AI builder tie-in (optional, later)
`modules/storefront/ai-site.ts` can be offered `STORE_LAYOUTS` ids as starting points. That is out of scope for v1.

## Steps
1. `layouts.ts`: preset type, 10 presets, `recommendLayouts`, `applyLayoutPreset`, and the shared reorder helper extracted from `installTheme`.
2. Unit tests in `layout.test.ts`:
   - applying a preset keeps merchant content
   - applying a preset never touches tokens
   - the catalog is always present
   - singleton sections aren't duplicated
   - a preset with two `collection` / `category_grid` sections gets unique ids
   - applying a theme after a layout respects the `applyLayout` flag
   - every preset × every theme passes `storeLayoutSchema`
3. Optional `layoutId` field on the schema, set by `applyLayoutPreset` and cleared on manual reorder in the customizer.
4. `layout-gallery.tsx` with wireframe thumbnail, preview and apply dialogs.
5. Tabs in `ThemeMarketplace` plus the install-dialog switch default.
6. Visual QA through `/dev/marketplace-fixture?theme=<id>&layout=<id>`: extend the fixture to accept `layout`, then check desktop and mobile for each layout under 3 contrasting themes (Classic, Mono, Lumière).
7. Typecheck, lint, tests.

## Risks and open points
- Store Builder migrations `20261120150000` and `20261122100000` are still **unapplied** per memory. The builder APIs (and so Apply) fail on any DB without them. Browser QA of the real page needs local Supabase or staging.
- Repeated section types (two collections) need distinct ids and sensible default titles.
- Some layouts look empty without content (no videos, no testimonials). The preview should show the section's empty state, and the apply dialog should list "sections you'll want to fill in".
