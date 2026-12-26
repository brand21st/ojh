# Book many orders from the phone app

Approved by the user on 2026-12-26.

**Why:** a seller away from the laptop books a day's orders one by one today.

**Approach:** the app uses the website's bulk calls, `POST /api/v1/bookings/validate` (changes nothing) and
`POST /api/v1/bookings/queue` (checks again, books the valid ones, answers at once for more than 4). Sending
orders one by one from the phone was dropped: slower, and it can stop halfway. No server change.

**Behaviour**
- "To book" only, members with `shipments.write` only. Long press or "Select" starts; "Select all" takes up to 100.
- Orders being booked cannot be picked, and leave the selection when their state changes.
- "Check and book" opens a page: orders ready, orders with a problem (tap to fix, then it checks again), and one
  card for problems in the shop's own settings, which the seller fixes on the website.
- Only the ready orders are sent, after one press on "Book N now".
- After any failure the page never resends. A lost answer only offers going back to the list; a refusal offers
  a new check.
- It shows how many orders are cash on delivery, not the total: the list has no exact collect amount.

**Not included:** labels for many orders, bulk weight or box edits, booking from search results.

## Steps
1. `orders_api.dart`: `checkBooking(ids) -> BookingCheck`, `bookMany(ids) -> int`; plain wording in `booking_check.dart`.
2. `orders_screen.dart`, `order_tile.dart`: selecting; `app.dart`: Back leaves selecting first.
3. `bulk_book_screen.dart`: check, confirm, send.
4. Tests for each, a small phone with large text, the whole suite, `dart analyze`.
