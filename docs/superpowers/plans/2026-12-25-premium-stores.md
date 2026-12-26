# Premium Stores Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stores look premium and animated: plain spots fixed for every store, a Motion choice for every layout, 6 premium layouts with looks, and 8 new sections.

**Architecture:** Everything is saved in the existing store design JSON (`storeLayoutSchema`), so there is no database change. New sections are ordinary section types rendered by `MarketplaceHome`. Motion is one attribute on the store root, CSS, and one scroll observer that picks its targets by class name, so existing markup stays the same.

**Tech Stack:** Next.js 16 (read the matching guide in `node_modules/next/dist/docs/` before touching config or images), React 19, zod, TanStack Query, CSS modules with container queries, vitest with happy-dom.

**Spec:** `docs/superpowers/specs/2026-12-25-premium-stores-design.md`. **Look and behaviour:** `docs/superpowers/specs/2026-12-25-premium-stores-mockup.html`. Copy its proportions, type sizes and timings, not its code.

## Global Constraints

- Work in `C:/pb-store-selling` on `feat/premium-stores` (base: live 77039bb). Never stage `.jolli/` or `.superpowers/`.
- Never create, copy or load `.env.local` (it is production). Never run `**/*.live.test.ts`. No push, deploy, database change or Cloudflare change is part of this plan.
- No database change and no new dependency. The `motion` library is never imported by `components/storefront/**`.
- Old saved designs load unchanged with `motion: "off"`. A store with no published design keeps its sections, order, text, colours and fonts, and gets only the Task 4 fixes.
- Motion never delays or hides a price or an Add to cart button. Only `transform`, `opacity` and `clip-path` are animated. Content is visible without JavaScript. An item finishes arriving within 0.9 s of being reached; the hero headline within 1.2 s. The All products grid never animates.
- Anything moving for more than 5 s has a visible pause button and stops off screen. Reduced motion means off.
- A new section shows nothing to shoppers when it has nothing real to show. No sample text, claim or deadline is ever shown that the seller did not write.
- Photos in new sections are the store's own uploads or its product photos.
- The AI Website Builder never generates the new sections or styles.
- Text and buttons meet WCAG AA in all 6 looks. No sideways page scroll at 320 px.
- Seller-facing copy is plain English. Labels exactly: "Motion", "Off", "Gentle", "Lively", "Play", "Premium", "Use the matching colours and fonts", "Keep my brand colours", "Add photos after".
- Run one file with `npx vitest run <file>`. Typecheck with `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck`. Run independent checks at the same time.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. **A seller types slowly in a new row while autosave runs.** The half-written row stays; it is never dropped mid-typing. (Tasks 1 and 11)
2. **A product used in a spotlight or on a look photo is deleted, hidden, sold out or has options.** The design still saves and publishes; shoppers never see a dead point or a wrong price. (Tasks 2 and 8)
3. **A photo fails to load or is removed.** The section uses the next photo or hides; no broken image box. (Tasks 7 to 9)
4. **The shopper reloads halfway down the page, or jumps to a menu link.** Nothing on screen stays invisible. (Task 5)
5. **The seller applies a premium layout, then changes their mind.** Discard or applying another layout loses no written text, photo or colour choice they saved before. (Tasks 2 and 13)

## File map

| File | Responsibility |
|---|---|
| `modules/storefront/layout/schema.ts` | `motion`, `scale` token, new section types and styles |
| `modules/storefront/layout/premium.ts` (new, client-safe) | Which rows are complete, fallbacks, automatic products, sample review, festive text |
| `modules/storefront/layout/{layouts,themes}.ts` | 6 presets, 6 looks, apply rules, written-content check |
| `modules/storefront/layout/section-picks.ts` (new) | Choices and groups in the Add section window |
| `modules/storefront/references.ts` (new) | Strip missing products and categories, check photo ownership; shared by home design and pages |
| `modules/storefront/{public,preview,builder}.ts` | Data for new sections, in the live store and the preview |
| `components/storefront/store-motion.tsx` (new) | Scroll observer, loop control, pause button |
| `components/storefront/premium-photo-sections.tsx` (new) | Moving hero, two-photo hero, strip, words, mosaic |
| `components/storefront/premium-product-sections.tsx` (new) | Spotlight, shop the look, tall cards |
| `components/storefront/premium-story-sections.tsx` (new) | Before and after, story steps, festive countdown |
| `components/storefront/premium.module.css` (new) | Styles for the three files above, motion rules, dark surfaces, display scale |
| `components/storefront/{marketplace-home,marketplace-tile,store-app,store-sections,store-image}.tsx` | Wiring and plain-spot fixes |
| `components/store-builder/premium-section-editors.tsx` (new) | Settings forms for the new sections |
| `components/store-builder/add-section-dialog.tsx` (new) | Add section window with animated pictures |
| `components/store-builder/{customizer,page-editor,section-list,section-editors,layout-gallery,parts}.tsx` | Wiring |

---

## Part 1: Plain spots, Motion, surfaces

### Task 1: Saved settings

**Files:** Modify `modules/storefront/layout/schema.ts`, `modules/storefront/ai-site.ts`. Create `modules/storefront/layout/premium.ts`. Test: `modules/storefront/layout/premium.test.ts`, `layout.test.ts`, `ai-site.test.ts`.

**Interfaces produced:**

```ts
export const STORE_MOTION = ["off", "gentle", "lively"] as const;
export type StoreMotion = (typeof STORE_MOTION)[number];           // storeLayoutSchema.motion, default and fallback "off"
// layoutTokensSchema.scale: "standard" | "display", default and fallback "standard"
// hero.style adds "moving" | "duo"; hero.photos: Photo[] (max 5)
// featured_products.display adds "tall"; featured_products.autoFill: boolean, default false
// countdown.style: "standard" | "festive", default "standard"
type Photo = { url: string; alt: string };
photo_strip:       { title: string; photos: Array<Photo & { href: string }> }                        // max 12
scrolling_words:   { words: string[] }                                                              // max 8, 30 characters each
product_spotlight: { productId: string | null; title: string; body: string; imageUrl: string; imageAlt: string } // body 300
before_after:      { title: string; beforeUrl: string; beforeAlt: string; beforeLabel: string; afterUrl: string; afterAlt: string; afterLabel: string }
shop_look:         { title: string; imageUrl: string; imageAlt: string; points: Array<{ id: string; x: number; y: number; productId: string | null }> } // max 5, x and y 0..100
tile_mosaic:       { title: string; tiles: Array<{ imageUrl: string; imageAlt: string; label: string; href: string }> }     // max 6, label 40
story_steps:       { title: string; steps: Array<{ imageUrl: string; imageAlt: string; title: string; body: string }> }    // max 5, title 80, body 300
// Defaults: before_after.title "See the difference", labels "Before"/"After"; shop_look.title "Shop the look"; other titles "".
// premium.ts
export function completeTestimonials(items): items with a name and a quote, without the sample
export function isSampleReview(item: { name: string; quote: string }): boolean   // exactly "Customer" + "Lovely quality and quick delivery!"
export function completeSteps(steps): steps with a photo and a title             // the section shows with 2 or more
export function completeTiles(tiles): tiles with a photo and a label
```

Labels (`SECTION_LABELS`): "Scrolling photo strip", "Big scrolling words", "Product spotlight", "Before and after", "Shop the look", "Tile mosaic", "Story steps". None is a singleton. All are allowed on pages.

- [ ] **Step 1: Write failing tests.** An old layout JSON without the new keys parses to `motion: "off"`, `scale: "standard"`, `countdown.style: "standard"`, `autoFill: false`, all else equal. `motion: "fast"` gives `"off"`. Half-written rows survive parsing: `story_steps` with `[{ title: "One" }]` and `testimonials` with `[{ name: "", quote: "" }]` keep their rows. 9 words are cut to 8; a point with `x: 140` becomes 100; a `javascript:` photo link becomes "". `isSampleReview` is true only for the exact pair. `completeTestimonials` leaves out blanks and the sample. In `ai-site.test.ts`: a model reply containing `shop_look` and hero style `moving` yields no `shop_look` and hero style `intro`.
- [ ] **Step 2: Run them.** `npx vitest run modules/storefront/layout modules/storefront/ai-site.test.ts`. Expected: the new tests fail.
- [ ] **Step 3: Implement.** Use the keep-half-written pattern of `faqItems` for every new row list and for `testimonials.items`. Add the 7 types to `AI_EXCLUDED_SECTIONS`.
- [ ] **Step 4: Run again, plus `npx vitest run components/store-builder components/storefront modules/storefront/pages`.** Expected: PASS, except tests that also fail on 77039bb (list them in the task report).
- [ ] **Step 5: Commit.** `Add saved settings for motion and the premium store sections.`

### Task 2: References, photo ownership and written content

**Files:** Create `modules/storefront/references.ts`. Modify `modules/storefront/builder.ts` (`sectionReferences`, `assertDraftReferences`, `saveStoreDraft`, `publishStoreDraft`), `modules/storefront/pages/service.ts` (`withoutMissingReferences` moves out), `modules/storefront/layout/{schema,themes}.ts`. Test: `modules/storefront/references.test.ts`, `builder.test.ts`, `pages/service.pg.test.ts`.

**Interfaces produced:**

```ts
export function sectionReferences(sections: LayoutSection[]): { productIds: Set<string>; categoryIds: Set<string> } // adds spotlight and look points
export function withoutMissing(sections: LayoutSection[], own: { products: Set<string>; categories: Set<string> }): LayoutSection[]
export function assertOwnPhotos(sections: LayoutSection[], organizationId: string): void
// layoutProductIds() in schema.ts also returns visible spotlight and look-point products
```

- [ ] **Step 1: Write failing tests.** Saving and publishing a home design with a deleted featured, spotlight, look-point or video product succeeds, and the saved copy has no such id: spotlight `productId` becomes null, a look point keeps its place with `productId: null`. A category menu link to a deleted category is removed. A product of another organization is treated as missing, never stored. `assertOwnPhotos` accepts a photo under `/storage/v1/object/public/product-images/{organizationId}/`, and throws "Upload this photo to your store first." for another organization's path and for `https://example.com/a.jpg`; it checks only the new sections and `hero.photos`. `hasMerchantContent` is true for a hero with a title, subtitle or photo, trust badges with items, a countdown whose title is not "Ends soon" or that has a body, and any new section with a photo, word, product or text; false for each when fresh.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** `uploadStorefrontImage` saves to `product-images/{organizationId}/storefront/`, and product photos share the same first folder. The host must be the project's own Supabase address. Pages and the home design call the same functions.
- [ ] **Step 4: Run** the three files plus `modules/storefront/layout`. Expected: PASS.
- [ ] **Step 5: Commit.** `Keep store designs saving when a product is deleted.`

### Task 3: Data for the new sections

**Files:** Modify `modules/storefront/{public,preview}.ts`, `components/storefront/store-types.ts`, `modules/storefront/layout/premium.ts`. Test: `modules/storefront/preview.test.ts`, the public loader's pg test file.

**Interfaces produced:**

```ts
export const AUTO_PRODUCTS = "auto";                                   // key in store.sectionProducts
export function needsAutoProducts(sections: LayoutSection[], featuredCount: number): boolean
export function pickAutoProducts<T extends { imageUrls: string[] }>(newest: T[], limit = 10): T[]  // those with a photo, in order
export type StoreCategory = { /* existing */ photoUrl?: string | null } // photo of a product in it, only when imageUrl is missing
// sectionProducts[spotlight or look section id] = its products, by the same rule as video_shopping (variants stay)
```

`needsAutoProducts` is true when a visible section can fall back to products: hero `moving` or `duo`, `photo_strip` without photos, `product_spotlight` without a product, `tile_mosaic` without complete tiles, or `autoFill` with no featured picks.

- [ ] **Step 1: Write failing tests** for the live loader and the preview builder with the same input, asserting equal results: auto products are the newest with photos; a design with none of these sections has no `auto` key; a category without an image gets `photoUrl` from its newest visible product with a photo; hidden or inactive products are never used; a category with an image has no `photoUrl`.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** Auto products come from the 12 newest cards `loadPublicStorefront` already loads, so no extra query. Category photos take one extra query, only when a category has no image, using `mapProductImageUrls`. If that query fails, log it and load the store without them.
- [ ] **Step 4: Run and see them pass.** Commit: `Load products and category photos for the premium sections.`

### Task 4: Plain spots

**Files:** Modify `components/storefront/{marketplace-home,marketplace-tile,store-sections,store-image}.tsx`, `marketplace.module.css`, `next.config.ts`, `components/store-builder/section-editors.tsx`. Test: `components/storefront/plain-spots.test.tsx` (new), `home-without-pages.test.tsx`, `section-editors.test.tsx`.

**Interfaces produced:** `ProductRow({ label, items, card }: { label: string; items: StoreProduct[]; card: (product: StoreProduct, options?: { wide?: boolean }) => ReactNode })` in `marketplace-tile.tsx`, used by featured, collection, best sellers and upsell rows; `ProductTile` gains `wide?: boolean`.

- [ ] **Step 1: Write failing tests.** Category tile in every style: `imageUrl`, else `photoUrl`, else a text tile (`data-text-tile`) containing the name once and no single letter. `ProductRow` with 1 item renders one `wide` tile and no scroll region; with 2 or 3, `data-count="2"`/`"3"` and no arrows; with 4, the existing `Rail`. A saved sample review is not rendered; if it is the only one, the section is absent. In the editor, Add review adds `{ name: "", quote: "", rating: 5, location: "" }`, and a sample row shows "This is sample text, so shoppers can't see it. Replace it with a real review."
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** On phones 1 fills the width, 2 sit side by side, 3 swipe. Photo placeholder: `color-mix` of `--accent` at 8% with the page colour. First-screen photos use `preload`; the rest stay lazy.
- [ ] **Step 4: Photo sizes.** Read the Next.js image guide. In `next.config.ts` serve only `image/webp` (faster to make than AVIF, and safe for a later Cloudflare copy) and cut `deviceSizes` and `imageSizes` to the widths the store's `sizes` values need. Search for other `next/image` users first and check none needs a dropped width.
- [ ] **Step 5: The snapshot.** `home-without-pages.test.tsx` says never to update it. The approved spec allows changes where a plain-spot fix applies. Run it, read the whole diff, and confirm every changed line is a short row, a category tile or a photo attribute. Only then update it, and replace the comment's last sentence with: "Changed once, for the plain-spot fixes of 2026-12-25. A new difference means a change reaches stores that did not ask for it." Put the diff in the task report.
- [ ] **Step 6: Run** the three test files. Expected: PASS. Commit: `Fix letter tiles, half-empty rows and sample reviews in stores.`

### Task 5: Motion

**Files:** Create `components/storefront/store-motion.tsx`, `components/storefront/premium.module.css`. Modify `store-app.tsx`, `store-sections.tsx` (announcement marquee gets a pause button), `store-preview-frame.tsx`, `modules/storefront/preview.ts`, `components/store-builder/parts.tsx`. Test: `components/storefront/store-motion.test.tsx`, `store-preview-frame.test.tsx`.

**Interfaces produced:**

```ts
export function useStoreMotion(root: RefObject<HTMLElement | null>, level: StoreMotion, contentKey: string): { play: (sectionId: string | null) => void }
export function useLoop(ref: RefObject<HTMLElement | null>): { moving: boolean; paused: boolean; toggle: () => void } // moving is false when paused, off screen, off or reduced
export function PauseButton({ paused, onToggle, label }: { paused: boolean; onToggle: () => void; label: string })
export const MotionContext: React.Context<StoreMotion>
// preview.ts
export const STORE_PREVIEW_PLAY = "postbus:store-preview-play";       // { type, sectionId: string | null }
// parts.tsx: StorefrontPreviewPane gains playRequest?: { id: number; sectionId: string | null }
```

How it works: the store root gets `data-motion` (omitted when off, so existing markup does not change). After mount, the hook finds targets by class (section headings, product tiles, category tiles, banners, review cards, images with text, and `[data-reveal]`), skips everything inside the All products section, and sets `data-wait` only on those whose top is below the visible screen. An observer removes `data-wait` when they arrive. The hook remembers what it has shown, so re-renders never hide it again.

- [ ] **Step 1: Write failing tests** with a stubbed `IntersectionObserver` and `matchMedia`: the home page, a store page and a product page all carry the design's level. level `off` or reduced motion sets nothing and creates no observer. An element on screen never gets `data-wait`. One below does, and loses it on intersection. Every element above the current scroll position is shown (reload halfway, anchor jump). Changing text (same `contentKey`) hides nothing. Nothing in `#all-products` is ever marked. `play("x")` replays only section x; `play(null)` replays all on screen. Unmounting disconnects. Selecting or adding a section in the editor plays that section once; re-selecting the same one does not. `useLoop`: stops on toggle, off screen and in reduced motion. The frame ignores a play message from another origin.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** Start values from the mockup: Gentle 16 px over 0.6 s with 40 ms between items; Lively 48 px over 0.7 s with 50 ms between items, at most 4 delayed steps, so the last item ends by 0.9 s. Photo unmasking in Lively is 0.9 s. Drop `data-wait` if the observer is missing.
- [ ] **Step 4: Run and see them pass.** Commit: `Animate store sections as shoppers reach them.`

### Task 6: Dark surfaces and display type

**Files:** Modify `store-app.tsx`, `marketplace.module.css`, `premium.module.css`. Create `modules/storefront/layout/contrast.ts`. Test: `modules/storefront/layout/contrast.test.ts`, `store-app.test.tsx`.

**Interfaces produced:** `contrastRatio(a: string, b: string): number`, `isDarkColor(hex: string): boolean` (relative luminance under 0.18). Store root gets `data-surface="dark"` for a dark background and `data-scale="display"` when chosen; neither attribute exists otherwise.

- [ ] **Step 1: Write failing tests:** `contrastRatio("#000000", "#ffffff")` is 21; `isDarkColor("#14110f")` true, `isDarkColor("#fbf7f4")` false; the attributes appear only as described.
- [ ] **Step 2: Implement.** In dark, derive `--surface`, `--line` and `--muted` from the background and ink, and replace the hardcoded whites of the header, chips, cards, tiles, search, reviews, badges, filters, tab bar and product page through those variables. The light result must stay exactly as it is. Cart, checkout and dialogs stay light. In display scale: section headings `clamp(28px, 4.4cqi, 58px)`, section padding `clamp(48px, 8cqi, 112px)`, and the letter-spacing reset no longer applies to headings.
- [ ] **Step 3: Run tests. Commit:** `Support dark stores and display-size headings.`

---

## Part 2: The 8 sections

### Task 7: Photo sections

**Files:** Create `components/storefront/premium-photo-sections.tsx`. Modify `marketplace-home.tsx`, `premium.module.css`. Test: `components/storefront/premium-photo-sections.test.tsx`.

**Interfaces produced:** `HeroMoving`, `HeroDuo` (both take `{ title, subtitle, ctaLabel, photos: string[], cta: ActionTarget, heading: HeroHeading }`), `PhotoStrip`, `ScrollingWords`, `TileMosaic`. Full-width sections break out of `.inner` with `margin-inline: calc(50% - 50cqw)`.

- [ ] **Step 1: Write failing tests.**
  - Moving hero: seller photos, else auto products; never cover images. The first photo is in the server HTML, visible and preloaded, and the rest are requested after it loads. Title falls back to the store name. One `h1` on the home page. A failed photo is skipped. With motion off, reduced motion or data saver, one still photo and no pause button.
  - Two-photo hero: uses the first two photos; with one, it shows one.
  - Strip: repeats are `aria-hidden` and not focusable; needs 3 photos, otherwise hidden.
  - Words: seller words, else category names, else hidden with fewer than 2. Read once by screen readers.
  - Mosaic: complete tiles, else categories with a photo, else products; hidden with fewer than 2. A tile links where the seller set, else to its category or product.
  - Every section keeps its `section-{id}` anchor.
  - No photos at all: both heroes show the headline and button on the brand colour; strip and mosaic are hidden.
  - A section hidden from shoppers for lack of content shows an outline in the editor preview (`usePreviewEditing()` true) with its name and what to add, and nothing when it is false. Export it as `EmptySection({ label, hint })`; Tasks 8 and 9 use it for theirs.
  - The same section renders on a store page through the page renderer, without adding an `h1`.
- [ ] **Step 2: Run and see them fail. Step 3: Implement.** Photo changes every 5 s. Keep faces in view with `object-position: 50% 14%` in the hero and `50% 25%` in tiles, as in the mockup.
- [ ] **Step 4: Run and see them pass.** Commit: `Add moving hero, photo strip, scrolling words and tile mosaic.`

### Task 8: Product sections

**Files:** Create `components/storefront/premium-product-sections.tsx`. Modify `marketplace-home.tsx`, `premium.module.css`. Test: `components/storefront/premium-product-sections.test.tsx`.

**Interfaces produced:** `ProductSpotlight`, `ShopLook`, `TallCards`. Each takes products plus `onOpen(product)` and `onAdd(product)` from `MarketplaceHome`, and uses `priceLabel`, `cardInStock` and `cardName` from `modules/storefront/variants`.

- [ ] **Step 1: Write failing tests.**
  - Spotlight: the chosen product, else first featured, else first auto product; a chosen product that is gone falls back the same way. Price is the product's live price. Sold out shows "Sold out" and is disabled. A product with options opens its options. Price and button never carry `data-reveal`.
  - Look: points with a missing product are not rendered; no photo or no valid point hides the section. Points are buttons at least 44 px wide, named after the product, with `aria-pressed`. The first valid point is open at the start. Photo ratio is 4 / 3.4 at every width.
  - Tall cards: featured picks, else auto products when `autoFill`, else hidden. Works by swipe, arrow buttons and keyboard.
  - `autoFill` in the row and grid displays uses the same list, and never shows the words "Best seller" unless the product is one.
- [ ] **Step 2: Run and see them fail. Step 3: Implement. Step 4: Run and see them pass.** Commit: `Add product spotlight, shop the look and tall product cards.`

### Task 9: Story sections and headings

**Files:** Create `components/storefront/premium-story-sections.tsx`. Modify `marketplace-home.tsx`, `store-sections.tsx`, `premium.module.css`, `modules/storefront/layout/premium.ts`. Test: `components/storefront/premium-story-sections.test.tsx`.

**Interfaces produced:** `BeforeAfter`, `StorySteps`, `FestiveCountdown`; `FESTIVE_TEXT = { title: "Festive picks are here", ctaLabel: "Shop now" }` in `premium.ts`.

- [ ] **Step 1: Write failing tests.**
  - Before and after: hidden unless both photos load. A native range input named `Compare {beforeLabel} and {afterLabel}` moves the divider. Vertical page scrolling still works when a touch starts on it (`touch-action: pan-y`).
  - Story: hidden with fewer than 2 complete steps. With motion off, each step shows its own photo in the flow. With motion on, the photo stays in view and changes with the step; scrolling is never locked.
  - Festive: with no end date, shows the seller's title (or `FESTIVE_TEXT.title` if it is still "Ends soon") and no timer. Before the end, shows the timer. After it, no timer and `FESTIVE_TEXT`, whatever the seller's title said. Petals are `aria-hidden`, stop off screen, and exist only when motion is on. A `standard` countdown behaves exactly as today.
  - A home page with no visible hero has exactly one `h1`, the store name, for screen readers. Pages keep their current heading rule.
- [ ] **Step 2: Run and see them fail. Step 3: Implement. Step 4: Run and see them pass.** Commit: `Add before and after, story steps and the festive countdown.`

### Task 10: Editors

**Files:** Create `components/store-builder/premium-section-editors.tsx`. Modify `section-editors.tsx`. Test: `components/store-builder/premium-section-editors.test.tsx`.

**Interfaces consumed:** `PhotoField`, `StoreLinkField`, `UploadImage` from `page-section-editors.tsx`; `ProductPicker`; `TextField`, `AreaField`, `Choice` from `parts.tsx`. Changes use the function form of `onSettings`, because an upload can finish after other edits.

- [ ] **Step 1: Write failing tests.** Every new type and style has a form. Row lists add, remove, reorder, stop at their limits, and move focus as `FaqForm` does. Each photo field has its own `uploadKey` based on a stable row position, so a late upload never lands in another row after a reorder or removal. Look editor: a click places a point at the right percentage; dragging moves it; arrow keys nudge by 1 and Shift + arrows by 5; Delete removes it; each point lists its product picker. Missing content shows one line saying what to add, for example "Add 2 steps with photos to show this section." Before and after shows "Use real photos of your own product." Countdown gets a Style choice and hides "sets a timer" help when festive has no date. Featured products gets "Show my newest products when I haven't picked any".
- [ ] **Step 2: Run and see them fail. Step 3: Implement. Step 4: Run and see them pass.** Commit: `Add settings for the premium sections.`

### Task 11: Add section window and Motion control

**Files:** Create `components/store-builder/add-section-dialog.tsx`, `modules/storefront/layout/section-picks.ts`. Modify `section-list.tsx`, `customizer.tsx`, `page-editor.tsx`, `store-builder.module.css`. Test: `components/store-builder/add-section-dialog.test.tsx`, `section-list.test.tsx`, `customizer` tests.

**Interfaces produced:**

```ts
export type SectionPick = { key: string; type: SectionType; group: "Hero" | "Products" | "Photos" | "Story" | "Trust" | "Offers"; label: string; description: string; settings?: Record<string, unknown> };
export const SECTION_PICKS: SectionPick[];                             // every addable type once, plus "Moving photo hero" = hero with style "moving"
export function AddSectionDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; types: SectionType[]; context: SectionContext; sections: LayoutSection[]; onPick: (pick: SectionPick) => void })
```

- [ ] **Step 1: Write failing tests.** Every type in `SECTION_TYPES` except `catalog` has a pick. Used singletons are not offered, except Moving photo hero, which switches the existing hero's style, keeps its text and shows it if hidden. A new section goes before All products and opens its settings. The preview then scrolls to it and plays it once. Works by keyboard; at the section limit the button is disabled. Pictures animate on hover and focus only, and not in reduced motion. Page editor offers only `PAGE_SECTION_TYPES`.
  Motion: Customize → Theme starts with "Motion" (Off, Gentle, Lively) and "Play". Changing it saves the draft and plays once. Editing text, colour or a photo never plays. A half-written review and story step are still there after an autosave finishes while typing.
- [ ] **Step 2: Run and see them fail. Step 3: Implement. Step 4: Run and see them pass.** Commit: `Show sections before adding them, and let sellers choose motion.`

---

## Part 3: Layouts and looks

### Task 12: 6 looks

**Files:** Modify `modules/storefront/layout/themes.ts`. Test: `layout.test.ts`, `contrast.test.ts`.

Corners is the saved `radius`. Look values, from the mockup. All have `scale: "display"` and `card: "plain"`:

| id and name | background | ink | accent | secondary | body font | heading font | corners | header |
|---|---|---|---|---|---|---|---|---|
| `cinema` Cinema | #fbf7f4 | #2a1018 | #8f1239 | #b08d57 | manrope | playfair | sharp | inline |
| `runway` Runway | #f4f4f2 | #0b0b0b | #0b0b0b | #6b7280 | inter | inter | sharp | inline |
| `maison` Maison | #14110f | #f3e9dc | #d9b36c | #8c6a3f | manrope | playfair | sharp | inline |
| `spotlight` Spotlight | #ece9e2 | #22190f | #8a4b12 | #4b5d3a | manrope | dm-serif | rounded | inline |
| `living` Living | #f3f1ea | #23291f | #4b5d3a | #b45309 | manrope | manrope | rounded | inline |
| `utsav` Utsav | #fff8ec | #3d0a22 | #c2185b | #b45309 | poppins | poppins | pill | inline |

- [ ] **Step 1: Write failing tests.** 21 themes, unique ids; each look's `sections` lists the section types of its row in Task 13's table, in order; for each look, ink on background, button text on accent and muted text on background are at least 4.5. Installing any theme leaves `motion` unchanged. Installing an older theme sets `scale: "standard"`. Installing the Utsav theme on a store without a countdown gives a festive countdown with no end date; older themes still set 7 days (`withPresentation`). Themes set the same styles as their layout: extend `presentation` with `hero`, `featured?: "grid" | "tall"`, `countdown?: "festive"` and `autoFill?: true`.
- [ ] **Step 2: Implement. If a ratio fails, darken or lighten that one value and note it in the report. Step 3: Run. Commit:** `Add six premium looks.`

### Task 13: 6 layouts

**Files:** Modify `modules/storefront/layout/layouts.ts`. Test: `layout.test.ts`.

**Interfaces produced:**

```ts
// StoreLayoutPreset gains: premium?: true; look?: string (theme id). LayoutBlock gains: featured autoFill?: true; countdown style?: "festive"
export function applyLayoutPreset(current: StoreLayout | null, preset: StoreLayoutPreset, options?: { look?: boolean; keepBrandColors?: boolean }): StoreLayout
```

| id | Blocks, in order (each ends with `catalog`) | goal | recommendedFor |
|---|---|---|---|
| `cinema` | hero moving, scrolling_words, featured_products grid "New this week", tile_mosaic "Shop by category", photo_strip | brand | ethnic, fashion |
| `runway` | scrolling_words, featured_products tall "New in", shop_look, photo_strip | brand | fashion, sports |
| `maison` | hero duo, story_steps, featured_products grid "The collection", product_spotlight | brand | jewellery, gifts |
| `spotlight` | product_spotlight, scrolling_words, story_steps, featured_products row "Goes well with it" | single-product | beauty, wellness, ayurveda |
| `living` | tile_mosaic, shop_look "Shop this room", before_after, featured_products grid "Picked for you" | browse | home-decor, furniture, kitchen |
| `utsav` | countdown festive, tile_mosaic "Pick a gift", featured_products grid "Festive favourites", photo_strip | offer | gifts, food, handicrafts |

Living's mockup title "Loved right now" claims popularity, so it became "Picked for you". All premium featured blocks set `autoFill: true`. In Spotlight, the spotlight product is left out of the featured row.

- [ ] **Step 1: Write failing tests.** 17 layouts; block order as above. Applying a premium preset sets `motion: "lively"`; applying an older one leaves motion unchanged. With `look: true`, tokens and `themeId` become the look's; with `keepBrandColors`, accent and secondary stay; without `look`, tokens and `themeId` are unchanged. Applying Runway to a store with a written hero headline keeps that hero, hidden, and applying Cinema afterwards brings the same text back. A fresh festive countdown has `endsAt: null` and title "Festive picks are here"; the older Offer led layout still sets 7 days. A reused countdown keeps the seller's date. Applying an older layout after a premium one puts its countdown back to `standard` and turns `autoFill` off. Applying the same preset twice gives the same result.
- [ ] **Step 2: Run and see them fail. Step 3: Implement. Step 4: Run and see them pass.** Commit: `Add six premium layouts.`

### Task 14: Gallery

**Files:** Modify `components/store-builder/{layout-gallery,gallery-ui,theme-marketplace}.tsx`, `gallery.module.css`, `app/(site)/(storefront)/dev/store-builder-gallery/gallery-fixture.tsx`. Test: `components/store-builder/layout-gallery.test.tsx` (new).

- [ ] **Step 1: Write failing tests.** Premium layouts come first, then the current order; a "Premium" filter shows 6. Every block type and style has its own small drawing, none falls to the default. Preview shows the seller's own products with motion playing, and uses the same look and colour options as Apply. The apply window for a premium layout shows "Use the matching colours and fonts" ticked, with current and new colours side by side, and "Keep my brand colours" under it, unticked. Unticking the first disables the second. Sections that would stay hidden are marked "Add photos after". A store with a live cover sees "Your live cover won't show in this layout." for a layout that does not use covers. The window's text no longer says colours stay the same when they change. Older layouts keep today's window.
- [ ] **Step 2: Run and see them fail. Step 3: Implement.** Drawings move on hover and focus only. **Step 4: Run and see them pass.** Commit: `Show premium layouts first and let sellers take the matching look.`

### Task 15: Check the whole thing

**Files:** Modify `app/(site)/(storefront)/dev/marketplace-fixture/page.tsx` (`?motion=` and `?case=full|products|one|nophotos|empty`). Fix whatever this task finds, with a test for each.

- [ ] **Step 1: Automated.** In parallel: storefront tests, store-builder tests, typecheck, lint on changed files. Then `npm run build`, with no `.env.local` present. Compare failures with 77039bb.
- [ ] **Step 2: In the browser,** on the dev fixture: 17 layouts × 3 motion levels × 5 cases at 390 and 1280 px with a script that reports page errors, sideways scroll, broken images, elements still hidden after scrolling to the end, and the number of `h1`s. Then look at each premium layout by eye against the mockup, and at 320 px.
- [ ] **Step 3: By hand:** keyboard and screen reader names on shop the look, before and after, pause buttons and the Add section window; reduced motion; data saver; JavaScript off; reload halfway down.
- [ ] **Step 4: Speed.** Build base and branch, then measure the same fixture store on a mid-range Android profile with 4G: first-load script size, largest photo time, layout shift and scroll frame rate. The branch must be no worse for an existing layout. Report the numbers for Cinema as well.
- [ ] **Step 5: Rollback.** Load a premium design with the base code: the store still renders, with All products.
- [ ] **Step 6: Commit and report.** List what is not verified: signed-in apply, edit, publish and restore on a private store, and real photo times on the live server. Those happen at release, each step with the user's yes.

## Release notes to carry forward

- The plain-spot fixes reach all 30 stores when the code goes live.
- After a rollback, premium sections disappear from view but stay saved until the seller saves or publishes again.
- Cloudflare copy of resized photos is a separate step with its own yes.
