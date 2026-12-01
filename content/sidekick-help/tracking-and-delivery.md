# Tracking and delivery

> DRAFT — needs PostBus team review
> Covers: where is my parcel, tracking not updating, refresh tracking, India Post scans, shipment status, customer tracking link, branded tracking page, tracking page subdomain, publish tracking page, notify buyer, WhatsApp delivery updates, Shopify tracking number, WooCommerce tracking link, shipment delayed

## How tracking updates arrive

PostBus only shows scans India Post has reported. Missing scans are never filled in. Updates come two ways:
- **India Post webhooks**, sent to the Shipment Tracking link you set up on the India Post integration page (see "Setting up India Post and booking").
- **Polling**, when **Auto tracking sync** is on in [Automation](/dashboard/automation). How often it checks: Ask the PostBus team.

## Tracking page

Open [Tracking](/dashboard/tracking). The **Shipments** tab lists booked parcels with their scans, **Last carrier event** and **Last sync** times.

1. Search by tracking number, barcode or order.
2. Click **Refresh** to ask India Post for the latest scans. "No new tracking updates available." means India Post has nothing new.

Tracking is part of your plan's **Tracking page** feature. Which plans include it: Ask the PostBus team.

## Shipments page

[Shipments](/dashboard/shipments) shows booking status, barcodes and the **Last error**. Filter by status or service, or search. Click a row to open the shipment, where you can:
- **Refresh tracking** (owners, admins, managers and operators).
- **Customer tracking**: opens the PostBus public tracking link for the parcel, which you can share with the buyer.
- **Preview label**, **Download label**, **Print label**.
- Open its manifest and see **Routing Steps** (the scan timeline).

Booking failures and **Retry** are covered in "Fixing order and booking errors".

## Delivery statuses

After booking, a parcel moves through statuses such as In transit, Out for delivery and Delivered, based on India Post scans. A failed attempt shows as NDR and a return as RTO. See "NDR and RTO".

## Your branded tracking page

On [Tracking](/dashboard/tracking), open the **Tracking page** tab.

1. Enter a **Subdomain** (lowercase letters, numbers, hyphens) and click **Create tracking page**. It starts as a draft.
2. Fill in **Brand** (**Store name**, **Tagline**, colours, **Logo**), **Store location**, **Social** and up to 3 **Ad banners**. Click **Save changes**. Check the **Live preview**.
3. In **Customer URL**, click **Publish**. **Copy URL** to share it. **Unpublish** takes it down.
4. **Edit URL** changes the subdomain. The old address stops working after you save.

Only owners, admins and managers can create or edit the tracking page.

## Updates to your buyers

These go out when the matching switch is on in [Automation](/dashboard/automation):
- **WhatsApp:** **Booked / packed** (when the label is generated), **In transit** and **Delivered**, through Wati or Vachat if connected, otherwise the official PostBus WhatsApp number.
- **Shopify:** **Auto Shopify fulfillment** writes the tracking number and a PostBus tracking link to the Shopify order, and Shopify notifies the customer. In transit and Delivered scans add Shopify fulfillment events.
- **WooCommerce:** **Auto WooCommerce tracking** writes the India Post AWB and tracking link to the order.

When India Post reports a delay, you get a **Shipment delayed** alert in PostBus. Whether buyers get a delay message: Ask the PostBus team.

## Who can see it

All roles can view Tracking and Shipments by default.
