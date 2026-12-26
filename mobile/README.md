# PostBus mobile app

Flutter app for sellers: get an alert when an order arrives, check it, fix it, book it with India Post.

## Run in Android Studio

1. Copy `config/example.json` to `config/staging.json` (or `production.json`) and fill in the server and
   Supabase address and the public (anon) key. These files are not committed.
2. Open this `mobile` folder in Android Studio.
3. Run > Edit Configurations > main.dart > Additional run args: `--dart-define-from-file=config/staging.json`
4. Pick a phone and press Run.

With a server on your own computer, first let the phone reach it:

    adb reverse tcp:3007 tcp:3007
    adb reverse tcp:54321 tcp:54321

If Gradle says "Unable to establish loopback connection", set
`JAVA_TOOL_OPTIONS=-Djdk.net.unixdomain.tmpdir=C:/pb-tmp` (any short, existing folder).

## Check and build

    flutter test
    dart analyze lib test
    flutter build apk --release --dart-define-from-file=config/production.json

A release build is signed with the key in `android/key.properties` (`storeFile`, `storePassword`, `keyAlias`,
`keyPassword`). Without that file it uses the debug key, which the Play Store refuses.

## New orders

"New order" on the Orders page (needs `orders.write`):

- Paste the customer's message and "Fill with AI" fills the address. Each use costs one AI credit.
- Items come from the inventory or are typed in. The server uses its own price for inventory items.
- The box comes from the workspace's saved sizes (shared with the website), a standard size or typed numbers.
- "Create and book" books at once. "Save, book later" keeps the order without contacting India Post.

If the answer is lost, pressing again looks for the saved order first (`metadata.appRequestId`), so one form
never becomes two orders.

## Booking many orders

"Select" (or a long press) on "To book" chooses up to 100 orders. "Check and book" asks the server what would stop
them (`bookings/validate`, books nothing), then sends only the ready ones (`bookings/queue`, needs `shipments.write`).
If the answer is lost the app never sends them again by itself.

## Alerts

- App running, on screen or in the background: alerts come over the live connection.
- Alerts are for store orders (Shopify, WooCommerce, API, online store, WhatsApp), not orders typed in by hand.
- App closed, or put to sleep by the phone: alerts need Firebase push.

To turn push on:

1. Create a Firebase project and add an Android app with the package name `com.postbus.app`.
2. Put its project ID, sender ID, API key and app ID in the config file.
3. On the server, set `FIREBASE_SERVICE_ACCOUNT` to the service account JSON (secret).
4. Call `POST /api/cron/mobile-alerts` with the `CRON_SECRET` every minute.

The server needs migration `20261227085000_mobile_app_alerts.sql` first.

## iPhone

The iOS project is here but has not been built. It needs a Mac, an Apple Developer account, an APNs key in
Firebase, and `ios/Runner/order_alert.caf` added to the Runner target in Xcode.
