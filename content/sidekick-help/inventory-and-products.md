# Inventory and products

> DRAFT — needs PostBus team review
> Covers: inventory page, add product, edit product, adjust stock, stock history, low stock alert, out of stock, import products from Shopify, import from WooCommerce, live sync stock, categories, publish or hide product, product weight, who can edit products

[Inventory](/dashboard/inventory) holds your product catalogue and stock. You need the **Inventory & products** permission to see it. Owners, admins and managers can add and change products. Operators and viewers can only look.

The page has three tabs: **Overview**, **Products** and **Categories**.

## Overview

Shows sales, orders, average order value and units sold for **Today**, **7 days**, **30 days** or **90 days**. It also shows **Where the money is** (collected, COD to collect, awaiting payment), **Stock health** (Healthy, Low stock, Out of stock), **Top sellers** and **Needs restock**.

## Add or edit a product

1. Open the **Products** tab and click **Add product**.
2. Fill in **Product information** (name, SKU, category), **Pricing** (selling price, compare-at price) and **Inventory** (opening stock, **Weight (g)**, **Low stock threshold**).
3. Optional: **Box (cm)** length, width and height. This box is used when the product ships alone. Leave all three empty if you don't know the size.
4. Under **Store** and **Payment**, choose **Show in store**, **Active**, **Prepaid** and **Cash on delivery**.
5. Click **Save product**.

Catalog price and weight are copied onto new order lines. Changing a product's price or weight later does not update existing orders.

To change a product, use **Edit** on its row, then **Save changes**. The row menu also has **Duplicate**, **Publish** / **Hide**, **Activate** / **Deactivate** and **Delete**.

## Stock

- **Adjust stock:** open the product's menu and click **Adjust stock** (on phones, **Adjust**). Enter the **Adjustment** and a **Reason** (purchase, damaged, restock…), then **Confirm adjustment**.
- **Stock history:** click **Stock history** (on phones, **History**) to see every movement. Reasons include Opening, Adjustment, Order commit, Order release and RTO return.
- Use the **Low stock** and **Out of stock** views to find products that need restocking.

## Finding products

Search by name or SKU, switch views (All, Active, Inactive, Low stock, Out of stock), and sort by price, stock or sales. **Advanced filters** adds category, prepaid/COD, best seller, price, stock and date filters.

## Bulk changes

Tick products to show the selection bar: **Publish**, **Hide**, **Activate**, **Deactivate** or **Delete**.

## Import from Shopify or WooCommerce

1. Connect the store first under [Integrations](/dashboard/integrations). Only owners and admins can do this.
2. On Inventory, click **Import from store**.
3. Pick the store and click **Start import**. You'll see how many were **Added**, **Already here**, **Failed**, plus **New categories**.

Products whose SKU already exists in PostBus are skipped, so it's safe to run again.

## Live sync

In the same window, turn on **Keep in sync automatically** for each store. New and edited store products then appear in PostBus, and stock stays the same on both sides. The store's name, price and photos win. Stock changes you make in PostBus are sent to the store. When live sync is on, the button reads **Store sync**.

If you see "Live sync is being set up for your workspace", it isn't available yet. Ask the PostBus team.

## Categories

On the **Categories** tab, click **Add category**. Categories appear in the same order on your storefront.
