# Task 14b: interactive Profile layout

**Asked by the user (2026-12-25), on the Profile card in the gallery:** "this layout more interative , finish layout". They tried a clickable sketch and chose: "Full version / Stories, working tabs, photo grid with quick view, and a moving gallery card".
**Goal:** the Profile layout works like an Instagram page: shoppers tap, swipe and buy without leaving it.
**Not included:** followers, likes, view counts, reels, seller-uploaded stories, any database change, any new dependency.

## Approaches considered
- **Full version (picked by the user).** Rebuild the header, circles, tabs and rows as one connected layout.
- Tabs and grid only: smaller, but the circles would still look like stories and do nothing special.
- Gallery card only: helps sellers choose, changes nothing for shoppers.

## When it applies
A home page whose visible hero has style `profile`. No saved setting changes, so stores already on Profile get it on release and lose nothing. Other layouts, store pages, and a store that uses `profile_tabs` without a profile hero look and work as today, except that the tab highlight becomes correct.

## 1. Category stories
- Tapping a circle in a round `category_grid` opens a full-screen viewer with that category's products, in-stock first, at most 10, from `/api/v1/public/store/products` (existing endpoint, `categoryId`). The preview uses the preview's own products.
- Each slide: photo, name, price and old price, and the same action the product card has (Add to cart, Choose options, or sold out). After the last product, a slide "See all in <category>" opens the category page.
- Only products with a photo. If a category has none, or loading fails, the tap opens the category page as today.
- Progress bars on top. Next and previous by tap, swipe, arrow keys and visible buttons. Close by button, Escape, swipe down and the browser's Back.
- Auto-advance after 5 s per slide, only with Motion on and no reduced motion. A visible pause button; it also pauses while a finger is held down, the tab is hidden, or after Add to cart.
- The circle's ring is the accent colour, and grey once viewed. Remembered in sessionStorage per store; works if storage is blocked.
- Circles stay real links to the category for search engines, new-tab clicks and no JavaScript.

## 2. Working tabs
- Home, Shop, Categories, Contact switch what is shown below the tab row. The row sticks under the header, and the line slides to the chosen tab.
- **Home:** the seller's own sections after the tabs, in their order, without All products.
- **Shop:** All products with search, filters and sorting, unchanged.
- **Categories:** each category with a photo grid of up to 6 products and "View all". Left out with fewer than 2 categories, as today.
- **Contact:** WhatsApp, the contact facts the store already publishes, and its policy and shipping links. Never an empty or invented detail.
- Sections above the tabs stay visible on every tab.
- Everything is in the server HTML, and without JavaScript the page reads as today, one part after another.
- "Shop now", menu links to `#all-products` or a section, search, filters and category choices must open the tab that holds their target. Browser Back returns to the previous tab. Reloading or sharing the address opens the same tab.
- Use proper tab roles with arrow keys.

## 3. Photo grid and quick view
- Featured products and best sellers with display `grid` show as a photo grid: always 3 across, square, 3 px gaps, at every width, whatever the number of products. No stretched cards.
- The price stays visible on each photo, and sold out is marked. Text on photos meets AA. A product without a photo shows its existing letter tile.
- Tapping opens the quick view: photo, name, price, action, "View details", and previous/next through that row. Add to cart uses the store's cart and says it was added. Same viewer component as the stories, without bars or auto-advance.
- Tiles stay real links to the product.
- All products keeps its normal cards.

## 4. Header
- Finish the header to match: logo ring, real product and category counts, bio, Shop now and WhatsApp. No numbers PostBus does not have.
- With Motion on, header and circles arrive within the existing limits (0.9 s; headline 1.2 s). With Motion off nothing moves by itself, but taps still work.

## 5. Gallery card
- The Profile drawing plays on hover and focus only: rings light up in turn, the line slides along the tabs, photos appear. Still under reduced motion. Same technique and file as Task 14's drawings.
- Description: "Works like your Instagram page. Shoppers tap a category to flick through its products, switch tabs and buy from a photo grid. For brands that sell through Instagram."

## Tests to write first
1. A circle opens its category's products; last slide leads to the category; a category without photos, and a failed load, open the category page.
2. No auto-advance with Motion off or reduced motion; pause works; hidden tab pauses.
3. Escape, Back and Close return focus to the tapped circle or photo; focus stays inside while open.
4. Each tab shows its part; `#all-products`, a section link, search and a category choice open the right tab; Back and reload keep it.
5. The server HTML holds the Home sections and All products.
6. One, two and seven products all give three-across photos with visible prices.
7. Add to cart from a story and from quick view changes the cart; a product with options never skips the choice; sold out cannot be added.
8. Snapshots of the other 16 layouts do not change.
9. In the builder preview nothing navigates away, orders or records a visit.

Check in a browser at 1280, 390 and 320 px, light and Maison (dark), Motion lively and off, by keyboard and with touch emulation.
Commit: `Make the Profile layout work like a social profile.`
