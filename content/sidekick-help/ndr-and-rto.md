# NDR and RTO

> DRAFT — needs PostBus team review
> Covers: what is NDR, what is RTO, failed delivery, delivery attempt failed, customer not available, parcel returning, return to origin, RTO delivered, request reattempt, change delivery address after booking, sync India Post tracking, delivered today, out for delivery

## What the words mean

- **NDR (non-delivery report):** India Post tried to deliver the parcel and could not.
- **RTO (return to origin):** the parcel is being sent back to you. **RTO In Transit** means it is on its way back; **RTO Delivered** means it reached you.

PostBus reads these from India Post scans.

## The NDR & RTO page

Open [NDR & RTO](/dashboard/ndr-rto) in the sidebar.

- The cards show counts for **Delivered**, **Out for Delivery**, **Delivered Today**, **NDR**, **RTO**, **RTO In Transit** and **RTO Delivered**. Click a card, or a button with the same name, to filter the list. **Unclassified tracked** counts barcoded parcels that have no delivery status stored yet.
- Narrow the list with the search box, **Customer**, **Order ID**, **Tracking ID**, **Pincode**, **Event**, the from/to dates and **Status**. **Clear filters** resets them.
- Each row shows the customer and phone, the latest **Event**, **Last Scan** office and time, the **NDR / RTO** reason and the number of attempts.

## Keeping it up to date

When you open the page, PostBus asks India Post for fresh scans for the parcels on screen (up to 20). You can also:
1. Click **Sync India Post tracking** to check the visible page again.
2. Or open a row's **⋯** menu and choose **Refresh tracking** for one parcel.

**Refresh** at the top only reloads what PostBus already has stored.

## Looking at one parcel

From the row's **⋯** menu:
- **View** opens the shipment page.
- **View Timeline** shows the India Post routing steps.
- **Track** opens India Post's public tracking page.
- **View Order** opens the order.
- **View NDR** shows the reason, delivery attempts, last attempt time, last scan location and customer contact.
- **View RTO** shows the reason, when the return started, current location, a link to the original order and the return scans.

## What you can do about an NDR

PostBus cannot request a reattempt or change the delivery address; the India Post connection does not offer that. The next India Post scan updates the parcel.

What usually helps:
1. Open **View NDR** and note the reason and the customer's phone.
2. Contact the customer to confirm they are available and the address is right.
3. For a reattempt or address change, contact your India Post booking office directly.

The India Post rules for reattempts, how many attempts they make, and how long they hold a parcel before returning it: Ask the PostBus team.

## What you can do about an RTO

Watch **RTO In Transit** until it moves to **RTO Delivered**. Use **View RTO** to see the return scans and open the original order. Whether RTO charges apply, and how a returned order should be restocked or re-shipped in PostBus: Ask the PostBus team.

## Who can do what

Every role with shipment access can view this page. Owners, admins, managers and operators can sync and refresh tracking.

For how tracking updates arrive and buyer notifications, see "Tracking and delivery".
