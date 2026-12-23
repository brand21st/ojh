# Store Builder as a full ecommerce website builder: roadmap and Part 1 design

Date: 2026-12-23. The user chose the build order below ("Use your order"). Everything marked **Call** is a decision made while writing this, not something the user said.

## Intent

A merchant should be able to run their whole online shop on PostBus without needing Shopify or WooCommerce. Themes, layouts, the AI builder, coupons, bundles, pixels and WhatsApp OTP checkout already exist. The gaps are in selling, pages, domains, trust and growth.

## Roadmap (each part gets its own design, plan and release)

| Part | What merchants get |
|---|---|
| 1. Selling basics | Variants (size, colour), delivery charges, a cart that survives closing the tab, store orders labelled as store orders |
| 2. Real website | About, Contact, FAQ and landing pages from the same sections; page SEO; click a section in the preview to edit it |
| 3. Own domain | `{store}.postbus.in` switched on, then custom domains with DNS check and SSL |
| 4. Trust and repeat sales | Product reviews, buyer accounts and order history (reusing the WhatsApp OTP buyer cookie), wishlist, abandoned-cart WhatsApp reminders |
| 5. Growth | Blog, Google and Meta product feeds, traffic-source analytics |

## Part 1 design

### Variants

**Approaches considered**

- **A. Group existing products (chosen, Call).** Every variant stays an ordinary row in `products`, with its own SKU, price and stock. A new `product_groups` row joins them, and the store shows one card with a picker.
- **B. A `product_variants` table under `products`.** This is the textbook model, but order lines, stock movements, packing, bundles, coupons, invoices, AutoPack and Shopify/WooCommerce sync all key on `product_id`. Every one would need changing.
- **C. Options as free text on the cart line.** Smallest, but there is no stock or price per size, so stores would oversell.

A fits because Shopify and WooCommerce imports already create one product per variant. Orders, stock, packing and sync keep working unchanged.

**Behaviour**

- Up to 3 options, 30 values per option and 100 variants per group. Option names and values are trimmed; two variants can't have the same combination.
- Lists, search, category pages, featured rows and best sellers show one card per group. The card uses the group name, shows "From ₹X" when prices differ, and its button reads "Choose options".
- Filters match variants: "in stock" keeps a group if any variant is in stock.
- The product page starts on the variant in the URL and always shows the chosen values. Sold-out combinations stay visible but are marked. Each variant keeps its own URL, so old links work. The canonical URL is the first visible variant.
- Cart and order lines carry the variant's own name ("Tee - M / Red") and SKU.
- A variant with no photo shows the group's first available photo in the store.
- Re-running the store import groups products imported earlier. Live sync only groups products it creates, or products joining an existing group, so live stores don't change by themselves.

**Limits in Part 1:** coupons and bundles still target individual variants, and AI photo tools work per variant. An order line for a variant with no photo has no thumbnail.

### Delivery charges

- One setting per store: delivery charge, free delivery above ₹X (optional), and an extra COD fee. All default to 0, so today's stores don't change.
- "Free above" compares the total **after** coupons. It waives the delivery charge, not the COD fee (**Call**).
- COD advance percentages apply to products only. Delivery is collected with the balance on delivery. Prepaid orders pay it up front.
- The charge is stored in the existing `orders.shipping_amount`, which both invoice types already print. It is included in `total_amount` and in the COD amount booked with India Post.
- If the merchant changes the charge while someone is checking out, the shopper reviews the new total before ordering.
- PIN-code or weight-based rates are out of scope.
- **For the user's accountant:** sales invoices currently treat shipping as non-taxable (`shippingTaxable: false`). This plan doesn't change that, but stores charging delivery will now rely on it.

### Cart

- Kept in `localStorage` for 30 days per store, with product data only and no customer details. Prices and stock refresh when the store opens and when the cart opens.
- Other open tabs follow changes, so a cart ordered in one tab is not ordered again from another.

### Store orders

- **Call:** keep `orders.source = 'WHATSAPP'`. The confirm/pay flow, SQL guards, order numbers (WA-PB-…) and booking queue all depend on it. A store order is a WhatsApp-source order with `metadata.storefront`.
- Orders shows an "Online store" badge and filter for these. The WhatsApp filter then shows only the rest.

## Success looks like

A clothing seller imports a Shopify catalogue, sees one card per product with sizes, sets ₹60 delivery that is free above ₹999, and receives an order with the right size, stock, total, COD amount and invoice.
