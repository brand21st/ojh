# Fixing order and booking errors

> DRAFT — needs PostBus team review

When a booking fails, the **Orders** row shows a label such as **Booking failed**, **Address error**, **Weight missing** or **Booking stalled**. Click it to see each problem, its exact code, and one button that fits: **Set parcel**, **Fix address**, **Fix address and book**, **Retry booking**, **Force book** or **Open order**.

## Errors you must fix

Booking again will not help until you fix the cause. VALIDATION_ERROR and INVALID_CONTRACT are never retried automatically: they stay **Failed** until you edit, book or force book the order.

| Code | What it means | Fix |
|---|---|---|
| INVALID_PINCODE | India Post has no office for this pincode. The message reads "NNNNNN is not a valid postal PIN code". | **Fix address**, correct the 6-digit pincode, book again. PostBus cannot guess the right pincode. |
| INVALID_ADDRESS | Address lines, city or state were rejected (for example, a line that is too short or too long). | **Fix address**. The **Fix address and book** button corrects the address lines and books again when **Automation → AI address check** is on; otherwise it opens the address for you to edit. |
| INVALID_WEIGHT / INVALID_DIMENSIONS | Weight or length, breadth, height missing or not accepted. | **Set parcel**, enter weight and size, then **Retry booking**. |
| INDIA_POST_VALIDATION | India Post rejected the article. The message says why (often address, pincode, weight or size). | Fix what the message names, then book again. |
| MISSING_MANDATORY_FIELD | A required order field is empty. | **Open order**, fill it in, book again. |
| INVALID_BARCODE | No barcode range is set for the service, the range is used up, or the range is the India Post test range. | **Integrations → India Post → Barcode range**: add the new series India Post allotted you. For COD, add a new EZ series. |
| INVALID_CONTRACT | No contract number is set for the service. | **Integrations → India Post → Service contracts**: add it. |
| PERMANENT_AUTH_ERROR | India Post is not connected or rejected the login. | **Integrations → India Post → Connection**: **Login** again. |
| VALIDATION_ERROR | The order data failed a check, Shopify payment is still pending, or your plan stopped booking (monthly order limit reached, trial or plan ended). | Read the message. For a pending Shopify payment, confirm Prepaid or COD first. For plan messages see "Wallet and plan". |
| SHOPIFY_FULFILLMENT_BLOCKED | Shopify does not currently allow this order to be fulfilled. | Check the order in Shopify. |
| CEPT_DUPLICATE | India Post says the article already exists. | Ask the PostBus team before booking again. |

## Temporary errors (retried automatically)

Network and India Post outages are retried on their own over roughly the next hour. Codes include PRE_POST_TRANSIENT, ECONNRESET, ECONNREFUSED, ENOTFOUND, EAI_AGAIN, RATE_LIMITED, HTTP_429 and TEMPORARY_PROVIDER_FAILURE. You can also click **Retry booking**.

## Outcome unknown ("Needs recovery" / "Booking stalled")

When the error dialog offers **Force book**, or the code is CEPT_UNKNOWN, ETIMEDOUT or BOOKING_REVIEW_REQUIRED, the request may have reached India Post but PostBus could not confirm the result. PostBus does not send these again blindly, so you do not get two bookings for one parcel.

Use **Force book**:

1. Click the error label on the order, or open the order.
2. Tick "I understand this resubmits the article to India Post."
3. Click **Force book**.

Force book first checks India Post tracking. If India Post already has the article, the order is marked booked; if not, it is sent again with the **same barcode**.

- Only workspace **owners and admins** can force book.
- After a force book, wait **10 minutes** before forcing the same order again ("Force book was just used. Try again in N min.").
- It only works on failed or unconfirmed bookings, never one in progress.

Do not create a duplicate order for a parcel in this state.

## Other errors

Any other code: Ask the PostBus team, and share the order number and the code shown in the error dialog.
