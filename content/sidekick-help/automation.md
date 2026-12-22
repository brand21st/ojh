# Automation

> DRAFT — needs PostBus team review
> Covers: auto booking, automatic booking, auto shipment creation, Shopify auto sync, WooCommerce sync, AI address check, auto label printing, auto manifest, auto tracking sync, Shopify fulfillment, WhatsApp notifications, Wati, Vachat, AutoPack, what does this switch do

Open [Automation](/dashboard/automation). Switches save straight away.

## Who can change it

Only owners, admins and managers see this page. If your plan lacks a feature, the switch shows a plan lock instead. Which plans include which switch: Ask the PostBus team.

## Order import

- **Auto Shopify sync**: imports new and updated Shopify orders from store webhooks.
- **Shopify Auto Processing**: moves newly imported Shopify orders into the processing workflow. While on, **Auto booking** does not book Shopify orders directly.
- **Auto WooCommerce sync**: imports new and updated WooCommerce orders. It does not book anything.

## Shipments and booking

- **Auto shipment creation**: creates a shipment when a Shopify or WooCommerce order is imported.
- **AutoPack box selection**: reuses a box you marked as measured when a new Shopify order has exactly the same items and quantities. Sizes you enter yourself are never replaced.
- **Auto booking**: queues India Post booking for automatically created shipments, so it needs **Auto shipment creation** on. Orders still awaiting payment are not booked. If your workspace uses the Bulk Booking queue, imported orders go there instead (see "Setting up India Post and booking").
- **AI address check**: uses AI to tidy messy Shopify and WooCommerce address lines before booking. Off until you turn it on. PIN lookup and manual edits work either way. It also powers **Fix address and book** (see "Fixing order and booking errors").

## Labels and manifests

- **Auto label generation**: stores the label PDF after a successful booking.
- **Auto Label Printing**: prints labels when they are generated. The card also sets paper size, copies and the **Default label printer**. Printer setup is in [Settings → Printing](/dashboard/settings?tab=printing).
- **Auto manifest**: after booking and label, adds the parcel to today's pickup manifest. See "Manifests".

## Tracking and store updates

- **Auto tracking sync**: PostBus checks India Post for new scans. India Post webhooks still update tracking, order status, Shopify and WhatsApp when this is off.
- **Auto Shopify fulfillment**: on booking, writes the tracking number to Shopify. In transit and Delivered scans add Shopify fulfillment events.
- **Auto WooCommerce tracking**: after booking, writes the India Post AWB and tracking link to the WooCommerce order.

## WhatsApp messages to buyers

Card names start with "Wati ·" if Wati is connected, "Vachat ·" if your own Vachat is connected, otherwise "PostBus WhatsApp ·" (the official PostBus number).

- **Booked / packed**: when the India Post label is generated.
- **In transit**: when an India Post scan first moves the parcel.
- **Delivered**: when India Post reports delivery.

Connecting Wati or Vachat in [Integrations](/dashboard/integrations) pauses PostBus WhatsApp. If a card says "Super Admin must enable the matching PostBus WhatsApp event and template before this sends", that message is off on PostBus's side: Ask the PostBus team.

## Starting values

New workspaces start with **Auto shipment creation**, **Auto booking**, **Shopify Auto Processing**, **AutoPack box selection**, **AI address check**, **Auto Label Printing** and **Auto WooCommerce tracking** off, and the rest on.
