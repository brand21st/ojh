# Store Builder Part 1: Selling Basics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a store sell products with sizes and colours, charge for delivery, keep the shopper's cart, and tell store orders apart from WhatsApp orders.

**Architecture:** Each variant stays an ordinary `products` row; a new `product_groups` table joins them and a SQL function returns one row per group for store lists. Delivery is a per-store setting, added to the server-side quote and saved in the existing `orders.shipping_amount`. Store orders keep `source = 'WHATSAPP'` and are recognised by `metadata.storefront`.

**Tech Stack:** Next.js 16.4 (read `node_modules/next/dist/docs/` before using a Next API), React, Supabase Postgres, Zod, TanStack Query, Vitest, PGlite for SQL tests.

**Spec:** `docs/superpowers/specs/2026-12-23-store-builder-ecommerce-design.md`

## Global Constraints

- `.env.local` points at **production**. Never apply a migration or write data through `:3000`. SQL is tested with PGlite; a real database is touched only in Task 13, with the user's explicit yes.
- Additive migrations only. With no groups and default delivery settings, every store must behave exactly as today.
- Money is rupees rounded with `roundMoney` (`modules/orders/payment.ts`). The server computes every price; the browser never sends one.
- Limits: 3 options, 30 values per option, 100 variants per group, option name 30 characters, option value 60 characters. Delivery charge and COD fee ₹0 to ₹5,000.
- Inventory and store settings writes need OWNER, ADMIN or MANAGER (`inventory_writer`).
- Don't change `orders.source` values, WA-PB numbering or the WhatsApp confirm SQL guards.
- Never show an estimated delivery date. Merchant-facing copy is plain English.
- Work in a separate worktree. Stage only the files each task names: the main checkout holds other people's uncommitted work.
- Run focused tests with `npx vitest run <files>`; run `*.pg.test.ts` files in a separate parallel command (PGlite is slow and flaky under load). Typecheck with `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck`.
- End commit messages with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. The merchant confirms a COD store order that had a delivery charge: the total and COD amount must still include it (Task 5).
2. A shopper taps "Add to cart" for a product with sizes in the cart suggestions, a video reel or the classic store: they must be asked to choose, never given a random size (Task 11).
3. The first page has 12 variants of one shirt: the store must still show 12 different products and a correct total (Task 7).
4. A saved cart contains a product that was since deleted or repriced: it is dropped or updated, and checkout is not blocked (Task 2).
5. A coupon takes the total below the free-delivery amount: the delivery charge returns and the shopper sees it before paying (Task 4).

---

### Task 1: Worktree and checkout base

The live and committed checkout is the old one. The redesigned single-page checkout (`components/storefront/checkout-form.tsx`) exists only as uncommitted work in the main checkout, along with edits to `store-app.tsx`, `cart-sheet.tsx`, `fast-checkout.tsx` and `modules/storefront/buyer.ts`. Later tasks edit those files, so this work must land first.

**Files:**
- Copy from main checkout: the five files above

- [ ] **Step 1:** Create branch `feat/store-selling-basics` with superpowers:using-git-worktrees, from the commit that is live in production. While planning, the newest pushed release was `f718dfc` (`release/shopify-import-scope-on-fbffd77`); confirm the live commit in Coolify first, because releases land several times a day. Call the chosen commit BASE below.
- [ ] **Step 2:** Copy the five files in. Read their diff. If it needs other uncommitted files to typecheck, copy only the required hunks and list them in the commit message.
- [ ] **Step 3:** Run `npx vitest run modules/storefront modules/customer-order-links modules/products modules/orders` and the typecheck. Expected: both pass. Record any failure that also happens on BASE.
- [ ] **Step 4:** Commit: `Move store checkout to the single-page form.`

### Task 2: Cart that survives closing the tab

**Files:**
- Create: `modules/storefront/cart-storage.ts`, `modules/storefront/cart-storage.test.ts`
- Modify: `components/storefront/store-app.tsx` (cart load/save effects, `openCart`, `buyNow`)

**Interfaces:**
- Produces:
  - `CART_TTL_MS = 30 * 86_400_000`
  - `readCart(local: Storage, session: Storage, key: string, now: number): CartLine[]`
  - `writeCart(local: Storage, key: string, lines: CartLine[], now: number): void`
  - `mergeRefreshedCart(current: CartLine[], fresh: Map<string, StoreProduct | null>): CartLine[]`, where `null` means the product is gone and a missing key means the refresh failed

- [ ] **Step 1: Write failing tests** with these names and assertions:
  - `restores a saved cart`: write then read returns the same product ids and quantities.
  - `drops a cart older than 30 days`: read at `now + CART_TTL_MS + 1` returns `[]`.
  - `moves an old session cart`: a bare `CartLine[]` JSON in session storage is returned when local is empty.
  - `ignores damaged data`: `"{bad"` returns `[]`, does not throw, and removes the key.
  - `survives blocked storage`: a `Storage` whose methods throw gives `[]` and `writeCart` does not throw.
  - `drops deleted products, keeps failed ones`: `null` removes the line; a missing key keeps it.
  - `updates price and caps quantity`: fresh `{ price: 450, onHand: 2 }` on a line of 5 gives price 450, quantity 2; `onHand: 0` removes it.
  - `keeps lines added during a refresh`: a line not in `fresh` is unchanged.
- [ ] **Step 2:** Run `npx vitest run modules/storefront/cart-storage.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement. Stored shape is `{ v: 1, savedAt: number, lines: CartLine[] }`. Don't filter bundle lines.
- [ ] **Step 4:** In `store-app.tsx`, use these functions with the existing `cartKey`. Extract `refreshCart()` from `openCart`: fetch each non-bundle product, map a not-found API error to `null`, omit other errors, and apply with `setCart((current) => mergeRefreshedCart(current, fresh))`. Call it once after a non-empty restore and on `openCart`. Because it merges, remove the workaround comment in `buyNow`. Listen for the `storage` event on the cart key and adopt the other tab's cart. Leave the submit id and receipt in `sessionStorage`.
- [ ] **Step 5:** Run the test and typecheck. Expected: PASS. Commit: `Keep the store cart for 30 days and refresh it on return.`

### Task 3: Tell store orders apart

**Files:**
- Create: `lib/orders/store-order.ts`, `lib/orders/store-order.test.ts`
- Modify: `modules/orders/schema.ts:205`, `modules/orders/service.ts` (`ORDER_LIST_SELECT`, `applyOrderListFilters`, `mapOrder`), `types/domain.ts`, `components/dashboard/status-badge.tsx`, `app/(site)/dashboard/orders/page.tsx` (filter and both source badges), `app/(site)/dashboard/orders/[id]/page.tsx`

**Interfaces:**
- Produces: `ORDER_SOURCE_FILTERS = [...ORDER_SOURCES, "STORE"] as const` with label "Online store"; `displayOrderSource(order: { source?: string | null; storefront_payment?: string | null; metadata?: unknown }): string`; `sourceLabel: string` on mapped orders

- [ ] **Step 1: Write failing tests:** `displayOrderSource` returns `"STORE"` for a WHATSAPP order with `metadata.storefront` or a non-null `storefront_payment`; `"WHATSAPP"` for a WHATSAPP order with neither; `"SHOPIFY"` for a Shopify order even if it has `metadata.storefront`.
- [ ] **Step 2:** Run it. Expected: FAIL. Implement and rerun. Expected: PASS.
- [ ] **Step 3:** Add `storefront_payment:metadata->storefront->>paymentPreference` to the list select. In the filter: `STORE` means source `WHATSAPP` and `metadata->storefront` is not null; `WHATSAPP` means source `WHATSAPP` and `metadata->storefront` is null. Only the list query (schema line 205) accepts `STORE`; order creation (line 73) must keep rejecting it. Add a query-builder test for both filters next to the existing order list tests.
- [ ] **Step 4:** Badge: a `Store` icon with "Online store", using `sourceLabel` for display only. Every action check keeps using `source`.
- [ ] **Step 5:** Run `npx vitest run lib/orders modules/orders lib/dashboard components/dashboard`. Expected: PASS. Commit: `Label store orders as Online store in Orders.`

### Task 4: Delivery settings and maths

**Files:**
- Create: `supabase/migrations/20261223120000_store_delivery_charges.sql`, `modules/storefront/delivery.ts`, `modules/storefront/delivery.test.ts`
- Modify: `modules/storefront/quote.ts`, `modules/storefront/quote.test.ts`, `modules/storefront/schema.ts`, `modules/storefront/service.ts`

**Interfaces:**
- Produces:
  - `deliverySettingsSchema` → `DeliverySettings = { version: 1; charge: number; freeAbove: number | null; codFee: number }`
  - `normalizeDelivery(value: unknown): DeliverySettings` (bad data gives all-zero defaults)
  - `quoteDelivery(settings: DeliverySettings, input: { goodsTotal: number; preference: "PREPAID" | "COD" }): DeliveryQuote`, with `DeliveryQuote = { charge: number; codFee: number; total: number; amountToFree: number | null }`
  - `quoteCatalogPayment(input & { shipping?: number })`
  - `priceStoreCart(...)` additionally returns `delivery: DeliveryQuote` and `deliveryOptions: { PREPAID: number; COD: number }`
  - `quotePublicStorePayment(...)` returns the same two fields

- [ ] **Step 1: Write failing tests** for `quoteDelivery` with settings `{ charge: 60, freeAbove: 999, codFee: 40 }`:

| Goods total | Payment | charge | codFee | total | amountToFree |
|---|---|---|---|---|---|
| 998.99 | PREPAID | 60 | 0 | 60 | 0.01 |
| 999 | PREPAID | 0 | 0 | 0 | null |
| 500 | COD | 60 | 40 | 100 | 499 |
| 1500 | COD | 0 | 40 | 40 | null |

  Also: defaults give total 0 and `amountToFree` null; `normalizeDelivery({ charge: -5 })` and `normalizeDelivery("x")` give defaults.
- [ ] **Step 2: Write failing tests** for `quoteCatalogPayment` with one ₹1,000 line and `shipping: 60`:
  - PREPAID: total 1060, due now 1060, on delivery 0.
  - COD with 20% advance: total 1060, due now 200, on delivery 860.
  - COD without advance: due now 0, on delivery 1060.
  - No `shipping`: the existing tests pass unchanged.
- [ ] **Step 3: Write a failing test** for `priceStoreCart`: goods ₹1,050, coupon ₹100 off, free above ₹999 → delivery total 60.
- [ ] **Step 4:** Run `npx vitest run modules/storefront/delivery.test.ts modules/storefront/quote.test.ts`. Expected: FAIL.
- [ ] **Step 5:** Implement. The migration adds `storefront_settings.delivery jsonb not null default '{}'::jsonb`. `priceStoreCart` reads that column, compares the threshold with the coupon-adjusted total, and hashes delivery into `quoteVersion` **only when its total is above 0**, so carts open during the release stay valid. Add `delivery` to `storefrontSettingsSchema`, `updateStorefrontSettings` and `getStorefrontSettings`.
- [ ] **Step 6:** Rerun. Expected: PASS. Commit: `Add store delivery charges to the checkout quote.`

### Task 5: Delivery on the order, confirmation and messages

**Files:**
- Modify: `modules/customer-order-links/public.ts`, `modules/orders/service.ts` (`createManualOrder`, `confirmWhatsAppOrder`), `modules/products/order-lines.ts` (`settleResolvedOrderPayment`), `modules/orders/whatsapp-meta.ts`, `modules/orders/whatsapp-lifecycle.ts` (`toMessage`), `modules/storefront/order-messages.ts`
- Test: `modules/customer-order-links/service.test.ts`, `modules/orders/whatsapp-confirm.test.ts`, `modules/products/order-create.test.ts`, `modules/storefront/order-messages.test.ts`

**Interfaces:**
- Consumes: `priceStoreCart().delivery`, `quoteCatalogPayment({ shipping })`
- Produces: `createManualOrder(supabase, ctx, input, serverResolvedLines?, options?: { shippingAmount?: number })`; `settleResolvedOrderPayment(input & { shippingAmount?: number })`; `metadata.storefront.delivery: { charge: number; codFee: number; total: number }`; `StorefrontOrderMessage.deliveryAmount?: number`

- [ ] **Step 1: Write failing tests:**
  - `saves the delivery charge`: goods 1000 with `shippingAmount: 60` inserts `subtotal: 1000`, `shipping_amount: 60`, `total_amount: 1060`. With status COD and no advance, `cod_amount` is 1060.
  - `a caller cannot set shipping`: the public submit body has no delivery field, and an extra `shippingAmount: 0` in it doesn't change the saved 60.
  - `confirming COD keeps delivery`: a stored order with lines 1000, `shipping_amount: 60`, amount 0 updates to total 1060, COD 1060. With amount 200: PARTIAL, paid 200, COD 860. With amount 1000: PARTIAL, COD 60, not PAID. With amount 1060: PAID.
  - `confirming an order without delivery is unchanged`: the existing expectations hold.
  - `changed delivery asks for review`: submitting a `quoteVersion` from before the charge changed gives a CONFLICT.
  - `message shows delivery`: `deliveryAmount: 60` adds `Delivery: ₹60` directly above `Order Total`; 0 or missing adds no line.
- [ ] **Step 2:** Run the four files. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. `submitPublicCustomerOrderLink` passes `priced.delivery.total` to both `quoteCatalogPayment` and `createManualOrder`. `confirmWhatsAppOrder` selects `shipping_amount` and settles against lines plus shipping when it keeps catalogue lines.
- [ ] **Step 4:** Search for other code that rebuilds a total from lines: `git grep -nE "total_amount: *subtotal|unit_price.*quantity" -- modules lib`. Fix any that handles store orders and add a test; note the rest in the commit body.
- [ ] **Step 5:** Rerun, plus `npx vitest run modules/merchant-payments modules/sales-invoices modules/invoices modules/orders`. Expected: PASS. Commit: `Save delivery charges on store orders and keep them on confirmation.`

### Task 6: Delivery in the dashboard and checkout

**Files:**
- Create: `components/store-builder/delivery-panel.tsx`, `components/storefront/free-delivery-bar.tsx`
- Modify: `components/store-builder/settings-panels.tsx` (`CheckoutPanel`), `components/store-builder/use-store-builder.ts`, `components/storefront/store-types.ts`, `modules/storefront/public.ts`, `modules/storefront/preview.ts`, `components/storefront/checkout-form.tsx`, `components/storefront/cart-sheet.tsx`, `components/storefront/order-success.tsx`, `components/storefront/store-app.tsx`, `modules/storefront/marketplace-fixture.ts`
- Test: `modules/storefront/preview.test.ts`

**Interfaces:**
- Consumes: `DeliverySettings`, `quoteDelivery`
- Produces: `StorePayload.delivery?: DeliverySettings`; `StoreOrderReceipt.delivery?: number`

- [ ] **Step 1:** Write a failing preview test: settings with `delivery.charge = 60` reach `buildStorefrontPreview(...).delivery`. Implement in both the preview and `loadPublicStorefront`. Expected: PASS.
- [ ] **Step 2: Dashboard.** Checkout tab panel titled "Delivery charges" with three rupee fields: "Delivery charge", "Free delivery above" (optional) and "Extra COD fee". Help text under the last: "Added to every COD order, even when delivery is free." Show a live example line for a ₹500 COD order, computed with `quoteDelivery`. One Save button; view-only without `canWrite`.
- [ ] **Step 3: Cart.** `FreeDeliveryBar` shows "Add ₹X more for free delivery" or "You've got free delivery"; it renders nothing without `freeAbove`. The cart total stays the item total, labelled "Subtotal", with "Delivery calculated at checkout" only if the store charges anything.
- [ ] **Step 4: Checkout.** Add price rows "Delivery" ("Free" when a charge exists but is waived, no row when the store never charges) and "COD fee". Payment cards show each option's own total from `deliveryOptions`. The receipt shows the delivery row.
- [ ] **Step 5:** Check at 375 px and desktop on `/dev/marketplace-fixture` with fixture delivery `{ charge: 60, freeAbove: 999, codFee: 40 }`. The fixture cannot run a live quote, so record that the checkout rows still need the Task 13 check. Commit: `Show delivery charges in Store Builder, cart and checkout.`

### Task 7: Variant groups in the database

**Files:**
- Create: `supabase/migrations/20261223130000_product_variant_groups.sql`, `modules/products/variant-groups.pg.test.ts`

**Interfaces:**
- Produces:
  - `product_groups(id, organization_id, name, options jsonb, source, external_product_id, created_at, updated_at)`, unique `(organization_id, source, external_product_id)`; members read, writers write (RLS)
  - `products.group_id uuid`, `products.option_values jsonb not null default '{}'`, `products.variant_position integer not null default 0`
  - `save_product_group(p_organization_id uuid, p_group_id uuid, p_base_product_id uuid, p_name text, p_options jsonb, p_members jsonb) returns uuid`
  - `public_store_catalog_page(p_organization_id uuid, p_query text, p_category_id uuid, p_price_min numeric, p_price_max numeric, p_in_stock boolean, p_sort text, p_limit integer, p_offset integer) returns table(product_id uuid, total_count bigint)`, executable by `service_role` only

  `p_options` is `[{ "name": "Size", "values": ["S","M"] }]`. `p_members` is `[{ "productId": uuid | null, "values": { "Size": "M" }, "sku": text, "price": number, "compareAtPrice": number | null, "stock": integer }]`; array order is the display order.

- [ ] **Step 1: Write failing PGlite tests**, using the setup style of `store-builder-migration.pg.test.ts` and the real inventory migrations:
  - `keeps the group inside one workspace`: linking a product to another workspace's group fails.
  - `deleting a group keeps products`: `group_id` becomes null and `organization_id` is untouched.
  - `rejects duplicate combinations`: two members with `{ "Size": "M" }` fail with "Two variants have the same options."
  - `creates missing variants in one go`: a base plus two null-`productId` members gives 3 grouped products. New ones copy description, weight, box, payment, return, visibility and categories from the base; get `name = '<group> - M'`, a unique `public_slug` and an OPENING stock movement.
  - `is all or nothing`: a duplicate SKU on the last member leaves no new products and no group.
  - `updates members without touching stock`: saving again with `stock: 99` for an existing product changes price and SKU but not `on_hand`.
  - `removes left-out members`: they become ungrouped, not deleted.
  - `viewers cannot save`: raises 42501.
  - `lists one row per group`: 12 variants of one shirt plus 12 single products, limit 12 → 12 distinct rows, `total_count` 13.
  - `picks an in-stock variant`: with position 0 sold out, the position 1 product is returned.
  - `filters by variant`: price 500 to 600 finds a group whose only match is one variant at 550; `p_in_stock` drops fully sold-out groups; hidden and inactive variants are never returned.
  - `search finds the group name, SKU and category name`.
  - `pages don't repeat`: page 1 and page 2 share no ids for each sort (`newest`, `priceAsc`, `priceDesc`, `name`).
- [ ] **Step 2:** Run `npx vitest run modules/products/variant-groups.pg.test.ts`. Expected: FAIL, migration missing.
- [ ] **Step 3: Implement.** Use a composite key so groups can't cross workspaces, clearing only the group column on delete:

```sql
alter table public.product_groups add constraint product_groups_id_org_uidx unique (id, organization_id);
alter table public.products add constraint products_group_fk
  foreign key (group_id, organization_id) references public.product_groups (id, organization_id)
  on delete set null (group_id);
create unique index products_group_options_uidx on public.products (group_id, option_values) where group_id is not null;
```

`save_product_group` must detach every current member before reassigning, so swapping two variants' options doesn't hit that index. It creates products through `create_inventory_product`, builds slugs with the rule in `20261007060000_inventory_master_analytics.sql:16-20`, and uses the same `auth.uid()` writer check as `adjust_inventory`.

The catalogue query collapses first, then counts and pages:

```sql
with matching as (
  select p.id, p.price, p.created_at, coalesce(g.name, p.name) as title,
         coalesce(p.group_id, p.id) as card_id, p.variant_position,
         coalesce(b.on_hand, 0) > 0 as in_stock
  from public.products p
  left join public.product_groups g on g.id = p.group_id
  left join public.inventory_balances b on b.product_id = p.id
  where p.organization_id = p_organization_id and p.active and p.store_visible
    -- plus the query, category, price and stock filters
), cards as (
  select distinct on (card_id) *, max(created_at) over (partition by card_id) as card_created
  from matching order by card_id, in_stock desc, variant_position, id
)
select id, count(*) over () from cards
order by /* p_sort: price asc/desc, title asc, else card_created desc */ id
limit least(greatest(p_limit, 1), 48) offset greatest(p_offset, 0);
```

Escape `%`, `_` and `\` in `p_query`. Set `search_path = public` on both functions and revoke the catalogue function from `public`, `anon` and `authenticated`.
- [ ] **Step 4:** Rerun. Expected: PASS. Commit: `Add product variant groups and a grouped store catalogue query.`

### Task 8: Variant group API

**Files:**
- Create: `modules/products/variant-groups.ts`, `modules/products/variant-groups.test.ts`
- Modify: `modules/products/service.ts` (`PRODUCT_SELECT`, `mapProduct`), `types/api.ts` (`ProductRecord`), `lib/api/v1/inventory.ts`

**Interfaces:**
- Consumes: `save_product_group`
- Produces:
  - `variantGroupInputSchema` → `VariantGroupInput = { baseProductId: string; name: string; options: ProductOption[]; variants: Array<{ productId: string | null; values: Record<string,string>; sku: string; price: number; compareAtPrice: number | null; stock: number }> }`, with `ProductOption = { name: string; values: string[] }`
  - `optionCombinations(options: ProductOption[]): Array<Record<string,string>>`
  - `suggestSku(baseSku: string, values: Record<string,string>, taken: Set<string>): string`
  - `saveVariantGroup(supabase, ctx, groupId: string | null, input)`, `getVariantGroup(supabase, ctx, groupId)`, `ungroupVariants(supabase, ctx, groupId)`
  - `ProductRecord.group?: { id: string; name: string; options: ProductOption[] } | null`, `optionValues: Record<string,string>`, `variantPosition: number`
  - Routes: `POST inventory/variant-groups`, `GET | PATCH | DELETE inventory/variant-groups/:id`

- [ ] **Step 1: Write failing tests:**
  - `optionCombinations([{ name: "Size", values: ["S","M"] }, { name: "Colour", values: ["Red","Blue"] }])` gives 4 results, ordered S/Red, S/Blue, M/Red, M/Blue.
  - The schema trims option names and values, and rejects 4 options, 31 values, 101 variants, duplicate option names ignoring case, a variant missing an option, a value that isn't listed, and duplicate combinations.
  - `suggestSku("TEE", { Size: "M", Colour: "Red" }, new Set(["tee-m-red"]))` gives `"TEE-M-RED-2"`, and results never exceed 64 characters.
  - Another workspace's group id gives RESOURCE_NOT_FOUND.
- [ ] **Step 2:** Run. Expected: FAIL. Implement and rerun. Expected: PASS. Deleting a group only ungroups products. Map a duplicate-SKU error to "The SKU <sku> is already used by another product."
- [ ] **Step 3:** Run `npx vitest run modules/products`. Commit: `Add the variant group API.`

### Task 9: Variants in Inventory

**Files:**
- Create: `app/(site)/dashboard/inventory/variant-editor.tsx`
- Modify: `app/(site)/dashboard/inventory/products-panel.tsx`, `app/(site)/dashboard/store-builder/products/page.tsx`

**Interfaces:**
- Consumes: Task 8 routes, `optionCombinations`, `suggestSku`
- Produces: `VariantEditorDialog({ product, open, onOpenChange, onSaved })`

- [ ] **Step 1:** Add a "Sizes and colours" row action. It opens the dialog with the existing group, or the current product as the first variant.

```
Cotton tee                                   Sizes and colours
Option 1  [Size    ]  [S x] [M x] [L x] [+ add]
Option 2  [Colour  ]  [Red x] [Blue x]  [+ add]     (+ Add option)
Variant       SKU           Price    MRP     Stock
S / Red       TEE-S-RED     499      699     10      (this product)
S / Blue      TEE-S-BLUE    499      699     0
[ Apply first price to all ]
                                       [ Cancel ]  [ Save 6 variants ]
```

- [ ] **Step 2:** Behaviour: adding a value adds rows and keeps what was typed. Removing a value lists affected saved products first: "These 2 products stay in Inventory but leave this group." Existing rows show stock read-only with "Change stock from Adjust stock." Show server errors in the dialog and keep the form.
- [ ] **Step 3:** Rows in the product list show the option values as a small label, and rows of a group link to the dialog. The list itself stays one row per variant, because that's where stock is managed.
- [ ] **Step 4:** Add an "Add sizes and colours" link to the Store Builder Products page. Typecheck, lint the changed files, commit: `Let merchants add sizes and colours in Inventory.`

### Task 10: Variant data in the public store

**Files:**
- Create: `modules/storefront/variants.ts`, `modules/storefront/variants.test.ts`
- Modify: `modules/storefront/public.ts`, `modules/storefront/preview.ts`, `modules/storefront/host-seo.ts`, `components/storefront/store-types.ts`, `app/(site)/(storefront)/store/[workspace]/products/[slug]/page.tsx`

**Interfaces:**
- Consumes: `public_store_catalog_page`
- Produces:
  - `StoreVariant` = the `StoreProduct` fields `id, slug, name, sku, price, compareAtPrice, discountPercent, weightGrams, imageUrls, onHand, inStock, prepaidEnabled, codEnabled, codAdvancePercent, returnAvailable`, plus `values: Record<string,string>`
  - `StoreProduct.group?: { id: string; name: string; options: ProductOption[]; variants: StoreVariant[] }`
  - `cardName(product): string`, `priceRange(product): { min: number; max: number }`
  - `selectVariant(product, variant): StoreProduct` (keeps `group`), `cartProduct(product): StoreProduct` (removes `group`)
  - `findVariant(group, values): StoreVariant | null`
  - `optionState(group, selected, optionName): Array<{ value: string; exists: boolean; inStock: boolean }>`
  - `collapseGroups(products: StoreProduct[]): StoreProduct[]` (keeps first position and order)

- [ ] **Step 1: Write failing tests:** `collapseGroups` on `[tee-S, mug, tee-M]` gives `[tee-S, mug]`; `selectVariant` changes id, price, stock and name but keeps description, categories and group; `optionState` marks a combination that doesn't exist as `exists: false` and a sold-out one as `inStock: false`; `priceRange` of 499 and 599 gives both; a group with one visible variant produces no `group`; a variant without photos uses the first variant's photos that exist.
- [ ] **Step 2:** Run. Expected: FAIL. Implement the pure functions. Expected: PASS.
- [ ] **Step 3:** Replace the query in `listPublicProducts` with the catalogue function followed by a load by id in the returned order. Attach groups with **one** extra query per list. Apply `collapseGroups` to featured, best sellers, related and section products, before their limits. Bundle components must keep the exact variant and are never collapsed.
- [ ] **Step 4:** The preview groups by `ProductRecord.group` with the same functions. The sitemap lists one URL per group. The product page's canonical is the first visible variant's URL; structured data uses `AggregateOffer` when prices differ.
- [ ] **Step 5:** Run `npx vitest run modules/storefront app/api/v1/public`. Expected: PASS. Commit: `Serve one card per product group in the store.`

### Task 11: Choosing a variant in the store

**Files:**
- Create: `components/storefront/variant-picker.tsx`
- Modify: in `components/storefront/`: `store-app.tsx`, `marketplace-tile.tsx`, `marketplace-product.tsx`, `marketplace-home.tsx`, `product-card.tsx`, `product-detail-sheet.tsx`, `store-home.tsx`, `marketplace.module.css`; and `modules/storefront/marketplace-fixture.ts`
- Test: `modules/storefront/cart-storage.test.ts`

**Interfaces:**
- Consumes: Task 10 functions
- Produces: `VariantPicker({ group, value, onChange })`

- [ ] **Step 1: One rule for every add button.** In `addToCart(next)`: if `next.group` is set, close the cart sheet and open the product instead of adding. The product page adds `cartProduct(selectVariant(...))`, which has no group. This covers suggestions, reels, tiles and the classic store. `buyNow` follows the same rule.
- [ ] **Step 2:** `refreshCart` passes results through `cartProduct`. Add a test that a refreshed line has no `group` and keeps its variant id. Leave grouped products out of "Frequently bought together", because it adds several items at once.
- [ ] **Step 3:** `VariantPicker` renders one radio group per option as pill buttons with the chosen value in the label ("Size: M"). Sold-out values stay selectable with a strike-through and "sold out" for screen readers; values with no matching product are disabled. Arrow keys work and targets are at least 44 px.
- [ ] **Step 4:** Choosing a variant updates price, photo, stock and SKU, and replaces the URL without adding a history entry. Key the product page by `group?.id ?? id` so it doesn't scroll to the top. If the new combination doesn't exist, move to the nearest one that keeps the option just clicked.
- [ ] **Step 5:** Cards show `cardName`, "From ₹X" when prices differ, and "Choose options". The add button names the choice: "Add to cart · M / Red". Add the picker to the classic `product-detail-sheet.tsx` too.
- [ ] **Step 6:** Add a fixture tee with Size and Colour, one sold-out variant, one missing combination and two prices. In the browser at 375 px and desktop, on `/dev/marketplace-fixture` and `?theme=aurum`: choose, add two variants (two cart lines), go back, use the keyboard, and check for console errors. Commit: `Let shoppers choose sizes and colours.`

### Task 12: Group imported Shopify and WooCommerce variants

**Files:**
- Modify: `modules/products/store-import.ts`, `modules/products/store-sync.ts`
- Test: `modules/products/store-import.test.ts`, `modules/products/store-sync.test.ts`

**Interfaces:**
- Consumes: `product_groups`, `product_store_links`
- Produces: `RemoteCatalogItem.group: { name: string; options: ProductOption[]; values: Record<string,string>; position: number } | null`; `groupStoreItems(supabase, organizationId, source, items, mode: "import" | "sync"): Promise<number>`; `ProductImportResult.grouped: number`

- [ ] **Step 1:** Check with the shopify-admin skill that `options { name position values }` on Product and `selectedOptions { name value }` on ProductVariant are valid for the API version this app uses, then add them to `SHOPIFY_PRODUCT_FIELDS`.
- [ ] **Step 2: Write failing tests:**
  - A Shopify product with Size S and M maps to two items with `group.name` equal to the title and the right values.
  - A single "Default Title" variant has `group: null`.
  - WooCommerce variations use attribute names. An "Any" (empty) attribute gives `group: null` for the whole product, because its combinations aren't unique.
  - Products over the group limits (3 options, 100 variants) import ungrouped.
  - Import mode groups products that already existed (skipped by SKU but linked). Running it twice creates one group.
  - Sync mode leaves existing ungrouped products alone, and adds a new variant to an existing group.
  - A grouping error is logged and counted; the products still import.
- [ ] **Step 3:** Run both files. Expected: FAIL. Implement. Find products through `product_store_links`, and link skipped SKUs with `recordStoreLink` first. When a store renames an option value, sync updates `option_values` and the group's options.
- [ ] **Step 4:** Rerun. Expected: PASS. Show "Grouped N products" in `store-import.tsx`, and add the line "Import again to group sizes and colours you imported earlier." Commit: `Group sizes and colours from Shopify and WooCommerce imports.`

### Task 13: Full check and release

- [ ] **Step 1:** Run in parallel: `npx vitest run --exclude "**/*.pg.test.ts"`, all `*.pg.test.ts` files, lint on changed files, and the typecheck. Then run `npm run build`. Expected: all pass; compare any failure with BASE before calling it old.
- [ ] **Step 2:** On local Supabase staging (`.env.staging.local`, needs Docker), apply both migrations and walk through: create a tee with 4 variants; publish; order M/Red as COD with ₹60 delivery; confirm it as the merchant. Check the order total, COD amount, `shipping_amount`, stock of M/Red only, the Online store badge, the invoice's shipping line and the WhatsApp text. Repeat as prepaid with a coupon that crosses the free-delivery limit. If Docker isn't available, say so and stop here for the user's decision.
- [ ] **Step 3:** Request a code review of the whole branch and fix what it confirms.
- [ ] **Step 4:** Ask the user for approval naming both migration files and the production database. Apply them **before** the code: new code reads the new columns, and old code ignores them.
- [ ] **Step 5:** Ask separately for approval to deploy. Release from the current production tip, and set Coolify's pinned `git_commit_sha` as well as the branch.
- [ ] **Step 6:** After release, check one existing live store without variants or delivery charges: the same products, page counts and checkout total as before. To roll back, redeploy the previous commit; the migrations can stay.
