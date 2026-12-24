# Store Builder Part 2: real website pages

Date: 2026-12-24. Part 2 of the roadmap in `2026-12-23-store-builder-ecommerce-design.md`. Base: live commit 1653917. Lines marked **Call** are decisions made while writing this, not something the user said.

## Intent

A merchant should be able to run their whole online shop on PostBus without Shopify or WooCommerce. Today a store has a home page, products, categories and four plain-text policy pages. It has nowhere to say who the seller is, how to reach them or how delivery works, and no page to send ad traffic to.

Production on 2026-12-24: 30 stores, all public. 1 has published a Store Builder design and 4 have a draft. 29 have a business phone. 1 has a published shipping policy and none has a returns policy. So pages must be useful before the merchant writes anything, and must not depend on policies being filled in.

## Success looks like

A seller who has never opened the builder opens Pages, sees About, Contact and FAQ already prepared, checks Contact and publishes it. It is live in their store footer, and their home page has not changed.

## Goals

1. About, Contact, FAQ and landing pages built from sections.
2. Ready-made drafts for About, Contact and FAQ.
3. Each page publishes, updates and hides on its own.
4. A Google title and description per page.
5. Clicking a section in the preview opens its settings.

## Non-goals

Contact form or inbox, blog (Part 5), custom domains (Part 3), reviews (Part 4), AI-written pages, version history for pages, SEO fields for products and categories, moving policy pages into the builder.

## Anti-goals

- Publishing a page changes a live home page, header or design.
- PostBus publishes anything the merchant has not published.
- A ready-made page states something PostBus does not know (years in business, delivery days, a returns promise).
- A published page shows an old delivery charge or phone number.

## Constraints

- A store with no published design must render its home page exactly as before.
- Drafts never reach the public store or its API responses.
- After a rollback to older code, stores, menus and saved designs must still work.
- The migration is additive and is applied before the code is deployed. Migration, push and deploy each need the user's own yes.

## Approaches

| Approach | Trade-off |
|---|---|
| **A. Pages stored and published separately (chosen by the user)** | A page can go live without touching the home page. Needs a new table; a top-menu link still goes live with the design. |
| B. Pages inside the store design | One Publish button and shared history, but publishing a page also publishes unfinished home page changes, switches 29 stores to the builder's home page, and restoring a design restores old page text. |
| C. More plain-text pages like the policies | Quick, but no landing pages and no sections. |

## Design

### Storage

New table `storefront_pages`, one row per page: organization, slug, kind (`about`, `contact`, `faq`, `custom`), draft, published copy, `draft_updated_at`, `published_at`, timestamps. Draft and published copy each hold: title, sections, Google title, Google description, "show in footer", "hide from search engines". Unique on organization + slug, and at most one each of about, contact and faq per organization.

- Members can read; `inventory_writer` (owner, admin, manager) can write, as for the store design. Anonymous users get no access: the public store reads the published copy through the server.
- Saving and publishing use the same "someone else changed this draft" check as the store design. Publishing copies draft to published in one statement and writes an audit log entry.
- **Call:** at most 30 pages per store and 20 sections per page.

### Address

- **Call:** pages live at `/pages/{slug}` under the store (`/store/{store}/pages/{slug}`, or `/pages/{slug}` on the store's own subdomain). A top-level address like `/about` could clash with policies, app routes and later parts such as blog and accounts.
- Slugs are lowercase letters, digits and hyphens, up to 60 characters, suggested from the title. Defaults: `about`, `contact`, `faq`.
- **Call:** the slug can change until the page is first published, then it is fixed, so shared links and ads keep working.

### Ready-made drafts

Pages always lists About, Contact and FAQ. Until the merchant opens one, it is only a suggestion built from current store details, and nothing is stored. Opening it saves it as a draft. Deleting it brings the suggestion back.

- **About:** store name; city and state if known; the store description if set; up to three category names ("We sell …"). Sentences with missing facts are left out. A hint beside the editor, never in the page, suggests adding the seller's story and a photo.
- **Contact:** the Contact section below. **Call:** the free-form contact text in policies is not copied, because it often repeats phone numbers that would go stale. A hint suggests adding support hours.
- **FAQ:** the FAQ section with automatic answers on and no written questions.

### New sections

All three can also be added to the home page. The AI Builder must not generate them, so it can't invent answers or contact details.

- **Contact details:** WhatsApp, phone, email and address, each with a show/hide switch. Values are read from the business profile each time the page loads, so they can't go stale. Missing values are left out. The footer already shows the same details publicly.
- **FAQ:** up to 30 written questions and answers, plus automatic answers with a switch each. Automatic answers are worked out from live settings each time the page loads:
  - delivery charge, free delivery amount and COD fee;
  - ways to pay, worked out from every product shoppers can see. A method some products refuse is described as "on selected products"; one no product allows is left out. Online payment is mentioned only when a live gateway is connected; without one, prepaid is described as checkout does, as paying the seller directly;
  - how to track an order;
  - returns, only when a returns policy is published, linking to it.
- **Image with text (Call):** one uploaded image, heading, text and optional button, image left or right. An About page without a photo looks unfinished, and today's sections only accept a pasted image address. It uses the same kind of upload as the store logo.

### Which sections a page can use

Every home page section except the product grid with search and filters, profile tabs, and the cover and profile styles of the hero banner. Those belong to the home page. **Call:** landing pages show products through Collection, Best sellers, Featured products and Bundles.

**Call:** two sections work differently on a page, so that a landing page never depends on the home page:

- **Featured products** has its own list of up to 12 products. The store-wide list used by the home page is neither read nor changed.
- **Hero banner** has its own optional uploaded image. Without one it shows a product photo, never the home page's cover. The home page hero is unchanged.

A page has exactly one main heading: the hero's when a visible hero comes first, otherwise the page title.

### How a page looks and behaves

- It uses the store's published colours, fonts, header, menu, footer, WhatsApp button and cart. A store with no published design gets the same header, footer and accent colour as its home page today. (Checked 2026-12-24: live stores use the marketplace renderer with or without a published design, so `STOREFRONT_MARKETPLACE_ENABLED` is on. Pages always use that renderer. If the flag is off, pages still work, including bundles and pixels, but the home page keeps its older look.)
- Adding to cart, checkout and tracking pixels work as on the home page.
- "View all" and "Shop" actions that scroll to the product grid on the home page go to the store home's product grid from a page. Category actions go to the category page.
- A missing, hidden or never-published page is a normal 404. If the store itself is not public, its pages are not either.

### Footer and menu

- Published pages with "show in footer" on appear in a new footer group called "Pages". It has its own switch in footer settings, on by default. **Call:** "show in footer" starts on for About, Contact and FAQ, and off for landing pages. A store with no published pages has an unchanged footer.
- The menu editor gets "A page" as a link choice. It is saved as the existing web-link kind with the value `/pages/{slug}`: older code drops the entire menu when it meets an unknown link kind. A menu link to a page that is not live is not shown to shoppers.

### Google and sharing

- Google title falls back to "Page title · Store name". Description falls back to the page's first text. The share image is the page's first image, else the logo.
- Structured data: AboutPage, ContactPage, FAQPage (only questions visible on the page), otherwise WebPage.
- Published pages join the store's sitemap where stores have one (subdomains), unless hidden from search engines. Landing pages have that switch too, off by default.

### Pages screen

```
Pages                                        [+ Add page]
  About us    Ready-made draft                    [Open]
  Contact     Live · unpublished changes   [Edit] [View]
  FAQ         Hidden                              [Edit]
  Diwali sale Live                         [Edit] [View]
```

Existing Navigation and Policy panels stay below. Row menu: Copy link, Duplicate, Hide, Delete. Hiding keeps the content; Delete asks first and says the address will stop working. "Add page" asks for a title and starts from blank or a landing page (hero, trust badges, collection, FAQ).

### Page editor

Opens at `/dashboard/store-builder/pages/{id}` and works like Customize: section list and settings on the left, preview on the right, autosave, Publish and Discard changes. A Page settings panel holds title, address, Google fields and the two switches. The preview uses the store's published design, because that is what shoppers will see.

People without edit rights can look but not change anything.

### Click to edit

- In Customize and the page editor the preview has two modes: **Edit** (default) and **Browse**. Browse is today's behaviour, where products open and carts work.
- In Edit, pointing at a section outlines it and shows its name; clicking opens its settings and nothing else happens. In Customize, the header and footer open their own panels.
- Selecting a section in the list scrolls the preview to it. The list remains the keyboard route.
- Other previews (layout gallery, AI Builder) stay in Browse. The preview only exchanges messages with its same-origin parent, as today.

## Errors

- If page links can't be loaded, the store still renders, without them.
- A product, category or image that no longer exists is skipped, as on the home page.
- Publishing is refused if the title is empty, the address is taken, or the page has no visible section.

## Checks before release

- Database tests: another merchant or an anonymous user can't read or write a page; viewers can't write; a stale save is refused; publishing a page leaves `storefront_settings` unchanged.
- Unit tests: ready-made text with every fact missing; automatic answers against delivery and payment settings; section rules; a page's featured list and hero image leaving the home page's alone; menu link to a hidden page; one main heading.
- Regression: home page output and footer for a store with no pages match today's.
- In a browser on local data: publish, hide, edit by clicking, phone width, add to cart from a landing page.
- Full unit, database, type, lint and build checks against the known baseline.

## Left to the builder

Column types and names, API route shapes, component split, outline styling, exact ready-made sentences within the rules above, and how the section renderer is shared between the home page and pages.
