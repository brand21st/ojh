# Store Builder Part 2: Website Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merchants can prepare, edit and publish About, Contact, FAQ and landing pages one at a time, without changing their live home page.

**Architecture:** A new `storefront_pages` table holds each page's draft and published copy. Pages reuse the home page's section schema and renderer: `StorePayload` gains an optional `page`, and `MarketplaceHome` renders its sections in place of the home sections. Contact details and automatic FAQ answers come from live store facts, never from saved text.

**Tech Stack:** Next.js 16.4 (read the matching guide in `node_modules/next/dist/docs/` before writing routes), React 19, Supabase/PostgREST with RLS, zod, TanStack Query, vitest, PGlite for `*.pg.test.ts`.

**Spec:** `docs/superpowers/specs/2026-12-24-store-builder-part-2-pages-design.md`

## Global Constraints

- Work in `C:/pb-store-selling` on `feat/store-pages`, based on live 1653917. Never stage `.jolli/` or `.superpowers/`.
- Never create, copy or load `.env.local` (it is production). Never run `tests/**/*.live.test.ts`. No production write, push or deploy is part of this plan.
- A store with no published design renders its home page exactly as before. A store with no pages has an unchanged footer.
- Drafts never reach the public store or its API responses. Public loaders read only `published`.
- No new menu link kind: a page link is `{ kind: "url", value: "/pages/{slug}" }`.
- Limits: 30 pages per store, 20 sections per page, 30 written FAQ items, 12 featured products per page section. Slug: lowercase letters, digits and single inner hyphens, 60 characters at most, fixed after first publish.
- The AI Builder never generates `contact_details`, `faq` or `image_text`.
- Ready-made text never states anything PostBus does not know. Missing facts drop the sentence.
- Merchant-facing copy is plain English. Labels exactly: "Ready-made draft", "Draft", "Live", "Live · unpublished changes", "Hidden".
- Run one file with `npx vitest run <file>`; pg tests can time out under load, so rerun alone before calling one a failure.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. **Two people edit the same page, or save while publishing.** The later one gets "Someone else changed this page", nothing is lost. (Task 4)
2. **A menu or footer link to a page that was hidden or deleted.** Shoppers don't see the link. (Task 5)
3. **A shopper uses search, "View all" or a category on a page.** They land on the home product grid or category page, not on nothing. (Task 6)
4. **The new table is missing or a query fails.** Stores still load, without page links. (Task 5)
5. **Text with HTML or a `javascript:` link in a question, body or button.** It shows as text; the link is dropped. (Tasks 2 and 6)

## File map

| File | Responsibility |
|---|---|
| `supabase/migrations/20261224130000_storefront_pages.sql` | Table, checks, RLS, grants |
| `modules/storefront/layout/schema.ts` | Three new section types; page-only `hero.imageUrl` and `featured_products.productIds` |
| `modules/storefront/pages/content.ts` | Page content schema, section rules, slug rules, SEO fallbacks (client-safe) |
| `modules/storefront/pages/facts.ts` | `StoreFacts` type and automatic answers (client-safe) |
| `modules/storefront/pages/load-facts.ts` | Reads facts from the database |
| `modules/storefront/pages/ready-made.ts` | Ready-made and landing page drafts (pure) |
| `modules/storefront/pages/service.ts` | Merchant create, save, publish, hide, duplicate, delete |
| `modules/storefront/pages/public.ts` | Published page and page links for shoppers |
| `components/storefront/page-sections.tsx` | Contact, FAQ and image-with-text rendering |
| `app/(site)/(storefront)/store/[workspace]/pages/[slug]/page.tsx` | Public route, metadata, structured data |
| `components/store-builder/section-list.tsx` | Section list shared by Customize and the page editor |
| `components/store-builder/page-section-editors.tsx` | Settings forms for the new sections |
| `components/store-builder/{pages-panel,page-editor,use-store-pages}.ts(x)` | Pages screen, page editor, data hooks |

---

### Task 1: Table and access rules

**Files:**
- Create: `supabase/migrations/20261224130000_storefront_pages.sql`
- Test: `modules/storefront/pages/migration.pg.test.ts`

**Interfaces:**
- Produces: `public.storefront_pages(id uuid, organization_id uuid, slug text, kind text, draft jsonb, published jsonb, draft_updated_at timestamptz, first_published_at timestamptz, published_at timestamptz, created_at timestamptz, updated_at timestamptz)`

- [ ] **Step 1: Write the failing test.** Use the PGlite setup of `modules/storefront/store-builder-migration.pg.test.ts` (roles, two organizations, manager, operator, other owner). Apply the migration twice. Tests:
  - `manager can insert, update and delete a page of their store`
  - `operator can read but not write` (insert rejects; update and delete affect 0 rows)
  - `another store's owner sees no rows and cannot write`
  - `anon has no access` (select rejects with permission denied)
  - `one about, contact and faq per store, many custom pages`
  - `the same slug is allowed in two stores but not twice in one`
  - `rejects slugs "About", "a--b", "-a", "a/b", "" and 61 characters`
  - `rejects a page with neither a draft nor a published copy`
  - `deleting the organization deletes its pages`
- [ ] **Step 2: Run it.** `npx vitest run modules/storefront/pages/migration.pg.test.ts`. Expected: FAIL, migration file missing.
- [ ] **Step 3: Write the migration.** Additive and re-runnable, in the style of `20261120150000_store_builder.sql`. Unique `(organization_id, slug)`; partial unique `(organization_id, kind) where kind <> 'custom'`; kind in `about, contact, faq, custom`; slug check `^[a-z0-9]+(-[a-z0-9]+)*$` and length ≤ 60; check `draft is not null or published is not null`. RLS on: select `is_org_member`; insert, update and delete `inventory_writer`. Call the policy functions directly, as the neighbouring tables do; with at most 30 rows per store no new helper is needed. Revoke all from `anon` and `public`; grant select, insert, update, delete to `authenticated` and `service_role`.
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add storefront_pages table`.

### Task 2: Section types and page content rules

**Files:**
- Modify: `modules/storefront/layout/schema.ts`, `modules/storefront/layout/themes.ts` (`hasMerchantContent`), `modules/storefront/ai-site.ts` (section loop in `buildLayoutFromAi`)
- Create: `modules/storefront/pages/content.ts`
- Test: `modules/storefront/pages/content.test.ts`, extend `modules/storefront/layout/layout.test.ts`, `modules/storefront/ai-site.test.ts`

**Interfaces:**
- Produces, in `SECTION_SETTINGS`:
  - `contact_details: { title = "Get in touch", body(300), showWhatsapp, showPhone, showEmail, showAddress }` (switches default true)
  - `faq: { title = "Questions and answers", items: { question(150), answer(1000) }[] max 30, autoDelivery, autoPayment, autoTracking, autoReturns }` (default true)
  - `image_text: { title(80), body(1500), imageUrl: href, imageAlt(120), side: "left" | "right", ctaLabel(30), ctaHref: href }`
  - `hero.imageUrl: href` and `featured_products.productIds: uuid[] max 12`, both default empty and ignored by the home page
- Produces, in `content.ts`:
  - `PageKind = "about" | "contact" | "faq" | "custom"`, `MAX_PAGES = 30`, `MAX_PAGE_SECTIONS = 20`
  - `PAGE_SECTION_TYPES: SectionType[]` (all except `catalog` and `profile_tabs`)
  - `type PageContent = { title: string; sections: LayoutSection[]; seoTitle: string; seoDescription: string; showInFooter: boolean; noindex: boolean }` (title 80, seoTitle 70, seoDescription 160)
  - `normalizePageContent(raw: unknown): PageContent | null`
  - `normalizePageSections(raw: unknown): LayoutSection[]`
  - `isPageSlug(value: string): boolean`, `slugFromTitle(title: string): string` (falls back to `page`), `freeSlug(base: string, taken: string[]): string` (appends `-2`, `-3`, stays within 60)
  - `pagePath(slug: string): string` returning `/pages/{slug}`; `pageSlugFromHref(href: string): string | null`
  - `pageHeadingFromHero(content: PageContent): boolean`: true when the first visible section is a hero
  - `pageSeo(content, store: { storeName: string; logoUrl: string | null }): { title: string; description: string; image: string | null }`
  - `publishProblem(content: PageContent): string | null`

- [ ] **Step 1: Write failing tests.**
  - `a page never gets a product grid`: `normalizePageSections([])` is `[]`; `catalog` and `profile_tabs` entries are dropped.
  - `cover and profile heroes become intro on a page`.
  - `keeps at most 20 sections and 30 questions`.
  - `drops javascript: from ctaHref and imageUrl`: both become `""`.
  - `slugFromTitle("Diwali Sale 2026!")` is `diwali-sale-2026`; `slugFromTitle("ദീപാവലി")` is `page`; `freeSlug("about", ["about", "about-2"])` is `about-3`.
  - `pageSlugFromHref("/pages/about")` is `about`; also for `/pages/about#x` and `/pages/about?y=1`; `null` for `/pages/`, `https://x.com/pages/about` and `/category/a`.
  - `pageSeo` uses `"About us · Tekiom"`, the first visible section text cut to 160 characters at a word, and the first image, else the logo.
  - `publishProblem` returns `"Give the page a title."` and `"Show at least one section before publishing."`.
  - Layout: `the home layout still normalizes to the same sections` (existing snapshots unchanged), and home accepts the three new types.
  - AI: a model reply with `faq`, `contact_details` and `image_text` yields none of them.
  - `hasMerchantContent` is true for `faq` with items, `image_text` with body or image, and any `contact_details`, so applying a theme never drops them.
- [ ] **Step 2: Run the three files.** Expected: FAIL.
- [ ] **Step 3: Implement.** `normalizePageSections` shares `parseSection` and the singleton rule with `normalizeSections` but adds no catalog. In `ai-site.ts` skip the three types through one constant, `AI_EXCLUDED_SECTIONS`.
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add page sections and page content rules`.

### Task 3: Store facts, automatic answers and ready-made drafts

**Files:**
- Create: `modules/storefront/pages/facts.ts`, `load-facts.ts`, `ready-made.ts`
- Test: `modules/storefront/pages/facts.test.ts`, `ready-made.test.ts`

**Interfaces:**
- Produces:
  - `type Coverage = "all" | "some" | "none"`
  - `type StoreFacts = { contact: { whatsapp: string | null; phone: string | null; email: string | null; addressLines: string[] }; delivery: DeliverySettings; cod: Coverage; prepaid: Coverage; codAdvance: boolean; onlinePayment: boolean; returnsPolicy: boolean }`
  - `automaticAnswers(settings: LayoutSection<"faq">["settings"], facts: StoreFacts): { id: "delivery" | "payment" | "tracking" | "returns"; question: string; answer: string; link?: { label: string; href: string } }[]`
  - `factsForSections(sections: LayoutSection[], facts: StoreFacts): StoreFacts | null`: null when no visible contact or FAQ section; contact values whose switch is off everywhere are blanked, so they never reach the browser
  - `loadStoreFacts(supabase, organizationId): Promise<StoreFacts>`
  - `readyMadePage(kind: "about" | "contact" | "faq", store: { storeName: string; description: string | null; city: string | null; state: string | null; categories: string[] }): PageContent`
  - `landingPage(title: string, categoryId: string | null): PageContent`; `blankPage(title: string): PageContent`

- [ ] **Step 1: Write failing tests** with these exact answers:
  - Delivery, question "How much is delivery?": `Delivery is free.` / `Delivery is ₹60.` / `Delivery is ₹60. It is free on orders of ₹999 or more.` When COD is not `none` and the fee is above 0, append ` Cash on delivery adds ₹40.`
  - Payment, question "How can I pay?": parts joined as sentences. COD: `Cash on delivery is available.` or `Cash on delivery is available on selected products.` Prepaid with a live gateway: `You can pay online by UPI, card, net banking or wallet.` Prepaid without: `You can prepay the seller directly.` For `some`, add ` on selected products` before the full stop. `codAdvance`: `Some cash on delivery orders need part of the amount in advance.` No payment method at all: no payment answer.
  - Tracking, "How do I track my order?": `Open order tracking and enter your tracking number.` with link `/track`. That is the site's own address, as in the footer: render it as it is, not under the store.
  - Returns, "Can I return an item?": only when `returnsPolicy`: `Please read our returns policy.` with link `/returns`, which is under the store and goes through `storeHref`.
  - Each switch off removes its answer.
  - About with everything: title `About us`, one text block `Tekiom is an online store based in Kochi, Kerala. We sell Mugs, Lamps and Clocks.`, with the store description first when set. With no city, description or categories: `Tekiom is an online store.` No other sentence ever appears.
  - Contact: title `Contact us`, one `contact_details` section. FAQ: title `Questions and answers`, one `faq` section with no items and all switches on. All three have `showInFooter: true`.
  - Landing page: hero (`split`), trust badges, collection (given category), FAQ; `showInFooter: false`. Blank page: one empty text block.
  - `factsForSections` blanks `email` when every visible contact section hides it.
- [ ] **Step 2: Run both files.** Expected: FAIL.
- [ ] **Step 3: Implement.** Amounts use `formatStorePrice` from `modules/storefront/pricing.ts`. `loadStoreFacts` reuses `loadStoreFooterContext` for organization, email and policies, and counts products with `active` and `store_visible` (total, COD, prepaid, COD with advance) using head counts, so there is no 80-product limit. `onlinePayment` is `Boolean(await storefrontOnlinePaymentProvider(admin, organizationId))`.
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add store facts and ready-made pages`.

### Task 4: Page service and API

**Files:**
- Create: `modules/storefront/pages/service.ts`
- Modify: `lib/api/v1/inventory.ts` (new block beside the `builder` one), `modules/storefront/service.ts` (split the storage upload out of `uploadStorefrontAsset`), `modules/storefront/builder.ts` (export the ownership check for a section list)
- Test: `modules/storefront/pages/service.pg.test.ts`, extend `lib/api/v1-permissions.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `type StorePageSummary = { id: string; kind: PageKind; slug: string; title: string; status: "draft" | "live" | "hidden"; hasUnpublishedChanges: boolean; publishedAt: string | null }`
  - `type StorePageState = StorePageSummary & { content: PageContent; draftUpdatedAt: string | null; slugLocked: boolean }`
  - `listStorePages(supabase, ctx): Promise<{ pages: StorePageSummary[]; readyMade: Array<{ kind: "about" | "contact" | "faq"; title: string }> }>` (ready-made lists kinds with no row)
  - `createStorePage(supabase, ctx, input: { kind: "about" | "contact" | "faq" } | { kind: "custom"; title: string; template: "blank" | "landing" }): Promise<StorePageState>`; for a kind that already exists, returns the existing page
  - `getStorePage(supabase, ctx, id)`, `saveStorePageDraft(supabase, ctx, id, { content: unknown; slug: string; expectedDraftUpdatedAt: string | null })`, `discardStorePageDraft`, `publishStorePage(supabase, ctx, id, { expectedDraftUpdatedAt })`, `hideStorePage`, `duplicateStorePage`, each returning `StorePageState`; `deleteStorePage` returns `{ deleted: true }`
  - `uploadStorePageImage(supabase, ctx, file: File): Promise<{ url: string }>`
  - Routes under `inventory/storefront/pages`: `GET`, `POST`, `GET facts`, `POST image`, `GET|DELETE :id`, `PUT|DELETE :id/draft`, `POST :id/publish|hide|duplicate`

- [ ] **Step 1: Write failing tests** against PGlite (follow the client wrapper in `public-catalog.pg.test.ts`):
  - `publishing a page leaves storefront_settings byte-for-byte unchanged` (compare `row_to_json` before and after)
  - `a stale save is refused` with `Someone else changed this page. Reload to see the latest version.`; the same for a stale publish, and for a save that lands between a publish's read and write
  - `publish copies the draft, clears it, sets first_published_at once and writes an audit entry storefront.page_published`
  - `hide keeps the content and removes the published copy`; `publishing again brings it back at the same address`
  - `the address cannot change after the first publish, even while hidden`: `This page's address can't change after it has been published.`
  - `a taken address is refused`: `Another page already uses that address.`
  - `the 31st page is refused`: `You can have up to 30 pages.`
  - `another store's product or category id is refused`
  - `discarding a never-published page's draft is refused`; `discarding a live page's draft returns the live copy`
  - `opening About twice at once makes one page`
  - `duplicate makes a custom page named "Copy of …" with a free address and showInFooter false`
  - Permissions: `GET inventory/storefront/pages` needs product read; every other method needs product write.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Every write filters on `organization_id` and `id`. Save and publish are single conditional updates on the `draft_updated_at` value just read, treating zero returned rows as a conflict. Uploads use the existing type and 5 MB limits and the path `{org}/storefront/page-{timestamp}.{ext}`.
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add store pages service and API`.

### Task 5: Footer, menu and public loading

**Files:**
- Create: `modules/storefront/pages/public.ts`
- Modify: `modules/storefront/footer.ts`, `modules/storefront/service.ts` (`getStorefrontSettings`), `modules/storefront/public.ts`, `modules/storefront/preview.ts`, `components/storefront/store-types.ts`, `components/storefront/storefront-footer.tsx`, `components/store-builder/storefront-footer-form.tsx`, `modules/storefront/host-seo.ts` (`storeSitemap`)
- Test: `modules/storefront/pages/public.pg.test.ts`, extend `footer.test.ts`, `preview.test.ts`, `host-seo.test.ts`

**Interfaces:**
- Produces:
  - `type StorePageLink = { slug: string; title: string; showInFooter: boolean }`
  - `loadPublishedPageLinks(supabase, organizationId): Promise<StorePageLink[]>`; any error is logged and returns `[]`
  - `getPublicStorePage(supabase, workspace: string, slug: string): Promise<{ store: StorePayload; content: PageContent; kind: PageKind }>`; throws `RESOURCE_NOT_FOUND` when missing, hidden, never published, or the store is not public
  - `StoreFooterSources.pages?: StorePageLink[]`, `StoreFooter.pages: StoreFooterLink[]`, footer section key `pages` (label "Pages", default on)
  - `StorePayload.pageSlugs?: string[]`, `StorePayload.facts?: StoreFacts | null`, `StorePayload.page?: { kind: PageKind; slug: string; content: PageContent } | null`
  - `StorefrontPreviewDrafts.page?: StorePayload["page"]`, `StorefrontPreviewSettings.pageLinks?: StorePageLink[]`, and a `facts?: StoreFacts` input to `buildStorefrontPreview`
  - `loadLayoutSectionProducts(supabase, organizationId, layout: Pick<StoreLayout, "sections">, activeCategoryIds?, options?: { pageFeatured?: boolean })`: with `pageFeatured`, fills `result[section.id]` from `featured_products.productIds`

- [ ] **Step 1: Write failing tests.**
  - `a store with no pages has the same footer as before` (deep equal except `pages: []`)
  - `footer lists published pages with showInFooter, in About, Contact, FAQ, then title order`; nothing when the switch is off
  - `draft text never appears in getPublicStorePage or loadPublicStorefront output` (search the JSON for a marker string saved only in a draft)
  - `a missing table gives no page links and the store still loads`
  - `hidden, unpublished and unknown pages, and pages of a store that is not public, are not found`
  - `facts are absent from a store with no contact or FAQ section`
  - `a page's featured products come from its own list and leave store.products.featured unchanged`
  - `the sitemap lists published pages and skips noindex ones`
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Links select only `slug`, `published->>title` and the footer switch. Home and page payloads both set `pageSlugs`; `facts` goes through `factsForSections`.
- [ ] **Step 4: Run them again,** plus `npx vitest run modules/storefront`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: load published pages, footer links and facts`.

### Task 6: Public pages

**Files:**
- Create: `components/storefront/page-sections.tsx`, `app/(site)/(storefront)/store/[workspace]/pages/[slug]/page.tsx`
- Modify: `components/storefront/marketplace-home.tsx`, `components/storefront/store-app.tsx`, `components/storefront/marketplace.module.css`, `modules/storefront/host-seo.ts`
- Test: `components/storefront/store-page.test.tsx`, extend `store-app.test.tsx`, `host-seo.test.ts`

**Interfaces:**
- Consumes: `StorePayload.page`, `automaticAnswers`, `pageSeo`, `pageHeadingFromHero`, `pageSlugFromHref`.
- Produces: `ContactDetailsSection`, `FaqSection`, `ImageTextSection`; `pageStructuredData(input: { kind: PageKind; content: PageContent; facts: StoreFacts | null; storeName: string; url: string; storeUrl: string })`

- [ ] **Step 1: Write failing tests.**
  - `the home page markup is unchanged for a store without pages`: capture the rendered home HTML at the base commit as a snapshot first, then keep it equal
  - `a page has exactly one h1`, with a hero first and without a hero
  - `question text with <b> shows as text`
  - `View all and Shop buttons on a page link to the store home #all-products; a category opens /category/{slug}`
  - `pressing Enter in search on a page goes to the store home with ?q=`, and typing does not change the page address
  - `a menu link to a page not in pageSlugs is not rendered`; a normal web link is
  - `a page hero uses its own image, else a product photo, never the cover`
  - `adding to cart from a page's collection updates the cart count`
  - `the tracking answer links to /track on both the store path and a store subdomain; the returns answer links under the store`
  - `an image that fails to load leaves the text readable`
  - `contact links are tel:, mailto: and https://wa.me/91…`; missing values render nothing; a contact section with no values left renders nothing
  - `FAQPage lists exactly the questions on the page`; About, Contact and custom pages give `AboutPage`, `ContactPage`, `WebPage`; `</script>` in a title is escaped
- [ ] **Step 2: Run them.** Expected: FAIL (the unchanged-home snapshot passes).
- [ ] **Step 3: Implement.** `MarketplaceHome` picks its sections from `store.page` when present and swaps its scroll-to-grid actions for links. Pages always set `marketplace: true` and carry tracking and bundles. `detail` still wins, so opening a product works from a page. Use `<details>` for questions. Metadata follows the policy page: canonical, Open Graph, and `robots: { index: false }` when `noindex`.
- [ ] **Step 4: Run them again,** then start the dev server through the preview tool and open a page that does not exist. Expected: tests PASS; HTTP status 404, not 200. `loading.tsx` in the parent folder can commit a 200 before `notFound()`; if so, decide it in `generateMetadata` or as the Next guide says.
- [ ] **Step 5: Commit** `feat: show store pages to shoppers`.

### Task 7: Section editors and shared section list

**Files:**
- Create: `components/store-builder/section-list.tsx`, `components/store-builder/page-section-editors.tsx`
- Modify: `components/store-builder/customizer.tsx`, `components/store-builder/section-editors.tsx`
- Test: `components/store-builder/section-list.test.tsx`, `components/store-builder/section-editors.test.tsx`

**Interfaces:**
- Produces:
  - `SectionList({ sections, types, max, title, intro, canWrite, onChange, onSelect })`: today's list, drag, arrows, hide, remove and add menu, moved out of `customizer.tsx`
  - `SectionSettingsForm` gains `context: "home" | "page"` (default `"home"`) and `onUploadImage: (file: File) => Promise<string>`
  - `HeaderForm` gains `pages: StorePageLink[]`

- [ ] **Step 1: Write failing tests.**
  - `Customize still lists, moves, hides, removes and adds sections`, with the catalog marked Required
  - `on a page, Featured products edits its own list and never calls onFeatured`
  - `on a page, the hero offers only intro, split and statement and an image upload`; on home the hero shows neither the image field nor any other change
  - `FAQ: add, edit, move and remove a question; four automatic switches`
  - `menu: choosing "A page" saves { kind: "url", value: "/pages/about" }`, reopening shows "A page" selected, and with no live pages the choice says "Publish a page first"
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Move the list without changing its look. Uploads resize with `optimizeImageFile` to 1600 px like the logo's flow.
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: edit contact, FAQ and image sections`.

### Task 8: Pages screen

**Files:**
- Create: `components/store-builder/use-store-pages.ts`, `components/store-builder/pages-panel.tsx`
- Modify: `app/(site)/dashboard/store-builder/pages/page.tsx`
- Test: `components/store-builder/pages-panel.test.tsx`

**Interfaces:**
- Consumes: Task 4 routes and types.
- Produces: `useStorePages()`, `useStorePage(id: string)`, `useStoreFacts()`, `useStorePageMutations()` with `create, saveDraft, discard, publish, hide, duplicate, remove`

- [ ] **Step 1: Write failing tests.**
  - `a new store shows About us, Contact us and Questions and answers as "Ready-made draft"`
  - `Open creates the page once and goes to its editor`, even on a double click
  - `each status shows its exact label; View appears only for live pages and opens the public address`
  - `Copy link copies the public address of a live page`; `Hide and Duplicate call their routes`
  - `Delete asks first and says the address will stop working`
  - `Add page needs a title and offers Blank and Landing page`
  - `someone without edit rights sees the list but no actions that change it`
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** per the spec's Pages screen. Navigation and Policy panels stay below, with the Navigation text now mentioning pages.
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add the Pages screen`.

### Task 9: Page editor

**Files:**
- Create: `components/store-builder/page-editor.tsx`, `app/(site)/dashboard/store-builder/pages/[id]/page.tsx`
- Modify: `app/(site)/dashboard/store-builder/layout.tsx` (full width for the editor route)
- Test: `components/store-builder/page-editor.test.tsx`

**Interfaces:**
- Consumes: `SectionList`, `SectionSettingsForm`, `buildStorefrontPreview` with `drafts.page` and `facts`, Task 8 hooks.
- Produces: `StorePageEditor({ id: string })`

- [ ] **Step 1: Write failing tests.**
  - `edits autosave after the same delay as Customize`, and Publish saves first
  - `a conflict stops autosave and offers Reload`; unsaved text stays on screen until then
  - `Publish is blocked with the reason for an empty title or no visible section`
  - `the address field follows the title until edited, and is read-only after first publish with the reason shown`
  - `Google fields show the fallback as the placeholder and a character count`
  - `About shows the hint "Add your story and a photo"; Contact shows "Add your support hours"; neither is in the saved content`
  - `the preview uses the published design, not the Customize draft`
  - `without edit rights every field is disabled`
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Two panels, Sections and Page settings. Follow the draft-sync approach in `customizer.tsx`.
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add the page editor`.

### Task 10: Click to edit

**Files:**
- Modify: `modules/storefront/preview.ts`, `components/storefront/store-preview-frame.tsx`, `components/storefront/marketplace-home.tsx`, `components/storefront/marketplace.module.css`, `components/store-builder/parts.tsx`, `customizer.tsx`, `page-editor.tsx`
- Test: `components/storefront/store-preview-frame.test.tsx`, extend `preview.test.ts`

**Interfaces:**
- Produces:
  - `type PreviewTarget = { area: "section"; id: string } | { area: "header" } | { area: "footer" }`
  - Messages `postbus:store-preview-mode` `{ edit: boolean; selectedId: string | null }` (parent to frame) and `postbus:store-preview-select` `{ target: PreviewTarget }` (frame to parent), with type guards `isPreviewModeMessage` and `isPreviewSelectMessage`
  - `StorefrontPreviewPane` gains `onSelect?: (target: PreviewTarget) => void` and `selectedId?: string | null`. The Edit/Browse switch shows only when `onSelect` is set.

- [ ] **Step 1: Write failing tests.**
  - `in Edit, clicking a product sends its section and does not open the product or add to cart`
  - `in Browse, clicking behaves as today and sends nothing`
  - `clicking the header or footer sends that area`
  - `selecting a section scrolls the preview to it`
  - `messages from another origin or window are ignored`, on both sides
  - `the public store has no edit attributes in its markup`
  - `panes without onSelect show no switch and stay in Browse`
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** In previews only, wrap each section in a `display: contents` element carrying its id and label, and outline its first child, so page layout does not shift. In Customize, header and footer clicks open those panels; in the page editor they do nothing.
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: click a section in the preview to edit it`.

### Task 11: Whole-feature check

**Files:**
- Create: `app/(site)/(storefront)/dev/store-pages-fixture/page.tsx` (404 in production, like the other dev fixtures; sample data, no database)

- [ ] **Step 1:** Run in parallel where memory allows: `npx vitest run --exclude ".superpowers/**" --exclude "tests/**/*.live.test.ts"` split into pg and non-pg halves. Expected: only the known baseline failures listed in the Part 1 ledger.
- [ ] **Step 2:** `npm run typecheck`, then `npx eslint` on changed files, then `npm run build`. Expected: exit 0 each.
- [ ] **Step 3:** With the preview tool, open the fixture and check at 375 px and desktop: About, Contact, FAQ and a landing page; one h1; no sideways scroll; keyboard focus on questions; add to cart; the page editor, clicking a section, Edit and Browse. Save screenshots.
- [ ] **Step 4:** Rollback check: run 1653917's `normalizeStoreLayout` and `normalizeStorefrontFooterConfig` on data saved by the new code. Expected: menu, design and footer survive; only the new section types are dropped.
- [ ] **Step 5: Commit** `test: add store pages fixture`.

## Release (separate approvals, not part of the build)

1. Confirm what is live and merge it in if it has moved.
2. Apply `20261224130000_storefront_pages.sql` to production, then check the table, its policies and that anonymous access is refused.
3. Push the release branch and deploy. Check existing stores' home pages, footers and checkout totals match the pre-deploy capture.
4. Rollback is redeploying the previous commit; the unused table is harmless.
