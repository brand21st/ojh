# Premium stores: animated layouts, new sections and a Motion choice

Date: 2026-12-25. Base: live commit 77039bb. Branch: `feat/premium-stores`. Lines marked **Call** are decisions made while writing this, not something the user said.

Visual reference: `2026-12-25-premium-stores-mockup.html` (open it through a local web server, or the photos will not load). The user approved its 6 layouts and 8 sections "as shown". It is a throwaway: copy its look and behaviour, not its code.

## Intent

In the user's words: "stores look too plain, make them look premium and animated". The seller should get a store that looks designed, without designing it.

What makes the live store TEKIOM look plain (checked 2026-12-25):

- Categories without a photo show a big single letter.
- Rows with 1 or 2 products leave most of the row empty.
- Product photos took about 5 seconds to appear. Each photo is resized on the server the first time it is asked for (about 0.4 to 0.65 s alone, about 5 s when a page asks for many at once). Asked for again, the same photo takes about 0.1 s. Cloudflare does not keep a copy.
- Sections share the same heading size, spacing and white background, and nothing moves on scroll.

Who has what: on 2026-12-24 there were 30 stores. 1 had published a Store Builder design and 4 had a draft. The other 25 have neither. All 30 are drawn by the same marketplace page code, because the marketplace flag is on in production; a store with no published design gets the default sections.

## Success looks like

A seller with at least 6 products with decent photos, and nothing else filled in (no featured list, no categories, no covers), applies Cinema, publishes, and has a store that looks like the mockup. A shopper on a budget Android phone scrolls it without stutter and can add to cart at any moment.

## Goals

1. Fix the plain spots.
2. A Motion choice (Off, Gentle, Lively) that animates every layout, old and new.
3. 6 premium layouts, each with a matching look.
4. 8 new sections, on the home page and on store pages.
5. Sellers see sections and motion before they add or publish them.

## Non-goals

3D, scroll-locked scenes, undo and redo in Customize, AI-written premium layouts, uploaded video files, changes to cart, checkout or the product page beyond the look's colours and fonts, publishing designs for stores that have none, and changing the 11 older layouts beyond Motion and the plain-spot fixes.

## Anti-goals

- Motion that delays or hides a price or an Add to cart button.
- A premium layout that shows empty boxes, sample text or invented claims to shoppers.
- A live store that starts moving, or changes structure, without its seller choosing it.
- A slower store. The premium look must not cost the shopper a longer wait.

## Constraints

- No database change. The design is saved as JSON in the existing draft and published columns.
- A store with no published design keeps its sections, order, text, colours and fonts. It gets the plain-spot fixes below and nothing else.
- Old saved designs must load unchanged, with Motion off.
- Older code drops section types it does not know. After a rollback, premium sections vanish from view but stay in the published data until the seller saves or publishes again. The release notes must say so.
- Product and category references go through the existing ownership checks. Photos in the new sections must be the store's own uploads or its product photos; other web links are refused, because no ownership check for images exists today.
- A design that points at a deleted product must still save and publish. Today the home design is refused in that case. Missing products and categories are taken out instead, as store pages already do.
- Push, deploy and any Cloudflare change each need the user's own yes.

## Approaches

| Approach | Trade-off |
|---|---|
| **1. Premium collection (chosen by the user)** | Fix the plain spots, add Motion, 6 layouts and 8 sections. The most work, and covers everything asked for. |
| 2. Polish only | The same fixes and Motion, with no new structures. Quickest, but stores still share the same 11 layouts. |
| 3. Cinematic | Scroll-driven scenes and 3D. Most striking, but heavy on budget phones and helps the fewest sellers. |

An animated copy of each layout was also ruled out: it doubles the gallery and leaves two versions to maintain. One Motion setting does the same job.

## Design

### 1. Motion

- A new `motion` setting on the store design: `off`, `gentle` or `lively`. Missing or invalid means `off`. It sits beside the theme settings, not inside them, so changing theme never changes it. It also applies to the store's pages and product pages.
- **Gentle:** sections fade and rise slightly, once. **Lively:** larger movement, one item after another, photos unmask, hero photos drift faster, moving rows run faster. Timings start from the mockup.
- What moves on existing sections: section headings, product cards, category tiles, banners, reviews and images rise in the first time they are scrolled to.
- Rules, at every level:
  - Everything is visible in the page as sent by the server and without JavaScript. Only things below the first screen may start hidden. The one exception is the hero headline, which slides in within 1.2 s.
  - An item finishes arriving within 0.9 s of being reached, including the one-after-another delay.
  - The All products grid never animates when it filters, sorts, searches or loads more.
  - Shoppers whose device asks for reduced motion get `off`. With data saver on, the moving hero shows one still photo.
  - Anything that keeps moving for more than 5 seconds has a visible pause button, and stops while off screen.
  - Only position, scale, opacity and clipping are animated, so scrolling stays smooth.
- **Call:** CSS plus one small scroll observer. The `motion` library is not added to the storefront, to keep it light.
- **Call:** a new Motion control sits at the top of Customize → Theme, with a Play button that replays the preview. Editing text never replays animations.
- **Call:** applying a premium layout sets Motion to Lively. Applying one of the 11 older layouts, or a theme, leaves Motion as it is.

### 2. Plain spots

**Call:** these reach all 30 stores as soon as the code is live, with or without a published design. They change how existing content is drawn, never which sections appear.

- **Category without a photo:** use the photo of a product in that category. If there is none, show a text tile in the brand colour with the category name inside it. The big single letter goes. Applies to every category style.
- **Short product rows:** 1 product becomes one wide card with the photo beside its details. 2 or 3 products fill the width. 4 or more stay a swipeable row. On phones, 1 is full width and 2 sit side by side.
- **Photos:** request fewer different sizes, load the first screen's photos first, and show a soft placeholder in the store's own colour instead of a blank box. Target: a repeat view of the first screen's photos within 1.5 s on a 4G phone.
- **Cloudflare copy of resized photos:** this would make first visits fast too. It is a setting outside the code, so it is a separate step with its own yes. If it is done, photos must be served in one format, because Cloudflare would otherwise hand one browser's format to another.
- **Made-up review:** Add review starts blank. **Call:** a saved review that exactly matches the sample ("Lovely quality and quick delivery!" by "Customer") is hidden from shoppers, and Customize tells the seller why.

Bigger type and more spacing come with the premium looks, so a live store never changes style by itself.

### 3. The 8 new sections

The home page and store pages can use all of them. Every one hides itself from shoppers when it has nothing real to show; the editor shows an outline saying what to add.

| Section | Seller sets | If left empty |
|---|---|---|
| Moving photo hero | Headline, text, button, up to 5 photos | Product photos; store name as headline |
| Scrolling photo strip | Up to 12 photos, each with an optional link | Product photos |
| Big scrolling words | Up to 8 words or short phrases | Category names; hidden with fewer than 2 categories |
| Product spotlight | One product, heading, text, optional photo | First featured product, or else the newest one with a photo |
| Before and after | Two photos and their labels | Hidden |
| Shop the look | One photo, up to 5 points, a product for each | Hidden |
| Tile mosaic | Up to 6 tiles: photo, label, link | Categories, or else products with photos |
| Story steps | 2 to 5 steps: photo, heading, text | Hidden until 2 steps are complete |

- **Call:** the moving photo hero is saved as a new style of the existing hero, because a home page has one main headline. In the section picker it still appears as its own choice; if a hero already exists, choosing it switches that hero's style and keeps its text.
- **Covers** are not used by the moving photo hero. A cover carries its own offer, link and schedule, and its wide shape would crop badly. If the store has live covers, the apply window says they will not show in this layout.
- **Prices** always come live from the product. A deleted, hidden or missing product drops out of spotlight and shop the look. A sold-out one shows Sold out. A product with options opens its options.
- **Shop the look editor:** tap the photo to place a point, drag to move it, arrow keys nudge it. Points are stored as percentages of the photo, and the photo keeps its shape on every screen so points stay on the product.
- **Before and after** works by drag, touch and arrow keys. The editor says "Use real photos of your own product."
- **Story steps** keep the photo in view while the text scrolls. It never locks scrolling. With Motion off, each step shows its own photo.
- **Photos** use the existing upload used by store pages, with the same size limits and an image description field.
- **AI Website Builder** does not use the new sections in this version, so it cannot invent content for them.

### 4. The 6 premium layouts

| Layout | Sections in order | Goal | Best for |
|---|---|---|---|
| Cinema | Moving photo hero, scrolling words, featured products, tile mosaic, photo strip | Brand | Sarees, fashion |
| Runway | Scrolling words, featured products as tall swipe cards, shop the look, photo strip | Brand | Clothing |
| Maison | Two-photo hero, story steps, featured products, product spotlight | Brand | Jewellery, gifts |
| Spotlight | Product spotlight, scrolling words, story steps, featured products | Few products | Beauty, wellness |
| Living | Tile mosaic, shop the look, before and after, featured products | Browsing | Decor, furniture, kitchen |
| Utsav | Festive countdown with petals, tile mosaic, featured products, photo strip | Offers | Gifts, festivals, sweets |

- **Featured products fill themselves.** In these 6 layouts, a store that has picked none shows its newest products that have photos, without calling them best sellers. The section says so in Customize, and picking products replaces them. Other designs keep today's rule: nothing picked, nothing shown.
- Best sellers and upsells are left out of these layouts, because most stores do not have the sales or links to fill them.
- Every layout ends with **All products**, with search and filters. The mockup left this out, but stores need it.
- Three existing sections get a new style for these: hero "two photos" (Maison), featured products "tall cards" (Runway), countdown "festive" (Utsav). Petals fall only when Motion is on.
- Each layout has exactly one main heading for search engines, even when it has no hero.
- Applying one follows today's rules: goes to the draft only, reuses what the seller wrote, deletes nothing. Today a written hero, trust badge or countdown can be lost when a layout does not use it, so the "seller wrote this" check is extended to those three and to every new section.
- The apply window lists the sections marked "Add photos after" when they will stay hidden for now.
- **No invented deadline.** Utsav opens with neutral festive text and no timer. The timer appears only once the seller sets an end date. After that date, the timer goes and the neutral text returns, so "Ends soon" never stays up. (The older Offer led layout starts a 7-day timer by itself. That is left as it is here.)

**Matching look.** The apply window has a pre-ticked "Use the matching colours and fonts". It sets colours, fonts, corners, card style, header style and spacing. The window shows the new colours beside the current ones, with a second tick, "Keep my brand colours", as themes have today. Unticked, only the structure and Motion change.

- **Call:** the bigger type and wider spacing are a new saved setting that belongs to the look, so older themes are unaffected.
- **Call:** the 6 looks are also added as themes with the same names, so a seller can use a look without the layout. The Themes tab goes from 15 to 21.
- Fonts come from the 6 the store already loads.
- Maison is dark. Today the header, chips and cards assume white, so those surfaces must follow the look's background. Cart, checkout and pop-ups stay light. **Call.**
- Text and buttons must meet WCAG AA contrast in all 6 looks.

### 5. Choosing and previewing

- **Layouts tab:** a Premium filter, premium layouts first, and card pictures that play a short motion on hover or focus. Preview opens the seller's own products with motion playing.
- **Add section** becomes a window with a small animated picture of each section, grouped as Hero, Products, Photos, Story, Trust and Offers. It replaces the text menu in Customize and in the page editor.
- Selecting or adding a section scrolls the preview to it and plays its entrance once.

## Checks before release

- Old designs load unchanged; unknown or bad values fall back safely; ownership checks cover the new product references.
- All 17 layouts render at each Motion level on phone and computer sizes with: full content, products only, 1 product, no photos, and no products.
- No sideways page scroll at 320 px. Keyboard and screen reader pass on shop the look, before and after, and the pause buttons.
- Reduced motion, data saver and JavaScript off.
- First-load size and main photo time are no worse than the live store on a mid-range Android profile with 4G.
- A store with no published design shows the same sections and text as before; its snapshot tests change only where a plain-spot fix applies.
- Saving and publishing work when a referenced product has been deleted.
- A signed-in check of apply, edit, publish and restore on a private store before customers see it.

## Order of work

1. Plain spots, Motion and the dark-surface pass.
2. The 8 sections, their editors and the new Add section window.
3. The 6 layouts, looks and gallery changes.

**Call:** one branch, built and checked in this order, released together, so sellers never see half of it. The plain-spot fixes can go live first if the user wants them sooner.

## Left to the builder

Component and file split, exact timings and sizes within the rules above, tile patterns by count, wireframe drawings, observer details, wording of small labels.
