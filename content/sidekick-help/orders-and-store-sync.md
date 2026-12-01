# Orders and store sync

> DRAFT — needs PostBus team review
> Covers: orders page, where do my orders come from, Shopify order sync, WooCommerce import, add manual order, WhatsApp order link, Excel upload, order status filter, edit address, change weight, remaining COD, ship order, fulfill selected orders, export orders CSV

[Orders](/dashboard/orders) lists every order. Owners, admins, managers and operators can create and edit orders. Viewers and packers can only look.

## Where orders come from

The **Source** filter shows **Shopify**, **WooCommerce**, **Manual**, **API** and **WhatsApp Order**.

- **Shopify:** once connected under [Integrations](/dashboard/integrations), click **Shopify Order Sync** on Orders to pull orders now. **Automation → Auto Shopify sync** imports new orders automatically.
- **WooCommerce:** on **Integrations → WooCommerce** click **Import orders now**, and turn on **Auto import**.
- **Manual:** click [Add order](/dashboard/orders/new). **Extract with AI** fills the form from a pasted WhatsApp message. Finish with **Book now**, or **Processing** to save without booking.
- **WhatsApp link:** [Customer order link](/dashboard/orders/customer-links) gives you one link to share. Submissions appear under **WhatsApp orders**. Choose **Prepaid** or **COD**, then **Confirm and save**. Unconfirmed orders can't be shipped.
- **Excel:** see Bulk Excel Booking below.

Only owners and admins can connect stores.

## Finding orders

- Click a top card (**All Orders**, **Unfulfilled**, **Booked**, **In Transit**, **Delivered**, **Failed / NDR**) to filter.
- Pick a date, search by order number, customer or phone, and filter by **Status**, **Source** and **Payment**. **Reset** clears everything.
- **Columns** shows or hides columns. **Export CSV** (download icon) exports the filtered orders.

## Editing an order

Click a row to open the order.

1. **Shipping address:** click **Edit address**.
2. **Weight:** set item weights, and set **Box weight** to **Auto** (sum of item weights) or **Manual**.
3. **COD:** set **Remaining COD mode** to **Auto** or **Manual** and enter the **Remaining COD amount**.

These lock once India Post books the shipment. On the list, **Add parcel size** / **Edit parcel** sets box size and weight, and the **Service** switch picks Speed Post or Business Parcel.

A Shopify order with **Pending** payment can't be booked. Click **Pending** and choose **Prepaid** or **COD** first.

## Shipping from Orders

Owners, admins, managers and operators can book.

- **One order:** select it and click **Ship**, or use **Ship order** on the order page. In the address check, fix anything flagged, then **Book now** or **Book valid orders**.
- **Several orders:** select two or more, click **Fulfill · Booked / packed**, then **Confirm**. Orders that can't ship are skipped with a reason.
- **Bulk book** and **Add to Bulk Booking** are covered in the "Setting up India Post and booking" help page.

Failed bookings: see the "Fixing order and booking errors" help page.

## Bulk Excel Booking

Open [Bulk Excel Booking](/dashboard/orders/bulk-excel) under Orders. Some workspaces see the Bulk Booking queue here instead. Otherwise:

1. **Download template**, fill it in, and upload the **.xlsx** file. Uploading does not book anything.
2. **Map columns**, then **Continue**. **Save mapping profile** reuses your mapping.
3. Pick the **Service** and click **Validate orders**. Fix rows inline or use **Download error report**.
4. Click **Book valid orders** (or **Add valid orders to the queue**), then watch **Progress** and **Results**.

Bulk tools need a plan that includes them; which plan and row limits per file: Ask the PostBus team.
