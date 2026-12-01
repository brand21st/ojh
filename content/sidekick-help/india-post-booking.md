# Setting up India Post and booking

> DRAFT — needs PostBus team review

## Connect India Post (do this first)

Open **Integrations → India Post** (`/dashboard/integrations/india-post`). Work through the numbered cards in order:

1. **Connection** — enter the **Customer ID** and **Password** of your India Post booking account and click **Login**. Later, **Check login** re-tests it.
2. **Webhook URLs** — after login, copy the **Booking** and **Shipment Tracking** links into your India Post portal. India Post uses them to send booking confirmations and scan updates.
3. **Pickup location** — search the 6-digit pincode and select the office used as the pickup origin.
4. **Drop-off office** — search the 6-digit pincode and select the office used as the booking origin.
5. **Barcode range** — enter the prefix and the start and end numbers your post office allotted you (the 8-digit serial, or the 9-digit number with the check digit), then **Save**. **Speed Post Parcel Domestic** uses prefix EY or EL. **Business Parcel** uses CX or CL. COD uses its own EZ series.
6. **Service contracts** — one contract number per service you ship. Leave unused rows blank. New shipments use the service marked as default.

Click **Save** at the top of the page when the button is highlighted. Then set parcel defaults in **Settings → Shipping → India Post defaults**.

How to get the customer ID, barcode series or contract numbers from India Post: Ask the PostBus team.

## Ways to book

- **One order:** **Orders → Add order**, fill in customer, address and items, then **Book now**.
- **Selected orders:** on **Orders**, select rows and use **Bulk book**. Click **Validate selected**, fix any field errors shown, then **Queue N valid**.
- **Excel:** **Orders → Bulk Excel Booking** (`/dashboard/orders/bulk-excel`).

Every booking first checks your plan. If the plan has ended or the monthly order limit is reached, booking stops with a message asking you to upgrade. See "Wallet and plan".

## The Bulk Booking queue

Some workspaces see a **Bulk Booking** page on Orders → Bulk Excel Booking. Others see the Excel upload wizard. Who gets the queue is decided by PostBus. Add orders with **Add to Bulk Booking** on the Orders page or with an Excel import.

Queue states, as shown on the page:

| State | Meaning | What you do |
|---|---|---|
| Checking | PostBus is validating the order. | Wait. |
| Needs fixing | The order failed a check. | Fix the order, select it and click **Check again**. |
| Waiting for approval | Valid, waiting for you (Manual mode). | **Approve**, or **Approve all waiting**. |
| Ready to book | Approved, nothing sent yet. | Select and click **Bulk Booking**, then **Book with India Post**. |
| In a batch / Sending to India Post | Shown together as **Processing**. | Wait. These rows cannot be edited. |
| Booked | India Post confirmed the booking. | Print the label. |
| Failed | The booking did not go through. | See "Fixing order and booking errors". |
| Needs recovery | India Post may have received it, but PostBus could not confirm. | Do not re-create the order. See "Fixing order and booking errors". |
| Excluded / Cancelled | Removed from the queue. | Nothing. |

An order only becomes **Booked** after India Post confirms it. Importing, approving or batching never books.

**Bulk Booking settings** has a **Manual** mode (you approve and book) and an **Automatic** mode (valid orders are booked in batches without you). Automatic shows "Not available for this workspace yet" unless PostBus has turned it on. Ask the PostBus team.

Booking with India Post uses barcodes from your range and counts against your plan. Articles are sent one per request. You can close the page while results arrive.
